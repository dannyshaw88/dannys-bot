import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const first = scheduler.scheduleGoogleChromeDmRun(15, token => {
  fired++;
  fireToken = token;
});
assert.equal(scheduler.getGoogleChromeDmScheduledAt(), first.fireAt);
await new Promise(resolve => setTimeout(resolve, 30));
assert.equal(fired, 1, "the backend timer fires once");
assert.equal(scheduler.isGoogleChromeDmScheduleCurrent(fireToken), true);
assert.equal(scheduler.getGoogleChromeDmScheduledAt(), null, "the timer clears when it fires");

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
assert.match(routeSource, /if \(body\._backgroundScheduled !== true\) await chromeSession\.page\.bringToFront\(\)/,
  "a scheduled execution does not restore the minimized Chrome window");

const controllerSource = await readFile(
  new URL("../../dannys-bot/src/components/GoogleChromeController.tsx", import.meta.url),
  "utf8",
);
assert.match(controllerSource, /send-dms\/schedule/,
  "the UI syncs the repeat preference to the API");
assert.doesNotMatch(controllerSource, /scheduledChromeRun|ensureScheduledChromeRun/,
  "the repeat timer no longer depends on the UI renderer");
console.log("Google Chrome backend scheduler checks passed.");
