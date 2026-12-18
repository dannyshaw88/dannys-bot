import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const browserSessionSource = await fs.readFile(
  new URL("../src/instagram/browserSession.ts", import.meta.url),
  "utf8",
);
assert.match(browserSessionSource, /attachGoogleChromeDmVideo\(/,
  "the Send DMs flow must click Attach Media and select the saved video through the chooser");
assert.match(browserSessionSource, /findGoogleChromeDmControl, \{ timeout: 15_000, polling: 100 \}, composer, "send"/,
  "wait for Send in the selected recipient's composer after video selection");
assert.match(browserSessionSource, /sendElement\.click\(\{ delay: 100 \}\)/,
  "dispatch a deliberate mouse click on the located Send control");
assert.doesNotMatch(browserSessionSource, /inspectGoogleChromeDmVideoDraft/,
  "video readiness checks must not stop the required Send click");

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
  findGoogleChromeDmControl,
  inspectGoogleChromeDmSentVideo,
} = controls;
for (const fn of [
  findGoogleChromeDmAttachFileControl,
  findGoogleChromeDmControl,
  inspectGoogleChromeDmSentVideo,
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
  tagName: "DIV",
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
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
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
  panel.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer]
    : selector === "button,[role='button']"
      ? [tooltipAttach]
      : [];
  assert.equal(findGoogleChromeDmAttachFileControl(composer), tooltipAttach,
    "find the attachment control when Facebook labels a child tooltip rather than the button");

  const duplicateAttach = makeNode({ "aria-label": "Attach a file" });
  panel.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer]
    : selector === "button,[role='button']"
      ? [attach, duplicateAttach]
      : [];
  assert.equal(findGoogleChromeDmAttachFileControl(composer), false,
    "do not choose an ambiguous attachment button");

  const sendButton = makeNode();
  const sendTooltip = makeNode({ title: "Press Enter to send" });
  sendButton.querySelectorAll = selector => selector === "[aria-label],[title],[data-tooltip-content]"
    ? [sendTooltip] : [];
  const attachButton = makeNode({ "aria-label": "Attach a file" });
  const secondaryEditor = makeNode();
  const sendSurface = {
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer, secondaryEditor]
      : selector === "button,[role='button']" ? [sendButton, attachButton] : [],
  };
  composer.parentElement = sendSurface;
  assert.equal(findGoogleChromeDmControl(composer, "send"), sendButton,
    "find the Send tooltip nested inside its button even with Facebook's extra visible editor");
  sendSurface.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer, secondaryEditor]
    : selector === "button,[role='button']"
      ? [sendButton, attachButton, makeNode({ title: "Attach a file" })] : [];
  assert.equal(findGoogleChromeDmControl(composer, "send"), null,
    "do not guess between ambiguous Attach controls when another editor is visible");

  const close = makeNode({ "aria-label": "Close chat" });
  const sentSend = makeNode({ "aria-label": "Send" });
  const sentAttach = makeNode({ "aria-label": "Attach a file" });
  const draftVideo = makeNode();
  draftVideo.tagName = "VIDEO";
  const outgoingVideo = makeNode();
  outgoingVideo.tagName = "VIDEO";
  const footer = {
    parentElement: null,
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "button,[role='button']" ? [sentSend, sentAttach] : [],
    contains: node => [composer, sentSend, sentAttach, draftVideo].includes(node),
  };
  const panelVideoNodes = [draftVideo];
  const chatPanel = {
    querySelectorAll: selector => {
      if (selector === "[contenteditable='true'][role='textbox'],textarea") return [composer];
      if (selector === "button,[role='button']") return [close, sentSend, sentAttach];
      if (selector.startsWith("div,span,p,a")) return [];
      if (selector === "video") return panelVideoNodes;
      return [];
    },
  };
  footer.parentElement = chatPanel;
  composer.parentElement = footer;
  globalThis.document = { querySelectorAll: () => [composer] };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), false,
    "a video still attached beside the Send control is not a sent message");
  panelVideoNodes.push(outgoingVideo);
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), true,
    "confirm the outgoing video outside the composer");
  panelVideoNodes.splice(0);
  chatPanel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'][role='textbox'],textarea") return [composer];
    if (selector === "button,[role='button']") return [close, sentSend, sentAttach];
    return [];
  };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), false,
    "do not confirm a sent video when no attachment is rendered");
  console.log("PASS: Google Chrome clicks Send after file selection without auto-closing on the draft preview.");
} finally {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = oldGetComputedStyle;
}
