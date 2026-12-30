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
  /** Kept for reading older saved slots; weekly execution now follows checked days exactly. */
  randomizeDays?: boolean;
};

export function getWeeklyScheduledDays(
  settings: SnapchatWeeklyScheduleSettings,
  _toolKey: SnapchatWeeklyToolKey,
  _slotIdentity: string,
  _now = new Date(),
): SnapchatWeekday[] {
  return [...new Set(
    (Array.isArray(settings.daysOfWeek) ? settings.daysOfWeek : [])
      .filter((day): day is SnapchatWeekday =>
        Number.isInteger(day) && day >= 0 && day <= 6,
      ),
  )].sort((left, right) => left - right);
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
    randomizeDays: false,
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
