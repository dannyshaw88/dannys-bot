import { spawn } from "node:child_process";
import * as android from "../../../androidManager";
import type { SnapchatContext, UiState } from "../context";
import type { ProfileUsernameReading } from "./accountTreeReading";

// Redmi 4 rescue path.
//
// On the Redmi 4 build Snapchat draws its profile surface without exposing any
// accessibility node for the handle: after tapping the Camera avatar the
// UIAutomator tree contains only the Android status bar plus Snapchat's own
// scrim frames, so `profileUsernameReading` always returns null and the slot
// could never start. This module reads the handle from the live screenshot
// instead, and ONLY for the exact model `Redmi 4` — every other device keeps
// the existing tree-only behaviour.
//
// It fails closed: the reading is accepted only when OCR sees the slot's own
// configured handle on screen, it is always marked non-authoritative (so it can
// never authorise a logout), and any capture/OCR failure leaves the caller with
// the previous null result.

const REDMI4_MODEL = /^redmi\s*4$/i;
const HANDLE_TOKEN = /@?([A-Za-z0-9._]{2,30})/g;
const MAX_OCR_BYTES = 12 * 1024 * 1024;

const modelCache = new Map<string, Promise<boolean>>();
const readingMemo = new WeakMap<UiState, ProfileUsernameReading | null>();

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

async function runTesseract(png: Uint8Array, timeoutMs: number): Promise<string> {
  if (!png?.byteLength || png.byteLength > MAX_OCR_BYTES) {
    throw new Error("profile screenshot was empty or too large to inspect");
  }
  const proc = spawn("tesseract", ["stdin", "stdout", "-l", "eng", "--psm", "6"], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const output: Buffer[] = [];
  const errors: Buffer[] = [];
  const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
  try {
    const completed = new Promise<string>((resolve, reject) => {
      proc.stdout.on("data", (chunk: Buffer) => {
        if (output.reduce((size, part) => size + part.byteLength, 0) < 128 * 1024) output.push(chunk);
      });
      proc.stderr.on("data", (chunk: Buffer) => {
        if (errors.reduce((size, part) => size + part.byteLength, 0) < 8 * 1024) errors.push(chunk);
      });
      proc.once("error", reject);
      proc.once("close", (code: number | null) => {
        if (code === 0) resolve(Buffer.concat(output).toString("utf8"));
        else reject(new Error(
          `tesseract exited ${code}${errors.length ? `: ${Buffer.concat(errors).toString("utf8").trim().slice(0, 160)}` : ""}`,
        ));
      });
    });
    proc.stdin.end(png);
    return await completed;
  } finally {
    clearTimeout(timer);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
  }
}

/** Crop the upper band (where Snapchat renders the handle) and encode it as PNG. */
async function readProfileBandPng(serial: string): Promise<Uint8Array | null> {
  const shot = await android.captureScreenPixels(serial);
  if (!shot || !shot.width || !shot.height) return null;
  if (shot.channels !== 3 && shot.channels !== 4) return null;
  const bandHeight = Math.max(1, Math.round(shot.height * 0.45));
  const sharp = (await import("sharp")).default;
  return sharp(shot.pixels, {
    raw: { width: shot.width, height: shot.height, channels: shot.channels as 3 | 4 },
  })
    .extract({ left: 0, top: 0, width: shot.width, height: bandHeight })
    .grayscale()
    .normalize()
    .png()
    .toBuffer();
}

function handleTokens(text: string): string[] {
  const tokens: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(HANDLE_TOKEN.source, "g");
  while ((match = re.exec(text)) !== null) {
    tokens.push(match[1].replace(/^@/, "").toLowerCase());
  }
  return tokens;
}

/**
 * Best-effort visual handle check for the Redmi 4 profile screen. The result is
 * memoised per UI state, so calling this from both the navigation step and the
 * account check performs exactly one screenshot + OCR per state.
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
        const png = await readProfileBandPng(context.serial);
        if (png) {
          const text = await runTesseract(png, 8_000);
          const found = handleTokens(text).includes(expected);
          context.onLog(
            `Snapchat account check: Redmi 4 profile tree exposes no handle; visual check ${found ? "read" : "did not read"} @${expected} on the profile screen.`,
          );
          if (found) {
            reading = {
              value: expected,
              source: "Redmi 4 visual OCR of the profile screen",
              authoritative: false,
            };
          }
        } else {
          context.onLog("Snapchat account check: Redmi 4 visual check could not capture the profile screen.");
        }
      }
    } catch (error) {
      context.onLog(
        `Snapchat account check: Redmi 4 visual check failed (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  readingMemo.set(state, reading);
  return reading;
}
