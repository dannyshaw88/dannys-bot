import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const dataDir = await mkdtemp(path.join(os.tmpdir(), "google-chrome-diagnostics-"));
process.env.EQUINOX_DATA_DIR = dataDir;

try {
  const source = new URL("../src/instagram/googleChromeDmDebugLog.ts", import.meta.url);
  const { outputFiles } = await build({
    entryPoints: [source.pathname],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`;
  const debugLog = await import(moduleUrl);

  debugLog.appendGoogleChromeDmDiagnostic(10_000_000, "test-run", {
    runId: "run-safe-1",
    targetUrl: "https://www.facebook.com/alice/followers?access_token=private&tab=all",
    message: "must never appear in diagnostics",
    cookie: "must-not-appear",
    messageVariantCount: 3,
    errorMessage: "Navigation failed at https://www.facebook.com/alice?session=private",
  });
  debugLog.appendGoogleChromeDmDebugLog(10_000_000, "legacy log line remains readable", "step");

  const entries = debugLog.readGoogleChromeDmDebugLog(10_000_000);
  assert.equal(entries.length, 2);
  assert.match(entries[0].message, /^\[DIAG\] test-run /);
  assert.match(entries[0].message, /"message":"\[omitted\]"/);
  assert.match(entries[0].message, /"cookie":"\[omitted\]"/);
  assert.match(entries[0].message, /"messageVariantCount":3/);
  assert.match(entries[0].message, /"host":"www\.facebook\.com"/);
  assert.match(entries[0].message, /"path":"\/:segment\/followers"/);
  assert.doesNotMatch(entries[0].message, /alice|private|must-not-appear|must never appear/);
  assert.equal(entries[1].message, "legacy log line remains readable");

  const diskEntries = (await readFile(
    path.join(dataDir, "google-chrome-dm-debug-10000000.jsonl"),
    "utf8",
  )).trim().split(/\r?\n/);
  assert.equal(diskEntries.length, 2, "diagnostics are persisted alongside the existing debug log");
  console.log("Google Chrome diagnostic logging checks passed.");
} finally {
  await rm(dataDir, { recursive: true, force: true });
}
