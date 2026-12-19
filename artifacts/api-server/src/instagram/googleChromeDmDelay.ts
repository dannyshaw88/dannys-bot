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

export type GoogleChromeDmFixedDelayTick = {
  tick: number;
  pcLocalTime: string;
  pcUtcTime: string;
  pcEpochMs: number;
  wallElapsedMs: number;
  monotonicElapsedMs: number;
  wallMonotonicDriftMs: number;
};

export type GoogleChromeDmFixedDelayResult = {
  targetMs: number;
  startLocalTime: string;
  endLocalTime: string;
  startUtcTime: string;
  endUtcTime: string;
  wallElapsedMs: number;
  monotonicElapsedMs: number;
  wallMonotonicDriftMs: number;
  timerTicks: number;
};

/** A non-cancellable hold measured monotonically, with one-second clock samples. */
export async function waitForGoogleChromeDmFixedDelay(
  seconds: number,
  onTick?: (tick: GoogleChromeDmFixedDelayTick) => void,
): Promise<GoogleChromeDmFixedDelayResult> {
  const targetMs = Math.max(0, seconds * 1000);
  const startWallMs = Date.now();
  const startMonotonicMs = performance.now();
  const startLocalTime = new Date(startWallMs).toLocaleString();
  const startUtcTime = new Date(startWallMs).toISOString();
  let timerTicks = 0;

  while (true) {
    const monotonicElapsedMs = Math.max(0, performance.now() - startMonotonicMs);
    const remainingMs = targetMs - monotonicElapsedMs;
    if (remainingMs <= 0) break;

    await new Promise<void>(resolve => setTimeout(resolve, Math.min(1_000, remainingMs)));
    timerTicks++;
    const wallNowMs = Date.now();
    const tickMonotonicElapsedMs = Math.max(0, performance.now() - startMonotonicMs);
    const wallElapsedMs = Math.max(0, wallNowMs - startWallMs);
    onTick?.({
      tick: timerTicks,
      pcLocalTime: new Date(wallNowMs).toLocaleString(),
      pcUtcTime: new Date(wallNowMs).toISOString(),
      pcEpochMs: wallNowMs,
      wallElapsedMs: Math.round(wallElapsedMs),
      monotonicElapsedMs: Math.round(tickMonotonicElapsedMs),
      wallMonotonicDriftMs: Math.round(wallElapsedMs - tickMonotonicElapsedMs),
    });
  }

  const endWallMs = Date.now();
  const monotonicElapsedMs = Math.max(0, performance.now() - startMonotonicMs);
  const wallElapsedMs = Math.max(0, endWallMs - startWallMs);
  return {
    targetMs,
    startLocalTime,
    endLocalTime: new Date(endWallMs).toLocaleString(),
    startUtcTime,
    endUtcTime: new Date(endWallMs).toISOString(),
    wallElapsedMs: Math.round(wallElapsedMs),
    monotonicElapsedMs: Math.round(monotonicElapsedMs),
    wallMonotonicDriftMs: Math.round(wallElapsedMs - monotonicElapsedMs),
    timerTicks,
  };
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
