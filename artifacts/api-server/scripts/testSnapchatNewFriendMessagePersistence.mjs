import assert from "node:assert/strict";
import { build } from "esbuild";

const output = await build({
  entryPoints: ["artifacts/api-server/src/mobile/hst/settings/snapchat/index.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const settingsModule = await import(
  `data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString("base64")}`
);

const originalMessage = "Hi {hello|hey} [friend] — nice to meet you.";
const saved = settingsModule.snapchatToolsSettingsSchema.parse({
  replyUnreadChats: {
    enabled: true,
    messageNewFriends: true,
    newFriendMessage: originalMessage,
    replyGoal: "Keep the conversation friendly.",
  },
});

// The blur/unload flush intentionally sends only the changed string. Mirror
// the slot API's nested merge to ensure it preserves the rest of the tool.
const sparsePatch = {
  replyUnreadChats: {
    newFriendMessage: "Updated {hello|hey} message.",
  },
};
const mergedTools = {
  ...saved,
  ...sparsePatch,
  replyUnreadChats: {
    ...saved.replyUnreadChats,
    ...sparsePatch.replyUnreadChats,
  },
};
const reloaded = settingsModule.snapchatToolsSettingsSchema.parse(mergedTools);

assert.equal(reloaded.replyUnreadChats.newFriendMessage, "Updated {hello|hey} message.");
assert.equal(reloaded.replyUnreadChats.messageNewFriends, true);
assert.equal(reloaded.replyUnreadChats.replyGoal, "Keep the conversation friendly.");
assert.equal(
  settingsModule.snapchatToolsSettingsSchema.parse(saved).replyUnreadChats.newFriendMessage,
  originalMessage,
  "the Snapchat settings schema must keep the entered message verbatim on reload",
);

console.log("PASS: new-friend message text survives Snapchat settings parse, sparse save merge, and reload.");
