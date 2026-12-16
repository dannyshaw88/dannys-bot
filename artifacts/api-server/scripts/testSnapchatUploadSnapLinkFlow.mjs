import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-upload-snap-link-"));
const outfile = path.join(directory, "attach-image-link.mjs");

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/attachImageSnapLink.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "upload-snap-link-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /androidManager/ }, () => ({
          path: "android-manager",
          namespace: "upload-snap-link-fixtures",
        }));
        builder.onResolve({ filter: /\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "upload-snap-link-fixtures",
        }));
        builder.onLoad({ filter: /.*/, namespace: "upload-snap-link-fixtures" }, ({ path: importPath }) => ({
          loader: "js",
          contents: importPath === "runtime"
            ? `
              const root = { text: "", desc: "", clickable: false, bounds: [0, 0, 1080, 2400], resourceId: "", className: "Root" };
              const editorNodes = [root, { ...root, text: "Send To", clickable: true }];
              let currentNodes = [
                ...editorNodes,
                { ...root, text: "More", desc: "More tools", clickable: true, bounds: [900, 120, 1020, 240] },
              ];
              export const center = node => ({
                x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
              });
              export const dump = async () => ({ nodes: currentNodes });
              export const tapNode = async (_context, node, action) => {
                globalThis.__uploadSnapLinkTest.nodeTaps.push({ label: node.text, action });
                return true;
              };
              export const shortResourceId = node => node.resourceId.split("/").pop();
              export const waitForSnapchatPageSettle = async () => {
                globalThis.__uploadSnapLinkTest.settleCount++;
                return 5000;
              };
              globalThis.__uploadSnapLinkTest.resetEditor = () => { currentNodes = [
                ...editorNodes,
                { ...root, text: "More", desc: "More tools", clickable: true, bounds: [900, 120, 1020, 240] },
              ]; };
              globalThis.__uploadSnapLinkTest.setLinkEditor = () => {
                currentNodes = [root, {
                  ...root,
                  className: "android.widget.EditText",
                  resourceId: "com.snapchat.android:id/attachment-editor-text-field",
                  focused: true,
                }];
              };
              globalThis.__uploadSnapLinkTest.setPreview = () => { currentNodes = [root]; };
            `
            : `
              globalThis.__uploadSnapLinkTest = {
                navigationIds: [],
                typedTexts: [],
                taps: [],
                nodeTaps: [],
                settleCount: 0,
                keyboardAfterSearch: false,
                foregroundPackage: "com.snapchat.android",
                setLinkEditor: null,
                setPreview: null,
                resetEditor: null,
                reset() {
                  this.navigationIds.length = 0;
                  this.typedTexts.length = 0;
                  this.taps.length = 0;
                  this.nodeTaps.length = 0;
                  this.settleCount = 0;
                  this.keyboardAfterSearch = false;
                  this.foregroundPackage = "com.snapchat.android";
                  this.resetEditor();
                },
              };
              export const tapCalibratedNavigationControl = async (_serial, control) => {
                globalThis.__uploadSnapLinkTest.navigationIds.push(control);
                globalThis.__uploadSnapLinkTest.setLinkEditor();
                return { x: 15, y: 25 };
              };
              export const typeViaSavedCalibrationMap = async (_serial, text) => {
                globalThis.__uploadSnapLinkTest.typedTexts.push(text);
                return { available: true, ok: true, fatal: false, missing: [] };
              };
              export const tapCalibratedKeyboardKey = async (_serial, key) => {
                if (key === "enter" && !globalThis.__uploadSnapLinkTest.keyboardAfterSearch) {
                  globalThis.__uploadSnapLinkTest.setPreview();
                }
                return true;
              };
              export const isKeyboardShown = async () => globalThis.__uploadSnapLinkTest.keyboardAfterSearch;
              export const getForegroundPackage = async () => globalThis.__uploadSnapLinkTest.foregroundPackage;
              export const tap = async (_serial, x, y) => {
                globalThis.__uploadSnapLinkTest.taps.push({ x, y });
              };
            `,
        }));
      },
    }],
  });

  const helper = await import(pathToFileURL(outfile).href);
  const state = globalThis.__uploadSnapLinkTest;
  const logs = [];
  const context = {
    serial: "test-phone",
    onLog: message => logs.push(message),
    onProgress: () => {},
    sleep: async () => {},
    effectiveTypingProfile: () => ({}),
  };

  assert.equal(await helper.attachImageSnapLink(context, "https://example.com/story"), true);
  assert.deepEqual(state.navigationIds, ["snapchatClickPaperclip"],
    "Upload a Snap uses the existing Paperclip calibration, not an Attach Link calibration");
  assert.deepEqual(state.typedTexts, ["https://example.com/story"]);
  assert.deepEqual(state.taps, [{ x: 540, y: 2170 }],
    "Attach to Snap uses the same bottom-center preview action as Upload a Video");
  assert.deepEqual(state.nodeTaps, [],
    "Upload a Snap must not tap More again after Crop already expanded the toolbar");
  assert.equal(state.settleCount, 3);
  assert(logs.some(message => message.includes("More chevron was already tapped before Crop") &&
    message.includes("Click Paperclip point directly")),
  "Upload a Snap should go straight from the crop confirmation to the calibrated Paperclip action");
  assert(logs.some(message => message.includes("tapping Attach to Snap at the bottom-center preview button")));

  state.reset();
  state.keyboardAfterSearch = true;
  logs.length = 0;
  assert.equal(await helper.attachImageSnapLink(context, "https://example.com/story"), false);
  assert.deepEqual(state.taps, [], "a still-visible keyboard must block the bottom-center Attach to Snap tap");
  assert(logs.some(message => message.includes("keyboard is still visible") &&
    message.includes("not tapping Attach to Snap")));

  state.reset();
  state.foregroundPackage = "com.android.launcher";
  logs.length = 0;
  assert.equal(await helper.attachImageSnapLink(context, "https://example.com/story"), false);
  assert.deepEqual(state.taps, [], "leaving Snapchat after Enter/Search must block the Attach to Snap tap");
  assert(logs.some(message => message.includes("left Snapchat in the background")));

  const androidManagerSource = await fs.readFile(path.join(apiRoot, "src/mobile/androidManager.ts"), "utf8");
  const mobilePageSource = await fs.readFile(path.resolve(apiRoot, "../dannys-bot/src/pages/MobilePage.tsx"), "utf8");
  const uploadSnapSource = await fs.readFile(path.join(apiRoot, "src/mobile/hst/snapchat/tools/uploadSnap.ts"), "utf8");
  for (const obsoleteId of ["snapchatUploadSnapAttachLink", "snapchatUploadSnapSendTo"]) {
    assert(!androidManagerSource.includes(`"${obsoleteId}"`), `${obsoleteId} is removed from device calibrations`);
    assert(!mobilePageSource.includes(`id: "${obsoleteId}"`), `${obsoleteId} is removed from Mirror Controls`);
    assert(!uploadSnapSource.includes(`"${obsoleteId}"`), `${obsoleteId} is not required by Upload a Snap`);
  }
  assert(uploadSnapSource.includes('findLabeledControl(state.nodes, "my story public")'));
  assert(uploadSnapSource.includes('findLabeledControl(state.nodes, "my story friends only")'));

  console.log("PASS: Upload a Snap goes directly from Crop to Paperclip and uses Video's preview/send controls.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
