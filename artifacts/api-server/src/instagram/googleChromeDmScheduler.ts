type ScheduledRun = {
  fireAt: number;
  delayMs: number;
  token: number;
  timer: ReturnType<typeof setTimeout>;
};

export const GOOGLE_CHROME_DM_SCHEDULE_SETTING_KEY = "google_chrome_dm_schedule_v1";
export const GOOGLE_CHROME_DM_SCHEDULE_AUDIT_SETTING_KEY = "google_chrome_dm_schedule_audit_v1";
export const GOOGLE_CHROME_DM_SCHEDULE_AUDIT_LIMIT = 50;

export type PersistedGoogleChromeDmSchedule = {
  version: 1;
  enabled: boolean;
  minMinutes: number;
  maxMinutes: number;
  body: Record<string, unknown> | null;
  nextRunAt: number | null;
  runInProgress: boolean;
  updatedAt: number;
};

export type GoogleChromeDmScheduleAuditEntry = {
  at: number;
  event: string;
  source: string;
  reason?: string;
  processId?: number;
  details?: Record<string, unknown>;
};

export type GoogleChromeDmScheduleRestorePlan = {
  mode:
    | "disabled"
    | "awaiting-first-run"
    | "after-interrupted-run"
    | "enabled-without-pending-run"
    | "overdue-run-once"
    | "remaining-delay";
  delayMs?: number;
};

export function parsePersistedGoogleChromeDmSchedule(
  raw: string | undefined,
): PersistedGoogleChromeDmSchedule | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== "object" || value.version !== 1 ||
      typeof value.enabled !== "boolean" ||
      typeof value.minMinutes !== "number" || !Number.isFinite(value.minMinutes) ||
      typeof value.maxMinutes !== "number" || !Number.isFinite(value.maxMinutes) ||
      typeof value.runInProgress !== "boolean" ||
      typeof value.updatedAt !== "number" || !Number.isFinite(value.updatedAt)) {
      return null;
    }
    if (value.enabled && (value.minMinutes <= 0 || value.maxMinutes < value.minMinutes)) return null;
    const body = value.body === null
      ? null
      : value.body && typeof value.body === "object" && !Array.isArray(value.body)
        ? value.body as Record<string, unknown>
        : undefined;
    if (body === undefined) return null;
    const nextRunAt = value.nextRunAt === null
      ? null
      : typeof value.nextRunAt === "number" && Number.isFinite(value.nextRunAt) && value.nextRunAt > 0
        ? value.nextRunAt
        : undefined;
    if (nextRunAt === undefined) return null;
    return {
      version: 1,
      enabled: value.enabled,
      minMinutes: value.minMinutes,
      maxMinutes: value.maxMinutes,
      body,
      nextRunAt,
      runInProgress: value.runInProgress,
      updatedAt: value.updatedAt,
    };
  } catch {
    return null;
  }
}

export function getGoogleChromeDmScheduleRestorePlan(
  schedule: PersistedGoogleChromeDmSchedule,
  now = Date.now(),
): GoogleChromeDmScheduleRestorePlan {
  if (!schedule.enabled) return { mode: "disabled" };
  if (!schedule.body) return { mode: "awaiting-first-run" };
  if (schedule.runInProgress) return { mode: "after-interrupted-run" };
  if (schedule.nextRunAt === null) return { mode: "enabled-without-pending-run" };
  return schedule.nextRunAt <= now
    ? { mode: "overdue-run-once", delayMs: 0 }
    : { mode: "remaining-delay", delayMs: schedule.nextRunAt - now };
}

export function parseGoogleChromeDmScheduleAudit(
  raw: string | undefined,
): GoogleChromeDmScheduleAuditEntry[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is GoogleChromeDmScheduleAuditEntry =>
      !!entry && typeof entry === "object" &&
      Number.isFinite(entry.at) &&
      typeof entry.event === "string" &&
      typeof entry.source === "string",
    ).slice(-GOOGLE_CHROME_DM_SCHEDULE_AUDIT_LIMIT);
  } catch {
    return [];
  }
}

export function appendGoogleChromeDmScheduleAudit(
  previous: GoogleChromeDmScheduleAuditEntry[],
  entry: GoogleChromeDmScheduleAuditEntry,
): GoogleChromeDmScheduleAuditEntry[] {
  return [...previous, entry].slice(-GOOGLE_CHROME_DM_SCHEDULE_AUDIT_LIMIT);
}

let scheduledRun: ScheduledRun | null = null;
let generation = 0;

function resetReplyStart(body: Record<string, unknown>): Record<string, unknown> {
  return {
    ...body,
    continueWhereLeftOff: false,
    processedUrls: [],
    startIndex: 0,
    nextIndex: 0,
  };
}

export function updateGoogleChromeReplyRefreshSetting(
  body: Record<string, unknown>,
  refreshEachExecution: boolean,
): Record<string, unknown> {
  const updateTask = (task: Record<string, unknown>) => {
    if (task.toolType !== "reply-comments") return task;
    const updated = { ...task, refreshEachExecution };
    return refreshEachExecution ? resetReplyStart(updated) : updated;
  };
  if (body.toolType === "reply-comments") return updateTask(body);
  if (body.toolType !== "universal" || !Array.isArray(body.tasks)) return body;
  return {
    ...body,
    tasks: body.tasks.map(task =>
      task && typeof task === "object" && !Array.isArray(task)
        ? updateTask(task as Record<string, unknown>)
        : task,
    ),
  };
}

export function prepareGoogleChromeDmRepeatBody(
  body: Record<string, unknown>,
): Record<string, unknown> | null {
  if (body.toolType === "reply-comments") {
    return body.refreshEachExecution === true ? resetReplyStart(body) : null;
  }
  if (body.toolType !== "universal" || !Array.isArray(body.tasks)) return body;
  const tasks = body.tasks.flatMap(task => {
    if (!task || typeof task !== "object" || Array.isArray(task)) return [];
    const record = task as Record<string, unknown>;
    if (record.toolType !== "reply-comments") return [record];
    return record.refreshEachExecution === true ? [resetReplyStart(record)] : [];
  });
  return tasks.length > 0 ? { ...body, tasks } : null;
}

/** Schedule one backend-owned run; it does not depend on a renderer timer. */
export function scheduleGoogleChromeDmRun(
  delayMs: number,
  callback: (token: number, timing: { scheduledAt: number; firedAt: number; driftMs: number }) => void,
): { fireAt: number; token: number } {
  if (scheduledRun) clearTimeout(scheduledRun.timer);
  const token = ++generation;
  const normalizedDelayMs = Math.max(0, delayMs);
  const fireAt = Date.now() + normalizedDelayMs;
  const entry: ScheduledRun = {
    fireAt,
    delayMs: normalizedDelayMs,
    token,
    timer: setTimeout(() => {
      if (scheduledRun !== entry) return;
      scheduledRun = null;
      const firedAt = Date.now();
      callback(token, {
        scheduledAt: entry.fireAt,
        firedAt,
        driftMs: Math.max(0, firedAt - entry.fireAt),
      });
    }, normalizedDelayMs),
  };
  scheduledRun = entry;
  return { fireAt, token };
}

/** Invalidate a pending timer and any in-flight callback's request to re-arm. */
export function cancelGoogleChromeDmSchedule(): void {
  generation++;
  if (scheduledRun) clearTimeout(scheduledRun.timer);
  scheduledRun = null;
}

export function isGoogleChromeDmScheduleCurrent(token: number): boolean {
  return token === generation;
}

export function getGoogleChromeDmScheduledAt(): number | null {
  return scheduledRun?.fireAt ?? null;
}

export function getGoogleChromeDmScheduleDetails(): {
  scheduledAt: number;
  delayMs: number;
  token: number;
} | null {
  if (!scheduledRun) return null;
  return {
    scheduledAt: scheduledRun.fireAt,
    delayMs: scheduledRun.delayMs,
    token: scheduledRun.token,
  };
}
