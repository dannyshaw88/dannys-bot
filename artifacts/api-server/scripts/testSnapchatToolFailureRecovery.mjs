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
      export async function ensureSnapchatAccount() { return true; }
    `,
    "./navigation/dismissNotificationPermission": `
      export async function dismissSnapchatStartupPopup() { return "not-found"; }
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
      export async function runAddFriends() { globalThis.__snapchatRunnerCalls.push("addFriends"); }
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
      export async function runUploadVideo() { globalThis.__snapchatRunnerCalls.push("uploadVideo"); }
    `,
    "./tools/viewSnaps": `
      export async function runViewSnaps() { globalThis.__snapchatRunnerCalls.push("viewSnaps"); }
    `,
    "./tools/viewSpotlights": `
      export async function runViewSpotlights() { globalThis.__snapchatRunnerCalls.push("viewStories"); }
    `,
    "./runtime": `
      export async function withSnapchatContext(_context, operation) { return operation(); }
    `,
  };
  await buildIsolated("src/mobile/hst/snapchat/runner.ts", path.join(directory, "runner.mjs"), runnerMocks);
  const runnerModule = await import(pathToFileURL(path.join(directory, "runner.mjs")).href);
  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatRestoreOkay = true;
  const runnerLogs = [];
  const activeTool = { enabled: true, activatePctMin: 100, activatePctMax: 100 };
  const runnerContext = {
    serial: "TEST_ONLY",
    tools: {
      uploadSnap: { ...activeTool, directoryPath: "/snap-images" },
      uploadVideo: { ...activeTool, directoryPath: "/snap-videos" },
      addFriends: activeTool,
      acceptFriends: activeTool,
      replyUnreadChats: activeTool,
      viewStories: activeTool,
      viewSnaps: activeTool,
      shuffleToolOrder: false,
    },
    getFriendRequestCooldownUntil: async () => null,
    getToolEnabled: async () => true,
    isAborted: () => false,
    onLog: message => runnerLogs.push(message),
  };
  const expectedToolSequence = [
    "uploadSnap",
    "restore-camera",
    "uploadVideo",
    "addFriends",
    "acceptFriends",
    "replyUnreadChats",
    "restore-camera",
    "viewStories",
    "restore-camera",
    "viewSnaps",
  ];
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls, expectedToolSequence);

  globalThis.__snapchatRunnerCalls = [];
  globalThis.__snapchatRestoreOkay = false;
  runnerLogs.length = 0;
  await runnerModule.runSnapchatTools(runnerContext);
  assert.deepEqual(globalThis.__snapchatRunnerCalls, expectedToolSequence);
  assert(runnerLogs.some(message => message.includes("continuing with scheduled tools")));
  console.log("PASS: failed Upload a Snap restores Camera when possible and still dispatches later tools if recovery fails.");
} finally {
  delete globalThis.__snapchatRecoveryStates;
  delete globalThis.__snapchatRecoveryLastState;
  delete globalThis.__snapchatRecoveryTaps;
  delete globalThis.__snapchatRunnerCalls;
  delete globalThis.__snapchatRestoreOkay;
  await fs.rm(directory, { recursive: true, force: true });
}
