import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-weekly-schedule-"));
try {
  const outfile = path.join(directory, "weekly-schedule.mjs");
  await build({
    entryPoints: ["artifacts/api-server/src/mobile/hst/snapchat/weeklySchedule.ts"],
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
    localWeekStartKey,
    SNAPCHAT_WEEKLY_TOOL_KEYS,
  } = await import(pathToFileURL(outfile).href);
  const settingsOutfile = path.join(directory, "snapchat-settings.mjs");
  await build({
    entryPoints: ["artifacts/api-server/src/mobile/hst/settings/snapchat/index.ts"],
    outfile: settingsOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { snapchatToolsSettingsSchema } = await import(pathToFileURL(settingsOutfile).href);
  const legacySettings = snapchatToolsSettingsSchema.parse({});
  const runnerSource = await fs.readFile(
    "artifacts/api-server/src/mobile/hst/snapchat/runner.ts",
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
  const sundayInSameWeek = new Date(2026, 10, 22, 23);
  const nextMonday = new Date(2026, 10, 23, 0);
  assert.equal(localWeekStartKey(monday), "2026-11-16");
  assert.equal(localWeekStartKey(sundayInSameWeek), "2026-11-16");
  assert.equal(localWeekStartKey(nextMonday), "2026-11-23");

  const fixedDays = { daysOfWeek: [1, 3, 5], randomizeDays: false };
  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    assert.deepEqual(getWeeklyScheduledDays(fixedDays, toolKey, "slot-a", monday), [1, 3, 5]);
    assert.equal(isSnapchatToolScheduledToday(fixedDays, toolKey, "slot-a", monday), true);
    assert.equal(
      isSnapchatToolScheduledToday(fixedDays, toolKey, "slot-a", new Date(2026, 10, 18, 12)),
      true,
    );
  }
  assert.equal(isSnapchatToolScheduledToday(fixedDays, "addFriends", "slot-a", sundayInSameWeek), false);

  const randomized = { daysOfWeek: [1, 3, 5], randomizeDays: true };
  const firstWeek = getWeeklyScheduledDays(randomized, "massSnap", "slot-a", monday);
  assert.equal(firstWeek.length, 3, "the ticked-day count sets the weekly randomized day count");
  assert(firstWeek.every(day => day >= 0 && day <= 6));
  assert.deepEqual(
    getWeeklyScheduledDays(randomized, "massSnap", "slot-a", sundayInSameWeek),
    firstWeek,
    "the randomized set remains fixed across cycles in the same PC-local week",
  );
  const copiedSlotSettings = {
    daysOfWeek: [...randomized.daysOfWeek],
    randomizeDays: randomized.randomizeDays,
  };
  const copiedSlotA = getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-a", monday);
  const copiedSlotB = getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-b", monday);
  assert.equal(copiedSlotA.daysOfWeek?.length, randomized.daysOfWeek.length);
  assert.equal(copiedSlotB.daysOfWeek?.length, randomized.daysOfWeek.length);
  assert.deepEqual(
    copiedSlotA.daysOfWeek,
    getWeeklyScheduledDays(copiedSlotSettings, "massSnap", "copied-slot-a", monday),
    "copy-time randomization matches the schedule that slot runs this week",
  );
  assert.deepEqual(
    getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-a", monday),
    copiedSlotA,
    "re-copying to the same slot within the week keeps its weekly schedule",
  );
  assert.notDeepEqual(copiedSlotA.daysOfWeek, copiedSlotB.daysOfWeek,
    "copied account slots use their own slot identity to randomize independently");
  assert.deepEqual(copiedSlotSettings.daysOfWeek, randomized.daysOfWeek,
    "randomizing copied slots does not change the source slot's checked-day count");
  assert.equal(
    getWeeklyScheduledDays(randomized, "massSnap", "slot-a", nextMonday).length,
    3,
    "the next week gets a newly generated schedule with the same count",
  );
  const nextWeekSchedule = getWeeklyScheduledDays(randomized, "massSnap", "slot-a", nextMonday);
  let someWeekChanged = !nextWeekSchedule.every((day, index) => day === firstWeek[index]);
  for (let week = 2; week < 20 && !someWeekChanged; week++) {
    const date = new Date(2026, 10, 16 + week * 7, 12);
    const schedule = getWeeklyScheduledDays(randomized, "massSnap", "slot-a", date);
    someWeekChanged = !schedule.every((day, index) => day === firstWeek[index]);
  }
  assert(someWeekChanged, "weekly randomization changes the selected days over time");

  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    const slotDays = getWeeklyScheduledDays(randomized, toolKey, "slot-a", monday);
    assert.equal(slotDays.length, randomized.daysOfWeek.length, `${toolKey} keeps the selected day count`);
    assert.deepEqual(
      getWeeklyScheduledDays(randomized, toolKey, "slot-a", sundayInSameWeek),
      slotDays,
      `${toolKey} stays stable during the same PC-local week`,
    );
    const copied = getSnapchatCopySchedule(randomized, toolKey, `copied-${toolKey}`, monday);
    assert.equal(copied.daysOfWeek?.length, randomized.daysOfWeek.length);
    assert.deepEqual(
      copied.daysOfWeek,
      getWeeklyScheduledDays(randomized, toolKey, `copied-${toolKey}`, monday),
      `${toolKey} copy-time randomization matches the runner`,
    );
  }

  assert.deepEqual(
    getWeeklyScheduledDays({ daysOfWeek: [], randomizeDays: true }, "addFriends", "slot-a", monday),
    [],
    "zero checked days schedules no runs, even with Randomiser on",
  );
  assert.deepEqual(
    getWeeklyScheduledDays({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], randomizeDays: true }, "addFriends", "slot-a", monday),
    [0, 1, 2, 3, 4, 5, 6],
    "seven checked days schedules all weekdays",
  );
  console.log("PASS: all active Snapchat tools get defaults, fixed weekday gates, PC-local weekly boundaries, stable randomization, copy-time slot schedules, and checked-day counts.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
