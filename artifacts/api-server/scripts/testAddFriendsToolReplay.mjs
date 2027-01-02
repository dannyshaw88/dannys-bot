import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "test-real-add-friends-"));
try {
  const modelPath = path.join(directory, "model.mjs");
  await build({
    entryPoints: [path.resolve(apiRoot, "../dannys-bot/src/components/tools/addFriendsReplayScene.ts")],
    outfile: modelPath, bundle: true, platform: "node", format: "esm", logLevel: "silent",
  });
  const model = await import(pathToFileURL(modelPath).href);
  const withVerifiedSwipeLane = scene => ({
    ...scene,
    nodes: scene.nodes.map(node =>
      /^(?:snapchatter_avatar_thumbnail|avatar)$/.test(node.resourceId.split("/").at(-1) ?? "")
        ? { ...node, bounds: [80, node.bounds[1], 130, node.bounds[3]] }
        : node,
    ),
  });
  const contacts = withVerifiedSwipeLane(model.prepareScene(await fs.readFile(path.resolve(apiRoot,
    "../../attached_assets/equinox-inspect-dump-1795563594602_1795563612145.txt"), "utf8")));
  const findHeadingIndex = contacts.nodes.findIndex(node =>
    model.shortId(node) === "section-title" &&
    [node.text, node.desc].some(value => /^find friends$/i.test(value.trim())),
  );
  assert(findHeadingIndex >= 0);
  const shiftNode = (node, amount) => ({
    ...node,
    bounds: [node.bounds[0], node.bounds[1] + amount, node.bounds[2], node.bounds[3] + amount],
  });
  const testNode = (id, text, bounds, className) => ({
    text, desc: text, resourceId: `com.snapchat.android:id/${id}`, className,
    packageName: "com.snapchat.android", clickable: false, focusable: false,
    focused: false, selected: false, bounds,
  });
  const addedMeWithSuggestions = {
    ...contacts,
    nodes: [
      ...contacts.nodes.slice(0, findHeadingIndex),
      testNode("section-title", "Added Me", [32, 300, 215, 340], "android.widget.TextView"),
      testNode("scu_search_friend_cell", "", [0, 340, 720, 440], "android.view.View"),
      testNode("result-title", "Incoming Request", [152, 350, 443, 390], "android.widget.TextView"),
      testNode("scu_search_action_button", "Accept", [455, 356, 632, 416], "android.widget.Button"),
      ...contacts.nodes.slice(findHeadingIndex).map(node => shiftNode(node, 324)),
    ],
  };
  const mixed = withVerifiedSwipeLane(model.prepareScene(await fs.readFile(path.resolve(apiRoot,
    "../../attached_assets/equinox-inspect-dump-1795563512708_1795563527991.txt"), "utf8")));
  let run = 0;
  async function execute(scene, friendName, action, extra = {}) {
    const input = path.join(directory, `input-${run++}.json`);
    await fs.writeFile(input, JSON.stringify({
      uiXml: model.serializeNodes(scene.nodes), screenWidth: scene.width,
      screenHeight: scene.height, friendName, action, ...extra,
    }));
    const startedAt = Date.now();
    const { stdout } = await promisify(execFile)(process.execPath, [
      path.join(apiRoot, "scripts/runAddFriendsToolReplay.mjs"), input,
    ], { cwd: apiRoot, maxBuffer: 8 * 1024 * 1024, timeout: 30_000 });
    const events = stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(events.some(event => event.type === "error"), false);
    const start = events.find(event => event.type === "start");
    const done = events.find(event => event.type === "done");
    assert(start.sourceFiles.includes("src/mobile/hst/snapchat/tools/addFriends.ts"));
    assert(start.sourceFiles.includes("src/mobile/hst/snapchat/runtime.ts"));
    assert(start.sourceFiles.includes("src/mobile/hst/snapchat/navigation/scrollAddFriendsListOneSlot.ts"));
    const hash = createHash("sha256");
    for (const filename of [...start.sourceFiles].sort()) hash.update(await fs.readFile(path.resolve(apiRoot, filename)));
    assert.equal(start.sourceHash, hash.digest("hex").slice(0, 12), "The runner must compile/hash today's source, not a cached tool copy.");
    assert(done);
    if (done.completedStep?.action === "dismiss") {
      assert(Date.now() - startedAt >= 5000, "The visible replay must preserve the five-second post-Dismiss dwell.");
    } else if (done.completedStep) {
      assert(Date.now() - startedAt >= 3000, "The visible replay must preserve the three-second post-action settle.");
    }
    return { events, done };
  }
  const friendsOnSnapchatScene = {
    width: 720,
    height: 1600,
    nodes: [
      testNode("section-title", "Friends On Snapchat", [20, 360, 410, 400], "android.widget.TextView"),
      testNode("action-button", "All contacts", [500, 360, 700, 400], "android.widget.Button"),
      testNode("scu-friend-cell", "", [20, 420, 700, 540], "android.view.View"),
      testNode("result-title", "5am Call", [150, 440, 430, 475], "android.widget.TextView"),
      testNode("result-reason", "IN MY CONTACTS", [150, 478, 410, 505], "android.widget.TextView"),
      testNode("scu_search_action_button", "Add", [530, 445, 680, 505], "android.widget.Button"),
      testNode("scu-friend-cell", "", [20, 550, 700, 670], "android.view.View"),
      testNode("result-title", "Abbie", [150, 570, 430, 605], "android.widget.TextView"),
      testNode("result-reason", "IN MY CONTACTS", [150, 608, 410, 635], "android.widget.TextView"),
      testNode("scu_search_action_button", "Add", [530, 575, 680, 635], "android.widget.Button"),
    ],
  };
  const friendsOnSnapchatRun = await execute(friendsOnSnapchatScene, "5am Call", "add", {
    requestedCount: 1,
    stopAfterSteps: 1,
  });
  assert.deepEqual(
    friendsOnSnapchatRun.done.actions.map(action => action.name),
    ["5am Call"],
    `The real Add Friends tool must act on an scu-friend-cell row under Friends On Snapchat.\n${friendsOnSnapchatRun.done.logs.join("\n")}`,
  );
  assert.deepEqual(friendsOnSnapchatRun.done.completedStep, { action: "add", friendName: "5am Call" });
  console.log("PASS: actual runAddFriends Add path recognizes and taps a Friends On Snapchat scu-friend-cell row.");

  for (const action of ["add", "dismiss", "skip"]) {
    const { events, done } = await execute(contacts, "Entourage Mike Hunt", action, {
      requestedCount: 2, delaySeconds: 25,
    });
    assert.deepEqual(
      done.completedStep,
      { action, friendName: "Entourage Mike Hunt" },
      done.logs.join("\n"),
    );
    assert.equal(done.nextVisibleContact, "Yes 119", `${action}: ${done.logs.join("\n")}`);
    assert.equal(done.actions.length, action === "skip" ? 0 : 1);
    assert(done.swipes.length >= 1);
    const frames = events.filter(event => event.type === "frame");
    if (action === "dismiss") {
      assert(done.logs.some(line => line.includes("saved Dismiss calibration is not used")));
      assert(!done.logs.some(line => line.includes("[cal-navigation]")));
      const feedback = model.contactsFrom(frames[0].nodes)[0];
      assert(feedback.dismissed);
      assert.equal(feedback.height, 151);
      assert.equal(done.swipes[0].contentMovement, -151);
    }
    assert.equal(model.contactsFrom(done.nodes).find(card => card.name === "Yes 119").top, 506);
    assert(done.logs.some(line => line.includes(action === "skip" ? "Skip because" : `is ${action === "add" ? "Add" : "Dismiss"}`)));
    if (action === "dismiss") {
      assert(done.sleepRequests.includes(5000),
        "A successful Dismiss must wait at least five seconds before checking the changed list.");
      const waitLog = done.logs.findIndex(line => line.includes("waiting at least 5 seconds after Dismiss"));
      const inspectLog = done.logs.findIndex(line => line.includes("dismissed Entourage Mike Hunt"));
      assert(waitLog >= 0 && inspectLog > waitLog,
        "The five-second wait must happen before the post-Dismiss list inspection and scroll decision.");
    }
    const waits = done.logs.filter(line => line.includes("waiting 25s between actions"));
    assert.equal(waits.length, action === "add" ? 1 : 0,
      "Only a completed Add may consume the configured delay, before the next contact is considered.");
    console.log(`PASS: actual runAddFriends ${action} path, streamed inputs and final device position.`);
  }
  const listHeaderScrollScene = {
    ...contacts,
    nodes: [
      ...contacts.nodes,
      { ...testNode("add_friends_by_username", "", [0, 264, 720, 1640], "android.view.View"), scrollable: true },
    ],
  };
  const dismissedWithHeaderSwipe = await execute(
    listHeaderScrollScene,
    "Entourage Mike Hunt",
    "dismiss",
    { requestedCount: 2 },
  );
  assert(dismissedWithHeaderSwipe.done.logs.some(line =>
    line.includes("live list's measured clear header lane"),
  ), `After Dismiss, use the measured header lane before trying a card-side swipe.\n${dismissedWithHeaderSwipe.done.logs.join("\n")}`);
  assert(dismissedWithHeaderSwipe.done.swipes.length >= 1,
    "The measured header lane must advance the next contact instead of aborting.");
  assert(dismissedWithHeaderSwipe.done.swipes.every(swipe => swipe.y1 < 657 && swipe.y2 < 657),
    "The header swipe must begin and end above the next contact row.");
  console.log("PASS: Dismiss advances the next contact through the measured live list header lane.");
  const consecutiveDismissals = await execute(contacts, "No matching identity", "add", {
    requestedCount: 1,
    stopAfterSteps: 2,
    onlyUsersContainingEnabled: true,
    onlyUsersContainingWords: "not-present-in-the-list",
  });
  assert.deepEqual(
    consecutiveDismissals.done.actions.map(action => action.action),
    ["dismiss", "dismiss"],
    `Both mismatched rows should follow the normal Dismiss flow.\n${consecutiveDismissals.done.logs.join("\n")}`,
  );
  assert.equal(
    consecutiveDismissals.done.sleepRequests.filter(ms => ms === 5000).length,
    2,
    "Every successful Dismiss must receive its own five-second dwell before the next decision.",
  );
  console.log("PASS: every consecutive Dismiss receives a five-second dwell.");
  const noSafePostDismissLane = {
    ...contacts,
    nodes: contacts.nodes
      .filter(node => model.shortId(node) !== "add_friends_by_username")
      .map(node =>
        model.shortId(node) === "scu_search_friend_cell"
          ? { ...node, clickable: true }
          : node,
      ),
  };
  const dismissedWithoutLane = await execute(
    noSafePostDismissLane,
    "Entourage Mike Hunt",
    "dismiss",
    { requestedCount: 2 },
  );
  assert.deepEqual(dismissedWithoutLane.done.completedStep, {
    action: "dismiss",
    friendName: "Entourage Mike Hunt",
  });
  assert.equal(dismissedWithoutLane.done.swipes.length, 0,
    "When no safe post-Dismiss corridor exists, do not send a fallback swipe.");
  assert(dismissedWithoutLane.done.logs.some(line =>
    line.includes("fresh Find Friends list confirms Yes 119 and its live Add control") &&
    line.includes("normal per-row position check"),
  ), `A blocked post-Dismiss alignment must continue only after confirming the exact next live row.\n${dismissedWithoutLane.done.logs.join("\n")}`);
  console.log("PASS: Dismiss continues to the exact verified next row without an unsafe fallback swipe.");
  const visibleActionAfterBlockedDismiss = await execute(
    noSafePostDismissLane,
    "Entourage Mike Hunt",
    "dismiss",
    {
      requestedCount: 2,
      stopAfterSteps: 2,
      cycleState: { totalTarget: 2, addedCount: 0, processedFriendKeys: [] },
    },
  );
  assert.deepEqual(
    visibleActionAfterBlockedDismiss.done.actions.map(action => action.action),
    ["dismiss", "add"],
    "A failed list-positioning swipe must not block the exact next row's live Add control.",
  );
  assert.deepEqual(
    visibleActionAfterBlockedDismiss.done.actions.map(action => action.name),
    ["Entourage Mike Hunt", "Yes 119"],
  );
  assert.equal(visibleActionAfterBlockedDismiss.done.swipes.length, 0,
    "When the exact next contact and Add control are visible, no positioning swipe is needed.");
  assert.equal(visibleActionAfterBlockedDismiss.done.cycleState.addedCount, 1);
  assert(visibleActionAfterBlockedDismiss.done.logs.some(line =>
    line.includes("confirmed Yes 119's live row and Add control") &&
    line.includes("acting in place without repositioning the list"),
  ), "Use the confirmed live action node instead of aborting on an unavailable swipe lane.");
  console.log("PASS: a blocked post-Dismiss swipe no longer prevents Add on the exact visible next row.");
  const retainedDismissal = await execute(contacts, "Entourage Mike Hunt", "dismiss", {
    requestedCount: 2, retainDismissedTitle: true,
  });
  assert.deepEqual(retainedDismissal.done.completedStep, { action: "dismiss", friendName: "Entourage Mike Hunt" });
  assert.equal(model.contactsFrom(retainedDismissal.done.nodes).find(card => card.name === "Yes 119").top, 506);
  assert(retainedDismissal.done.swipes.length > 0,
    "A retained dismissed title must not suppress positioning of the exact next contact.");
  assert(retainedDismissal.done.logs.some(line => /moving Yes 119/.test(line)));
  console.log("PASS: Dismiss ignores a retained old title and positions the exact next contact.");

  const retainedDismissedAddRow = await execute(contacts, "Entourage Mike Hunt", "dismiss", {
    requestedCount: 2, retainDismissedAddRow: true,
  });
  assert.deepEqual(retainedDismissedAddRow.done.completedStep, {
    action: "dismiss", friendName: "Entourage Mike Hunt",
  });
  assert.deepEqual(retainedDismissedAddRow.done.actions.map(action => action.action), ["dismiss"],
    "A retained stale Add row must not trigger a second action on the dismissed contact.");
  assert.equal(model.contactsFrom(retainedDismissedAddRow.done.nodes).find(card => card.name === "Yes 119").top, 506,
    "The exact next contact must be aligned before the tool continues.");
  assert(retainedDismissedAddRow.done.logs.some(line =>
    line.includes("still exposes Entourage Mike Hunt's Add row") &&
    line.includes("exact next contact Yes 119 was verified") &&
    line.includes("continuing without another Add tap"),
  ), "A stale dismissed Add row must be logged but must not abort a verified next-contact transition.");
  console.log("PASS: a stale Add row after Hide is marked attempted and does not stop the exact next contact.");

  const singleRequestedAdd = await execute(contacts, "Entourage Mike Hunt", "add", {
    requestedCount: 1, stopAfterSteps: 1,
  });
  assert.deepEqual(singleRequestedAdd.done.actions.map(action => action.name), ["Entourage Mike Hunt"]);
  assert.equal(singleRequestedAdd.done.swipes.length, 0,
    "Once the requested Add total is reached, do not scroll or position another contact.");
  assert(singleRequestedAdd.done.logs.some(line => /reached the requested Add total \(1\/1\)/.test(line)));
  assert(!singleRequestedAdd.done.logs.some(line => line.includes("after adding Entourage Mike Hunt")),
    "The final Add must not begin post-action next-contact positioning.");
  console.log("PASS: a one-Add run stops after its requested contact without scrolling to another.");

  const consecutiveAdds = await execute(contacts, "Entourage Mike Hunt", "add", {
    requestedCount: 2, stopAfterSteps: 2,
  });
  assert.deepEqual(consecutiveAdds.done.completedSteps, [
    { action: "add", friendName: "Entourage Mike Hunt" },
    { action: "add", friendName: "Yes 119" },
  ], "After the first Add, the next live contact must receive the next action.");
  assert.deepEqual(consecutiveAdds.done.actions.map(action => action.name), [
    "Entourage Mike Hunt",
    "Yes 119",
  ]);
  console.log("PASS: consecutive Add actions advance to the measured next contact.");
  const resumedSplitSession = await execute(contacts, "Yes 119", "add", {
    requestedCount: 1,
    stopAfterSteps: 1,
    cycleState: {
      totalTarget: 2,
      addedCount: 1,
      processedFriendKeys: ["entourage mike hunt"],
      nextFriendName: "Yes 119",
    },
  });
  assert.deepEqual(
    resumedSplitSession.done.actions.map(action => action.name),
    ["Yes 119"],
    `A later Split Adds session must resume at the saved next contact, not revisit a processed row.\n${resumedSplitSession.done.logs.join("\n")}`,
  );
  assert.equal(resumedSplitSession.done.cycleState.addedCount, 2);
  assert(resumedSplitSession.done.cycleState.processedFriendKeys.includes("entourage mike hunt"));
  assert(resumedSplitSession.done.cycleState.processedFriendKeys.includes("yes 119"));
  console.log("PASS: a split Add Friends session resumes at the exact saved next contact.");
  const changedHeadingResource = await execute(contacts, "Entourage Mike Hunt", "add", {
    requestedCount: 2,
    stopAfterSteps: 2,
    changeFindFriendsHeadingIdAfterAdd: true,
  });
  assert.deepEqual(
    changedHeadingResource.done.actions.map(action => action.name),
    ["Entourage Mike Hunt", "Yes 119"],
    `A live Find Friends heading whose resource ID changes after Add must not stop the next verified contact.\n${changedHeadingResource.done.logs.join("\n")}`,
  );
  console.log("PASS: normal Add flow continues when the live Find Friends heading resource ID changes.");

  const incomingSectionAdds = await execute(addedMeWithSuggestions, "Entourage Mike Hunt", "add", {
    requestedCount: 2, stopAfterSteps: 2, moveSectionHeadings: true,
  });
  assert.deepEqual(incomingSectionAdds.done.actions.map(action => action.name), [
    "Entourage Mike Hunt",
    "Yes 119",
  ], `A persistent Added Me section must not cause the completed first row to be re-anchored.\n${incomingSectionAdds.done.logs.join("\n")}`);
  const firstTapIndex = incomingSectionAdds.events.findIndex(event =>
    event.type === "frame" && event.kind === "tap",
  );
  assert(firstTapIndex >= 0);
  assert(
    incomingSectionAdds.events.slice(0, firstTapIndex).filter(event =>
      event.type === "frame" && event.kind === "swipe",
    ).length > 0,
    "When Added Me is above Find friends, the first suggestion must be aligned before the first Add.",
  );
  assert(
    incomingSectionAdds.events.slice(0, firstTapIndex).some(event =>
      event.type === "log" &&
      event.message.includes("positioning first Find friends contact"),
    ),
    "The log must identify the first-contact section reveal before the Add tap.",
  );
  assert.equal(
    incomingSectionAdds.events.slice(firstTapIndex + 1).filter(event =>
      event.type === "log" && event.message.includes("positioning first Find friends contact"),
    ).length,
    0,
    "The section reveal must not be repeated between contacts after the first Add.",
  );
  console.log("PASS: the first Find friends contact is aligned before Add.");

  const slow = await execute(mixed, "azou", "add", { movementScale: 0.55, requestedCount: 2 });
  assert.equal(slow.done.completedStep.friendName, "azou");
  assert(slow.done.swipes.length > 1, "Under-travel must invoke real correction gestures.");
  assert(slow.done.logs.some(line => /correction/.test(line)));
  assert(
    slow.done.swipes.every(swipe => swipe.y2 < swipe.y1),
    "Add Friends under-travel corrections must keep moving forward, never swipe backward.",
  );
  assert(slow.events.filter(event => event.type === "frame" && event.kind === "swipe").length === slow.done.swipes.length);
  console.log("PASS: reduced content travel triggers forward-only corrections, not reverse swipes.");
  const unavailable = { ...contacts, nodes: contacts.nodes.map(node =>
    node.resourceId === "scu_search_action_button" ? { ...node, text: "Requested", desc: "Requested" } : node) };
  const empty = await execute(unavailable, "Entourage Mike Hunt", "add");
  assert.equal(empty.done.completedStep, null);
  assert.equal(empty.done.actions.length, 0);
  assert.equal(empty.done.swipes.length, 0);
  console.log("PASS: no eligible Add rows produced the real no-action result, not a fabricated pass.");
  const capped = await execute(contacts, "Entourage Mike Hunt", "add", {
    maxFollowsEnabled: true, maxFollowsMin: 0, maxFollowsMax: 0,
  });
  assert.equal(capped.done.completedStep, null);
  assert.equal(capped.done.actions.length, 0);
  assert.equal(capped.done.swipes.length, 0);
  assert(capped.done.logs.some(line => line.includes("daily Max Follows reached")));
  console.log("PASS: daily cap skips the actual tool before any device input.");

  const onlyMatchingWord = await execute(contacts, "unused", "add", {
    requestedCount: 1,
    stopAfterSteps: 2,
    onlyUsersContainingEnabled: true,
    onlyUsersContainingWords: "ES 11",
  });
  assert.deepEqual(
    onlyMatchingWord.done.actions.map(action => [action.action, action.name]),
    [["dismiss", "Entourage Mike Hunt"], ["add", "Yes 119"]],
  );
  assert(onlyMatchingWord.done.logs.some(line =>
    line.includes("Users Containing is active with 1 word(s)."),
  ));
  assert(onlyMatchingWord.done.logs.some(line =>
    line.includes('Users Containing matched “es 11” in “Yes 119” for Yes 119.'),
  ), "An accepted contact must log the exact configured substring and the identity text it matched.");
  console.log("PASS: Users Containing uses case-insensitive substring matching.");

  const unrelatedUsername = {
    text: "Andrew",
    desc: "Andrew",
    resourceId: "com.snapchat.android:id/username",
    className: "android.widget.TextView",
    packageName: "com.snapchat.android",
    clickable: false,
    focusable: false,
    focused: false,
    selected: false,
    bounds: [4, 4, 120, 28],
  };
  const noCrossRowIdentity = await execute({
    ...contacts,
    nodes: [...contacts.nodes, unrelatedUsername],
  }, "unused", "add", {
    requestedCount: 1,
    stopAfterSteps: 1,
    onlyUsersContainingEnabled: true,
    onlyUsersContainingWords: "andrew",
  });
  assert.deepEqual(
    noCrossRowIdentity.done.actions.map(action => [action.action, action.name]),
    [["dismiss", "Entourage Mike Hunt"]],
    "An unrelated username node outside a contact row must not qualify that contact.",
  );
  console.log("PASS: the inclusion filter ignores username nodes outside the candidate row.");

  const onlyMatchingAfterDismiss = await execute(contacts, "unused", "add", {
    requestedCount: 1,
    stopAfterSteps: 2,
    onlyUsersContainingEnabled: true,
    onlyUsersContainingWords: "yes",
  });
  assert.deepEqual(onlyMatchingAfterDismiss.done.completedSteps, [
    { action: "dismiss", friendName: "Entourage Mike Hunt" },
    { action: "add", friendName: "Yes 119" },
  ]);
  assert(onlyMatchingAfterDismiss.done.logs.some(line =>
    line.includes("does not contain any configured Users Containing word"),
  ));
  console.log("PASS: nonmatching suggestions are dismissed; only a matching name is added.");

  const onlyWithoutWords = await execute(contacts, "unused", "add", {
    onlyUsersContainingEnabled: true,
    onlyUsersContainingWords: " ,  , ",
  });
  assert.equal(onlyWithoutWords.done.actions.length, 0);
  assert.equal(onlyWithoutWords.done.swipes.length, 0);
  assert(onlyWithoutWords.done.logs.some(line =>
    line.includes("no comma-separated words are loaded; no friend requests will be sent"),
  ));
  console.log("PASS: an enabled inclusion filter with no words fails closed before device input.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
