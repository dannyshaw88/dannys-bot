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

const MAX_ENTRIES = 1000;
const entriesByProfile = new Map<number, GoogleChromeDmDebugEntry[]>();

export function resetGoogleChromeDmDebugLog(profileId: number): void {
  entriesByProfile.set(profileId, []);
}

export function appendGoogleChromeDmDebugLog(
  profileId: number,
  message: string,
  kind: GoogleChromeDmDebugKind = "step",
): void {
  const entries = entriesByProfile.get(profileId) ?? [];
  entries.push({ at: Date.now(), kind, message: String(message).slice(0, 4000) });
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
  entriesByProfile.set(profileId, entries);
}

export function readGoogleChromeDmDebugLog(profileId: number): GoogleChromeDmDebugEntry[] {
  return (entriesByProfile.get(profileId) ?? []).map(entry => ({ ...entry }));
}
