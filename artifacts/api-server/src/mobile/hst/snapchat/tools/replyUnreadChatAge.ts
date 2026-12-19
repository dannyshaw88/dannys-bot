export function parseSnapchatDisplayedAgeHours(value: string): number | undefined {
  const normalized = value
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+ago$/i, "");
  if (/^(?:just now|now)$/i.test(normalized)) return 0;

  const match = /(?:^|[\s·•,|])(\d+)\s*(s|sec(?:ond)?s?|m|min(?:ute)?s?|h|hr|hour(?:s)?|d|day(?:s)?|w|wk|week(?:s)?)$/i
    .exec(normalized);
  if (!match) return undefined;

  const quantity = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === "s" || unit.startsWith("sec")) return quantity / 3600;
  if (unit === "m" || unit.startsWith("min")) return quantity / 60;
  if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) return quantity;
  if (unit === "d" || unit.startsWith("day")) return quantity * 24;
  return quantity * 168;
}

export function meetsSnapchatMinimumChatAge(
  ageHours: number | undefined,
  minimumAgeHours: number,
): boolean {
  return ageHours !== undefined &&
    Number.isFinite(ageHours) &&
    Number.isFinite(minimumAgeHours) &&
    ageHours >= minimumAgeHours;
}
