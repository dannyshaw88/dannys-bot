import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-view-discover-tool-"));
const realNow = Date.now;
const realRandom = Math.random;
let fakeNow = 1_000;
globalThis.__snapchatViewDiscoverFixture = {
  currentState: null,
  viewerStates: [],
  statesAfterBack: [],
  statesAfterSwipe: [],
  taps: [],
  swipes: [],
  deviceSwipes: [],
  backKeys: [],
  scrollRanges: [],
};

const node = (text, resourceId = "", bounds = [0, 0, 1, 1], selected = false) => ({
  text,
  desc: resourceId.endsWith("/favorite") ? "Like" : "",
  resourceId,
  className: resourceId.endsWith("/favorite") ? "android.widget.Button" : "android.view.View",
  packageName: "com.snapchat.android",
  clickable: resourceId.endsWith("/favorite"),
  focusable: true,
  focused: false,
  selected,
  visibleToUser: true,
  scrollable: false,
  bounds,
});

const stories = (tileIdentities, position) => ({
  xml: "",
  signature: position,
  nodes: [
    { ...node("Stories"), surface: "stories" },
    ...tileIdentities.map((identity, index) =>
      node(identity, "com.snapchat.android:id/df_large_story", [
        28 + index * 526,
        1282,
        531 + index * 526,
        2120,
      ]),
    ),
    node("", "com.snapchat.android:id/favorite"),
  ],
});

const viewer = (signature, hasLike = true, liked = false) => ({
  xml: "",
  signature,
  nodes: [
    { ...node("", "", [0, 0, 1080, 2179]), surface: "viewer" },
    ...(hasLike ? [node("", "com.snapchat.android:id/favorite", [950, 1000, 1040, 1100], liked)] : []),
  ],
});

try {
  Date.now = () => fakeNow;
  Math.random = () => 0.99;

  const outfile = path.join(directory, "viewDiscover.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/tools/viewDiscover.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(builder) {
        builder.onResolve({ filter: /androidManager|\/runtime$|\/openDiscover$/ }, args => ({
          path: args.path,
          namespace: "view-discover-fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "view-discover-fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("/runtime")
            ? `const f=globalThis.__snapchatViewDiscoverFixture;
               export const dump=async()=>f.currentState;
               export const logAction=()=>{};
               export const nodeLabel=n=>n.desc;
               export const randomCount=(min,max)=>{f.scrollRanges.push([min,max]);return min};
               export const randomPercent=min=>min;
               export const randomSeconds=min=>min;
                export const waitForSnapchatPageSettle=async(c,page)=>{const ms=5000+Math.floor(Math.random()*2501);c.onLog('Snapchat page settle: waiting '+ms+'ms for '+page+'.');await c.sleep(ms,'exact');return ms};
               export const tapNode=async(_context,node,reason)=>{f.taps.push({node,reason});if(reason.includes('like'))f.currentState=f.viewerStates.shift();else f.currentState=f.viewerStates.shift();return true};`
            : importPath.endsWith("openDiscover")
              ? `export const discoverPagePositionSignature=nodes=>nodes.find(n=>n.surface==='stories')?.position||nodes.map(n=>n.text).join('|');
                 export const findDiscoverScrollBounds=()=>[0,269,1080,2179];
                 export const findDiscoverTiles=(nodes,_w,_h,visited=new Set())=>nodes.filter(n=>n.resourceId.endsWith('/df_large_story')&&!visited.has(n.text)).map(node=>({node,identity:node.text}));
                 export const isDiscoverContentSurface=nodes=>nodes.some(n=>n.surface==='viewer');
                 export const isDiscoverStoriesSurface=nodes=>nodes.some(n=>n.surface==='stories');
                 export const openDiscover=async()=>true;`
              : `export const getScreenSizeAsync=async()=>({w:1080,h:2460});
                 export const keyevent=async(_serial,key)=>{const f=globalThis.__snapchatViewDiscoverFixture;f.backKeys.push(key);f.currentState=f.statesAfterBack.shift()};
                export const swipe=async(serial,x1,y1,x2,y2,durationMs,release)=>{
                  const f=globalThis.__snapchatViewDiscoverFixture;
                  f.deviceSwipes.push({serial,x1,y1,x2,y2,durationMs,release});
                  f.currentState=f.statesAfterSwipe.shift();
                };`,
          loader: "js",
        }));
      },
    }],
  });

  const { runViewDiscover } = await import(pathToFileURL(outfile).href);
  const fixture = globalThis.__snapchatViewDiscoverFixture;
  fixture.currentState = stories(["Tile A", "Tile B"], "A+B@top");
  fixture.viewerStates = [
    viewer("Tile B viewer"),
    viewer("Tile B liked", true, true),
    viewer("Tile C viewer", false),
  ];
  fixture.statesAfterBack = [
    stories(["Tile A", "Tile B"], "A+B@top"),
    stories(["Tile A", "Tile C"], "A+C@lower"),
  ];
  fixture.statesAfterSwipe = [stories(["Tile A", "Tile C"], "A+C@lower")];
  fixture.taps.length = 0;
  fixture.swipes.length = 0;
  fixture.deviceSwipes.length = 0;
  fixture.backKeys.length = 0;
  fixture.scrollRanges.length = 0;

  const metrics = [];
  const logs = [];
  const context = {
    serial: "test-phone",
    swipeGesture: {
      x1: 540, y1: 2000, x2: 540, y2: 500,
      durationMinMs: 500, durationMaxMs: 700, jitterX: 10, jitterY: 10,
    },
    tools: {
      viewDiscover: {
        enabled: true,
        min: 2,
        max: 2,
        activatePctMin: 100,
        activatePctMax: 100,
        likePercentMin: 100,
        likePercentMax: 100,
        watchSecondsMin: 1,
        watchSecondsMax: 1,
      },
    },
    getToolEnabled: async key => key === "viewDiscover",
    isAborted: () => false,
    onLog: message => logs.push(message),
    onMetric: key => metrics.push(key),
    sleep: async milliseconds => { fakeNow += milliseconds; },
  };

  await runViewDiscover(context);

  const tileTaps = fixture.taps.filter(entry => entry.reason.includes("large Discover tile"));
  const likeTaps = fixture.taps.filter(entry => entry.reason.includes("like"));
  assert.deepEqual(tileTaps.map(entry => entry.node.text), ["Tile B", "Tile C"],
    "selection is random among live large tiles and does not repeat a viewed tile");
  assert.equal(likeTaps.length, 1, "tiles without a Like control are viewed without a Like tap");
  assert.equal(fixture.deviceSwipes.length, 1, "page scrolling occurs between tiles, not inside the viewer");
  assert.deepEqual(fixture.deviceSwipes[0], {
    serial: "test-phone",
    x1: 550,
    y1: 2000,
    x2: 550,
    y2: 510,
    durationMs: 698,
    release: false,
  }, "Discover sends the calibrated My Device coordinates and duration through the real shared gesture helper");
  assert.equal(logs.some(message => message.includes("calibrated My Device swipe profile")), true,
    "the run log identifies the saved profile as the Discover scroll source");
  assert.deepEqual(fixture.scrollRanges, [[2, 2], [1, 5]],
    "the amount is configured, and between-tile page scroll count is randomized from one to five");
  assert.deepEqual(fixture.backKeys, [4, 4], "one Android Back press returns from each viewer");
  assert.deepEqual(metrics, [
    "snapchat_discoveries",
    "snapchat_discover_likes",
    "snapchat_discoveries",
  ]);
  assert.equal(logs.some(message => message.includes("no live Like control")), true);
  assert.equal(logs.some(message => message.includes("viewed 2/2 tile(s); liked 1")), true);

  // A tile whose tap never leaves the Stories page must not end the run, must not
  // receive a Back press, and must not be counted as viewed.
  fixture.currentState = stories(["Tile A", "Tile B"], "A+B@top");
  fixture.viewerStates = [
    stories(["Tile A", "Tile B"], "A+B@top"),
    viewer("Tile C viewer", false),
  ];
  fixture.statesAfterBack = [stories(["Tile A", "Tile C"], "A+C@lower")];
  fixture.statesAfterSwipe = [stories(["Tile A", "Tile C"], "A+C@lower")];
  fixture.taps.length = 0;
  fixture.swipes.length = 0;
  fixture.deviceSwipes.length = 0;
  fixture.backKeys.length = 0;
  fixture.scrollRanges.length = 0;
  metrics.length = 0;
  logs.length = 0;
  await runViewDiscover(context);
  const unopenedTaps = fixture.taps.filter(entry => entry.reason.includes("large Discover tile"));
  assert.deepEqual(unopenedTaps.map(entry => entry.node.text), ["Tile B", "Tile C"],
    "an unopened tile is skipped and the run continues on the next tile");
  assert.deepEqual(fixture.backKeys, [4],
    "no Back press is sent for a tile that never left the Stories page");
  assert.deepEqual(metrics, ["snapchat_discoveries"],
    "only the tile with a confirmed media viewer is counted");
  assert.equal(logs.some(message => message.includes("never opened, so no Back press")), true);
  assert.equal(logs.some(message => message.includes("1 tile(s) opened without a confirmed media viewer")), true);

  // A generic favorite resource id can identify other viewer controls. Only a live
  // Like-labelled button may be tapped; never infer Like from its resource id alone.
  fixture.currentState = stories(["Tile A"], "A@top");
  fixture.viewerStates = [{
    ...viewer("Tile A viewer", false),
    nodes: [
      ...viewer("Tile A viewer", false).nodes,
      { ...node("View Profile", "com.snapchat.android:id/favorite", [950, 1000, 1040, 1100]), desc: "View Profile" },
    ],
  }];
  fixture.statesAfterBack = [stories(["Tile A"], "A@top")];
  fixture.statesAfterSwipe = [];
  fixture.taps.length = 0;
  fixture.backKeys.length = 0;
  metrics.length = 0;
  logs.length = 0;
  await runViewDiscover({ ...context, tools: { viewDiscover: { ...context.tools.viewDiscover, min: 1, max: 1 } } });
  assert.equal(fixture.taps.some(entry => entry.reason.includes("like")), false,
    "a generic favorite control labelled View Profile is never tapped as Like");
  assert.deepEqual(fixture.backKeys, [4], "the viewer exits with one Android Back key event");

  // If a tile tap leaves Snapchat but never confirms a viewer, do not press Back
  // from the unknown screen or send another tile tap.
  fixture.currentState = stories(["Tile A"], "A@top");
  fixture.viewerStates = [{
    xml: "",
    nodes: [node("Android Home", "", [0, 0, 1080, 2179])],
  }];
  fixture.statesAfterBack = [];
  fixture.statesAfterSwipe = [];
  fixture.taps.length = 0;
  fixture.backKeys.length = 0;
  metrics.length = 0;
  logs.length = 0;
  await runViewDiscover({ ...context, tools: { viewDiscover: { ...context.tools.viewDiscover, min: 1, max: 1 } } });
  assert.equal(fixture.taps.filter(entry => entry.reason.includes("large Discover tile")).length, 1,
    "an unknown post-tap screen never receives a second tile tap");
  assert.deepEqual(fixture.backKeys, [],
    "Android Back is not sent from an unknown screen after an unverified tile tap");
  assert.equal(logs.some(message => message.includes("no extra Back or tile tap was sent")), true);

  globalThis.__snapchatDiscoverSwipeFixture = { calls: [] };
  const swipeOutfile = path.join(directory, "swipeByDeviceGesture.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/swipeByDeviceGesture.ts")],
    outfile: swipeOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "android-swipe-boundary",
      setup(builder) {
        builder.onResolve({ filter: /androidManager/ }, args => ({
          path: args.path,
          namespace: "swipe-fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "swipe-fixture" }, () => ({
          contents: `export const swipe=async(...args)=>globalThis.__snapchatDiscoverSwipeFixture.calls.push(args);`,
          loader: "js",
        }));
      },
    }],
  });
  const { swipeByDeviceGesture } = await import(pathToFileURL(swipeOutfile).href);
  assert.equal(await swipeByDeviceGesture({
    serial: "test-phone",
    swipeGesture: {
      x1: 540, y1: 100, x2: 540, y2: 2500,
      durationMinMs: 500, durationMaxMs: 700, jitterX: 10, jitterY: 10,
    },
    isAborted: () => false,
    onLog: message => logs.push(message),
    sleep: async milliseconds => { fakeNow += milliseconds; },
  }, "View Discover", "Discover page", [0, 269, 1080, 2179], "up"), true);
  const swipeCall = globalThis.__snapchatDiscoverSwipeFixture.calls[0];
  assert.equal(swipeCall[0], "test-phone");
  assert.equal(swipeCall[1], 550);
  assert.equal(swipeCall[2], 2178);
  assert.equal(swipeCall[3], 550);
  assert.equal(swipeCall[4], 270);
  assert.equal(swipeCall[6], false);

  console.log("PASS: View Discover selects large tiles, returns to Stories once per tile, scrolls the live page 1–5 times, and skips unavailable Likes.");
  console.log("PASS: Discover page swipes stay inside the live scroll area and always move upward to reveal more tiles.");
} finally {
  Date.now = realNow;
  Math.random = realRandom;
  await fs.rm(directory, { recursive: true, force: true });
}
