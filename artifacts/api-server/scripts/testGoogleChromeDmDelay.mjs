import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  entryPoints: [new URL("../src/instagram/googleChromeDmDelay.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`;
const { waitForGoogleChromeDmDelay } = await import(moduleUrl);

const originalDateNow = Date.now;
const originalSetTimeout = globalThis.setTimeout;
let systemClockCalls = 0;
Date.now = () => {
  systemClockCalls++;
  return originalDateNow();
};
let timerCalls = 0;
globalThis.setTimeout = (callback, _delay, ...args) => {
  timerCalls++;
  return originalSetTimeout(callback, 1, ...args);
};
const monotonicStart = process.hrtime.bigint();
const systemClockStart = originalDateNow();
let delayResult;
const observedSlices = [];
try {
  delayResult = await waitForGoogleChromeDmDelay(0.18, () => false, slice => {
    observedSlices.push(slice.timerSlices);
  });
} finally {
  Date.now = originalDateNow;
  globalThis.setTimeout = originalSetTimeout;
}
const elapsedMs = Number(process.hrtime.bigint() - monotonicStart) / 1_000_000;
const systemClockElapsedMs = originalDateNow() - systemClockStart;
assert.ok(elapsedMs >= 160, `wait ended too early after ${elapsedMs.toFixed(0)}ms`);
assert.ok(elapsedMs < 1_000, `short wait took too long (${elapsedMs.toFixed(0)}ms)`);
assert.ok(systemClockCalls > 0, "wait duration must read the Windows system clock");
assert.ok(systemClockElapsedMs >= 160,
  `Windows system clock advanced only ${systemClockElapsedMs}ms during the wait`);
assert.ok(timerCalls > 50, `expected early timer callbacks to be measured, got ${timerCalls}`);
assert.ok(delayResult.timerSlices > 50, `expected repeated timer slices, got ${delayResult.timerSlices}`);
assert.deepEqual(observedSlices, Array.from({ length: delayResult.timerSlices }, (_, index) => index + 1));
assert.equal(delayResult.interrupted, false);
assert.ok(delayResult.elapsedMs >= 160, `reported wait ended too early after ${delayResult.elapsedMs.toFixed(0)}ms`);

let stopped = false;
const stopTimer = originalSetTimeout(() => { stopped = true; }, 80);
const stopStart = process.hrtime.bigint();
await waitForGoogleChromeDmDelay(2, () => stopped);
clearTimeout(stopTimer);
const stopElapsedMs = Number(process.hrtime.bigint() - stopStart) / 1_000_000;
assert.ok(stopElapsedMs >= 60 && stopElapsedMs < 350,
  `Stop should interrupt a long wait promptly, elapsed=${stopElapsedMs.toFixed(0)}ms`);

console.log(
  `PASS: delay follows the system clock (${systemClockElapsedMs}ms, ${timerCalls} timer slices) and remains responsive to Stop (${stopElapsedMs.toFixed(0)}ms).`,
);
