type ScheduledRun = {
  fireAt: number;
  delayMs: number;
  token: number;
  timer: ReturnType<typeof setTimeout>;
};

let scheduledRun: ScheduledRun | null = null;
let generation = 0;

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
