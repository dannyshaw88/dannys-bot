import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-avatar-banner-wait-"));
const fixture = globalThis.__snapchatAvatarBannerWait = {
  states: [],
  lastState: null,
  taps: [],
  sleeps: 0,
};
try {
  const outfile = path.join(directory, "openSnapchatProfile.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/openSnapchatProfile.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(builder) {
        builder.onResolve(
          { filter: /androidManager|\/runtime|\/dismissNotificationPermission|\/redmi4ProfileUsername$/ },
          args => ({ path: args.path, namespace: "fixture" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("/runtime")
            ? `const f=globalThis.__snapchatAvatarBannerWait;
               export const dump=async()=>{const state=f.states.shift()??f.lastState;f.lastState=state;return state};
               export const center=n=>({x:Math.round((n.bounds[0]+n.bounds[2])/2),y:Math.round((n.bounds[1]+n.bounds[3])/2)});
               export const shortResourceId=n=>n.resourceId.split('/').pop()??n.resourceId;
                export const describeXmlShape=()=> "test-fixture";
                export const tapNode=async(c,n,reason,settleMs,_exact,pageToSettle)=>{f.taps.push({reason,state:f.lastState,settleMs,pageToSettle});return true};`
            : importPath.endsWith("androidManager")
              ? `export const getScreenSize=()=>({w:720,h:1600});`
              : importPath.endsWith("dismissNotificationPermission")
                ? `export const tapSnapchatStartupPopupIfPresent=async()=> "not-present";`
                : `export const redmi4ProfileUsernameReading=async()=>false;`,
          loader: "js",
        }));
      },
    }],
  });
  const { openSnapchatProfile } = await import(pathToFileURL(outfile).href);
  const node = (id, bounds, text = "", desc = "") => ({
    text, desc, resourceId: id ? `com.snapchat.android:id/${id}` : "",
    className: "android.view.View", packageName: "com.snapchat.android",
    clickable: false, focusable: false, focused: false, selected: false, bounds,
  });
  const camera = banner => ({
    xml: "",
    nodes: [
      node("root", [0, 0, 720, 1600]),
      node("camera_page", [0, 0, 720, 1600]),
      node("neon_header_avatar", [28, 126, 127, 225]),
      ...(banner ? [node(banner.id, [26, 150, 158, 302], banner.text)] : []),
    ],
  });
  const profile = {
    xml: "",
    nodes: [node("profile-username", [30, 250, 300, 300], "@target")],
  };
  const context = (abortedAfter = Number.POSITIVE_INFINITY) => ({
    serial: "test-phone",
    onLog: message => fixture.logs.push(message),
    isAborted: () => fixture.sleeps >= abortedAfter,
    sleep: async ms => { assert.equal(ms, 900); fixture.sleeps++; },
  });
  const banners = [
    { id: "in_app_notification_banner", text: "Banner one" },
    { id: "camera_sticky_toast", text: "Banner two" },
    { id: "heads_up_notification", text: "Banner three" },
  ];

  fixture.states = [
    ...Array.from({ length: 12 }, () => camera(banners[0])),
    ...Array.from({ length: 12 }, () => camera(banners[1])),
    ...Array.from({ length: 12 }, () => camera(banners[2])),
    camera(null),
    profile,
  ];
  fixture.lastState = null;
  fixture.taps = [];
  fixture.sleeps = 0;
  fixture.logs = [];
  const result = await openSnapchatProfile(context(), camera(null), "target");
  assert.equal(result?.nodes.some(item => item.resourceId.endsWith("profile-username")), true);
  assert.equal(fixture.sleeps, 36, "keep waiting beyond eight seconds until the third banner clears");
  assert.equal(fixture.taps.length, 1, "tap the avatar exactly once after the banner queue clears");
  assert.equal(fixture.taps[0].pageToSettle, "Snapchat profile before username verification",
    "wait for the profile to settle before reading its username");
  assert.equal(fixture.taps[0].state.nodes.some(item => /banner|toast|notification/i.test(item.resourceId)), false);
  assert(fixture.logs.some(message => message.includes("Banner three") && message.includes("continuing to wait")));

  const cameraTreeWithoutCameraMarkers = {
    xml: "",
    nodes: [
      node("root", [0, 0, 720, 1600]),
      node("neon_header_avatar", [28, 126, 127, 225]),
    ],
  };
  fixture.states = [cameraTreeWithoutCameraMarkers, profile];
  fixture.lastState = null;
  fixture.taps = [];
  fixture.sleeps = 0;
  fixture.logs = [];
  const markerlessRefresh = await openSnapchatProfile(context(), camera(null), "target");
  assert.equal(markerlessRefresh, profile,
    "a fresh Snapchat tree with a live avatar must continue even when Camera resource markers are absent");
  assert.equal(fixture.taps.length, 1, "use the current live avatar instead of aborting on missing Camera markers");
  assert.equal(fixture.taps[0].pageToSettle, "Snapchat profile before username verification",
    "also wait for the profile to settle after a markerless-camera avatar tap");
  assert(fixture.logs.some(message => message.includes("still exposes Snapchat and its live avatar control")));

  fixture.states = Array.from({ length: 10 }, () => camera(banners[0]));
  fixture.lastState = null;
  fixture.taps = [];
  fixture.sleeps = 0;
  const aborted = await openSnapchatProfile(context(5), camera(null), "target");
  assert.equal(aborted, null, "an explicit cycle abort still ends the wait");
  assert.equal(fixture.sleeps, 5);
  assert.equal(fixture.taps.length, 0, "never tap while a banner remains or after abort");
  console.log("PASS: waits through sequential banners beyond eight seconds, taps once after clear, and respects explicit abort.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
