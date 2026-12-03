export const DESKTOP_ACTIVITY_IDLE_LIMIT_SECONDS = 5 * 60;
export const DESKTOP_ACTIVITY_REPORT_MAX_AGE_MS = 15_000;

export type DesktopActivityStatus = {
  active: boolean;
  idleSeconds: number | null;
  thresholdSeconds: number;
  reported: boolean;
  reportAgeMs: number | null;
};

/**
 * Automation is allowed only while the desktop process is receiving recent
 * keyboard or mouse input. Missing or stale reports fail closed.
 */
export class DesktopActivityGate {
  private lastIdleSeconds: number | null = null;
  private lastReportedAt: number | null = null;

  report(idleSeconds: number, now = Date.now()): void {
    if (!Number.isFinite(idleSeconds) || idleSeconds < 0) {
      throw new Error("idleSeconds must be a finite non-negative number");
    }
    this.lastIdleSeconds = idleSeconds;
    this.lastReportedAt = now;
  }

  status(now = Date.now()): DesktopActivityStatus {
    const reportAgeMs = this.lastReportedAt === null ? null : Math.max(0, now - this.lastReportedAt);
    const reported = this.lastReportedAt !== null;
    const fresh = reportAgeMs !== null && reportAgeMs <= DESKTOP_ACTIVITY_REPORT_MAX_AGE_MS;
    return {
      active: fresh && this.lastIdleSeconds !== null &&
        this.lastIdleSeconds < DESKTOP_ACTIVITY_IDLE_LIMIT_SECONDS,
      idleSeconds: this.lastIdleSeconds,
      thresholdSeconds: DESKTOP_ACTIVITY_IDLE_LIMIT_SECONDS,
      reported,
      reportAgeMs,
    };
  }
}
