import { performance } from "node:perf_hooks";

/** Wait against the Windows system clock while keeping Stop responsive. */
export type GoogleChromeDmDelayResult = {
  targetMs: number;
  elapsedMs: number;
  timerSlices: number;
  interrupted: boolean;
};

export type GoogleChromeDmDelaySlice = {
  elapsedMs: number;
  timerSlices: number;
};

/** A non-cancellable fixed hold measured by Node's monotonic timer. */
export async function waitForGoogleChromeDmFixedDelay(seconds: number): Promise<number> {
  const targetMs = Math.max(0, seconds * 1000);
  const startedAt = performance.now();
  await new Promise<void>(resolve => setTimeout(resolve, targetMs));
  return Math.max(0, performance.now() - startedAt);
}

export async function waitForGoogleChromeDmDelay(
  seconds: number,
  isStopped: () => boolean,
  onSlice?: (slice: GoogleChromeDmDelaySlice) => void | Promise<void>,
): Promise<GoogleChromeDmDelayResult> {
  const start = Date.now();
  const targetMs = Math.max(0, seconds * 1000);
  let timerSlices = 0;
  while (!isStopped()) {
    const elapsedMs = Math.max(0, Date.now() - start);
    const remaining = targetMs - elapsedMs;
    if (remaining <= 0) {
      return {
        targetMs,
        elapsedMs,
        timerSlices,
        interrupted: false,
      };
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(250, remaining)));
    timerSlices++;
    if (onSlice) {
      await onSlice({
        elapsedMs: Math.max(0, Date.now() - start),
        timerSlices,
      });
    }
  }
  return {
    targetMs,
    elapsedMs: Math.max(0, Date.now() - start),
    timerSlices,
    interrupted: true,
  };
}
