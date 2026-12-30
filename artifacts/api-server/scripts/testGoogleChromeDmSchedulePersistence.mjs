import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import fs from "node:fs/promises";
import { build } from "esbuild";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "google-chrome-schedule-"));
try {
  const outfile = path.join(tempDir, "google-chrome-scheduler.mjs");
  await build({
    entryPoints: [path.join(workspaceRoot, "artifacts/api-server/src/instagram/googleChromeDmScheduler.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const scheduler = await import(pathToFileURL(outfile).href);
  const saved = {
    version: 1,
    enabled: true,
    minMinutes: 30,
    maxMinutes: 60,
    body: { toolType: "reply-comments", refreshEachExecution: true },
    nextRunAt: 1_800_000_000_000,
    runInProgress: false,
    updatedAt: 1_799_999_000_000,
  };
  assert.deepEqual(
    scheduler.parsePersistedGoogleChromeDmSchedule(JSON.stringify(saved)),
    saved,
    "an enabled schedule round-trips with its exact body and due time",
  );
  assert.equal(
    scheduler.parsePersistedGoogleChromeDmSchedule(JSON.stringify({
      ...saved,
      minMinutes: 0,
    })),
    null,
    "invalid enabled intervals are not restored",
  );
  assert.equal(
    scheduler.parsePersistedGoogleChromeDmSchedule("{invalid"),
    null,
    "corrupt persisted JSON is rejected",
  );

  const firstAudit = { at: 1, event: "schedule-cancelled", source: "stop-button", reason: "user-stop" };
  let audit = scheduler.appendGoogleChromeDmScheduleAudit([], firstAudit);
  assert.deepEqual(scheduler.parseGoogleChromeDmScheduleAudit(JSON.stringify(audit)), [firstAudit]);
  for (let i = 0; i < scheduler.GOOGLE_CHROME_DM_SCHEDULE_AUDIT_LIMIT + 5; i++) {
    audit = scheduler.appendGoogleChromeDmScheduleAudit(audit, {
      at: i + 2,
      event: "schedule-transition",
      source: "settings-sync",
    });
  }
  assert.equal(audit.length, scheduler.GOOGLE_CHROME_DM_SCHEDULE_AUDIT_LIMIT);
  assert.equal(audit[0].at, 7, "the durable audit keeps the newest bounded history");
  console.log("Google Chrome schedule persistence fixtures passed.");
} finally {
  await fs.rm(tempDir, { recursive: true, force: true });
}
