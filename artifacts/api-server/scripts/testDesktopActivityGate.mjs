import assert from "node:assert/strict";
import { build } from "esbuild";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-activity-gate-"));
try {
  await build({
    entryPoints: ["artifacts/api-server/src/mobile/desktopActivityGate.ts"],
    outfile: path.join(dir, "gate.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const {
    DesktopActivityGate,
    DESKTOP_ACTIVITY_IDLE_LIMIT_SECONDS,
    DESKTOP_ACTIVITY_REPORT_MAX_AGE_MS,
  } = await import(pathToFileURL(path.join(dir, "gate.mjs")).href);
  const gate = new DesktopActivityGate();

  assert.equal(gate.status(1_000).active, false, "missing activity reports fail closed");
  gate.report(0, 1_000);
  assert.equal(gate.status(1_000).active, true, "recent PC input permits automation");
  gate.report(DESKTOP_ACTIVITY_IDLE_LIMIT_SECONDS, 2_000);
  assert.equal(gate.status(2_000).active, false, "five minutes idle pauses automation");
  gate.report(DESKTOP_ACTIVITY_IDLE_LIMIT_SECONDS - 1, 3_000);
  assert.equal(gate.status(3_000).active, true, "new PC input resumes permission");
  assert.equal(
    gate.status(3_000 + DESKTOP_ACTIVITY_REPORT_MAX_AGE_MS + 1).active,
    false,
    "a stale desktop heartbeat fails closed",
  );
  assert.throws(() => gate.report(Number.NaN, 4_000), /finite non-negative/);
  assert.throws(() => gate.report(-1, 4_000), /finite non-negative/);

  const route = await fs.readFile("artifacts/api-server/src/routes/mobile.ts", "utf8");
  const ui = await fs.readFile("artifacts/dannys-bot/src/pages/MobilePage.tsx", "utf8");
  const background = await fs.readFile("artifacts/dannys-bot/src/lib/hstRunner.ts", "utf8");
  const electron = await fs.readFile("artifacts/electron/src/main.ts", "utf8");
  assert(route.includes('app.post("/api/mobile/desktop-activity"'));
  assert(route.includes('app.get("/api/mobile/desktop-activity"'));
  assert(route.includes('automationCycleAbortReason.set(serial, "desktop-idle")'));
  assert(ui.includes("getDesktopActivityStatus()"));
  assert(background.includes("getDesktopActivityStatus()"));
  assert(electron.includes("powerMonitor.getSystemIdleTime()"));
  console.log("PASS: desktop activity threshold, stale/missing fail-closed behavior, and HST wiring.");
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
