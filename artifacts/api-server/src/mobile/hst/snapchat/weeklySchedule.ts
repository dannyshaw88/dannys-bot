export const SNAPCHAT_WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export type SnapchatWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const SNAPCHAT_WEEKLY_TOOL_KEYS = [
  "uploadSnap",
  "uploadVideo",
  "addFriends",
  "massSnap",
  "replyUnreadChats",
  "viewStories",
  "viewDiscover",
  "viewSnaps",
] as const;
export type SnapchatWeeklyToolKey = typeof SNAPCHAT_WEEKLY_TOOL_KEYS[number];

export type SnapchatWeeklyScheduleSettings = {
  daysOfWeek?: number[];
  /** When true, choose this many weekdays randomly for each local week. */
  randomizeDays?: boolean;
};

function localDateKey(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localWeekStart(date: Date): Date {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function stableSeed(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0 || 0x9e3779b9;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function randomDaysForWeek(
  toolKey: SnapchatWeeklyToolKey,
  slotIdentity: string,
  weekStart: Date,
  dayCount: number,
): SnapchatWeekday[] {
  const random = seededRandom(stableSeed(
    `${slotIdentity}|${toolKey}|${localDateKey(weekStart)}|${dayCount}`,
  ));
  const candidates: SnapchatWeekday[] = [0, 1, 2, 3, 4, 5, 6];
  for (let index = candidates.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(random() * (index + 1));
    [candidates[index], candidates[swapIndex]] = [candidates[swapIndex], candidates[index]];
  }
  return candidates.slice(0, dayCount).sort((left, right) => left - right);
}

function sameDays(left: SnapchatWeekday[], right: SnapchatWeekday[]): boolean {
  return left.length === right.length && left.every((day, index) => day === right[index]);
}

export function getWeeklyScheduledDays(
  settings: SnapchatWeeklyScheduleSettings,
  toolKey: SnapchatWeeklyToolKey,
  slotIdentity: string,
  now = new Date(),
): SnapchatWeekday[] {
  const configuredDays = [...new Set(
    (Array.isArray(settings.daysOfWeek) ? settings.daysOfWeek : [])
      .filter((day): day is SnapchatWeekday =>
        Number.isInteger(day) && day >= 0 && day <= 6,
      ),
  )].sort((left, right) => left - right);

  if (settings.randomizeDays !== true) return configuredDays;
  const dayCount = configuredDays.length;
  if (dayCount === 0 || dayCount === 7) return configuredDays;

  const weekStart = localWeekStart(now);
  const currentWeekDays = randomDaysForWeek(toolKey, slotIdentity, weekStart, dayCount);
  const previousWeekStart = new Date(weekStart);
  previousWeekStart.setDate(previousWeekStart.getDate() - 7);
  const previousWeekDays = randomDaysForWeek(
    toolKey,
    slotIdentity,
    previousWeekStart,
    dayCount,
  );

  if (!sameDays(currentWeekDays, previousWeekDays)) return currentWeekDays;

  // Avoid repeating the same selected weekdays in adjacent weeks.
  const replacementDay = ([0, 1, 2, 3, 4, 5, 6] as SnapchatWeekday[])
    .find(day => !currentWeekDays.includes(day));
  return [...currentWeekDays.slice(1), replacementDay!].sort((left, right) => left - right);
}

export function getSnapchatCopySchedule(
  settings: SnapchatWeeklyScheduleSettings,
  toolKey: SnapchatWeeklyToolKey,
  targetSlotIdentity: string,
  now = new Date(),
): SnapchatWeeklyScheduleSettings {
  return {
    ...settings,
    daysOfWeek: getWeeklyScheduledDays(settings, toolKey, targetSlotIdentity, now),
  };
}

export function isSnapchatToolScheduledToday(
  settings: SnapchatWeeklyScheduleSettings,
  toolKey: SnapchatWeeklyToolKey,
  slotIdentity: string,
  now = new Date(),
): boolean {
  return getWeeklyScheduledDays(settings, toolKey, slotIdentity, now).includes(
    now.getDay() as SnapchatWeekday,
  );
}
