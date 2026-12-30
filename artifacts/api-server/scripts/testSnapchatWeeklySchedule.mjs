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
  const nextMonday = new Date(2026, 10, 23, 12);
  const copiedSlotSettings = {
    daysOfWeek: [...randomized.daysOfWeek],
    randomizeDays: randomized.randomizeDays,
  };
  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    const thisWeek = getWeeklyScheduledDays(randomized, toolKey, "slot-a", monday);
    const sameWeek = getWeeklyScheduledDays(randomized, toolKey, "slot-a", wednesday);
    const followingWeek = getWeeklyScheduledDays(randomized, toolKey, "slot-a", nextMonday);
    assert.equal(thisWeek.length, 3, `${toolKey} selects the configured number of days`);
    assert.deepEqual(sameWeek, thisWeek, `${toolKey} keeps one stable schedule during the week`);
    assert.notDeepEqual(
      followingWeek,
      thisWeek,
      `${toolKey} does not repeat the same days in consecutive weeks`,
    );
    const copied = getSnapchatCopySchedule(randomized, toolKey, `copied-${toolKey}`, monday);
    assert.equal(copied.daysOfWeek.length, 3, `${toolKey} copy preserves the selected day count`);
    assert.equal(copied.randomizeDays, true, `${toolKey} copy preserves the weekly randomizer`);
    assert.deepEqual(
      copied.daysOfWeek,
      getWeeklyScheduledDays(randomized, toolKey, `copied-${toolKey}`, monday),
    );
  }

  const copiedSlotA = getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-a", monday);
  const copiedSlotB = getSnapchatCopySchedule(copiedSlotSettings, "massSnap", "copied-slot-b", monday);
  assert.equal(copiedSlotA.randomizeDays, true);
  assert.equal(copiedSlotB.randomizeDays, true);
  assert.deepEqual(copiedSlotSettings.daysOfWeek, randomized.daysOfWeek,
    "copying a schedule does not change the source slot's checked weekdays");

  for (const toolKey of SNAPCHAT_WEEKLY_TOOL_KEYS) {
    for (let dayCount = 1; dayCount <= 6; dayCount++) {
      const varyingCount = { daysOfWeek: Array.from({ length: dayCount }, (_, index) => index), randomizeDays: true };
      const thisWeek = getWeeklyScheduledDays(varyingCount, toolKey, "slot-a", monday);
      const followingWeek = getWeeklyScheduledDays(varyingCount, toolKey, "slot-a", nextMonday);
      assert.equal(thisWeek.length, dayCount);
      assert.notDeepEqual(followingWeek, thisWeek,
        `${toolKey} count ${dayCount} never repeats adjacent weekly schedules`);
    }
  }

  assert.deepEqual(
    getWeeklyScheduledDays({ daysOfWeek: [], randomizeDays: true }, "addFriends", "slot-a", monday),
    [],
    "zero selected days schedules no runs, even with Randomiser on",
  );
  assert.deepEqual(
    getWeeklyScheduledDays({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], randomizeDays: true }, "addFriends", "slot-a", monday),
    [0, 1, 2, 3, 4, 5, 6],
    "all seven checked days schedules every weekday",
  );
  console.log("PASS: all Snapchat tools keep stable, randomized weekday selections per week and preserve them through Copy Settings.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
