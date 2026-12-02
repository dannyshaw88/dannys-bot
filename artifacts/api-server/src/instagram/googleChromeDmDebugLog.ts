import fs from "fs";
import path from "path";

export type GoogleChromeDmDebugKind = "step" | "ok" | "fail" | "error" | "stop";

export type GoogleChromeDmDebugEntry = {
  at: number;
  kind: GoogleChromeDmDebugKind;
  message: string;
};

export function inferGoogleChromeDmDebugKind(message: string): GoogleChromeDmDebugKind {
  if (/\bnetwork trace:/i.test(message)) {
    const failedCount = message.match(/\b(\d+)\s+failed\b/i);
    const hasFailedRequests = Number(failedCount?.[1] ?? 0) > 0;
    const hasHttpErrors = /"status"\s*:\s*(?:4\d{2}|5\d{2})\b/.test(message);
    return hasFailedRequests || hasHttpErrors ? "fail" : "step";
  }

  if (/\b(stop requested|stopping)\b/i.test(message)) return "stop";
  return /\b(error|failed|failure|aborted|unavailable)\b/i.test(message) ? "fail" : "step";
}

const DATA_DIR = process.env.EQUINOX_DATA_DIR
  ?? (process.env.DATABASE_PATH ? path.dirname(process.env.DATABASE_PATH) : process.cwd());
const entriesByProfile = new Map<number, GoogleChromeDmDebugEntry[]>();
const loadedProfiles = new Set<number>();

function filePath(profileId: number): string {
  return path.join(DATA_DIR, `google-chrome-dm-debug-${profileId}.jsonl`);
}

function loadEntries(profileId: number): GoogleChromeDmDebugEntry[] {
  if (loadedProfiles.has(profileId)) return entriesByProfile.get(profileId) ?? [];

  let entries: GoogleChromeDmDebugEntry[] = [];
  try {
    entries = fs.readFileSync(filePath(profileId), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .flatMap(line => {
        try {
          const value = JSON.parse(line) as Partial<GoogleChromeDmDebugEntry>;
          if (
            typeof value.at === "number" &&
            typeof value.message === "string" &&
            ["step", "ok", "fail", "error", "stop"].includes(String(value.kind))
          ) {
            return [{ at: value.at, kind: value.kind as GoogleChromeDmDebugKind, message: value.message }];
          }
        } catch {}
        return [];
      });
  } catch {}

  entriesByProfile.set(profileId, entries);
  loadedProfiles.add(profileId);
  return entries;
}

export function appendGoogleChromeDmDebugLog(
  profileId: number,
  message: string,
  kind: GoogleChromeDmDebugKind = "step",
): void {
  const entry: GoogleChromeDmDebugEntry = {
    at: Date.now(),
    kind,
    message: String(message).slice(0, 4000),
  };
  const entries = loadEntries(profileId);
  entries.push(entry);

  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(filePath(profileId), `${JSON.stringify(entry)}\n`, "utf8");
  } catch (error) {
    console.warn(`[googleChromeDm:${profileId}] Could not persist debug entry: ${String(error)}`);
  }
}

export function readGoogleChromeDmDebugLog(profileId: number): GoogleChromeDmDebugEntry[] {
  return loadEntries(profileId).map(entry => ({ ...entry }));
}
