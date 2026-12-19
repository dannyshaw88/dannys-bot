import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const source = new URL("../src/instagram/googleChromeDmScheduler.ts", import.meta.url);
const { outputFiles } = await build({
  entryPoints: [source.pathname],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`;
const scheduler = await import(moduleUrl);

let fired = 0;
let fireToken = 0;
let fireTiming = null;
const first = scheduler.scheduleGoogleChromeDmRun(15, (token, timing) => {
  fired++;
  fireToken = token;
  fireTiming = timing;
});
assert.equal(scheduler.getGoogleChromeDmScheduledAt(), first.fireAt);
assert.equal(scheduler.getGoogleChromeDmScheduleDetails().token, first.token);
await new Promise(resolve => setTimeout(resolve, 30));
assert.equal(fired, 1, "the backend timer fires once");
assert.equal(scheduler.isGoogleChromeDmScheduleCurrent(fireToken), true);
assert.equal(scheduler.getGoogleChromeDmScheduledAt(), null, "the timer clears when it fires");
assert.equal(fireTiming.scheduledAt, first.fireAt);
assert.ok(fireTiming.firedAt >= fireTiming.scheduledAt);
assert.ok(fireTiming.driftMs >= 0);

let cancelledCallbackRan = false;
scheduler.scheduleGoogleChromeDmRun(40, () => { cancelledCallbackRan = true; });
scheduler.cancelGoogleChromeDmSchedule();
await new Promise(resolve => setTimeout(resolve, 60));
assert.equal(cancelledCallbackRan, false, "Stop cancels the pending timer");
assert.equal(scheduler.getGoogleChromeDmScheduledAt(), null);

let staleCallbackToken = 0;
let currentCallbackToken = 0;
scheduler.scheduleGoogleChromeDmRun(20, token => { staleCallbackToken = token; });
await new Promise(resolve => setTimeout(resolve, 35));
currentCallbackToken = staleCallbackToken;
assert.equal(scheduler.isGoogleChromeDmScheduleCurrent(currentCallbackToken), true);
scheduler.cancelGoogleChromeDmSchedule();
assert.equal(scheduler.isGoogleChromeDmScheduleCurrent(currentCallbackToken), false,
  "Stop prevents a completed run from scheduling another repeat");

const routeSource = await readFile(new URL("../src/routes/instagram.ts", import.meta.url), "utf8");
assert.match(routeSource, /scheduleGoogleChromeDmRun/,
  "the API route owns the repeat timer");
assert.match(routeSource, /Scheduled Google Chrome execution fired in the API server/,
  "scheduled executions are recorded by the backend");
assert.match(routeSource, /const backgroundScheduled = body\._backgroundScheduled === true/);
assert.match(routeSource, /_preserveSourceViewport:\s*true/,
  "scheduled runs keep using the existing source tab and scroll position");
assert.match(routeSource,
  /body\._preserveSourceViewport === true \|\| body\.continueWhereLeftOff === true/,
  "manual continuation runs also preserve the existing source tab and scroll position");
assert.doesNotMatch(routeSource, /if \(body\.continueWhereLeftOff !== true\)\s*\{\s*scheduledBody\.processedUrls/,
  "automatic repeats do not reset the source-list progress between executions");
assert.match(routeSource, /processedUrls:\s*\[\.\.\.new Set\(\[\.\.\.priorProcessed,\s*\.\.\.processedUrls\]\)\]/,
  "each scheduled run carries forward the handled profile identities");
assert.doesNotMatch(routeSource, /chromeSession\.page\.bringToFront\(\)/,
  "manual and scheduled runs never bring Chrome over the user's active window");

const controllerSource = await readFile(
  new URL("../../dannys-bot/src/components/GoogleChromeController.tsx", import.meta.url),
  "utf8",
);
assert.match(controllerSource, /send-dms\/schedule/,
  "the UI syncs the repeat preference to the API");
assert.doesNotMatch(controllerSource, /scheduledChromeRun|ensureScheduledChromeRun/,
  "the repeat timer no longer depends on the UI renderer");
for (const event of [
  "api-process-started",
  "schedule-armed",
  "schedule-fired",
  "scheduled-run-result",
  "schedule-rearm-skipped",
  "run-request-threw",
  "schedule-enabled-without-timer",
]) {
  assert.ok(routeSource.includes(`"${event}"`), `API logs the ${event} lifecycle event`);
}
const browserSource = await readFile(new URL("../src/instagram/browserSession.ts", import.meta.url), "utf8");
assert.match(browserSource, /session\.browser as any\)\.newPage\(\{\s*background\s*\}\)/,
  "each recipient tab preserves the current Chrome foreground state");
assert.match(browserSource, /const background = sourceSelection !== "selected"/,
  "a visible Chrome window keeps recipient tabs in the foreground while minimized windows stay backgrounded");
assert.doesNotMatch(browserSource, /"--start-maximized"/,
  "standalone Chrome is not forced to maximize on launch");
assert.match(browserSource, /--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling/,
  "standalone Chrome disables Windows occlusion and intensive background timer throttling");
const debugLogSource = await readFile(new URL("../src/instagram/googleChromeDmDebugLog.ts", import.meta.url), "utf8");
assert.match(debugLogSource, /export function clearGoogleChromeDmDebugLog/,
  "the standalone Chrome debug log can be cleared for a fresh API process");
assert.match(routeSource, /clearGoogleChromeDmDebugLog\(GOOGLE_CHROME_BROWSER_PROFILE_ID\)/,
  "the standalone Chrome debug log is cleared at API process startup");
const logDir = await mkdtemp(path.join(os.tmpdir(), "google-chrome-dm-log-"));
process.env.EQUINOX_DATA_DIR = logDir;
try {
  const { outputFiles: logOutput } = await build({
    entryPoints: [new URL("../src/instagram/googleChromeDmDebugLog.ts", import.meta.url).pathname],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  const logModuleUrl = `data:text/javascript;base64,${Buffer.from(logOutput[0].text).toString("base64")}`;
  const debugLog = await import(logModuleUrl);
  debugLog.appendGoogleChromeDmDebugLog(999, "old run");
  assert.equal(debugLog.readGoogleChromeDmDebugLog(999).length, 1);
  debugLog.clearGoogleChromeDmDebugLog(999);
  assert.equal(debugLog.readGoogleChromeDmDebugLog(999).length, 0,
    "clearing removes old entries from the current process cache");
  assert.equal((await stat(path.join(logDir, "google-chrome-dm-debug-999.jsonl"))).size, 0,
    "clearing truncates the persisted file for the next API process");
} finally {
  await rm(logDir, { recursive: true, force: true });
}
for (const event of [
  "facebook-authentication-check",
  "browser-frame-detached",
  "browser-page-closed-during-run",
  "source-refresh-error",
  "run-engine-result",
  "run-engine-cleanup",
]) {
  assert.ok(browserSource.includes(`"${event}"`), `browser logs the ${event} lifecycle event`);
}
console.log("Google Chrome backend scheduler checks passed.");
