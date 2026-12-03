type ScheduledRun = {
  fireAt: number;
  token: number;
  timer: ReturnType<typeof setTimeout>;
};

let scheduledRun: ScheduledRun | null = null;
let generation = 0;

/** Schedule one backend-owned run; it does not depend on a renderer timer. */
export function scheduleGoogleChromeDmRun(
  delayMs: number,
  callback: (token: number) => void,
): { fireAt: number; token: number } {
  if (scheduledRun) clearTimeout(scheduledRun.timer);
  const token = ++generation;
  const fireAt = Date.now() + Math.max(0, delayMs);
  const entry: ScheduledRun = {
    fireAt,
    token,
    timer: setTimeout(() => {
      if (scheduledRun !== entry) return;
      scheduledRun = null;
      callback(token);
    }, Math.max(0, delayMs)),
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
