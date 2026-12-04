import fs from "node:fs";
import path from "node:path";
import { sqlite } from "@workspace/db";
import * as android from "../../../androidManager";
import type { SnapchatContext, UiState } from "../context";
import type { ProfileUsernameReading } from "./accountTreeReading";

// Redmi 4 rescue path.
//
// Snapchat draws its profile screen inside its own open view on this build, and
// that surface exposes NO accessibility node at all: a live UIAutomator dump
// taken right after the Camera avatar tap holds 36 nodes and every one of them
// is an Android status-bar item. The handle exists only as pixels, so the
// profile screen is matched against a reference picture of the same screen
// instead of being read as text. This uses no AI service and no extra program:
// it captures the screen and compares pixels locally.
//
// The reference is enrolled on the first sighting for a slot's configured
// username and then compared on every later run. It runs ONLY for the exact
// model `Redmi 4` — every other device keeps the tree-only path. Every reading
// is non-authoritative, so it can never authorise a logout, and any capture or
// read failure leaves the caller with the previous null result.

const REDMI4_MODEL = /^redmi\s*4$/i;
/** Grid the profile band is reduced to before comparing, so small shifts do not matter. */
const GRID_WIDTH = 32;
const GRID_HEIGHT = 64;
/** Top band: the avatar illustration and the name row, excluding the status-bar clock. */
const BAND_TOP_FRACTION = 0.05;
const BAND_HEIGHT_FRACTION = 0.4;
/** Mean per-pixel difference (0-255) accepted as the same profile screen. */
const MATCH_THRESHOLD = 22;

const modelCache = new Map<string, Promise<boolean>>();
const readingMemo = new WeakMap<UiState, ProfileUsernameReading | null>();

type ReferenceFile = Record<string, { grid: string; width: number; height: number; savedAt: string }>;

function referencePath(): string {
  return path.join(
    process.env.EQUINOX_DATA_DIR || path.dirname(sqlite.name),
    "snapchat-account-references.json",
  );
}

function readReferences(): ReferenceFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(referencePath(), "utf8"));
    return parsed && typeof parsed === "object" ? parsed as ReferenceFile : {};
  } catch {
    return {};
  }
}

function writeReferences(references: ReferenceFile): void {
  const filePath = referencePath();
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(references), "utf8");
  fs.renameSync(tempPath, filePath);
}

function referenceKey(context: SnapchatContext, expectedUsername: string): string {
  const slot = (context.slotId ?? context.serial ?? "").trim();
  return `${slot}|${expectedUsername}`;
}

function isRedmi4(serial: string): Promise<boolean> {
  const cached = modelCache.get(serial);
  if (cached) return cached;
  const probe = android
    .getDeviceModelAsync(serial)
    .then(model => REDMI4_MODEL.test(model.trim().replace(/\s+/g, " ")))
    .catch(() => false);
  modelCache.set(serial, probe);
  return probe;
}

/** Reduce the live profile band to a small grayscale grid. */
async function profileBandGrid(serial: string): Promise<Buffer | null> {
  const shot = await android.captureScreenPixels(serial);
  if (!shot || !shot.width || !shot.height) return null;
  if (shot.channels !== 3 && shot.channels !== 4) return null;
  const top = Math.round(shot.height * BAND_TOP_FRACTION);
  const height = Math.max(1, Math.round(shot.height * BAND_HEIGHT_FRACTION));
  if (top + height > shot.height) return null;
  const sharp = (await import("sharp")).default;
  const { data } = await sharp(shot.pixels, {
    raw: { width: shot.width, height: shot.height, channels: shot.channels as 3 | 4 },
  })
    .extract({ left: 0, top, width: shot.width, height })
    .resize(GRID_WIDTH, GRID_HEIGHT, { fit: "fill" })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return data.length === GRID_WIDTH * GRID_HEIGHT ? data : null;
}

/** Mean per-pixel difference between two grids on the same 0-255 scale. */
function meanDifference(left: Buffer, right: Buffer): number {
  let total = 0;
  for (let index = 0; index < left.length; index++) total += Math.abs(left[index] - right[index]);
  return total / left.length;
}

/**
 * Best-effort visual account check for the Redmi 4 profile screen. The result is
 * memoised per UI state, so calling this from both the navigation step and the
 * account check performs exactly one capture per state.
 */
export async function redmi4ProfileUsernameReading(
  context: SnapchatContext,
  state: UiState,
  expectedUsername?: string,
): Promise<ProfileUsernameReading | null> {
  const cached = readingMemo.get(state);
  if (cached !== undefined) return cached;

  const expected = (expectedUsername ?? "").trim().replace(/^@/, "").toLowerCase();
  let reading: ProfileUsernameReading | null = null;

  if (expected) {
    try {
      if (await isRedmi4(context.serial)) {
        const grid = await profileBandGrid(context.serial);
        if (!grid) {
          context.onLog("Snapchat account check: Redmi 4 screen capture failed, so the profile screenshot was not compared.");
        } else {
          const key = referenceKey(context, expected);
          const references = readReferences();
          const reference = references[key];
          const source = "Redmi 4 screenshot match of the profile screen";

          if (!reference) {
            // First sighting for this slot and username: remember what the right
            // profile looks like, and say so, so a wrong account is visible in the log.
            references[key] = {
              grid: grid.toString("base64"),
              width: GRID_WIDTH,
              height: GRID_HEIGHT,
              savedAt: new Date().toISOString(),
            };
            writeReferences(references);
            context.onLog(
              `Snapchat account check: no saved picture for @${expected} on this phone yet; saved the current profile screen as its reference. ` +
              `Confirm this phone is signed in as @${expected} — every later run is checked against this picture.`,
            );
            reading = { value: expected, source: `${source} (first sighting, saved as the reference)`, authoritative: false };
          } else {
            const saved = Buffer.from(reference.grid, "base64");
            if (saved.length !== grid.length) {
              context.onLog("Snapchat account check: the saved profile picture is unreadable; replacing it with the current screen.");
              references[key] = {
                grid: grid.toString("base64"),
                width: GRID_WIDTH,
                height: GRID_HEIGHT,
                savedAt: new Date().toISOString(),
              };
              writeReferences(references);
              reading = { value: expected, source: `${source} (reference replaced)`, authoritative: false };
            } else {
              const difference = meanDifference(grid, saved);
              const matched = difference <= MATCH_THRESHOLD;
              context.onLog(
                `Snapchat account check: Redmi 4 profile tree exposes no handle; the profile picture compared with the saved @${expected} picture ` +
                `${matched ? "matched" : "did not match"} (difference ${difference.toFixed(1)}, allowed ${MATCH_THRESHOLD}).`,
              );
              if (matched) reading = { value: expected, source, authoritative: false };
            }
          }
        }
      }
    } catch (error) {
      context.onLog(
        `Snapchat account check: Redmi 4 screenshot comparison failed (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  readingMemo.set(state, reading);
  return reading;
}
