import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-owner-test-"));
try {
  const outfile = path.join(directory, "store.mjs");
  await build({
    entryPoints: ["src/mobile/snapchatConversationStore.ts"],
    outfile, bundle: true, platform: "node", format: "esm",
    plugins: [{ name: "isolated-db", setup(builder) {
      builder.onResolve({ filter: /^@workspace\/db$/ }, () => ({ path: "db", namespace: "test" }));
      builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
        contents: `export const sqlite = { name: ${JSON.stringify(path.join(directory, "isolated.db"))} };`,
      }));
    } }],
  });
  const store = await import(pathToFileURL(outfile).href);
  const append = (accountUsername, slotId = "slot-one", serial = "device-one", username = "contact.one", sentText = "hello") =>
    store.appendSnapchatReplyHistory({
      accountUsername, slotId, serial, username, displayName: "Shared Name",
      capturedMessages: ["Contact: hi"], sentText, sentAt: new Date().toISOString(),
    });
  append("original.account", undefined, undefined, undefined, "https://boundlus.com/example");
  assert.equal(store.getSnapchatReplyHistory("replacement.account", "contact.one").previousReplyCount, 0);
  append("replacement.account");
  assert.equal(store.getSnapchatReplyHistory("replacement.account", "contact.one").previousReplyCount, 1);
  assert.equal(store.getSnapchatReplyHistory("original.account", "contact.one").sentReplies[0].sentText, "https://boundlus.com/example");
  append("@ORIGINAL.ACCOUNT", "other-slot", "other-device");
  assert.equal(store.getSnapchatReplyHistory("original.account", "contact.one").previousReplyCount, 2);
  assert.equal(store.getSnapchatReplyHistory("@Original.Account", "contact.one").sentReplies.length, 2);
  append("original.account", "other-slot", "other-device", "other.contact");
  assert.equal(store.getSnapchatReplyHistory("original.account", "other.contact").previousReplyCount, 1);

  const capIdentity = {
    accountUsername: "cap.account",
    slotId: "cap-slot",
    serial: "cap-device",
    username: "cap.contact",
    displayName: "Cap Contact",
  };
  assert.equal(store.getOrAssignSnapchatReplyCap(capIdentity, 5, 10, () => 0), 5);
  assert.equal(
    store.getSnapchatReplyHistory("cap.account", "cap.contact").previousReplyCount,
    0,
    "Saved cap metadata must not count as an outgoing reply.",
  );
  assert.equal(
    store.getOrAssignSnapchatReplyCap({ ...capIdentity, slotId: "another-slot", serial: "another-device" }, 5, 10, () => 0.99),
    5,
    "The assigned cap must remain stable across runs and devices for the same account/contact.",
  );
  assert.equal(store.getOrAssignSnapchatReplyCap(capIdentity, 7, 9, () => 0.99), 9);
  store.appendSnapchatReplyHistory({
    ...capIdentity,
    capturedMessages: ["Contact: Incoming only", "Luna: manually sent and observed"],
    sentText: "Confirmed outgoing reply",
    sentAt: new Date().toISOString(),
  });
  assert.equal(
    store.getSnapchatReplyHistory("cap.account", "cap.contact").previousReplyCount,
    1,
    "The automated-reply count still includes only confirmed sends.",
  );
  assert.equal(
    store.getSnapchatReplyHistory("cap.account", "cap.contact").outgoingMessageCount,
    2,
    "The configured cap counts saved outgoing messages, including observed outgoing messages, but excludes incoming messages.",
  );
  assert.equal(
    store.getOrAssignSnapchatReplyCap({
      ...capIdentity,
      accountUsername: "replacement.account",
    }, 7, 9, () => 0.99),
    9,
    "A replacement account must receive an independent cap for the same contact username.",
  );
  store.clearSnapchatReplyHistory("cap-slot");
  assert.equal(store.getSnapchatReplyHistory("cap.account", "cap.contact").outgoingMessageCount, 0);
  assert.equal(
    store.getOrAssignSnapchatReplyCap(capIdentity, 7, 9, () => 0),
    7,
    "Clearing that slot's history must clear its saved reply cap too.",
  );

  store.appendSnapchatReplyHistory({
    accountUsername: "thread.account",
    slotId: "thread-slot",
    serial: "thread-device",
    username: "thread.contact",
    displayName: "Thread Contact",
    capturedMessages: [
      "Contact: Hello",
      "Luna: Hey",
      "Contact: How are you?",
      "Luna: I'm good",
      "Contact: Where are you from?",
    ],
    sentText: "I'm from Manchester",
    sentAt: new Date().toISOString(),
  });
  const threadHistory = store.getSnapchatReplyHistory("thread.account", "thread.contact");
  assert.equal(threadHistory.previousReplyCount, 1, "Observed outgoing chat lines must not count as sent automation replies.");
  assert.deepEqual(threadHistory.sentReplies[0].conversation, [
    "Contact: Hello",
    "Luna: Hey",
    "Contact: How are you?",
    "Luna: I'm good",
    "Contact: Where are you from?",
  ]);
  const threadExport = store.exportSnapchatReplyHistory("thread-slot");
  assert(threadExport.includes("SEEN "));
  assert(threadExport.includes("| Luna: Hey"));
  assert(threadExport.includes("| Luna: I'm good"));
  assert(threadExport.includes("MESSAGE 1 |"));
  append(undefined);
  assert.equal(store.getSnapchatReplyHistory("brand.new.account", "contact.one").previousReplyCount, 0);
  assert.equal(store.getSnapchatReplyHistory("", "contact.one").previousReplyCount, 0);
  const rows = (await fs.readFile(path.join(directory, "snapchat-conversations.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.equal(rows.filter(row => row.accountUsername?.replace(/^@/, "").toLowerCase() === "original.account" && row.username === "contact.one").length, 1);
  console.log("PASS: replacement accounts cannot inherit prior-account history, counts, or links in the same slot/device.");
  console.log("PASS: same account retains history across slots/devices; contact usernames, ownerless records, and case normalization remain isolated.");
  console.log("PASS: per-contact caps persist by account/contact, count saved outgoing messages, and ignore incoming messages.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
