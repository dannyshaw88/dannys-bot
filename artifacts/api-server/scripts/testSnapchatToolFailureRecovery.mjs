import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-failure-recovery-"));

async function buildIsolated(entry, outfile, modules) {
  await build({
    entryPoints: [path.join(root, entry)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [{
      name: "snapchat-failure-recovery-mocks",
      setup(builder) {
        builder.onResolve({ filter: /^\.{1,2}\// }, args => ({
          path: args.path,
          namespace: "snapchat-test",
        }));
        builder.onLoad({ filter: /.*/, namespace: "snapchat-test" }, args => {
          const contents = modules[args.path];
          if (!contents) throw new Error(`No test mock for ${args.path}`);
          return { contents, loader: "js" };
        });
      },
    }],
  });
}

try {
  await buildIsolated("src/mobile/hst/snapchat/navigation/returnToCamera.ts", path.join(directory, "return-to-camera.mjs"), {
    "../runtime": `
      export const shortResourceId = node => node.resourceId.split("/").pop();
      export async function dump() {
        const states = globalThis.__snapchatRecoveryStates;
        const next = states.shift();
        return next ?? globalThis.__snapchatRecoveryLastState;
      }
      export async function tapNode(_context, node, reason) {
        globalThis.__snapchatRecoveryTaps.push({ node, reason });
        return true;
      }
    `,
    "./openSnapchatProfile": `
      export function isSnapchatCameraSurface(state) {
        return state.nodes.some(node =>
          ["camera_page", "camera_capture_button"].includes(node.resourceId.split("/").pop())
        );
      }
    `,
  });
  const recoveryModule = await import(pathToFileURL(path.join(directory, "return-to-camera.mjs")).href);
  const backArrow = {
    text: "",
    desc: "Back arrow",
    resourceId: "com.snapchat.android:id/subscreen_top_left",
    clickable: true,
    bounds: [32, 96, 96, 160],
  };
  const cameraSurface = {
    text: "",
    desc: "Camera capture",
    resourceId: "com.snapchat.android:id/camera_capture_button",
    clickable: true,
    bounds: [300, 1100, 420, 1220],
  };
  const context = {
    serial: "TEST_ONLY",
    isAborted: () => false,
    onLog() {},
    sleep: async () => {},
  };

  globalThis.__snapchatRecoveryStates = [
    { xml: "<hierarchy />", nodes: [backArrow] },
    { xml: "<hierarchy />", nodes: [cameraSurface] },
  ];
  globalThis.__snapchatRecoveryLastState = globalThis.__snapchatRecoveryStates.at(-1);
  globalThis.__snapchatRecoveryTaps = [];
  assert.equal(await recoveryModule.returnToCameraBeforeNextTool(context), true);
  assert.equal(globalThis.__snapchatRecoveryTaps.length, 1);
  assert.equal(globalThis.__snapchatRecoveryTaps[0].node, backArrow);
  assert.match(globalThis.__snapchatRecoveryTaps[0].reason, /leave Memories/);

  globalThis.__snapchatRecoveryStates = [
    {
      xml: "<hierarchy />",
      nodes: [{
        ...backArrow,
        desc: "",
        resourceId: "com.snapchat.android:id/ngs_camera_icon_container",
      }],
    },
    { xml: "<hierarchy />", nodes: [cameraSurface] },
  ];
  globalThis.__snapchatRecoveryLastState = globalThis.__snapchatRecoveryStates.at(-1);
  globalThis.__snapchatRecoveryTaps = [];
  assert.equal(await recoveryModule.returnToCameraBeforeNextTool(context), true);
  assert.equal(globalThis.__snapchatRecoveryTaps.length, 1);
  assert.match(globalThis.__snapchatRecoveryTaps[0].reason, /return to Camera/);

  const runnerMocks = {
    "../../../diagnostics/startupTiming": `
      export async function timeStartupPhase(_serial, _name, callback) { return callback(); }
    `,
    "./navigation/closeAddFriendsPanel": `
      export async function closeAddFriendsPanel() { return true; }
    `,
    "./navigation/ensureSnapchatAccount": `
      export async function ensureSnapchatAccount() {
        globalThis.__snapchatRunnerCalls.push("account-check");
        if (globalThis.__snapchatAccountMode === "switch") {
          globalThis.__snapchatRunnerCalls.push("account-switched");
          return true;
        }
        return globalThis.__snapchatAccountMode !== "fail";
      }
    `,
    "./navigation/dismissNotificationPermission": `
      export async function dismissSnapchatStartupPopup() {
        return globalThis.__snapchatPopupResult ?? "not-found";
      }
    `,
    "./navigation/returnToCamera": `
      export async function returnToCameraBeforeNextTool() {
        globalThis.__snapchatRunnerCalls.push("restore-camera");
        return globalThis.__snapchatRestoreOkay !== false;
      }
    `,
    "./tools/acceptFriends": `
      export async function runAcceptFriends() { globalThis.__snapchatRunnerCalls.push("acceptFriends"); }
    `,
    "./tools/addFriends": `
      export async function runAddFriends(_context, requested, cycleState) {
        if (globalThis.__snapchatBlockAddFriends) {
          globalThis.__snapchatRunnerCalls.push("addFriends-blocked");
          return "friend-request-cooldown-blocked";
        }
        if (requested === undefined) {
          globalThis.__snapchatRunnerCalls.push("addFriends");
          return true;
        }
        const before = cycleState.addedCount;
        const actual = Math.min(requested, globalThis.__snapchatAddsPerSession ?? requested);
        cycleState.addedCount += actual;
        globalThis.__snapchatRunnerCalls.push({ type: "addFriends", requested, actual, before });
        return true;
      }
    `,
    "./tools/replyUnreadChats": `
      export async function runReplyUnreadChats() { globalThis.__snapchatRunnerCalls.push("replyUnreadChats"); }
    `,
    "./tools/uploadSnap": `
      export async function runUploadSnap() {
        globalThis.__snapchatRunnerCalls.push("uploadSnap");
        return "failed";
      }
    `,
    "./tools/uploadVideo": `
      export async function runUploadVideo() {
        globalThis.__snapchatRunnerCalls.push("uploadVideo");
        return "failed";
      }
    `,
    "./tools/massSnap": `
      export async function runMassSnap() { globalThis.__snapchatRunnerCalls.push("massSnap"); }
    `,
    "./tools/viewSnaps": `
      export async function runViewSnaps() { globalThis.__snapchatRunnerCalls.push("viewSnaps"); }
    `,
    "./tools/viewSpotlights": `
      export async function runViewSpotlights() { globalThis.__snapchatRunnerCalls.push("viewStories"); }
    `,
    "./tools/viewDiscover": `
      export async function runViewDiscover() { globalThis.__snapchatRunnerCalls.push("viewDiscover"); }
    `,
    "./runtime": `
      export async function withSnapchatContext(_context, operation) { return operation(); }
      export function logAction(context, message) { context.onLog(\`[ACTION] \${message}\`); }
      export function randomCount(min, max) {
        const low = Math.max(0, Math.trunc(Math.min(min, max)));
        const high = Math.max(low, Math.trunc(Math.max(min, max)));
        return low + Math.floor(Math.random() * (high - low + 1));
      }
    `,
    "./tools/addFriendsDailyLimit": `
      export function dailyAddFriendsState() {
        return globalThis.__snapchatDailyAddFriendsState ?? { date: "2027-01-02", count: 0, limit: 14 };
      }
    `,
    "./weeklySchedule": `
      export const SNAPCHAT_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      export function getWeeklyScheduledDays(settings) {
        return Array.isArray(settings.daysOfWeek) ? settings.daysOfWeek : [];
      }
    `,
  };
  await buildIsolated("src/mobile/hst/snapchat/runner.ts", path.join(directory, "runner.mjs"), runnerMocks);
  const runnerModule = await import(pathToFileURL(path.join(directory, "runner.mjs")).href);
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatRestoreOkay = true;
  const runnerLogs = [];
  const activeTool = {
    enabled: true,
    activatePctMin: 100,
    activatePctMax: 100,
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    randomizeDays: false,
  };
  const runnerContext = {
    serial: "TEST_ONLY",
    tools: {
      uploadSnap: { ...activeTool, directoryPath: "/snap-images" },
      uploadVideo: { ...activeTool, directoryPath: "/snap-videos" },
      massSnap: { ...activeTool, enabled: false, directoryPath: "/mass-snap-images" },
      addFriends: activeTool,
      acceptFriends: activeTool,
      replyUnreadChats: activeTool,
      viewStories: activeTool,
      viewDiscover: activeTool,
      viewSnaps: activeTool,
      shuffleToolOrder: false,
    },
    getFriendRequestCooldownUntil: async () => null,
    getToolEnabled: async () => true,
    isAborted: () => false,
    sleep: async (milliseconds, mode) => {
      globalThis.__snapchatRunnerCalls.push({ type: "startup-settle", milliseconds, mode });
    },
    onLog: message => runnerLogs.push(message),
  };
  const expectedToolSequence = [
    "uploadSnap",
    "restore-camera",
    "uploadVideo",
    "restore-camera",
    "addFriends",
    "replyUnreadChats",
    "restore-camera",
    "viewStories",
    "restore-camera",
    "viewDiscover",
    "restore-camera",
    "viewSnaps",
    "account-check",
  ];
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls, expectedToolSequence);

  const initialScheduleTools = runnerContext.tools;
  const today = new Date().getDay();
  runnerContext.tools = {
    ...initialScheduleTools,
    uploadSnap: { ...activeTool, enabled: false, directoryPath: "/snap-images" },
    uploadVideo: { ...activeTool, enabled: false, directoryPath: "/snap-videos" },
    massSnap: { ...activeTool, enabled: false, directoryPath: "/mass-snap-images" },
    addFriends: { ...activeTool, daysOfWeek: [(today + 1) % 7] },
    acceptFriends: { ...activeTool, enabled: false },
    replyUnreadChats: { ...activeTool, enabled: false },
    viewStories: { ...activeTool, enabled: false },
    viewDiscover: { ...activeTool, enabled: false },
    viewSnaps: { ...activeTool, enabled: false },
    shuffleToolOrder: false,
  };
  globalThis.__snapchatRunnerCalls = [];
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls, ["account-check"],
    "Add Friends is skipped on an unselected PC-local weekday while the account check still runs.");
  assert(runnerLogs.some(message => message.includes("Add Friends skipped") && message.includes("is not scheduled")));

  runnerContext.tools.addFriends = { ...activeTool, daysOfWeek: [today] };
  globalThis.__snapchatRunnerCalls = [];
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert(globalThis.__snapchatRunnerCalls.includes("addFriends"),
    "Add Friends runs when the current PC-local weekday is selected.");

  runnerContext.tools = {
    ...runnerContext.tools,
    addFriends: { ...activeTool, enabled: false },
    massSnap: {
      ...activeTool,
      directoryPath: "/mass-snap-images",
      daysOfWeek: [(today + 1) % 7],
    },
  };
  globalThis.__snapchatRunnerCalls = [];
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls, ["account-check"],
    "Mass Snap is also skipped on an unselected PC-local weekday.");
  assert(runnerLogs.some(message => message.includes("Mass Snap skipped") && message.includes("is not scheduled")));

  runnerContext.tools.massSnap = {
    ...activeTool,
    directoryPath: "/mass-snap-images",
    daysOfWeek: [today],
  };
  globalThis.__snapchatRunnerCalls = [];
  await runnerModule.runSnapchatTools(runnerContext);
  assert(globalThis.__snapchatRunnerCalls.includes("massSnap"),
    "Mass Snap runs when the current PC-local weekday is selected.");
  runnerContext.tools = initialScheduleTools;

  runnerContext.tools = {
    ...initialScheduleTools,
    addFriends: { ...activeTool, maxFollowsEnabled: true },
  };
  globalThis.__snapchatDailyAddFriendsState = { date: "2027-01-02", count: 14, limit: 14 };
  globalThis.__snapchatRunnerCalls = [];
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert(!globalThis.__snapchatRunnerCalls.includes("addFriends"),
    "a reached daily Max Follows limit must keep Add Friends out of the dispatched tool list.");
  assert(runnerLogs.some(message =>
    message.includes("[ACTION] Add Friends skipped before launch") && message.includes("(14/14)"),
  ), "a pre-dispatch daily-limit skip must be visible in the account Action Log.");

  globalThis.__snapchatDailyAddFriendsState = { date: "2027-01-02", count: 13, limit: 14 };
  globalThis.__snapchatRunnerCalls = [];
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert(globalThis.__snapchatRunnerCalls.includes("addFriends"),
    "Add Friends must remain dispatchable when the daily limit has not yet been reached.");
  delete globalThis.__snapchatDailyAddFriendsState;
  runnerContext.tools = initialScheduleTools;

  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatPopupResult = "tapped";
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls[0], {
    type: "startup-settle",
    milliseconds: 1_000,
    mode: "exact",
  }, "the tool dispatcher must wait for Snapchat navigation after dismissing the startup permission dialog");
  assert.deepEqual(globalThis.__snapchatRunnerCalls.slice(1), expectedToolSequence);
  delete globalThis.__snapchatPopupResult;

  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatRestoreOkay = false;
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls, expectedToolSequence);
  assert(runnerLogs.some(message => message.includes("continuing with scheduled tools")));

  // With shuffle enabled, put account verification after the first two tools.
  // A successful switch must not discard the remaining shuffled tools.
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatRestoreOkay = true;
  globalThis.__snapchatAccountMode = "switch";
  runnerContext.tools.shuffleToolOrder = true;
  runnerContext.tools.uploadSnap = { ...activeTool, directoryPath: "/snap-images" };
  runnerContext.tools.uploadVideo = { ...activeTool, directoryPath: "/snap-videos" };
  const originalRandom = Math.random;
  let randomDraw = 0;
  Math.random = () => {
    const draw = randomDraw++;
    if (draw < 14) return 0.5; // activation chances for seven enabled tools
    if (draw === 14) return 0.25; // move account verification into position 2
    return 0.999; // preserve the remaining order
  };
  try {
    await runnerModule.runSnapchatTools(runnerContext);
  } finally {
    Math.random = originalRandom;
  }
  const shuffledExecutions = globalThis.__snapchatRunnerCalls.filter(call => call !== "restore-camera");
  assert.deepEqual(shuffledExecutions, [
    "uploadSnap",
    "uploadVideo",
    "account-check",
    "account-switched",
    "replyUnreadChats",
    "viewStories",
    "viewDiscover",
    "viewSnaps",
    "addFriends",
  ]);

  // An unresolved identity check must stop the tools that would otherwise run
  // under an unconfirmed account.
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatAccountMode = "fail";
  await runnerModule.runSnapchatTools(runnerContext);
  assert.equal(globalThis.__snapchatRunnerCalls.filter(call => call === "account-check").length, 1);
  assert.equal(globalThis.__snapchatRunnerCalls.includes("account-switched"), false);
  assert.equal(globalThis.__snapchatRunnerCalls.at(-1), "account-check");

  // A blocked tool suppresses remaining tools, but never skips this cycle's
  // one scheduled account check when the cycle itself was not aborted.
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatAccountMode = "confirm";
  globalThis.__snapchatBlockAddFriends = true;
  const preBlockedTools = runnerContext.tools;
  runnerContext.tools = {
    uploadSnap: { ...activeTool, enabled: false, directoryPath: "/snap-images" },
    uploadVideo: { ...activeTool, enabled: false, directoryPath: "/snap-videos" },
    massSnap: { ...activeTool, enabled: false, directoryPath: "/mass-snap-images" },
    addFriends: { ...activeTool, splitAdds: false },
    replyUnreadChats: { ...activeTool, enabled: false },
    viewStories: { ...activeTool, enabled: false },
    viewDiscover: { ...activeTool, enabled: false },
    viewSnaps: { ...activeTool, enabled: false },
    shuffleToolOrder: true,
  };
  const blockedRandom = Math.random;
  let blockedRandomDraw = 0;
  Math.random = () => blockedRandomDraw++ === 0 ? 0.5 : 0.999;
  try {
    await runnerModule.runSnapchatTools(runnerContext);
  } finally {
    Math.random = blockedRandom;
  }
  assert.deepEqual(globalThis.__snapchatRunnerCalls, ["addFriends-blocked", "account-check"]);
  assert.equal(globalThis.__snapchatRunnerCalls.filter(call => call === "account-check").length, 1);
  delete globalThis.__snapchatBlockAddFriends;
  runnerContext.tools = preBlockedTools;

  // Split Adds keeps one cycle-wide total while placing distinct sessions
  // between the other scheduled tools and before account verification.
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatAccountMode = "confirm";
  runnerContext.tools.shuffleToolOrder = false;
  runnerContext.tools.addFriends = {
    ...activeTool,
    min: 25,
    max: 25,
    splitAdds: true,
  };
  const splitRandom = Math.random;
  Math.random = () => 0.5;
  try {
    await runnerModule.runSnapchatTools(runnerContext);
  } finally {
    Math.random = splitRandom;
  }
  const splitCalls = globalThis.__snapchatRunnerCalls.filter(
    call => call && typeof call === "object" && call.type === "addFriends",
  );
  assert(splitCalls.length > 1);
  assert.equal(splitCalls.reduce((sum, call) => sum + call.requested, 0), 25);
  assert(splitCalls.every(call => call.requested > 0));
  const splitCallIndexes = globalThis.__snapchatRunnerCalls
    .map((call, index) => call && typeof call === "object" && call.type === "addFriends" ? index : -1)
    .filter(index => index >= 0);
  assert(splitCallIndexes.every((index, position) =>
    position === 0 || index - splitCallIndexes[position - 1] > 1,
  ));
  assert.equal(globalThis.__snapchatRunnerCalls.at(-1), "account-check");

  // If a segment underfills, its remainder moves forward without exceeding
  // the cycle target.
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatAddsPerSession = 2;
  const carryRandom = Math.random;
  Math.random = () => 0.5;
  try {
    await runnerModule.runSnapchatTools(runnerContext);
  } finally {
    Math.random = carryRandom;
  }
  const carryCalls = globalThis.__snapchatRunnerCalls.filter(
    call => call && typeof call === "object" && call.type === "addFriends",
  );
  assert(carryCalls.length > 1);
  assert(carryCalls.every(call =>
    call.requested <= 25 - call.before &&
    call.actual <= call.requested,
  ));
  assert(carryCalls.at(-1).actual <= carryCalls.at(-1).requested);
  delete globalThis.__snapchatAddsPerSession;

  // Shuffle must keep account verification in its randomized position while
  // all split sessions stay on the same side of that account boundary.
  globalThis.__snapchatRunnerCalls = [];
  runnerContext.tools.shuffleToolOrder = true;
  const shuffledSplitRandom = Math.random;
  Math.random = () => 0.5;
  try {
    await runnerModule.runSnapchatTools(runnerContext);
  } finally {
    Math.random = shuffledSplitRandom;
  }
  const shuffledSplitIndexes = globalThis.__snapchatRunnerCalls
    .map((call, index) => call && typeof call === "object" && call.type === "addFriends" ? index : -1)
    .filter(index => index >= 0);
  const shuffledAccountIndex = globalThis.__snapchatRunnerCalls.indexOf("account-check");
  assert(shuffledSplitIndexes.length > 0);
  assert.notEqual(shuffledAccountIndex, -1);
  assert(shuffledSplitIndexes.every(index =>
    (index < shuffledAccountIndex) === (shuffledSplitIndexes[0] < shuffledAccountIndex),
  ));
  assert.equal(globalThis.__snapchatRunnerCalls.filter(call => call === "account-check").length, 1);
  console.log("PASS: split Add Friends sessions share a cycle total, preserve next-contact progress, interleave safely, and remain on one side of the randomized account check.");
} finally {
  delete globalThis.__snapchatRecoveryStates;
  delete globalThis.__snapchatRecoveryLastState;
  delete globalThis.__snapchatRecoveryTaps;
  delete globalThis.__snapchatRunnerCalls;
  delete globalThis.__snapchatRestoreOkay;
  delete globalThis.__snapchatAccountMode;
  delete globalThis.__snapchatAddsPerSession;
  await fs.rm(directory, { recursive: true, force: true });
}
