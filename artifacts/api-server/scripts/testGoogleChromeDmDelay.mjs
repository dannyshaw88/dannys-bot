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
let wallClockCalls = 0;
Date.now = () => {
  wallClockCalls++;
  return originalDateNow() + wallClockCalls * 5_000;
};
const monotonicStart = performance.now();
try {
  await waitForGoogleChromeDmDelay(0.18, () => false);
} finally {
  Date.now = originalDateNow;
}
const elapsedMs = performance.now() - monotonicStart;
assert.ok(elapsedMs >= 160, `wait ended too early after ${elapsedMs.toFixed(0)}ms`);
assert.ok(elapsedMs < 1_000, `short wait took too long (${elapsedMs.toFixed(0)}ms)`);
assert.equal(wallClockCalls, 0, "wait duration must not depend on the adjustable system clock");

let stopped = false;
const stopTimer = setTimeout(() => { stopped = true; }, 80);
const stopStart = performance.now();
await waitForGoogleChromeDmDelay(2, () => stopped);
clearTimeout(stopTimer);
const stopElapsedMs = performance.now() - stopStart;
assert.ok(stopElapsedMs >= 60 && stopElapsedMs < 350,
  `Stop should interrupt a long wait promptly, elapsed=${stopElapsedMs.toFixed(0)}ms`);

console.log(
  `PASS: delay uses monotonic elapsed time (${elapsedMs.toFixed(0)}ms) and remains responsive to Stop (${stopElapsedMs.toFixed(0)}ms).`,
);
