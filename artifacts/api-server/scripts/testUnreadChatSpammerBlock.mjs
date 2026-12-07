import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "unread-spammer-test-"));
try {
  await build({
    entryPoints: [
      "src/mobile/hst/snapchat/tools/replyUnreadChatSpamRules.ts",
      "src/mobile/hst/snapchat/tools/replyUnreadChatBlockSpammer.ts",
      "src/mobile/hst/snapchat/tools/replyUnreadChatText.ts",
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    outdir: directory,
    outExtension: { ".js": ".mjs" },
    plugins: [{
      name: "isolated-phone",
      setup(builder) {
        builder.onResolve({ filter: /androidManager$|\/runtime$/ }, args => ({
          path: /androidManager$/.test(args.path) ? "android" : "runtime",
          namespace: "phone-test",
        }));
        builder.onLoad({ filter: /.*/, namespace: "phone-test" }, args => ({
          contents: args.path === "android" ? `
            export const withInputTransaction = async (_serial, fn) => {
              globalThis.phoneTest.transactions++;
              return fn();
            };
            export const tap = async () => {};
            export const keyevent = async () => {};
          ` : `
            export const center = node => ({
              x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
              y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
            });
            export const dump = async () => {
              const test = globalThis.phoneTest;
              return test.states[Math.min(test.stateIndex, test.states.length - 1)];
            };
            export const exactClickable = (nodes, labels) => {
              const wanted = new Set(labels.map(value => value.toLowerCase()));
              return nodes.find(node => node.clickable &&
                [node.text, node.desc].some(value => wanted.has(value.trim().toLowerCase())));
            };
            export const nodeLabel = node => (node.text + " " + node.desc).trim();
            export const shortResourceId = node => node.resourceId.split("/").pop() || "";
            export const treeLacksSnapchat = () => false;
            export async function tapNode(context, node, reason, settleMs = 0, exact = false) {
              const test = globalThis.phoneTest;
              test.taps.push({ text: node.text, desc: node.desc, resourceId: node.resourceId, reason, exact });
              test.stateIndex++;
              if (settleMs > 0) await context.sleep(settleMs, "exact");
              return !context.isAborted();
            }
          `,
        }));
      },
    }],
  });

  const rules = await import(pathToFileURL(path.join(directory, "replyUnreadChatSpamRules.mjs")).href);
  const blocker = await import(pathToFileURL(path.join(directory, "replyUnreadChatBlockSpammer.mjs")).href);
  const replyText = await import(pathToFileURL(path.join(directory, "replyUnreadChatText.mjs")).href);
  const node = (
    text,
    resourceId,
    bounds,
    clickable = false,
    className = "android.widget.TextView",
    desc = "",
  ) => ({
    text,
    desc,
    resourceId,
    className,
    packageName: "com.snapchat.android",
    clickable,
    focusable: clickable,
    focused: false,
    selected: false,
    bounds,
  });
  const state = nodes => ({ nodes, xml: "<hierarchy/>" });

  assert.equal(rules.isSixPlusNewSnapsLabel("6 new Snaps"), true);
  assert.equal(rules.isSixPlusNewSnapsLabel("  6+   NEW SNAPS "), true);
  assert.equal(rules.isSixPlusNewSnapsLabel("7 new Snaps"), true);
  assert.equal(rules.isSixPlusNewSnapsLabel("9+ new Snaps"), true);
  assert.equal(rules.isSixPlusNewSnapsLabel("10+ new Snaps"), true);
  assert.equal(rules.isSixPlusNewSnapsLabel("5+ new Snaps"), false);
  assert.equal(rules.isSixPlusNewSnapsLabel("5 new Snaps"), false);
  assert.equal(rules.isSixPlusNewSnapsLabel("6+ new Snaps and Chats"), false);
  assert.equal(rules.isSixPlusNewSnapsLabel("6 new Chats"), false);
  assert.equal(rules.isNewFriendChatStatus("Double tap to Snap"), true);
  assert.equal(rules.isNewFriendChatStatus("You are now friends 🎉"), true);
  assert.equal(rules.isNewFriendChatStatus("Received · 1d"), false);
  assert.equal(rules.isNewFriendChatStatus("9+ new Snaps"), false);
  assert.equal(replyText.resolveReplySpinSyntax("Hi {there|you}!", () => 0), "Hi there!");
  assert.equal(replyText.resolveReplySpinSyntax("Hi [there|you]!", () => 0.99), "Hi you!");
  assert.equal(replyText.resolveReplySpinSyntax("{outer|{inner|nested}}", () => 0), "{outer|inner}");
  assert.equal(
    replyText.resolveReplySpinSyntax("{hello|hi} {there|friend}", () => 0.75),
    "hi friend",
  );
  assert.equal(rules.shouldIncludeUnreadStatus("media", "6 new Snaps", false, true), true);
  assert.equal(rules.shouldIncludeUnreadStatus("media", "10+ new Snaps", false, true), true);
  assert.equal(rules.shouldIncludeUnreadStatus("media", "6 new Snaps", false, false), false);
  assert.equal(rules.shouldIncludeUnreadStatus("media", "6 new Snaps", true, false), true);
  const normalRow = { key: "normal", isSpammer: false };
  const spamRow = { key: "spam", isSpammer: true };
  assert.equal(rules.nextUnreadChatRow([normalRow, spamRow], new Set(), true), spamRow);
  assert.equal(rules.nextUnreadChatRow([normalRow, spamRow], new Set(), false), normalRow);
  assert.equal(rules.nextUnreadChatRowForRun([normalRow, spamRow], new Set(), true, 5), spamRow);
  assert.equal(rules.nextUnreadChatRowForRun([normalRow, spamRow], new Set([spamRow.key]), true, 5), normalRow);
  assert.equal(rules.nextUnreadChatRowForRun([normalRow, spamRow], new Set(), true, 0), spamRow);
  assert.equal(rules.nextUnreadChatRowForRun([normalRow, spamRow], new Set([spamRow.key]), true, 0), undefined);
  assert.equal(rules.nextUnreadChatRowForRun([normalRow, spamRow], new Set(), false, 0), undefined);
  const fiveReplyRows = [
    ...Array.from({ length: 5 }, (_, index) => ({ key: `reply-${index}`, isSpammer: false })),
    ...Array.from({ length: 5 }, (_, index) => ({ key: `spam-${index}`, isSpammer: true })),
  ];
  const processedRows = new Set();
  for (let index = 0; index < 5; index++) {
    const selected = rules.nextUnreadChatRowForRun(fiveReplyRows, processedRows, true, 5);
    assert(selected?.isSpammer, "all qualifying spam blocks happen before normal replies");
    processedRows.add(selected.key);
  }
  for (let index = 0; index < 5; index++) {
    const selected = rules.nextUnreadChatRowForRun(fiveReplyRows, processedRows, true, 5 - index);
    assert(selected && !selected.isSpammer, "five blocks must not consume the five-reply target");
    processedRows.add(selected.key);
  }

  const rowMarker = node("", "ff_item", [10, 100, 620, 240]);
  const chatIcon = node("", "feed_chat_button", [560, 150, 610, 200], false, "android.widget.ImageView");
  const otherIcon = node("", "feed_cross_button", [500, 150, 550, 200], true, "android.widget.ImageView");
  assert.equal(rules.findUnreadChatActionIcon([rowMarker, otherIcon, chatIcon], rowMarker), chatIcon);
  assert.equal(
    rules.findUnreadChatActionIcon([rowMarker, chatIcon, node("", "feed_chat_button", [450, 150, 490, 200])], rowMarker),
    undefined,
    "ambiguous chat icons must not be tapped",
  );
  assert.equal(
    rules.findUnreadChatActionIcon([rowMarker, node("", "feed_chat_button", [700, 150, 730, 200])], rowMarker),
    undefined,
    "an icon outside the live row must not be selected",
  );

  const chat = state([
    node("Mezza 12", "com.snapchat.android:id/0_resource_name_obfuscated", [100, 40, 260, 90]),
    node("", "chat_header_container", [20, 20, 340, 120], true, "android.view.ViewGroup"),
    node("Send a Chat", "chat_input_text_field", [40, 1400, 600, 1480], false, "android.widget.EditText"),
  ]);
  const profile = state([
    node("Mezza 12", "profile_display_name", [80, 120, 300, 170]),
    node("Snap Score", "profile_snap_score", [80, 190, 260, 230]),
    node("", "com.snapchat.android:id/unified_profile_icon_button_action_menu", [950, 119, 1055, 224], false, "android.widget.ImageView"),
    node("More options", "profile_unrelated_more_options", [500, 100, 550, 150], true, "android.widget.ImageButton"),
    node("Send a Chat", "chat_input_text_field", [40, 1400, 600, 1480], false, "android.widget.EditText"),
  ]);
  const profileMenu = state([
    node("Manage Friendship", "manage_friendship", [100, 500, 600, 580], true, "android.widget.TextView"),
  ]);
  const reportOrManageMenu = state([
    node("Report or manage friendship", "report_or_manage_friendship", [100, 500, 600, 580], true, "android.widget.TextView"),
  ]);
  const manageMenu = state([
    node("Block", "manage_friendship_block", [100, 600, 600, 680], true, "android.widget.TextView"),
  ]);
  const confirmation = state([
    node("Block Mezza 12 - mezza@example?", "block_dialog_title", [180, 450, 650, 540]),
    node("Block", "block_dialog_confirm", [250, 700, 550, 760], true, "android.widget.Button"),
    node("Learn more", "block_dialog_learn_more", [250, 780, 550, 830], true, "android.widget.Button"),
    node("Cancel", "block_dialog_cancel", [250, 850, 550, 900], true, "android.widget.Button"),
    node("Block", "background_manage_friendship_block", [100, 940, 600, 1000], true, "android.widget.TextView"),
  ]);
  const unreadList = state([
    node("Chat", "tab_chat", [0, 1500, 160, 1580], true),
    node("", "list-picker-pill-Unread", [50, 150, 200, 210]),
    node("Unread", "", [70, 160, 180, 200]),
  ]);

  globalThis.phoneTest = {
    states: [chat, profile, profileMenu, manageMenu, confirmation, unreadList],
    stateIndex: 0,
    taps: [],
    transactions: 0,
  };
  const logs = [];
  const blockWaits = [];
  const context = {
    serial: "test-device",
    isAborted: () => false,
    sleep: async ms => { blockWaits.push(ms); },
    onLog: message => logs.push(message),
  };
  const successfulBlock = await blocker.blockUnreadSpammerFromOpenChat(
    context,
    "Mezza 1...",
    1600,
  );
  assert.equal(successfulBlock.ok, true, JSON.stringify(successfulBlock));
  assert.equal(globalThis.phoneTest.transactions, 1, "the full action sequence stays in one input transaction");
  assert.deepEqual(
    globalThis.phoneTest.taps.map(tap => tap.resourceId),
    [
      "chat_header_container",
      "com.snapchat.android:id/unified_profile_icon_button_action_menu",
      "manage_friendship",
      "manage_friendship_block",
      "block_dialog_confirm",
    ],
  );
  assert.equal(
    globalThis.phoneTest.taps.at(-1).resourceId,
    "block_dialog_confirm",
    "the dialog's black Block button must win over the background friendship action",
  );
  assert.equal(blockWaits.at(-1), 5_000, "wait five seconds after confirming a block before reading the Unread list");
  assert(globalThis.phoneTest.taps.every(tap => tap.exact), "every interaction uses one exact live-node tap");
  assert.equal(globalThis.phoneTest.taps.some(tap => /back/i.test(tap.reason)), false);
  assert(logs.some(message => message.includes("returned to Unread after blocking")));
  assert(logs.some(message => message.includes("differs from the live chat header")));
  assert(
    !globalThis.phoneTest.taps.some(tap => tap.resourceId === "profile_unrelated_more_options"),
    "the exact Snapchat profile menu resource must win over unrelated generic More options controls",
  );

  globalThis.phoneTest = {
    states: [chat, profile, reportOrManageMenu, manageMenu, confirmation, unreadList],
    stateIndex: 0,
    taps: [],
    transactions: 0,
  };
  const alternateFriendshipLabelBlock = await blocker.blockUnreadSpammerFromOpenChat(
    context,
    "Mezza 1...",
    1600,
  );
  assert.equal(alternateFriendshipLabelBlock.ok, true, JSON.stringify(alternateFriendshipLabelBlock));
  assert.deepEqual(
    globalThis.phoneTest.taps.map(tap => tap.resourceId),
    [
      "chat_header_container",
      "com.snapchat.android:id/unified_profile_icon_button_action_menu",
      "report_or_manage_friendship",
      "manage_friendship_block",
      "block_dialog_confirm",
    ],
    "Snapchat's combined Report or manage friendship label must open the same verified block flow",
  );
  assert(logs.some(message => message.includes('via "Report or manage friendship"')));

  const emojiChat = state([
    node("😎", "com.snapchat.android:id/0_resource_name_obfuscated", [100, 40, 260, 90]),
    node("", "chat_header_container", [20, 20, 340, 120], true, "android.view.ViewGroup"),
    node("Send a Chat", "chat_input_text_field", [40, 1400, 600, 1480], false, "android.widget.EditText"),
  ]);
  const emojiProfile = state([
    node("😎", "profile_display_name", [80, 120, 300, 170]),
    node("Snap Score", "profile_snap_score", [80, 190, 260, 230]),
    node("More options", "profile_more_options", [800, 100, 850, 150], true, "android.widget.ImageButton"),
  ]);
  globalThis.phoneTest = {
    states: [emojiChat, emojiProfile, profileMenu, manageMenu, state([
      node("Block 😎 - user123?", "block_dialog_title", [180, 450, 650, 540]),
      node("Block", "block_dialog_confirm", [250, 700, 550, 760], true, "android.widget.Button"),
      node("Learn more", "block_dialog_learn_more", [250, 780, 550, 830], true, "android.widget.Button"),
      node("Cancel", "block_dialog_cancel", [250, 850, 550, 900], true, "android.widget.Button"),
    ]), unreadList],
    stateIndex: 0,
    taps: [],
    transactions: 0,
  };
  const emojiBlock = await blocker.blockUnreadSpammerFromOpenChat(context, "😎", 1600);
  assert.equal(emojiBlock.ok, true, "emoji-only contact names must still match the named confirmation");

  globalThis.phoneTest = {
    states: [
      chat,
      state([
        node("Mezza 12", "profile_display_name", [80, 120, 300, 170]),
        node("Snap Score", "profile_snap_score", [80, 190, 260, 230]),
        node("More options", "profile_more_one", [800, 100, 850, 150], true),
        node("More options", "profile_more_two", [700, 100, 750, 150], true),
      ]),
    ],
    stateIndex: 0,
    taps: [],
    transactions: 0,
  };
  const ambiguousProfile = await blocker.blockUnreadSpammerFromOpenChat(context, "Mezza 1...", 1600);
  assert.equal(ambiguousProfile.ok, false);
  assert.equal(globalThis.phoneTest.taps.length, 1, "ambiguous options controls stop after the header opens the profile");
  assert(ambiguousProfile.reason.includes("three-dot control"));

  globalThis.phoneTest = {
    states: [chat, profile, profileMenu, manageMenu, state([
      node("Block Chris Robertson?", "block_dialog_title", [180, 450, 650, 540]),
      node("Block", "block_dialog_confirm", [250, 700, 550, 760], true, "android.widget.Button"),
      node("Learn more", "block_dialog_learn_more", [250, 780, 550, 830], true, "android.widget.Button"),
      node("Cancel", "block_dialog_cancel", [250, 850, 550, 900], true, "android.widget.Button"),
    ])],
    stateIndex: 0,
    taps: [],
    transactions: 0,
  };
  const wrongContactConfirmation = await blocker.blockUnreadSpammerFromOpenChat(context, "Mezza 1...", 1600);
  assert.equal(wrongContactConfirmation.ok, false);
  assert.equal(globalThis.phoneTest.taps.length, 4, "a confirmation for another contact is never tapped");
  assert.equal(
    globalThis.phoneTest.taps.some(tap => tap.resourceId === "block_dialog_confirm"),
    false,
  );

  const replySource = await fs.readFile("src/mobile/hst/snapchat/tools/replyUnreadChats.ts", "utf8");
  assert(replySource.includes("liveRow.isSpammer"));
  assert(replySource.includes("refusing to tap the row centre"));
  assert(replySource.includes("row.isSpammer,"));
  console.log("PASS: 6+ new Snaps eligibility and unique row-contained chat icon detection.");
  console.log("PASS: header → options → either friendship label → Block → named confirmation → Unread list.");
  console.log("PASS: ambiguous menu controls and mismatched confirmation stop before an unsafe tap.");
} finally {
  delete globalThis.phoneTest;
  await fs.rm(directory, { recursive: true, force: true });
}
