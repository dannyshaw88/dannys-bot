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

  const { alignAddFriendsContactToTop, scrollAddFriendsListOneSlot } = await import(pathToFileURL(outfile).href);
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

  let rowOffset = 0;
  let headerLaneSwipes = [];
  const positioningNodes = () => [
    node("add_friends_by_username", "", [0, 264, 720, 1640], { scrollable: true }),
    node("section-title", "Find friends", [20, 350, 700, 390]),
    node("scu_search_friend_cell", "", [0, 434 + rowOffset, 720, 550 + rowOffset]),
    node("avatar", "", [100, 450 + rowOffset, 140, 520 + rowOffset], {
      className: "android.widget.ImageView",
    }),
    node("result-title", "First Contact", [200, 460 + rowOffset, 350, 490 + rowOffset], {
      className: "android.widget.TextView",
    }),
    node("scu_search_action_button", "Add", [600, 450 + rowOffset, 670, 520 + rowOffset], {
      clickable: true,
    }),
    node("scu_search_friend_cell", "", [0, 565 + rowOffset, 720, 681 + rowOffset], {
      clickable: true,
    }),
    node("result-title", "Target Contact", [200, 590 + rowOffset, 350, 620 + rowOffset], {
      className: "android.widget.TextView",
    }),
    node("scu_search_action_button", "Add", [600, 581 + rowOffset, 670, 651 + rowOffset], {
      clickable: true,
    }),
  ];
  const headerLaneAligned = await alignAddFriendsContactToTop({
    serial: "TEST-ADD-FRIENDS-PER-ROW-HEADER-LANE",
    isAborted: () => false,
    onLog: line => logs.push(line),
    sleep: async () => {},
  }, positioningNodes(), 720, 1640, "Target Contact", {
    dump: async () => ({ nodes: positioningNodes() }),
    swipe: async (_serial, x1, y1, x2, y2) => {
      headerLaneSwipes.push({ x1, y1, x2, y2 });
      rowOffset += y2 - y1;
    },
  });
  assert.equal(headerLaneAligned, true,
    "pre-action alignment must use a verified list-header corridor when the target row has no side gutter");
  assert(headerLaneSwipes.length >= 1);
  assert(headerLaneSwipes.every(swipe => swipe.x1 === swipe.x2 && swipe.y2 < swipe.y1));
  assert(logs.some(line =>
    line.includes("positioning Target Contact") &&
    line.includes("live list's measured header lane"),
  ), "pre-action alignment reports its live header-lane use");
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}

console.log("PASS: Add Friends keeps swipe touch slop clear and recovers from a profile sheet without retrying.");
