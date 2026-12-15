import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-startup-popup-"));
const fixture = globalThis.__snapchatStartupPopup = { taps: [] };

try {
  const outfile = path.join(directory, "dismissNotificationPermission.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/dismissNotificationPermission.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(builder) {
        builder.onResolve({ filter: /androidManager|\/runtime$/ }, args => ({
          path: args.path,
          namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("/runtime")
            ? `export const dump=async()=>({xml:"",nodes:[]});
               export const tapNode=async(_context,node,reason)=>{
                 globalThis.__snapchatStartupPopup.taps.push({node,reason});
                 return true;
               };`
            : `export const getScreenSize=()=>({w:720,h:1600});
               export const tap=async()=>{};
               export const swipe=async()=>{};`,
          loader: "js",
        }));
      },
    }],
  });

  const { tapSnapchatStartupPopupIfPresent } = await import(pathToFileURL(outfile).href);
  const node = (resourceId, text, packageName, clickable = false, bounds = [40, 80, 680, 220]) => ({
    text,
    desc: "",
    resourceId: resourceId ? `${packageName}:id/${resourceId}` : "",
    className: clickable ? "android.widget.Button" : "android.view.TextView",
    packageName,
    clickable,
    focusable: clickable,
    focused: false,
    selected: false,
    visibleToUser: true,
    bounds,
  });
  const context = {
    serial: "test-phone",
    isAborted: () => false,
    onLog: () => {},
    sleep: async () => {},
  };

  const cameraWithNotificationCopy = {
    xml: "",
    nodes: [
      node("camera_page", "", "com.snapchat.android"),
      node("", "Snapchat", "com.snapchat.android"),
      node("", "Notifications are disabled. Allow notifications in Settings.", "com.snapchat.android"),
      {
        ...node("", "Snapchat is requesting permission to send you notifications", "com.android.permissioncontroller"),
        visibleToUser: false,
      },
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, cameraWithNotificationCopy),
    "not-present",
    "generic Snapchat notification wording on Camera must not block account verification",
  );
  assert.equal(fixture.taps.length, 0, "the normal Camera surface must not be tapped as a permission dialog");

  const appOwnedTitle = {
    xml: "",
    nodes: [
      node("", "Snapchat is requesting permission to send you notifications", "com.snapchat.android"),
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, appOwnedTitle),
    "not-present",
    "an app-owned text node must not be mistaken for Android's permission dialog",
  );

  const titleOnlyDialog = {
    xml: "",
    nodes: [
      node("", "Snapchat is requesting permission to send you notifications", "com.android.permissioncontroller"),
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, titleOnlyDialog),
    "button-missing",
    "the exact Android permission title remains a dialog even before its actions appear",
  );

  const explainedDialog = {
    xml: "",
    nodes: [
      node("", "Notifications may include alerts, sounds, and badge updates. These can be controlled in your device settings.", "com.android.permissioncontroller"),
      node("deny_button", "Don't allow", "com.android.permissioncontroller", true),
      node("allow_button", "Allow", "com.android.permissioncontroller", true),
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, explainedDialog),
    "tapped",
    "the exact Android explanation with both permission actions is still handled",
  );
  assert.equal(fixture.taps.length, 1);
  assert.equal(fixture.taps[0].node.text, "Don't allow");

  const newerAllowAllBanner = {
    xml: "",
    nodes: [
      node("", "Snapchat", "com.snapchat.android"),
      node("notification_permission_title", "Allow all notifications", "com.snapchat.android"),
      node("deny_button", "Don't allow", "com.snapchat.android", true),
      node("allow_button", "Allow all notifications", "com.snapchat.android", true),
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, newerAllowAllBanner),
    "tapped",
    "the newer Allow all notifications banner is recognized even when Android reports Snapchat as the package",
  );
  assert.equal(fixture.taps.length, 2);
  assert.equal(fixture.taps[1].node.text, "Don't allow",
    "the new banner still taps only the explicit Don't allow control");

  const systemAllowAllBanner = {
    xml: "",
    nodes: [
      node("notification_permission_title", "Allow all notifications", "com.android.permissioncontroller"),
      node("deny_button", "Don't allow", "com.android.permissioncontroller", true),
      node("allow_button", "Allow all notifications", "com.android.permissioncontroller", true),
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, systemAllowAllBanner),
    "tapped",
    "the system-owned Allow all notifications prompt is recognized without requiring its title to name Snapchat",
  );
  assert.equal(fixture.taps.length, 3);
  assert.equal(fixture.taps[2].node.text, "Don't allow");

  const appOwnedRequestCopy = {
    xml: "",
    nodes: [
      node("", "Snapchat wants to send you notifications", "com.snapchat.android"),
      node("deny_button", "Don't allow", "com.snapchat.android", true),
      node("allow_button", "Allow", "com.snapchat.android", true),
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, appOwnedRequestCopy),
    "tapped",
    "an app-owned request-copy variant is accepted only when both live permission actions are exposed",
  );
  assert.equal(fixture.taps.length, 4);
  assert.equal(fixture.taps[3].node.text, "Don't allow");

  const hiddenDenyAction = {
    xml: "",
    nodes: [
      ...titleOnlyDialog.nodes,
      {
        ...node("deny_button", "Don't allow", "com.android.permissioncontroller", true),
        visibleToUser: false,
      },
    ],
  };
  assert.equal(
    await tapSnapchatStartupPopupIfPresent(context, hiddenDenyAction),
    "button-missing",
    "a hidden Don't allow node must never be tapped",
  );
  assert.equal(fixture.taps.length, 4);

  const accountFixture = globalThis.__snapchatAccountGate = {
    states: [],
    lastState: null,
    taps: [],
    logs: [],
  };
  const accountOutfile = path.join(directory, "ensureSnapchatAccount.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/ensureSnapchatAccount.ts")],
    outfile: accountOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(builder) {
        builder.onResolve(
          { filter: /androidManager|\/runtime$|\/logoutSnapchatAccount$|\/selectSnapchatAccount$|\/redmi4ProfileUsername$/ },
          args => ({ path: args.path, namespace: "account-fixture" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "account-fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("/runtime")
            ? `const f=globalThis.__snapchatAccountGate;
               export const dump=async()=>{const state=f.states.shift()??f.lastState;f.lastState=state;return state};
               export const shortResourceId=n=>n.resourceId.split('/').pop()??n.resourceId;
               export const center=n=>({x:Math.round((n.bounds[0]+n.bounds[2])/2),y:Math.round((n.bounds[1]+n.bounds[3])/2)});
                export const describeXmlShape=()=> "test-fixture";
                export const waitForSnapchatPageSettle=async(context)=>{await context.sleep(5000,'exact');return 5000};
               export const tapNode=async(_context,node,reason)=>{f.taps.push({node,reason});return true};`
            : importPath.endsWith("androidManager")
              ? `export const getScreenSize=()=>({w:720,h:1600});export const pressBack=async()=>{};export const setAirplaneMode=async()=>{};`
              : importPath.endsWith("logoutSnapchatAccount")
                ? `export const logoutSnapchatAccount=async()=>false;`
                : importPath.endsWith("selectSnapchatAccount")
                  ? `export const isSavedSnapchatAccountPicker=()=>false;export const selectSnapchatAccountFromCarousel=async()=>false;`
                  : `export const redmi4ProfileUsernameReading=async()=>null;`,
          loader: "js",
        }));
      },
    }],
  });
  const { ensureSnapchatAccount } = await import(pathToFileURL(accountOutfile).href);
  const camera = {
    xml: "",
    nodes: [
      node("camera_page", "", "com.snapchat.android", false, [0, 0, 720, 1600]),
      node("neon_header_avatar", "", "com.snapchat.android", false, [20, 80, 92, 152]),
      node("", "Snapchat", "com.snapchat.android", false, [250, 500, 400, 550]),
      node("", "Notifications are disabled. Allow notifications in Settings.", "com.snapchat.android", false, [250, 560, 650, 620]),
    ],
  };
  const profile = {
    xml: "",
    nodes: [
      node("profile-username", "@target", "com.snapchat.android", false, [30, 250, 300, 300]),
    ],
  };
  accountFixture.states = [camera, camera, profile, camera];
  const accountLogs = accountFixture.logs;
  const accountConfirmed = await ensureSnapchatAccount({
    serial: "test-redmi",
    targetUsername: "target",
    isAborted: () => false,
    onLog: message => accountLogs.push(message),
    sleep: async () => {},
  });
  assert.equal(accountConfirmed, true, "the actual account gate must proceed from Camera through the avatar check");
  assert.equal(accountFixture.taps.length, 1, "the account gate must tap the avatar exactly once");
  assert.equal(accountFixture.taps[0].node.resourceId.endsWith("/neon_header_avatar"), true);
  assert.equal(accountLogs.some(message => message.includes("notification permission dialog is present")), false);

  console.log("PASS: Redmi-style Camera text no longer blocks account verification; real Android permission dialogs remain handled.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
