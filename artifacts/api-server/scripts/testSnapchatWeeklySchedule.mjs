import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-weekly-schedule-"));
try {
  const outfile = path.join(directory, "weekly-schedule.mjs");
  await build({
    entryPoints: [path.join(workspaceRoot, "artifacts/api-server/src/mobile/hst/snapchat/weeklySchedule.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const {
    getSnapchatCopySchedule,
    getWeeklyScheduledDays,
    isSnapchatToolScheduledToday,
    SNAPCHAT_WEEKLY_TOOL_KEYS,
  } = await import(pathToFileURL(outfile).href);
  const settingsOutfile = path.join(directory, "snapchat-settings.mjs");
  await build({
    entryPoints: [path.join(workspaceRoot, "artifacts/api-server/src/mobile/hst/settings/snapchat/index.ts")],
    outfile: settingsOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { snapchatToolsSettingsSchema } = await import(pathToFileURL(settingsOutfile).href);
  const legacySettings = snapchatToolsSettingsSchema.parse({});
  const runnerSource = await fs.readFile(
    path.join(workspaceRoot, "artifacts/api-server/src/mobile/hst/snapchat/runner.ts"),
    "utf8",
  );
  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    assert(
      runnerSource.includes(`key: "${toolKey}"`),
      `${toolKey} remains an active Snapchat runner tool`,
    );
    assert.deepEqual(
      legacySettings[toolKey].daysOfWeek,
      [0, 1, 2, 3, 4, 5, 6],
      `${toolKey} keeps the all-days default for existing slots`,
    );
    assert.equal(legacySettings[toolKey].randomizeDays, false);
  }

  const monday = new Date(2026, 10, 16, 12);
  const wednesday = new Date(2026, 10, 18, 12);
  const sunday = new Date(2026, 10, 22, 23);

  const fixedDays = { daysOfWeek: [1, 3, 5], randomizeDays: false };
  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    assert.deepEqual(getWeeklyScheduledDays(fixedDays, toolKey, "slot-a", monday), [1, 3, 5]);
    assert.equal(isSnapchatToolScheduledToday(fixedDays, toolKey, "slot-a", monday), true);
    assert.equal(
      isSnapchatToolScheduledToday(fixedDays, toolKey, "slot-a", wednesday),
      true,
    );
  }
  assert.equal(isSnapchatToolScheduledToday(fixedDays, "addFriends", "slot-a", sunday), false);

  const randomized = { daysOfWeek: [1, 3, 5], randomizeDays: true };
  assert.deepEqual(
    getWeeklyScheduledDays(randomized, "massSnap", "slot-a", monday),
    [1, 3, 5],
    "legacy Randomiser settings do not replace checked weekdays",
  );
  const copiedSlotSettings = {
    daysOfWeek: [...randomized.daysOfWeek],
    randomizeDays: randomized.randomizeDays,
  };
  const copiedSlotA = getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-a", monday);
  const copiedSlotB = getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-b", monday);
  assert.deepEqual(copiedSlotA.daysOfWeek, [1, 3, 5], "copying preserves the exact checked weekdays");
  assert.deepEqual(copiedSlotB.daysOfWeek, [1, 3, 5], "every destination slot receives the same checked weekdays");
  assert.equal(copiedSlotA.randomizeDays, false, "copying clears the legacy randomizer flag");
  assert.equal(copiedSlotB.randomizeDays, false, "copying clears the legacy randomizer flag");
  assert.deepEqual(copiedSlotSettings.daysOfWeek, randomized.daysOfWeek,
    "copying a schedule does not change the source slot's checked weekdays");

  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    const slotDays = getWeeklyScheduledDays(randomized, toolKey, "slot-a", monday);
    assert.deepEqual(slotDays, randomized.daysOfWeek, `${toolKey} executes on the exact checked weekdays`);
    assert.deepEqual(
      getWeeklyScheduledDays(randomized, toolKey, "slot-a", sunday),
      randomized.daysOfWeek,
      `${toolKey} keeps the same checked weekdays every week`,
    );
    const copied = getSnapchatCopySchedule(randomized, toolKey, `copied-${toolKey}`, monday);
    assert.deepEqual(copied.daysOfWeek, randomized.daysOfWeek, `${toolKey} copies the exact checked weekdays`);
    assert.equal(copied.randomizeDays, false, `${toolKey} copy clears the legacy randomizer`);
  }

  assert.deepEqual(
    getWeeklyScheduledDays({ daysOfWeek: [], randomizeDays: true }, "addFriends", "slot-a", monday),
    [],
    "zero checked days schedules no runs, even with Randomiser on",
  );
  assert.deepEqual(
    getWeeklyScheduledDays({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], randomizeDays: true }, "addFriends", "slot-a", monday),
    [0, 1, 2, 3, 4, 5, 6],
    "all seven checked days schedules every weekday",
  );
  console.log("PASS: all active Snapchat tools use exact checked weekdays, ignore legacy randomizer flags, and copy schedules without rotating days.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
