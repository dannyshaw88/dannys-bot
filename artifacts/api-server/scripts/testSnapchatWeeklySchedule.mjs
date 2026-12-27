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
  assert.deepEqual(legacySettings.addFriends.daysOfWeek, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(legacySettings.massSnap.daysOfWeek, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(legacySettings.addFriends.randomizeDays, false);
  assert.equal(legacySettings.massSnap.randomizeDays, false);

  const monday = new Date(2026, 10, 16, 12);
  const sundayInSameWeek = new Date(2026, 10, 22, 23);
  const nextMonday = new Date(2026, 10, 23, 0);
  assert.equal(localWeekStartKey(monday), "2026-11-16");
  assert.equal(localWeekStartKey(sundayInSameWeek), "2026-11-16");
  assert.equal(localWeekStartKey(nextMonday), "2026-11-23");

  const fixedDays = { daysOfWeek: [1, 3, 5], randomizeDays: false };
  assert.deepEqual(getWeeklyScheduledDays(fixedDays, "addFriends", "slot-a", monday), [1, 3, 5]);
  assert.equal(isSnapchatToolScheduledToday(fixedDays, "addFriends", "slot-a", monday), true);
  assert.equal(isSnapchatToolScheduledToday(fixedDays, "addFriends", "slot-a", new Date(2026, 10, 18, 12)), true);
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
  console.log("PASS: fixed weekday gates, PC-local weekly boundaries, stable per-week randomization, and checked-day counts.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
