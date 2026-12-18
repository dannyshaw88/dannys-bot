/** Short waits keep Stop and the run time limit responsive during a message gap. */
export type GoogleChromeDmDelayResult = {
  targetMs: number;
  elapsedMs: number;
  timerSlices: number;
  interrupted: boolean;
};

export async function waitForGoogleChromeDmDelay(
  seconds: number,
  isStopped: () => boolean,
): Promise<GoogleChromeDmDelayResult> {
  const start = process.hrtime.bigint();
  const targetMs = Math.max(0, seconds * 1000);
  let timerSlices = 0;
  while (!isStopped()) {
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1_000_000;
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
  }
  return {
    targetMs,
    elapsedMs: Number(process.hrtime.bigint() - start) / 1_000_000,
    timerSlices,
    interrupted: true,
  };
}
