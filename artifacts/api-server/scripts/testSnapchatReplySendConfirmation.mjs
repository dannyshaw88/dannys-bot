import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const output = path.join(os.tmpdir(), `snapchat-send-confirmation-${process.pid}.mjs`);
try {
  await build({
    entryPoints: ["src/mobile/hst/snapchat/tools/replySendConfirmation.ts"],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { confirmSnapchatReplySend } = await import(pathToFileURL(output).href);

  assert.equal(confirmSnapchatReplySend({
    enteredReply: "Same reply text",
    beforeConversation: "Luna: Same reply text",
    afterConversation: "Luna: Same reply text",
    composerText: "Send a chat",
  }), "composer-cleared");

  assert.equal(confirmSnapchatReplySend({
    enteredReply: "A new reply",
    beforeConversation: "Contact: Hello",
    afterConversation: "Contact: Hello Luna: A new reply",
    composerText: "A new reply",
  }), "new-message-visible");

  assert.equal(confirmSnapchatReplySend({
    enteredReply: "A new reply",
    beforeConversation: "Contact: Hello",
    afterConversation: "Contact: Hello",
    composerText: "A new reply",
  }), "unconfirmed");

  assert.equal(confirmSnapchatReplySend({
    enteredReply: "A new reply",
    beforeConversation: "Contact: Hello",
    afterConversation: "Contact: Hello",
    composerText: null,
  }), "unconfirmed");

  console.log("PASS: an already-seen duplicate reply is confirmed when the composer clears.");
  console.log("PASS: a newly visible reply confirms even if the composer readback is stale.");
  console.log("PASS: unchanged draft text or a missing composer does not count as sent.");
} finally {
  const { rm } = await import("node:fs/promises");
  await rm(output, { force: true });
}
