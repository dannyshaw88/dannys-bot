import assert from "node:assert/strict";
import { build } from "esbuild";

const ageBundle = await build({
  entryPoints: ["src/mobile/hst/snapchat/tools/replyUnreadChatAge.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const age = await import(
  `data:text/javascript;base64,${Buffer.from(ageBundle.outputFiles[0].text).toString("base64")}`
);

assert.equal(age.parseSnapchatDisplayedAgeHours("1H"), 1);
assert.equal(age.parseSnapchatDisplayedAgeHours("2 new Chats     1h"), 1);
assert.equal(age.parseSnapchatDisplayedAgeHours("Delivered     2h"), 2);
assert.equal(age.parseSnapchatDisplayedAgeHours("Opened     23h"), 23);
assert.equal(age.parseSnapchatDisplayedAgeHours("2 hours ago"), 2);
assert.equal(age.parseSnapchatDisplayedAgeHours("30m"), 0.5);
assert.equal(age.parseSnapchatDisplayedAgeHours("1d"), 24);
assert.equal(age.parseSnapchatDisplayedAgeHours("Just now"), 0);
assert.equal(age.parseSnapchatDisplayedAgeHours("Friends"), undefined);
assert.equal(age.meetsSnapchatMinimumChatAge(1, 1), true);
assert.equal(age.meetsSnapchatMinimumChatAge(0.5, 1), false);
assert.equal(age.meetsSnapchatMinimumChatAge(1, 5), false);
assert.equal(age.meetsSnapchatMinimumChatAge(23, 5), true);
assert.equal(age.meetsSnapchatMinimumChatAge(undefined, 0), false);

const settingsBundle = await build({
  entryPoints: ["src/mobile/hst/settings/snapchat/index.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const settings = await import(
  `data:text/javascript;base64,${Buffer.from(settingsBundle.outputFiles[0].text).toString("base64")}`
);
const defaults = settings.snapchatToolsSettingsSchema.parse({});
assert.equal(defaults.replyUnreadChats.respondAfterAgeEnabled, false);
assert.equal(defaults.replyUnreadChats.respondAfterMinHours, 1);
assert.equal(defaults.replyUnreadChats.respondAfterMaxHours, 1);
assert.equal(defaults.replyUnreadChats.maxRepliesEnabled, false);
assert.equal(defaults.replyUnreadChats.maxRepliesMin, 5);
assert.equal(defaults.replyUnreadChats.maxRepliesMax, 10);

const persisted = settings.snapchatToolsSettingsSchema.parse({
  replyUnreadChats: {
    respondAfterAgeEnabled: true,
    respondAfterMinHours: 2,
    respondAfterMaxHours: 5,
    maxRepliesEnabled: true,
    maxRepliesMin: 5,
    maxRepliesMax: 10,
  },
});
assert.equal(persisted.replyUnreadChats.respondAfterAgeEnabled, true);
assert.equal(persisted.replyUnreadChats.respondAfterMinHours, 2);
assert.equal(persisted.replyUnreadChats.respondAfterMaxHours, 5);
assert.equal(persisted.replyUnreadChats.maxRepliesEnabled, true);
assert.equal(persisted.replyUnreadChats.maxRepliesMin, 5);
assert.equal(persisted.replyUnreadChats.maxRepliesMax, 10);

console.log("PASS: Snapchat chat-age and max-reply settings apply defaults and persist with settings.");
