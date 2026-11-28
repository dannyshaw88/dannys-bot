export type GoogleChromeDmDebugKind = "step" | "ok" | "fail" | "error" | "stop";

export type GoogleChromeDmDebugEntry = {
  at: number;
  kind: GoogleChromeDmDebugKind;
  message: string;
};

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
