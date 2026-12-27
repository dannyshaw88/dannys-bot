import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = path.resolve(apiRoot, "../..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mass-snap-daily-"));
const previousDataDir = process.env.EQUINOX_DATA_DIR;
const originalRandom = Math.random;
process.env.EQUINOX_DATA_DIR = directory;

async function bundle(entry, outfile, name) {
  await build({
    entryPoints: [path.join(apiRoot, entry)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name,
      setup(builder) {
        builder.onResolve({ filter: /\/storage$/ }, () => ({
          path: "storage",
          namespace: name,
        }));
        builder.onLoad({ filter: /.*/, namespace: name }, ({ path: importPath }) => ({
          contents: `export const sqlite = { name: ${JSON.stringify(path.join(directory, "test.db"))} };`,
          loader: "js",
        }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

try {
  const helperModule = await bundle(
    "src/mobile/hst/snapchat/tools/massSnapDailyLimit.ts",
    path.join(directory, "mass-snap-limit.mjs"),
    "mass-snap-limit-test",
  );
  const schemaModule = await bundle(
    "src/mobile/hst/settings/snapchat/massSnap.ts",
    path.join(directory, "mass-snap-schema.mjs"),
    "mass-snap-schema-test",
  );
  const today = new Date(2026, 9, 21, 12);
  const tomorrow = new Date(2026, 9, 22, 0, 1);
  const context = {
    serial: "phone-a",
    slotId: "stable-slot",
    slotIdx: 0,
    targetUsername: "@Account.One",
    tools: {
      massSnap: {
        maxMassSnapsEnabled: true,
        maxMassSnapsMin: 2,
        maxMassSnapsMax: 4,
      },
    },
  };

  Math.random = () => 0.5;
  const first = helperModule.dailyMassSnapState(context, false, today);
  assert.deepEqual(
    { count: first.count, limit: first.limit, rangeMin: first.rangeMin, rangeMax: first.rangeMax },
    { count: 0, limit: 3, rangeMin: 2, rangeMax: 4 },
  );
  helperModule.dailyMassSnapState(context, true, today);
  const reload = await import(`${pathToFileURL(path.join(directory, "mass-snap-limit.mjs")).href}?reload=1`);
  assert.equal(reload.dailyMassSnapState(context, false, today).count, 1);
  assert.equal(
    helperModule.dailyMassSnapState({ ...context, targetUsername: "other.account" }, false, today).count,
    0,
    "daily counts are isolated by account",
  );
  context.tools.massSnap.maxMassSnapsMin = 4;
  context.tools.massSnap.maxMassSnapsMax = 5;
  assert.deepEqual(
    { count: helperModule.dailyMassSnapState(context, false, today).count, limit: helperModule.dailyMassSnapState(context, false, today).limit },
    { count: 1, limit: 5 },
    "editing the range preserves today's count and updates its cap",
  );
  assert.equal(helperModule.dailyMassSnapState(context, false, tomorrow).count, 0);

  const defaults = schemaModule.massSnapSettingsSchema.parse({});
  assert.equal(defaults.maxMassSnapsEnabled, false);
  assert.equal(defaults.maxMassSnapsMin, 1);
  assert.equal(defaults.maxMassSnapsMax, 2);
  const legacyMediaSettings = schemaModule.massSnapSettingsSchema.parse({
    directoryPath: "C:\\old-snap-folder",
    selectAtRandom: true,
  });
  assert.equal("directoryPath" in legacyMediaSettings, false, "legacy Mass Snap folder paths are no longer part of settings");
  assert.equal("selectAtRandom" in legacyMediaSettings, false, "legacy random-gallery setting is no longer part of settings");

  const toolSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/tools/massSnap.ts"),
    "utf8",
  );
  assert(toolSource.includes("Math.min(planned, day.limit - day.count)"),
    "the planned amount is bounded by the remaining daily allowance");
  assert(toolSource.includes("dailyMassSnapState(context, true)"),
    "every submitted Mass Snap increments its independent daily ledger");
  const componentSource = await fs.readFile(
    path.join(workspaceRoot, "artifacts/dannys-bot/src/components/tools/snapchat/settings/MassSnapSetting.tsx"),
    "utf8",
  );
  assert(componentSource.includes("checkbox-mass-snap-max-per-day"));
  assert(componentSource.includes("input-mass-snap-max-per-day-min"));
  assert(componentSource.includes("input-mass-snap-max-per-day-max"));

  console.log("PASS: Mass Snap daily limits persist by account, update safely, cap this run, and have independent settings controls.");
} finally {
  Math.random = originalRandom;
  if (previousDataDir === undefined) delete process.env.EQUINOX_DATA_DIR;
  else process.env.EQUINOX_DATA_DIR = previousDataDir;
  await fs.rm(directory, { recursive: true, force: true });
}
