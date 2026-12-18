import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const browserSessionSource = await fs.readFile(
  new URL("../src/instagram/browserSession.ts", import.meta.url),
  "utf8",
);
assert.match(browserSessionSource, /attachGoogleChromeDmVideo\(/,
  "the Send DMs flow must click Attach Media and select the saved video through the chooser");
const attachmentConfirmedAt = browserSessionSource.indexOf("the selected video is present in the recipient's composer");
const composerOpenedAt = browserSessionSource.indexOf("recipient-specific composer confirmed");
const captionEntryAt = browserSessionSource.indexOf("if (message) {", composerOpenedAt);
const attachActionAt = browserSessionSource.indexOf("attachGoogleChromeDmVideo(", captionEntryAt);
const settleWaitAt = browserSessionSource.indexOf("waiting 30 seconds immediately after video attachment");
const sendClickAt = browserSessionSource.indexOf("clicking Send in the matching conversation", settleWaitAt);
assert(composerOpenedAt >= 0 && captionEntryAt > composerOpenedAt &&
  attachActionAt > captionEntryAt &&
  attachmentConfirmedAt > attachActionAt && settleWaitAt > attachmentConfirmedAt &&
  sendClickAt > settleWaitAt,
"the order must be open composer, enter any caption, attach/confirm video, wait 30 seconds, then Send");

const result = await build({
  entryPoints: [new URL("../src/instagram/googleChromeDmControls.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const { outputFiles } = result;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`;
const controls = await import(moduleUrl);
const {
  findGoogleChromeDmAttachFileControl,
  inspectGoogleChromeDmSentVideo,
  inspectGoogleChromeDmVideoDraft,
} = controls;
for (const fn of [
  findGoogleChromeDmAttachFileControl,
  inspectGoogleChromeDmSentVideo,
  inspectGoogleChromeDmVideoDraft,
]) {
  assert.equal(typeof new Function(`return (${fn.toString()})`)(), "function",
    "page-evaluated functions must remain self-contained after serialization");
}

const chooserBuild = await build({
  entryPoints: [new URL("../src/instagram/googleChromeDmFileChooser.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const chooserModuleUrl = `data:text/javascript;base64,${Buffer.from(chooserBuild.outputFiles[0].text).toString("base64")}`;
const { attachGoogleChromeDmVideo } = await import(chooserModuleUrl);
const calls = [];
const stages = [];
const listeners = new Map();
const fakeSession = {
  on: (event, listener) => listeners.set(event, listener),
  off: (event, listener) => {
    if (listeners.get(event) === listener) listeners.delete(event);
  },
  send: async (method, params) => {
    calls.push({ method, params });
    return {};
  },
  detach: async () => { calls.push({ method: "detach" }); },
};
let attachClicked = false;
await attachGoogleChromeDmVideo(
  { createCDPSession: async () => fakeSession },
  {
    click: async () => {
      const interceptEnabled = calls.some(call =>
        call.method === "Page.setInterceptFileChooserDialog" && call.params?.enabled === true,
      );
      assert.equal(interceptEnabled, true, "intercept the chooser before clicking Attach Media");
      attachClicked = true;
      listeners.get("Page.fileChooserOpened")?.({ backendNodeId: 77, mode: "selectSingle" });
    },
  },
  "C:\\Videos\\repeat-me.mp4",
  stage => stages.push(stage),
);
assert.equal(attachClicked, true);
assert.deepEqual(
  calls.find(call => call.method === "DOM.setFileInputFiles"),
  {
    method: "DOM.setFileInputFiles",
    params: { backendNodeId: 77, files: ["C:\\Videos\\repeat-me.mp4"] },
  },
  "select the saved PC file on the exact input Facebook opened");
assert.equal(calls.some(call =>
  call.method === "Page.setInterceptFileChooserDialog" && call.params?.enabled === false,
), true, "release chooser interception after the file has been selected");
assert.ok(stages.includes("chooser-opened"));
assert.ok(stages.includes("saved-file-selected"));

const oldDocument = globalThis.document;
const oldGetComputedStyle = globalThis.getComputedStyle;
const visibleStyle = { display: "block", visibility: "visible" };
const makeNode = (labels = {}) => ({
  disabled: false,
  isConnected: true,
  innerText: "",
  textContent: "",
  style: visibleStyle,
  parentElement: null,
  querySelectorAll: () => [],
  getAttribute: name => labels[name] ?? null,
  getBoundingClientRect: () => ({ width: 24, height: 24, right: 24, bottom: 24 }),
});

try {
  globalThis.getComputedStyle = () => visibleStyle;

  const composer = makeNode();
  const attach = makeNode({ title: "Attach a file up to 25 MB" });
  const panel = {
    parentElement: null,
    querySelectorAll: selector => selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']"
      ? [composer]
      : selector === "button,[role='button']"
        ? [attach]
        : [],
  };
  composer.parentElement = panel;
  globalThis.document = { querySelectorAll: () => [composer] };
  assert.equal(findGoogleChromeDmAttachFileControl(composer), attach,
    "find the live attachment control by its label inside the composer panel");

  const tooltipAttach = makeNode();
  const tooltip = makeNode({ title: "Attach a file up to 25 MB" });
  tooltipAttach.querySelectorAll = () => [tooltip];
  panel.querySelectorAll = selector => selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']"
    ? [composer]
    : selector === "button,[role='button']"
      ? [tooltipAttach]
      : [];
  assert.equal(findGoogleChromeDmAttachFileControl(composer), tooltipAttach,
    "find the attachment control when Facebook labels a child tooltip rather than the button");

  const duplicateAttach = makeNode({ "aria-label": "Attach a file" });
  panel.querySelectorAll = selector => selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']"
    ? [composer]
    : selector === "button,[role='button']"
      ? [attach, duplicateAttach]
      : [];
  assert.equal(findGoogleChromeDmAttachFileControl(composer), false,
    "do not choose an ambiguous attachment button");

  const selectedFile = { name: "repeat-me.mp4" };
  const fileInput = { files: [selectedFile] };
  const closeButton = makeNode({ "aria-label": "Close chat" });
  const preview = makeNode();
  composer.getBoundingClientRect = () => ({ left: 0, right: 300, top: 460, bottom: 490, width: 300, height: 30 });
  preview.getBoundingClientRect = () => ({ left: 20, right: 100, top: 370, bottom: 450, width: 80, height: 80 });
  panel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']") return [composer];
    if (selector === "button,[role='button']") return [closeButton];
    if (selector === "input[type='file']") return [fileInput];
    if (selector === "img,video,[role='img']") return [preview];
    return [];
  };
  globalThis.document = {
    querySelectorAll: selector => selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']"
      ? [composer, makeNode(), makeNode(), makeNode(), makeNode()]
      : selector === "input[type='file']" ? [fileInput] : [],
  };
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), true);
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "different.mp4"), false);
  fileInput.files = [];
  globalThis.document = {
    querySelectorAll: selector => selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']"
      ? [composer, makeNode(), makeNode(), makeNode(), makeNode()]
      : selector === "input[type='file']" ? [{ files: [] }] : [],
  };
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), true,
    "confirm Facebook's rendered attachment preview after it clears the file input");
  preview.getBoundingClientRect = () => ({ left: 20, right: 100, top: 50, bottom: 100, width: 80, height: 80 });
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), false,
    "do not mistake a distant profile/chat image for the queued attachment");

  const close = makeNode({ "aria-label": "Close chat" });
  const video = makeNode();
  panel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']") return [composer];
    if (selector === "button,[role='button']") return [close];
    if (selector.startsWith("div,span,p,a")) return [];
    if (selector === "video") return [video];
    return [];
  };
  globalThis.document = { querySelectorAll: () => [composer] };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), true,
    "confirm a video element inside the same chat panel");
  panel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'],[role='textbox'],textarea,input[type='text']") return [composer];
    if (selector === "button,[role='button']") return [close];
    return [];
  };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), false,
    "do not confirm a sent video when no attachment is rendered");
  console.log("PASS: Google Chrome locates the recipient's file control and confirms selected/sent video state.");
} finally {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = oldGetComputedStyle;
}
