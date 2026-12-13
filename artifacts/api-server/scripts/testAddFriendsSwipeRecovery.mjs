import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "add-friends-swipe-recovery-"));
try {
  const outfile = path.join(dir, "subject.mjs");
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  await build({
    entryPoints: [path.resolve(scriptDir, "../src/mobile/hst/snapchat/navigation/scrollAddFriendsListOneSlot.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(buildApi) {
        buildApi.onResolve({ filter: /(?:androidManager|\/runtime)$/ }, args => ({
          path: args.path,
          namespace: "stub",
        }));
        buildApi.onLoad({ filter: /.*/, namespace: "stub" }, args => ({
          contents: args.path.endsWith("runtime")
            ? `export const shortResourceId=n=>n.resourceId; export const center=n=>({x:(n.bounds[0]+n.bounds[2])/2,y:(n.bounds[1]+n.bounds[3])/2}); export const dump=()=>{throw Error("unexpected device dump")};`
            : `export const swipe=()=>{throw Error("unexpected real swipe")}; export const keyevent=()=>{globalThis.__backCount=(globalThis.__backCount||0)+1};`,
        }));
      },
    }],
  });

  const { scrollAddFriendsListOneSlot } = await import(pathToFileURL(outfile).href);
  const node = (resourceId, text, bounds, extra = {}) => ({
    resourceId, text, desc: "", className: "", bounds, clickable: false, ...extra,
  });
  const listNodes = [
    node("add_friends_by_username", "", [20, 350, 1060, 2200], { scrollable: true }),
    node("section-title", "Find friends", [30, 420, 1050, 460]),
    node("scu_search_friend_cell", "", [30, 790, 1050, 970]),
    node("result-title", "Brookskills", [170, 820, 620, 860]),
    node("scu_search_action_button", "Add", [820, 835, 1030, 895], { clickable: true }),
  ];
  const actionSheet = [
    ...listNodes,
    node("sheet-block", "Block", [200, 1450, 800, 1500]),
    node("sheet-report", "Report", [200, 1540, 800, 1590]),
    node("sheet-send-profile", "Send Profile To...", [200, 1800, 800, 1860]),
  ];
  const logs = [];
  let swipeCount = 0;
  let dumpCount = 0;
  let swipeStartY = 0;
  let swipeEndY = 0;
  let swipeDurationMs = 0;
  const completed = await scrollAddFriendsListOneSlot({
    serial: "TEST-ADD-FRIENDS-SHEET",
    isAborted: () => false,
    onLog: line => logs.push(line),
    sleep: async () => {},
  }, listNodes, 1080, 2340, "Previous friend", "dismissing", {
    dump: async () => ({ nodes: ++dumpCount === 1 ? actionSheet : listNodes }),
    swipe: async (_serial, _x1, y1, _x2, y2, durationMs) => {
      swipeCount++;
      swipeStartY = y1;
      swipeEndY = y2;
      swipeDurationMs = durationMs;
    },
  }, "Brookskills", 600, 460);

  assert.equal(completed, true, "close the accidental options sheet and let the dispatcher continue");
  assert.equal(swipeCount, 1, "do not repeat the failed swipe");
  assert.equal(globalThis.__backCount, 1, "close the accidental sheet with exactly one Back");
  assert.equal(swipeStartY, 790 - Math.max(12, Math.round(2340 * 0.006)));
  assert(swipeEndY < swipeStartY);
  assert.equal(swipeDurationMs, 532, "190px swipe should use the bounded base pace, not inherit a slower duration.");
  assert(logs.some(line => line.includes("closed the accidental options sheet")));
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}

console.log("PASS: Add Friends keeps swipe touch slop clear and recovers from a profile sheet without retrying.");
