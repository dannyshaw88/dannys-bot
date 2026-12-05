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

/** Start the standalone Chrome tool log with the current API process. */
export function clearGoogleChromeDmDebugLog(profileId: number): void {
  entriesByProfile.set(profileId, []);
  loadedProfiles.add(profileId);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(filePath(profileId), "", "utf8");
  } catch (error) {
    console.warn(`[googleChromeDm:${profileId}] Could not clear debug log: ${String(error)}`);
  }
}

function describeDiagnosticUrl(value: string): Record<string, unknown> {
  try {
    const url = new URL(value);
    const stablePathParts = new Set([
      "about", "account", "accounts", "direct", "followers", "friends", "groups",
      "home", "inbox", "likes", "members", "messages", "people", "photos",
      "posts", "profile.php", "reels", "search", "watch",
    ]);
    const path = url.pathname.split("/").filter(Boolean).map(part => {
      const normalized = part.toLowerCase();
      if (stablePathParts.has(normalized)) return normalized;
      return /^\d+$/.test(part) ? ":id" : ":segment";
    });
    return {
      host: url.hostname,
      path: `/${path.join("/")}`,
      queryKeys: [...new Set([...url.searchParams.keys()])].sort().slice(0, 20),
    };
  } catch {
    return { value: "[invalid-url]" };
  }
}

function sanitizeDiagnosticValue(key: string, value: unknown, depth = 0): unknown {
  const normalizedKey = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
  if ([
    "message", "messages", "messagetext", "messagebody", "text", "password",
    "cookie", "cookies", "token", "accesstoken", "authorization", "secret",
    "credential", "credentials", "email", "username", "recipient", "recipienturl",
  ].includes(normalizedKey)) {
    return "[omitted]";
  }
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    if (/(^|url|href|location|target)$/i.test(key)) return describeDiagnosticUrl(value);
    return value
      .replace(/https?:\/\/[^\s"'<>]+/gi, "[url omitted]")
      .replace(/\b((?:access[_-]?token|auth(?:orization)?|cookie|password|secret|session)=)[^&\s,;]+/gi, "$1[redacted]")
      .replace(/\s+/g, " ")
      .slice(0, 500);
  }
  if (depth >= 4) return "[depth-limit]";
  if (Array.isArray(value)) {
    return value.slice(0, 30).map(item => sanitizeDiagnosticValue("", item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 50)
        .map(([childKey, childValue]) => [
          childKey,
          sanitizeDiagnosticValue(childKey, childValue, depth + 1),
        ]),
    );
  }
  return String(value).slice(0, 200);
}

/** Append a structured troubleshooting event while omitting message and account secrets. */
export function appendGoogleChromeDmDiagnostic(
  profileId: number,
  event: string,
  details: Record<string, unknown> = {},
  kind: GoogleChromeDmDebugKind = "step",
): void {
  const safeDetails = sanitizeDiagnosticValue("details", details);
  appendGoogleChromeDmDebugLog(
    profileId,
    `[DIAG] ${event} ${JSON.stringify(safeDetails)}`,
    kind,
  );
}

export function readGoogleChromeDmDebugLog(profileId: number): GoogleChromeDmDebugEntry[] {
  return loadEntries(profileId).map(entry => ({ ...entry }));
}
