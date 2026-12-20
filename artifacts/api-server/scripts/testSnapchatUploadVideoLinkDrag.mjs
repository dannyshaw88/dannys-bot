import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-upload-video-link-drag-"));
const outfile = path.join(directory, "attach-video-link.mjs");

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/attachSnapLink.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "upload-video-link-drag-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /androidManager/ }, () => ({
          path: "android-manager",
          namespace: "upload-video-link-drag-fixtures",
        }));
        builder.onResolve({ filter: /\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "upload-video-link-drag-fixtures",
        }));
        builder.onLoad({ filter: /.*/, namespace: "upload-video-link-drag-fixtures" }, ({ path: importPath }) => ({
          loader: "js",
          contents: importPath === "runtime"
            ? `
              let currentNodes;
              let currentXml;
              const makeRoot = () => ({
                text: "", desc: "", clickable: false, bounds: [0, 0, 1080, 2460],
                resourceId: "", className: "android.widget.FrameLayout", visibleToUser: true,
              });
              const makeUrlEditor = (focused = false) => {
                currentNodes = [makeRoot(), {
                  ...makeRoot(), text: "", className: "android.widget.EditText",
                  resourceId: "com.snapchat.android:id/attachment-editor-text-field", focused,
                  bounds: [100, 300, 980, 420],
                }];
                currentXml = '<hierarchy><node class="android.widget.FrameLayout" bounds="[0,0][1080,2460]"/></hierarchy>';
              };
              const makeCardXml = (dy = 0) => {
                const card = [103, 971 + dy, 978, 1158 + dy];
                const image = [103, 971 + dy, 290, 1158 + dy];
                const content = [290, 971 + dy, 978, 1158 + dy];
                const rect = bounds => "[" + bounds[0] + "," + bounds[1] + "][" + bounds[2] + "," + bounds[3] + "]";
                return '<hierarchy><node class="android.widget.FrameLayout" bounds="[0,0][1080,2460]">' +
                  '<node class="android.widget.LinearLayout" bounds="' + rect(card) + '">' +
                  '<node class="android.widget.FrameLayout" bounds="' + rect(image) + '">' +
                  '<node class="android.widget.ImageView" bounds="' + rect(image) + '"/>' +
                  '</node><node class="android.view.ViewGroup" bounds="' + rect(content) + '"/>' +
                  '</node></node></hierarchy>';
              };
              const makeAttachedCard = (dy = 0) => {
                currentNodes = [makeRoot(), {
                  ...makeRoot(), text: "Send To", clickable: true, bounds: [900, 2200, 1060, 2300],
                }];
                currentXml = makeCardXml(dy);
              };
              globalThis.__uploadVideoLinkDragTest = {
                events: [], navigationIds: [], typedUrls: [], keyboardKeys: [], taps: [], swipes: [],
                nodeActions: [], settleLabels: [], swipeMovesContainer: true,
                reset() {
                  this.events.length = 0;
                  this.navigationIds.length = 0;
                  this.typedUrls.length = 0;
                  this.keyboardKeys.length = 0;
                  this.taps.length = 0;
                  this.swipes.length = 0;
                  this.nodeActions.length = 0;
                  this.settleLabels.length = 0;
                  this.swipeMovesContainer = true;
                  currentNodes = [
                    makeRoot(),
                    { ...makeRoot(), text: "Send To", clickable: true, bounds: [900, 2200, 1060, 2300] },
                    { ...makeRoot(), text: "", desc: "More tools", clickable: true,
                      resourceId: "com.snapchat.android:id/more", bounds: [920, 190, 1010, 280] },
                  ];
                  currentXml = '<hierarchy><node class="android.widget.FrameLayout" bounds="[0,0][1080,2460]"/></hierarchy>';
                },
                setUrlEditor: makeUrlEditor,
                setAttachedCard: makeAttachedCard,
              };
              globalThis.__uploadVideoLinkDragTest.reset();
              export const center = node => ({
                x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
              });
              export const dump = async () => ({ nodes: currentNodes, xml: currentXml });
              export const shortResourceId = node => node.resourceId.split("/").pop();
              export const tapNode = async (_context, node, action) => {
                globalThis.__uploadVideoLinkDragTest.nodeActions.push(action);
                if (action === "focus the Snapchat link text field") makeUrlEditor(true);
                return true;
              };
              export const waitForSnapchatPageSettle = async (_context, label) => {
                globalThis.__uploadVideoLinkDragTest.events.push("settle");
                globalThis.__uploadVideoLinkDragTest.settleLabels.push(label);
                return 5750;
              };
            `
            : `
              export const isKeyboardShown = async () => false;
              export const tapCalibratedNavigationControl = async (_serial, control) => {
                globalThis.__uploadVideoLinkDragTest.navigationIds.push(control);
                globalThis.__uploadVideoLinkDragTest.setUrlEditor(false);
                return { x: 22, y: 33 };
              };
              export const typeViaSavedCalibrationMap = async (_serial, text) => {
                globalThis.__uploadVideoLinkDragTest.typedUrls.push(text);
                return { available: true, ok: true, fatal: false, missing: [] };
              };
              export const tapCalibratedKeyboardKey = async (_serial, keyName) => {
                globalThis.__uploadVideoLinkDragTest.keyboardKeys.push(keyName);
                return true;
              };
              export const tap = async (_serial, x, y) => {
                globalThis.__uploadVideoLinkDragTest.taps.push({ x, y });
                globalThis.__uploadVideoLinkDragTest.events.push("attach");
                globalThis.__uploadVideoLinkDragTest.setAttachedCard(0);
              };
              export const swipe = async (_serial, x1, y1, x2, y2, durationMs, applyLegacyJitter) => {
                globalThis.__uploadVideoLinkDragTest.swipes.push({ x1, y1, x2, y2, durationMs, applyLegacyJitter });
                globalThis.__uploadVideoLinkDragTest.events.push("swipe");
                if (globalThis.__uploadVideoLinkDragTest.swipeMovesContainer) {
                  globalThis.__uploadVideoLinkDragTest.setAttachedCard(y2 - y1);
                }
              };
            `,
        }));
      },
    }],
  });

  const helper = await import(pathToFileURL(outfile).href);
  const state = globalThis.__uploadVideoLinkDragTest;
  const logs = [];
  const context = {
    serial: "test-video-phone",
    onLog: message => logs.push(message),
    sleep: async () => {},
    effectiveTypingProfile: () => ({}),
    onProgress: () => {},
  };

  assert.equal(await helper.attachSnapLink(context, "https://www.boundlus.com/@lisa"), true);
  assert.deepEqual(state.navigationIds, ["snapchatClickPaperclip"],
    "Upload a Video keeps its own Paperclip calibration");
  assert.deepEqual(state.typedUrls, ["https://www.boundlus.com/@lisa"]);
  assert.deepEqual(state.keyboardKeys, ["search"]);
  assert.deepEqual(state.swipes, [{
    x1: 541, y1: 1065, x2: 541, y2: 1565, durationMs: 300, applyLegacyJitter: false,
  }], "Upload a Video drags the live link-card container down exactly 500px");
  assert.deepEqual(state.events.slice(-4), ["attach", "settle", "swipe", "settle"],
    "the verified drag happens after attaching and settling the link card");
  assert(logs.some(message => message.includes("Upload a Video: verified the attached link sticker moved down 500px")));
  assert(logs.some(message => message.includes("500px down (default)")),
    "an unset Upload a Video drag setting uses 500px");

  state.reset();
  logs.length = 0;
  assert.equal(await helper.attachSnapLink(context, "https://www.boundlus.com/@lisa", 275), true);
  assert.equal(state.swipes[0].y2 - state.swipes[0].y1, 275,
    "Upload a Video uses its per-slot drag distance");
  assert(logs.some(message => message.includes("verified the attached link sticker moved down 275px")));

  state.reset();
  state.swipeMovesContainer = false;
  logs.length = 0;
  assert.equal(await helper.attachSnapLink(context, "https://www.boundlus.com/@lisa"), false,
    "Upload a Video stops when the one requested drag does not move the card");
  assert.equal(state.swipes.length, 1, "a failed drag is not retried");
  assert(logs.some(message => message.includes("requested 500px downward move was not confirmed")));

  console.log("PASS: Upload a Video drags the live link-card container down 500px and verifies movement.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
