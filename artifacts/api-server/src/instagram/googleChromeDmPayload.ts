export function normalizeGoogleChromeDmMessages(
  messages: unknown,
  legacyMessage: unknown,
): string[] {
  const messageOptions = Array.isArray(messages)
    ? messages.filter((value): value is string => typeof value === "string").slice(0, 200)
    : [];
  const normalizedOptions = messageOptions.map(value => value.trim()).filter(Boolean);
  if (normalizedOptions.length > 0) return normalizedOptions;

  const fallback = typeof legacyMessage === "string" ? legacyMessage.trim() : "";
  return fallback ? [fallback] : [];
}

export function hasGoogleChromeDmSendContent(
  messages: readonly string[],
  videoPath?: string,
): boolean {
  return messages.length > 0 || Boolean(videoPath?.trim());
}
