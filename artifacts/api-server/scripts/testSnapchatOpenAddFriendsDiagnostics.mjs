import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-add-friends-diagnostics-"));
const fixture = {
  screenSize: { w: 1080, h: 2460 },
  states: [],
  taps: [],
  sleeps: [],
  tapError: null,
};
globalThis.__snapchatAddFriendsDiagnosticsFixture = fixture;

const node = (
  { text = "", desc = "", id = "", bounds, clickable = false, className = "android.widget.FrameLayout", packageName = "com.snapchat.android" },
) => ({
  text,
  desc,
  resourceId: id ? `com.snapchat.android:id/${id}` : "",
  className,
  packageName,
  clickable,
  focusable: clickable,
  focused: false,
  selected: false,
  visibleToUser: true,
  bounds,
});

const camera = () => ({
  xml: "",
  nodes: [
    node({ id: "camera_page", bounds: [0, 0, 1080, 2442] }),
    node({ bounds: [810, 121, 920, 231], clickable: true }),
    node({ id: "neon_add_friend_button_container", bounds: [824, 131, 920, 214] }),
    node({
      desc: "Add friends",
      id: "0_resource_name_obfuscated",
      bounds: [824, 131, 912, 214],
      className: "android.widget.ImageView",
    }),
  ],
});

const friendList = () => ({
  xml: "",
  nodes: [
    node({ id: "scu_search_friend_cell", bounds: [20, 300, 700, 440] }),
    node({
      text: "Add",
      id: "scu_search_action_button",
      bounds: [530, 340, 680, 410],
      clickable: true,
      className: "android.widget.Button",
    }),
  ],
});

function resetFixture(states, options = {}) {
  fixture.states = [...states];
  fixture.taps = [];
  fixture.sleeps = [];
  fixture.tapError = options.tapError ?? null;
  const logs = [];
  const context = {
    serial: "fixture-device",
    onLog: message => logs.push(message),
    isAborted: () => false,
    sleep: async milliseconds => fixture.sleeps.push(milliseconds),
  };
  return { context, logs };
}

try {
  const outfile = path.join(directory, "openAddFriends.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/openAddFriends.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "add-friends-diagnostic-device-boundary",
      setup(builder) {
        builder.onResolve({ filter: /androidManager|\/runtime$/ }, args => ({
          path: args.path,
          namespace: "add-friends-diagnostic-fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "add-friends-diagnostic-fixture" }, ({ path: importPath }) => ({
          contents: importPath.includes("androidManager")
            ? `const f=globalThis.__snapchatAddFriendsDiagnosticsFixture;
               export const getScreenSizeAsync=async()=>f.screenSize;
               export const isKeyboardShown=async()=>false;
               export const keyevent=async()=>{};`
            : `const f=globalThis.__snapchatAddFriendsDiagnosticsFixture;
               export const center=n=>({x:Math.round((n.bounds[0]+n.bounds[2])/2),y:Math.round((n.bounds[1]+n.bounds[3])/2)});
               export const shortResourceId=n=>n.resourceId.split('/').pop()??n.resourceId;
               export const nodeLabel=n=>\`\${n.text} \${n.desc}\`.trim();
               export const dump=async()=>f.states.shift()??{xml:'',nodes:[]};
               export const tapNode=async(_context,n,reason)=>{if(f.tapError)throw new Error(f.tapError);f.taps.push({node:n,reason});return true;};`,
          loader: "js",
        }));
      },
    }],
  });
  const navigation = await import(pathToFileURL(outfile).href);

  const cameraTree = camera();
  const matched = navigation.findAddFriendsEntry(cameraTree.nodes);
  assert(matched, "The live Add friends label should resolve to its clickable parent.");
  assert.equal(matched.clickable, true);
  assert.deepEqual(matched.bounds, [810, 121, 920, 231]);
  console.log("PASS: exact Camera tree resolves the label to its clickable wrapper.");

  {
    const { context, logs } = resetFixture([cameraTree, cameraTree]);
    assert.equal(await navigation.openAddFriendsForSuggestions(context), true);
    assert.equal(fixture.taps.length, 1);
    assert.deepEqual(fixture.taps[0].node.bounds, [810, 121, 920, 231]);
    assert(logs.some(line => line.includes("match=clickable label parent")));
    assert(logs.some(line => line.includes("Camera Add friends entry is still present after the tap")));
    assert(logs.some(line => line.includes("no friend-list rows or Add actions appeared")));
    console.log("PASS: a non-navigating tap is logged with the selected wrapper and resulting screen.");
  }

  {
    const noEntry = { xml: "", nodes: [node({ id: "camera_page", bounds: [0, 0, 1080, 2442] })] };
    const { context, logs } = resetFixture([noEntry]);
    assert.equal(await navigation.openAddFriendsForSuggestions(context), false);
    assert.equal(fixture.taps.length, 0);
    assert(logs.some(line => line.includes("failed before tapping")));
    assert(logs.some(line => line.includes("exactAddFriendsLabels=0")));
    console.log("PASS: a missing icon is distinguished from a failed tap.");
  }

  {
    const blockedCamera = {
      xml: "",
      nodes: [
        ...cameraTree.nodes,
        node({
          id: "camera_sticky_toast",
          bounds: [100, 100, 1000, 280],
          clickable: true,
        }),
      ],
    };
    const { context, logs } = resetFixture(Array.from({ length: 10 }, () => blockedCamera));
    assert.equal(await navigation.openAddFriendsForSuggestions(context), false);
    assert.equal(fixture.taps.length, 0);
    assert(logs.some(line => line.includes("check 10/10")));
    assert(logs.some(line => line.includes("no tap was sent")));
    console.log("PASS: a persistent banner is logged as the reason no tap was sent.");
  }

  {
    const { context, logs } = resetFixture([cameraTree], { tapError: "UiAutomator2 tap command failed" });
    await assert.rejects(
      () => navigation.openAddFriendsForSuggestions(context),
      /UiAutomator2 tap command failed/,
    );
    assert(logs.some(line => line.includes("failed during tap dispatch")));
    assert(logs.some(line => line.includes("UiAutomator2 tap command failed")));
    console.log("PASS: tap-dispatch errors are recorded with their device error.");
  }

  {
    const { context, logs } = resetFixture([cameraTree, friendList()]);
    assert.equal(await navigation.openAddFriendsForSuggestions(context), true);
    assert(logs.some(line => line.includes("friendRows=1, AddActions=1")));
    console.log("PASS: a successful navigation is recorded from live friend-list markers.");
  }
} finally {
  delete globalThis.__snapchatAddFriendsDiagnosticsFixture;
  await fs.rm(directory, { recursive: true, force: true });
}
