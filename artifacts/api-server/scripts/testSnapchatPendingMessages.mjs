import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-pending-test-"));
const originalFetch = globalThis.fetch;
try {
  const pendingBundle = path.join(directory, "pending.mjs");
  const lunaBundle = path.join(directory, "luna.mjs");
  await Promise.all([
    build({
      entryPoints: ["src/mobile/hst/snapchat/tools/snapchatPendingMessages.ts"],
      outfile: pendingBundle, bundle: true, platform: "node", format: "esm",
    }),
    build({
      entryPoints: ["src/mobile/snapchatLuna.ts"],
      outfile: lunaBundle, bundle: true, platform: "node", format: "esm",
    }),
  ]);
  const { labelConversationForLuna } = await import(pathToFileURL(pendingBundle).href);
  const { generateSnapchatLunaReply, generateSnapchatLunaReplyDetailed } =
    await import(pathToFileURL(lunaBundle).href);

  const batch = [
    "Contact: First question?",
    "Contact: Here is another detail.",
    "Luna: Previous reply.",
    "Contact: Second question?",
    "Contact: One more thing.",
    "Contact: Final question?",
  ];
  const history = [{
    sentText: "Previous reply.",
    capturedMessages: ["First question?", "Here is another detail."],
  }];
  const context = labelConversationForLuna(batch, history);
  assert.deepEqual(context.unansweredIncomingMessages, [
    "Second question?",
    "One more thing.",
    "Final question?",
  ]);
  assert.equal(context.latestIncomingMessage, "Final question?");

  const fallbackContext = labelConversationForLuna([
    "Contact: Known question?",
    "Contact: New question one?",
    "Contact: New question two?",
  ], [{
    sentText: "Previous reply is no longer visible.",
    capturedMessages: ["Known question?"],
  }]);
  assert.deepEqual(fallbackContext.unansweredIncomingMessages, [
    "New question one?",
    "New question two?",
  ]);

  const firstReply = labelConversationForLuna([
    "Contact: First message.",
    "Contact: Second message.",
  ], []);
  assert.deepEqual(firstReply.unansweredIncomingMessages, [
    "First message.",
    "Second message.",
  ]);

  let requestBody;
  let modelResponse = "Combined response.";
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: modelResponse } }] }),
    };
  };
  const reply = await generateSnapchatLunaReply(
    "test-key",
    "Use the supplied persona.",
    "contact.username",
    context.transcript,
    { previousReplyCount: 1, sentReplies: [{ replyNumber: 1, capturedMessages: history[0].capturedMessages, sentText: history[0].sentText }] },
    context.unansweredIncomingMessages,
  );
  assert.equal(reply, "Combined response.");
  const systemPrompt = requestBody.messages
    .filter(message => message.role === "system")
    .map(message => message.content)
    .join(" ");
  assert.match(systemPrompt, /every distinct unanswered incoming message/);
  assert.match(systemPrompt, /do not ignore earlier messages/i);
  assert.match(systemPrompt, /one-line skip.+brief reason/is);
  const payload = JSON.parse(requestBody.messages.find(message => message.role === "user").content);
  assert.deepEqual(payload.pendingIncomingMessages, [
    "Second question?",
    "One more thing.",
    "Final question?",
  ]);
  assert.equal(payload.latestIncomingMessage, "Final question?");

  modelResponse = "SKIP: AGE_RESTRICTION — the conversation explicitly identifies the contact as under 18";
  const skip = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "Do not message anyone under 18.",
    "contact.username",
    ["I am 16"],
    { previousReplyCount: 0, sentReplies: [] },
    ["I am 16"],
  );
  assert.deepEqual(skip, {
    kind: "skip",
    reason: "model category=AGE_RESTRICTION; reason=the conversation explicitly identifies the contact as under 18",
  });

  modelResponse = "SKIP: OTHER — the contact's latest message has no reply due";
  const otherSkip = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "Use the supplied persona.",
    "contact.username",
    ["Hello"],
    { previousReplyCount: 0, sentReplies: [] },
    ["Hello"],
  );
  assert.deepEqual(otherSkip, {
    kind: "skip",
    reason: "model category=OTHER; reason=the contact's latest message has no reply due",
  });

  modelResponse = "SKIP: UNKNOWN — no explanation";
  const unclassifiedSkip = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "Use the supplied persona.",
    "contact.username",
    ["Hello"],
    { previousReplyCount: 0, sentReplies: [] },
    ["Hello"],
  );
  assert.equal(unclassifiedSkip.kind, "skip");
  assert.equal(
    unclassifiedSkip.reason,
    "model category=UNCLASSIFIED; reason=SKIP: UNKNOWN — no explanation",
  );

  const priorKylieReply = "hi there nice to meet you too Kylie from Birmingham";
  const priorConversation = [
    "Contact: Bonsoir",
    "Contact: Moi c'est Eric et très enchanté de faire ta connaissance",
    "Contact: Hey",
    `Luna: ${priorKylieReply}`,
  ];
  const priorKylieHistory = {
    previousReplyCount: 1,
    sentReplies: [{
      replyNumber: 1,
      capturedMessages: priorConversation.slice(0, 3).map(line => line.replace(/^Contact: /, "")),
      conversation: priorConversation,
      sentText: priorKylieReply,
    }],
  };
  const repeatExampleContext = labelConversationForLuna([
    ...priorConversation,
    "Contact: I'm from Paris; it's a pleasure to meet you.",
  ], priorKylieHistory.sentReplies);
  assert.deepEqual(repeatExampleContext.unansweredIncomingMessages, [
    "I'm from Paris; it's a pleasure to meet you.",
  ]);

  const repeatedDraft = "hi eric nice to meet you too Kylie from Birmingham";
  const retryResponses = [repeatedDraft, "paris sounds lovely eric"];
  const retryBodies = [];
  let retryIndex = 0;
  globalThis.fetch = async (_url, options) => {
    retryBodies.push(JSON.parse(options.body));
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: retryResponses[retryIndex++] } }] }),
    };
  };
  const correctedReply = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "PERSONA: Kylie Bosnan, 21, from Birmingham, UK.",
    "eric.username",
    repeatExampleContext.transcript,
    priorKylieHistory,
    repeatExampleContext.unansweredIncomingMessages,
  );
  assert.deepEqual(correctedReply, { kind: "reply", text: "paris sounds lovely eric" });
  assert.equal(retryBodies.length, 2);
  const repeatedDraftContext = JSON.parse(retryBodies[0].messages.find(message => message.role === "user").content);
  assert.deepEqual(repeatedDraftContext.transcript, repeatExampleContext.transcript);
  assert.deepEqual(repeatedDraftContext.sentReplies[0].conversation, priorConversation);
  assert.match(
    retryBodies[1].messages.find(message => message.role === "system" && /reused wording/.test(message.content)).content,
    /Kylie from Birmingham/i,
  );

  retryResponses[1] = repeatedDraft;
  retryIndex = 0;
  const repeatedAgain = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "PERSONA: Kylie Bosnan, 21, from Birmingham, UK.",
    "eric.username",
    repeatExampleContext.transcript,
    priorKylieHistory,
    repeatExampleContext.unansweredIncomingMessages,
  );
  assert.deepEqual(repeatedAgain, {
    kind: "skip",
    reason: "the draft repeated previous Luna wording after one correction",
  });

  console.log("PASS: Luna receives every incoming message after the last confirmed reply, not only the newest one.");
  console.log("PASS: older answered messages are excluded using the last reply boundary and saved conversation snapshot.");
  console.log("PASS: the Luna request explicitly asks for one combined reply covering the full unanswered batch.");
  console.log("PASS: the full previous transcript and sent replies are included in the model request.");
  console.log("PASS: a reply reusing a prior multiword phrase is regenerated, and repeated drafts are not sent.");
  console.log("PASS: model skips preserve a structured category and concise explanation in the result.");
  console.log("PASS: the previously opaque OTHER category retains its reason.");
  console.log("PASS: unexpected skip tags remain visible as unclassified log reasons.");
} finally {
  globalThis.fetch = originalFetch;
  await fs.rm(directory, { recursive: true, force: true });
}
