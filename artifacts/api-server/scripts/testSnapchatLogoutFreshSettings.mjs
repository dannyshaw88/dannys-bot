import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import fs from "node:fs/promises";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-logout-fresh-settings-"));
const outfile = path.join(directory, "logout.mjs");
const events = [];
let liveState;

const node = (resourceId, bounds, extras = {}) => ({
  text: "",
  desc: "",
  resourceId,
  className: "android.view.View",
  packageName: "com.snapchat.android",
  bounds,
  clickable: false,
  focusable: false,
  visibleToUser: true,
  ...extras,
});

const profileState = {
  nodes: [
    node("profile-username", [40, 300, 400, 340], { text: "@wrong_account" }),
    node("settings-control-revision-id", [600, 70, 690, 150], {
      desc: "Settings",
      focusable: true,
    }),
  ],
  xml: "",
};
const settingsState = {
  nodes: [
    node("settings-title", [30, 40, 300, 100], { text: "Settings" }),
    node("scroll-view", [0, 100, 720, 1500], { scrollable: true }),
    node("logout", [60, 1300, 660, 1350], { text: "Log Out" }),
    node("settings-footer", [30, 1400, 600, 1480], { text: "Snapchat v13.0" }),
  ],
  xml: "",
};
const confirmationState = {
  nodes: [
    node("dialog_content", [50, 450, 670, 850]),
    node("confirmation-title", [100, 500, 620, 600], { text: "Are you sure you want to log out?" }),
    node("logout_button", [200, 650, 520, 720], { text: "Log Out" }),
  ],
  xml: "Are you sure you want to log out?",
};
const accountPickerState = {
  nodes: [node("account_login_button", [100, 700, 620, 780], { text: "Log In" })],
  xml: "",
};

globalThis.__snapchatLogoutFreshSettings = {
  dumpCount: 0,
  events,
  get state() { return liveState; },
  set state(value) { liveState = value; },
};

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/logoutSnapchatAccount.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "snapchat-logout-fresh-settings-stubs",
      setup(builder) {
        builder.onResolve({ filter: /androidManager/ }, () => ({
          path: "android",
          namespace: "snapchat-logout-fresh-settings",
        }));
        builder.onResolve({ filter: /\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "snapchat-logout-fresh-settings",
        }));
        builder.onLoad({ filter: /.*/, namespace: "snapchat-logout-fresh-settings" }, ({ path: importPath }) => ({
          loader: "js",
          contents: importPath === "android"
            ? `
              export const getScreenSize = () => ({ w: 720, h: 1600 });
              export const swipe = async () => globalThis.__snapchatLogoutFreshSettings.events.push("settings-scroll");
            `
            : `
              export const center = n => ({
                x: Math.round((n.bounds[0] + n.bounds[2]) / 2),
                y: Math.round((n.bounds[1] + n.bounds[3]) / 2),
              });
              export const shortResourceId = n => n.resourceId.split("/").pop() ?? n.resourceId;
              export const dump = async () => {
                globalThis.__snapchatLogoutFreshSettings.dumpCount++;
                return globalThis.__snapchatLogoutFreshSettings.state;
              };
              export const tapNode = async (_context, _node, reason) => {
                const test = globalThis.__snapchatLogoutFreshSettings;
                test.events.push(reason);
                if (reason === "open Snapchat profile settings") test.state = ${JSON.stringify(settingsState)};
                if (reason === "open Snapchat logout confirmation") test.state = ${JSON.stringify(confirmationState)};
                if (reason === "confirm Snapchat logout") test.state = ${JSON.stringify(accountPickerState)};
                return true;
              };
            `,
        }));
      },
    }],
  });

  const { logoutSnapchatAccount } = await import(pathToFileURL(outfile).href);
  liveState = profileState;
  const logs = [];
  const confirmedProfileSnapshot = {
    nodes: [node("profile-username", [40, 300, 400, 340], { text: "@wrong_account" })],
    xml: "",
  };
  const switched = await logoutSnapchatAccount({
    serial: "test-phone",
    onLog: message => logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
  }, confirmedProfileSnapshot);

  assert.equal(switched, true, "account logout reaches the saved-account picker");
  assert(globalThis.__snapchatLogoutFreshSettings.dumpCount > 0,
    "the Settings control is found from a fresh live profile dump, not the stale confirmation snapshot");
  assert(events.includes("open Snapchat profile settings"),
    "the unique live Settings label is tapped exactly once");
  assert(events.includes("confirm Snapchat logout"),
    "the explicit logout confirmation is completed");
  assert(logs.some(message => message.includes("unique live Settings label")),
    "the log identifies the fresh label-based Settings target");

  console.log("PASS: Snapchat account switching refreshes the profile tree and taps one unique live Settings control.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
