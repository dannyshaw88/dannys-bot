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
  assert.doesNotMatch(
    systemPrompt,
    /every distinct unanswered|chronological order|do not ignore earlier|Cc|Wyll|do not repeat|never invent|AGE_RESTRICTION|under 18|do not skip ordinary greetings|Boundlus URL was already sent/i,
  );
  assert.equal(requestBody.messages.filter(message => message.role === "system").length, 1);
  const payload = JSON.parse(requestBody.messages.find(message => message.role === "user").content);
  assert.deepEqual(payload.pendingIncomingMessages, [
    "Second question?",
    "One more thing.",
    "Final question?",
  ]);
  assert.equal(payload.latestIncomingMessage, "Final question?");

  modelResponse = "SKIP: AGE_RESTRICTION — model returned this reason";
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
    reason: "model requested skip; reason=AGE_RESTRICTION — model returned this reason",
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
    reason: "model requested skip; reason=OTHER — the contact's latest message has no reply due",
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
    "model requested skip; reason=UNKNOWN — no explanation",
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
  const repeatedDraftBodies = [];
  globalThis.fetch = async (_url, options) => {
    repeatedDraftBodies.push(JSON.parse(options.body));
    return {
      ok: true, json: async () => ({ choices: [{ message: { content: repeatedDraft } }] }),
    };
  };
  const repeatedReply = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "PERSONA: Kylie Bosnan, 21, from Birmingham, UK.",
    "eric.username",
    repeatExampleContext.transcript,
    priorKylieHistory,
    repeatExampleContext.unansweredIncomingMessages,
  );
  assert.deepEqual(repeatedReply, { kind: "reply", text: repeatedDraft });
  assert.equal(repeatedDraftBodies.length, 1);
  const repeatedDraftContext = JSON.parse(repeatedDraftBodies[0].messages.find(message => message.role === "user").content);
  assert.deepEqual(repeatedDraftContext.transcript, repeatExampleContext.transcript);
  assert.deepEqual(repeatedDraftContext.sentReplies[0].conversation, priorConversation);

  const overLimitHistory = {
    previousReplyCount: 8,
    sentReplies: Array.from({ length: 8 }, (_, index) => ({
      replyNumber: index + 1,
      capturedMessages: [],
      sentText: index === 0 ? "Here is https://boundlus.com again." : `Previous reply ${index + 1}.`,
    })),
  };
  let overLimitRequest;
  globalThis.fetch = async (_url, options) => {
    overLimitRequest = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: "Here is https://boundlus.com again." } }] }),
    };
  };
  const overLimitReply = await generateSnapchatLunaReplyDetailed(
    "test-key",
    "Send https://boundlus.com again when asked.",
    "eric.username",
    ["Contact: Please send the link again."],
    overLimitHistory,
    ["Please send the link again."],
  );
  assert.deepEqual(overLimitReply, { kind: "reply", text: "Here is https://boundlus.com again." });
  assert.equal(overLimitRequest.messages.filter(message => message.role === "system").length, 1);
  assert.doesNotMatch(
    overLimitRequest.messages[0].content,
    /five-reply|post-link|Boundlus URL was already sent|Do not repeat the URL/i,
  );

  console.log("PASS: Luna still receives transcript and reply history without mandatory batch-reply or anti-repeat rules.");
  console.log("PASS: older answered messages are excluded using the last reply boundary and saved conversation snapshot.");
  console.log("PASS: the full previous transcript and sent replies are included in the model request.");
  console.log("PASS: repeated wording and replies beyond the former caps are accepted without extra model attempts.");
  console.log("PASS: skip responses remain available without the previous fixed reason categories.");
} finally {
  globalThis.fetch = originalFetch;
  await fs.rm(directory, { recursive: true, force: true });
}
