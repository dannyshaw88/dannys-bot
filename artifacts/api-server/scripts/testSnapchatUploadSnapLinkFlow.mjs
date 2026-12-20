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
              let screenWidth = 1080;
              let screenHeight = 2460;
              const makeRoot = () => ({
                text: "", desc: "", clickable: false, bounds: [0, 0, screenWidth, screenHeight],
                resourceId: "", className: "Root",
              });
              const rect = bounds => "[" + bounds[0] + "," + bounds[1] + "][" + bounds[2] + "," + bounds[3] + "]";
              const makeSnapTreeXml = (dy = 0) => {
                const sx = screenWidth / 1080;
                const sy = screenHeight / 2460;
                const scaled = bounds => bounds.map((value, index) =>
                  Math.round(value * (index % 2 === 0 ? sx : sy)));
                const gap = globalThis.__uploadSnapLinkTest.layoutGap ?? 0;
                const card = scaled([103, 971, 978, 1158]);
                const image = scaled([103, 971, 290, 1158]);
                const content = scaled([290, 971, 978, 1158]);
                const title = scaled([290, 972, 978, 1106]);
                const host = scaled([290, 1106, 499, 1157]);
                card[1] += dy; card[3] += dy + gap;
                image[1] += dy; image[3] += dy;
                content[1] += dy; content[3] += dy + gap;
                title[1] += dy; title[3] += dy;
                host[1] += dy + gap; host[3] += dy + gap;
                const textChildren = globalThis.__uploadSnapLinkTest.linkTextVisible
                  ? '<node class="android.widget.TextView" text="Tap to add me on Boundlus @lisa" bounds="' + rect(title) + '"/>' +
                    '<node class="android.widget.TextView" text="boundlus.com" bounds="' + rect(host) + '"/>'
                  : '';
                return '<hierarchy><node class="android.widget.FrameLayout" bounds="' +
                  rect([0, 0, screenWidth, screenHeight]) + '">' +
                  '<node class="android.widget.LinearLayout" bounds="' + rect(card) + '">' +
                  '<node class="android.widget.FrameLayout" bounds="' + rect(image) + '">' +
                  '<node class="android.widget.ImageView" bounds="' + rect(image) + '"/>' +
                  '</node><node class="android.view.ViewGroup" bounds="' + rect(content) + '">' +
                  textChildren + '</node></node></node></hierarchy>';
              };
              const makeLinkNodes = (dy = 0) => {
                const sx = screenWidth / 1080;
                const sy = screenHeight / 2460;
                const scaled = bounds => bounds.map((value, index) =>
                  Math.round(value * (index % 2 === 0 ? sx : sy)));
                const base = { desc: "", clickable: false, resourceId: "com.snapchat.android:id/0_resource_name_obfuscated",
                  className: "android.widget.TextView", packageName: "com.snapchat.android",
                  focusable: false, focused: false, selected: false, visibleToUser: true };
                const titleBounds = scaled([290, 972, 978, 1106]);
                const hostBounds = scaled([290, 1106, 499, 1157]);
                const cardBounds = scaled([103, 971, 978, 1158]);
                const textGroupBounds = scaled([290, 971, 978, 1158]);
                const layoutGap = globalThis.__uploadSnapLinkTest.layoutGap ?? 0;
                titleBounds[1] += dy;
                titleBounds[3] += dy;
                hostBounds[1] += dy + layoutGap;
                hostBounds[3] += dy + layoutGap;
                cardBounds[1] += dy;
                cardBounds[3] += dy + layoutGap;
                textGroupBounds[1] += dy;
                textGroupBounds[3] += dy + layoutGap;
                return [
                  { ...base, text: "", className: "android.widget.FrameLayout", bounds: cardBounds },
                  { ...base, text: "", className: "android.view.ViewGroup", bounds: textGroupBounds },
                  ...(globalThis.__uploadSnapLinkTest.linkTextVisible ? [
                    { ...base, text: "Tap to add me on Boundlus @lisa", bounds: titleBounds },
                    { ...base, text: "boundlus.com", bounds: hostBounds },
                  ] : []),
                ];
              };
              let currentNodes = [
                makeRoot(),
                { ...makeRoot(), text: "Send To", clickable: true },
                { ...makeRoot(), text: "More", desc: "More tools", clickable: true, bounds: [900, 120, 1020, 240] },
              ];
              let currentXml = '<hierarchy><node class="android.widget.FrameLayout" bounds="' +
                rect([0, 0, screenWidth, screenHeight]) + '"/></hierarchy>';
              export const center = node => ({
                x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
              });
              export const dump = async () => ({ nodes: currentNodes, xml: currentXml });
              export const tapNode = async (_context, node, action) => {
                globalThis.__uploadSnapLinkTest.nodeTaps.push({ label: node.text, action });
                return true;
              };
              export const shortResourceId = node => node.resourceId.split("/").pop();
              export const waitForSnapchatPageSettle = async () => {
                globalThis.__uploadSnapLinkTest.settleCount++;
                globalThis.__uploadSnapLinkTest.events.push("settle");
                return 5000;
              };
              globalThis.__uploadSnapLinkTest.resetEditor = () => { currentNodes = [
                makeRoot(),
                { ...makeRoot(), text: "Send To", clickable: true },
                { ...makeRoot(), text: "More", desc: "More tools", clickable: true, bounds: [900, 120, 1020, 240] },
              ]; currentXml = '<hierarchy><node class="android.widget.FrameLayout" bounds="' +
                rect([0, 0, screenWidth, screenHeight]) + '"/></hierarchy>'; };
              globalThis.__uploadSnapLinkTest.getLinkTextNodeCount = () =>
                currentNodes.filter(node => /boundlus|tap to add me on/i.test(node.text)).length;
              globalThis.__uploadSnapLinkTest.setScreenSize = (width, height) => {
                screenWidth = width;
                screenHeight = height;
                globalThis.__uploadSnapLinkTest.screenWidth = width;
                globalThis.__uploadSnapLinkTest.screenHeight = height;
                globalThis.__uploadSnapLinkTest.resetEditor();
              };
              globalThis.__uploadSnapLinkTest.setAttachedLink = (dy = 0) => {
                currentNodes = [makeRoot(), { ...makeRoot(), text: "Send To", clickable: true }, ...makeLinkNodes(dy)];
                currentXml = makeSnapTreeXml(dy);
              };
              globalThis.__uploadSnapLinkTest.setLinkEditor = () => {
                currentNodes = [makeRoot(), {
                  ...makeRoot(),
                  className: "android.widget.EditText",
                  resourceId: "com.snapchat.android:id/attachment-editor-text-field",
                  focused: true,
                }];
                currentXml = '<hierarchy><node class="android.widget.FrameLayout" bounds="' +
                  rect([0, 0, screenWidth, screenHeight]) + '"/></hierarchy>';
              };
              globalThis.__uploadSnapLinkTest.setPreview = () => {
                currentNodes = [makeRoot()];
                currentXml = '<hierarchy><node class="android.widget.FrameLayout" bounds="' +
                  rect([0, 0, screenWidth, screenHeight]) + '"/></hierarchy>';
              };
            `
            : `
              globalThis.__uploadSnapLinkTest = {
                navigationIds: [],
                typedTexts: [],
                taps: [],
                 swipes: [],
                 events: [],
                nodeTaps: [],
                keyboardKeys: [],
                settleCount: 0,
                screenWidth: 1080,
                screenHeight: 2400,
                missingAttachButton: false,
                swipeMovesLink: true,
                layoutGap: 0,
                linkTextVisible: true,
                setLinkEditor: null,
                setPreview: null,
                resetEditor: null,
                setScreenSize: null,
                setAttachedLink: null,
                reset() {
                  this.navigationIds.length = 0;
                  this.typedTexts.length = 0;
                  this.taps.length = 0;
                  this.swipes.length = 0;
                  this.events.length = 0;
                  this.nodeTaps.length = 0;
                  this.keyboardKeys.length = 0;
                  this.settleCount = 0;
                  this.missingAttachButton = false;
                  this.swipeMovesLink = true;
                  this.layoutGap = 0;
                  this.linkTextVisible = true;
                  this.resetEditor();
                },
              };
              export const captureScreenPixels = async () => {
                const width = globalThis.__uploadSnapLinkTest.screenWidth ?? 1080;
                const height = globalThis.__uploadSnapLinkTest.screenHeight ?? 2400;
                const channels = 4;
                const pixels = Buffer.alloc(width * height * channels);
                if (!globalThis.__uploadSnapLinkTest.missingAttachButton) {
                  for (let y = Math.floor(height * 0.875); y < Math.ceil(height * 0.925); y++) {
                    for (let x = Math.floor(width * 0.296); x < Math.ceil(width * 0.704); x++) {
                      const offset = (y * width + x) * channels;
                      pixels[offset] = 20;
                      pixels[offset + 1] = 160;
                      pixels[offset + 2] = 255;
                      pixels[offset + 3] = 255;
                    }
                  }
                }
                return { width, height, channels, pixels };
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
              export const tapCalibratedKeyboardKey = async (_serial, keyName, _onLog, options) => {
                globalThis.__uploadSnapLinkTest.keyboardKeys.push({ keyName, options });
                globalThis.__uploadSnapLinkTest.setPreview();
                return true;
              };
              export const tap = async (_serial, x, y) => {
                globalThis.__uploadSnapLinkTest.taps.push({ x, y });
                globalThis.__uploadSnapLinkTest.events.push("attach");
                globalThis.__uploadSnapLinkTest.setAttachedLink(0);
              };
              export const swipe = async (_serial, x1, y1, x2, y2, durationMs, applyLegacyJitter) => {
                globalThis.__uploadSnapLinkTest.swipes.push({ x1, y1, x2, y2, durationMs, applyLegacyJitter });
                globalThis.__uploadSnapLinkTest.events.push("swipe");
                if (globalThis.__uploadSnapLinkTest.swipeMovesLink) {
                  globalThis.__uploadSnapLinkTest.setAttachedLink(y2 - y1);
                }
              };
            `,
        }));
      },
    }],
  });

  const audienceOutfile = path.join(directory, "find-snap-story-audience.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/findSnapStoryAudienceControl.ts")],
    outfile: audienceOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });

  const helper = await import(pathToFileURL(outfile).href);
  const audienceHelper = await import(pathToFileURL(audienceOutfile).href);
  const state = globalThis.__uploadSnapLinkTest;
  const logs = [];
  const context = {
    serial: "test-phone",
    onLog: message => logs.push(message),
    onProgress: () => {},
    sleep: async () => {},
    effectiveTypingProfile: () => ({}),
  };

  const audienceNode = (text, desc, clickable, bounds, visibleToUser = true) => ({
    text,
    desc,
    clickable,
    bounds,
    visibleToUser,
    resourceId: "",
    className: "",
    packageName: "",
    focusable: false,
    focused: false,
    selected: false,
  });
  const publicRow = audienceNode("", "", true, [0, 100, 500, 180]);
  const publicLabel = audienceNode("My Story", "Public · Friends, followers and everyone", false, [30, 115, 220, 150]);
  const friendsRow = audienceNode("", "", true, [0, 190, 500, 270]);
  const friendsLabel = audienceNode("My Story - Friends only", "Just for friends", false, [30, 205, 260, 240]);
  const audienceNodes = [
    audienceNode("New Friends", "", true, [20, 20, 130, 60]),
    publicRow,
    publicLabel,
    friendsRow,
    friendsLabel,
    audienceNode("My Story - Public", "", true, [0, 300, 500, 380], false),
  ];
  const resourceAudienceNodes = [
    audienceNode("", "", false, [0, 0, 1080, 2400]),
    {
      ...audienceNode("", "", false, [0, 288, 1080, 2398]),
      resourceId: "com.snapchat.android:id/recipient_picker.collection_view",
    },
    audienceNode("Post to...", "", false, [45, 715, 184, 760]),
    {
      ...audienceNode("", "", false, [22, 833, 1058, 971]),
      resourceId: "com.snapchat.android:id/select_recipients_stories_0",
    },
    {
      ...audienceNode("", "", false, [22, 974, 1058, 1112]),
      resourceId: "com.snapchat.android:id/select_recipients_stories_1",
    },
  ];
  assert.equal(
    audienceHelper.findSnapStoryAudienceControl(resourceAudienceNodes, "public"),
    resourceAudienceNodes[4],
    "the textless row 1 resource ID identifies Public from the inspect dump",
  );
  assert.equal(
    audienceHelper.findSnapStoryAudienceControl(resourceAudienceNodes, "friends"),
    resourceAudienceNodes[3],
    "the textless row 0 resource ID identifies Friends Only from the inspect dump",
  );
  assert.equal(audienceHelper.findSnapStoryAudienceControl(audienceNodes, "public"), publicRow,
    "the Public row is found when its accessibility text includes extra audience description");
  assert.equal(audienceHelper.findSnapStoryAudienceControl(audienceNodes, "friends"), friendsRow,
    "Friends Only is found without mistaking the Public row's 'Friends, followers' description");
  assert.equal(audienceHelper.findSnapStoryAudienceControl([
    audienceNode("My Story - Public", "", true, [0, 300, 500, 380], false),
  ], "public"), undefined, "hidden Public rows are not selected");

  assert.equal(await helper.attachImageSnapLink(context, "https://www.boundlus.com/@lisa"), true);
  assert.deepEqual(state.navigationIds, ["snapchatUploadSnapClickPaperclip"],
    "Upload a Snap uses its own Paperclip calibration, separate from Upload a Video");
  assert.deepEqual(state.typedTexts, ["https://www.boundlus.com/@lisa"]);
  assert.deepEqual(state.keyboardKeys, [{ keyName: "search", options: undefined }],
    "Upload a Snap must press the Search action, not the generic Enter calibration");
  assert.deepEqual(state.taps, [{ x: 540, y: 2160 }],
    "Attach to Snap uses absolute screenshot pixels and does not add the UI root's 227px top offset");
  assert.deepEqual(state.swipes, [{
    x1: 541, y1: 1065, x2: 541, y2: 1565, durationMs: 300, applyLegacyJitter: false,
  }], "after the attach settle, Upload a Snap drags the live link-card container down 500px");
  assert.deepEqual(state.events.slice(-4), ["attach", "settle", "swipe", "settle"],
    "the center drag runs between the two post-attach page-settle waits");
  assert.deepEqual(state.nodeTaps, [],
    "Upload a Snap must not tap More again after Crop already expanded the toolbar");
  assert.equal(state.settleCount, 4);
  assert(logs.some(message => message.includes("More chevron was already tapped before Crop") &&
    message.includes("Upload a Snap Paperclip calibration directly")),
  "Upload a Snap should go straight from the crop confirmation to the calibrated Paperclip action");
  assert(logs.some(message => message.includes("screenshot confirmed the blue Attach to Snap button")));
  assert(logs.some(message => message.includes("verified the attached link sticker moved down 500px")),
    "Upload a Snap verifies the attached sticker moved before continuing");
  assert(logs.some(message => message.includes("500px down (default)")),
    "an unset Upload a Snap drag setting uses 500px");

  state.reset();
  logs.length = 0;
  assert.equal(await helper.attachImageSnapLink(context, "https://www.boundlus.com/@lisa", 320), true);
  assert.equal(state.swipes[0].y2 - state.swipes[0].y1, 320,
    "Upload a Snap uses its per-slot drag distance");
  assert(logs.some(message => message.includes("verified the attached link sticker moved down 320px")));

  state.reset();
  state.setScreenSize(720, 1640);
  state.layoutGap = 70;
  state.linkTextVisible = false;
  logs.length = 0;
  assert.equal(await helper.attachImageSnapLink(context, "https://www.boundlus.com/@lisa"), true,
    "Upload a Snap finds and drags the link container on a second screen with its text nodes omitted");
  assert.deepEqual(state.taps, [{ x: 360, y: 1476 }],
    "Attach to Snap is detected using the live 720x1640 screenshot");
  assert.equal(state.getLinkTextNodeCount(), 0,
    "the smaller-screen fixture omits both link title and URL accessibility nodes");
  assert.deepEqual(state.swipes, [{
    x1: 361, y1: 745, x2: 361, y2: 1245, durationMs: 300, applyLegacyJitter: false,
  }], "the container drag uses live hierarchy bounds on a smaller screen without title/URL nodes");

  state.reset();
  state.swipeMovesLink = false;
  logs.length = 0;
  assert.equal(await helper.attachImageSnapLink(context, "https://www.boundlus.com/@lisa"), false,
    "Upload a Snap stops when the one requested drag does not move the link");
  assert.equal(state.swipes.length, 1, "a failed link drag is not retried");
  assert(logs.some(message => message.includes("requested 500px downward move was not confirmed")),
    "a failed move is logged and Send To remains unopened");

  state.reset();
  state.missingAttachButton = true;
  logs.length = 0;
  assert.equal(await helper.attachImageSnapLink(context, "https://www.boundlus.com/@lisa"), false,
    "Upload a Snap stops rather than tapping when the blue Attach to Snap control is absent");
  assert.deepEqual(state.taps, [], "no Attach to Snap tap is sent when the live screenshot has no matching button");
  assert(logs.some(message => message.includes("not visually confirmed after Search") && message.includes("matches=0")),
    "a missing Attach to Snap button is logged with the live screenshot scan result");

  const androidManagerSource = await fs.readFile(path.join(apiRoot, "src/mobile/androidManager.ts"), "utf8");
  const mobilePageSource = await fs.readFile(path.resolve(apiRoot, "../dannys-bot/src/pages/MobilePage.tsx"), "utf8");
  const uploadSnapSource = await fs.readFile(path.join(apiRoot, "src/mobile/hst/snapchat/tools/uploadSnap.ts"), "utf8");
  const uploadSnapLinkSource = await fs.readFile(path.join(apiRoot, "src/mobile/hst/snapchat/navigation/attachImageSnapLink.ts"), "utf8");
  const uploadVideoLinkSource = await fs.readFile(path.join(apiRoot, "src/mobile/hst/snapchat/navigation/attachSnapLink.ts"), "utf8");
  for (const obsoleteId of ["snapchatUploadSnapAttachLink", "snapchatUploadSnapSendTo"]) {
    assert(!androidManagerSource.includes(`"${obsoleteId}"`), `${obsoleteId} is removed from device calibrations`);
    assert(!mobilePageSource.includes(`id: "${obsoleteId}"`), `${obsoleteId} is removed from Mirror Controls`);
    assert(!uploadSnapSource.includes(`"${obsoleteId}"`), `${obsoleteId} is not required by Upload a Snap`);
  }
  assert(uploadSnapSource.includes('findSnapStoryAudienceControl(state.nodes, "public")'));
  assert(uploadSnapSource.includes('findSnapStoryAudienceControl(state.nodes, "friends")'));
  assert(
    uploadSnapSource.indexOf('findSnapStoryAudienceControl(state.nodes, "public")') <
    uploadSnapSource.indexOf('findSnapStoryAudienceControl(state.nodes, "friends")'),
    "Public must be selected before the Friends Only fallback",
  );
  assert(androidManagerSource.includes('"snapchatUploadSnapClickPaperclip"'),
    "the device calibration map accepts Upload a Snap's Paperclip point");
  assert(mobilePageSource.includes('id: "snapchatUploadSnapClickPaperclip"'),
    "Mirror Controls exposes Upload a Snap's separate Paperclip calibration");
  assert(uploadSnapLinkSource.includes('"snapchatUploadSnapClickPaperclip"'),
    "Upload a Snap uses its own Paperclip calibration");
  assert(uploadVideoLinkSource.includes('"snapchatClickPaperclip"'),
    "Upload a Video keeps its existing Paperclip calibration");
  assert(!uploadVideoLinkSource.includes('"snapchatUploadSnapClickPaperclip"'),
    "Upload a Video does not use Upload a Snap's Paperclip calibration");
  assert.match(uploadSnapLinkSource, /tapCalibratedKeyboardKey\(\s*context\.serial,\s*"search"/);
  assert.match(uploadVideoLinkSource, /tapCalibratedKeyboardKey\(\s*context\.serial,\s*"search"/);
  assert.doesNotMatch(uploadSnapLinkSource, /tapCalibratedKeyboardKey\(\s*context\.serial,\s*"enter"/);
  assert.doesNotMatch(uploadVideoLinkSource, /tapCalibratedKeyboardKey\(\s*context\.serial,\s*"enter"/);

  console.log("PASS: Upload a Snap goes directly from Crop to Paperclip and uses Video's preview/send controls.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
