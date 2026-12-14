import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modulePath = path.join(apiRoot, "node_modules", ".cache", "ui-hierarchy-capture-coordinator.mjs");

await build({
  entryPoints: [path.join(apiRoot, "src/mobile/uiHierarchyCaptureCoordinator.ts")],
  outfile: modulePath,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});

const { captureUiHierarchy, markUiStateChanged } = await import(pathToFileURL(modulePath).href);
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

{
  const gate = deferred();
  let captureCount = 0;
  const capture = async () => {
    captureCount++;
    return gate.promise;
  };
  const first = captureUiHierarchy("same-screen", capture);
  const second = captureUiHierarchy("same-screen", capture);
  await Promise.resolve();
  assert.equal(captureCount, 1, "unchanged overlapping reads should share one capture");
  gate.resolve("same");
  assert.deepEqual(await Promise.all([first, second]), ["same", "same"]);
}

{
  const oldCapture = deferred();
  let captureCount = 0;
  const first = captureUiHierarchy("changed-screen", async () => {
    captureCount++;
    return captureCount === 1 ? oldCapture.promise : "fresh";
  });
  await Promise.resolve();
  markUiStateChanged("changed-screen");

  let secondStarted = false;
  const second = captureUiHierarchy("changed-screen", async () => {
    captureCount++;
    secondStarted = true;
    return "fresh";
  });
  await Promise.resolve();
  assert.equal(secondStarted, false, "a new read waits for the older fixed-path capture to finish");
  oldCapture.resolve("old");
  assert.deepEqual(
    await Promise.all([first, second]),
    ["fresh", "fresh"],
    "neither the pre-input caller nor the post-input caller may use a stale hierarchy",
  );
  assert.equal(captureCount, 2);
}

{
  let captureCount = 0;
  const capture = async () => `capture-${++captureCount}`;
  assert.equal(await captureUiHierarchy("no-cache", capture), "capture-1");
  assert.equal(await captureUiHierarchy("no-cache", capture), "capture-2", "completed trees must not be cached");
}

console.log("UI hierarchy capture freshness checks passed.");
