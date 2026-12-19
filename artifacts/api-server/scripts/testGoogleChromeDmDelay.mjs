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
const { waitForGoogleChromeDmDelay, waitForGoogleChromeDmFixedDelay } = await import(moduleUrl);

const originalDateNow = Date.now;
const originalSetTimeout = globalThis.setTimeout;
Date.now = () => {
  return originalDateNow() + 60_000;
};
let timerCalls = 0;
let scheduledDelay = 0;
globalThis.setTimeout = (callback, _delay, ...args) => {
  timerCalls++;
  scheduledDelay = _delay;
  return originalSetTimeout(callback, _delay, ...args);
};
const monotonicStart = process.hrtime.bigint();
let delayResult;
try {
  delayResult = await waitForGoogleChromeDmFixedDelay(0.18);
} finally {
  Date.now = originalDateNow;
  globalThis.setTimeout = originalSetTimeout;
}
const elapsedMs = Number(process.hrtime.bigint() - monotonicStart) / 1_000_000;
assert.ok(elapsedMs >= 160, `wait ended too early after ${elapsedMs.toFixed(0)}ms`);
assert.ok(elapsedMs < 1_000, `short wait took too long (${elapsedMs.toFixed(0)}ms)`);
assert.ok(delayResult >= 160, `reported wait ended too early after ${delayResult.toFixed(0)}ms`);
assert.equal(timerCalls, 1, `fixed wait should schedule one timer, got ${timerCalls}`);
assert.equal(scheduledDelay, 180, `fixed wait should schedule the full duration, got ${scheduledDelay}ms`);

let stopped = false;
const stopTimer = originalSetTimeout(() => { stopped = true; }, 80);
const stopStart = process.hrtime.bigint();
await waitForGoogleChromeDmDelay(2, () => stopped);
clearTimeout(stopTimer);
const stopElapsedMs = Number(process.hrtime.bigint() - stopStart) / 1_000_000;
assert.ok(stopElapsedMs >= 60 && stopElapsedMs < 350,
  `Stop should interrupt a long wait promptly, elapsed=${stopElapsedMs.toFixed(0)}ms`);

console.log(
  `PASS: fixed hold uses one full-duration monotonic timer (${elapsedMs.toFixed(0)}ms); ordinary waits remain responsive to Stop (${stopElapsedMs.toFixed(0)}ms).`,
);
