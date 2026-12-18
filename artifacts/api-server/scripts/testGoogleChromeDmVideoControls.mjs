import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const browserSessionSource = await fs.readFile(
  new URL("../src/instagram/browserSession.ts", import.meta.url),
  "utf8",
);
assert.match(browserSessionSource, /attachGoogleChromeDmVideo\(/,
  "the Send DMs flow must click Attach Media and select the saved video through the chooser");
assert.match(browserSessionSource, /waitAtRandomCheckpoint\(10, 15, "after selecting the saved video"\)/,
  "the Send DMs flow must let Facebook load the selected video before checking readiness");
assert.match(browserSessionSource, /timeout: 30_000, polling: 200/,
  "the Send DMs flow must allow the loaded video preview time to appear");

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

  const selectedFile = { name: "repeat-me.mp4" };
  const fileInput = { files: [selectedFile] };
  globalThis.document = {
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "input[type='file']"
        ? [fileInput]
        : [],
  };
  const send = makeNode({ "aria-label": "Send" });
  const preview = makeNode();
  preview.tagName = "IMG";
  preview.complete = true;
  preview.naturalWidth = 320;
  preview.naturalHeight = 180;
  preview.src = "blob:messenger-video-preview";
  preview.getBoundingClientRect = () => ({ width: 160, height: 90, right: 160, bottom: 90 });
  const progress = makeNode({ role: "progressbar" });
  const sendPanel = {
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "button,[role='button']" ? [send]
        : selector === "img,video,canvas,[role='img']" ? [preview]
          : selector === "[role='progressbar'],progress,[aria-busy='true']" ? []
            : selector === "[aria-label],[title],[role='status']" ? [] : [],
  };
  composer.parentElement = sendPanel;
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), true,
    "accept a loaded video preview beside the exact Send control");

  sendPanel.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer]
    : selector === "button,[role='button']" ? [send]
      : selector === "img,video,canvas,[role='img']" ? []
        : selector === "[role='progressbar'],progress,[aria-busy='true']" ? []
          : selector === "[aria-label],[title],[role='status']" ? [] : [];
  const inputOnlyDiagnostics = inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4", true);
  assert.equal(inputOnlyDiagnostics.ready, false,
    "a selected file input and enabled Send button alone are not proof the preview loaded");
  assert.equal(inputOnlyDiagnostics.matchingFileInputs, 1);
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "different.mp4"), false);

  sendPanel.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer]
    : selector === "button,[role='button']" ? [send]
      : selector === "img,video,canvas,[role='img']" ? [preview]
        : selector === "[role='progressbar'],progress,[aria-busy='true']" ? [progress]
          : selector === "[aria-label],[title],[role='status']" ? [progress] : [];
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), false,
    "wait while Facebook reports an active upload progress indicator");
  sendPanel.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer]
    : selector === "button,[role='button']" ? [send]
      : selector === "img,video,canvas,[role='img']" ? [preview]
        : selector === "[role='progressbar'],progress,[aria-busy='true']" ? []
          : selector === "[aria-label],[title],[role='status']" ? [] : [];
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), true,
    "accept the loaded preview after upload progress clears");

  const like = makeNode({ "aria-label": "Send a like" });
  sendPanel.querySelectorAll = selector => selector === "[contenteditable='true'][role='textbox'],textarea"
    ? [composer]
    : selector === "button,[role='button']" ? [like]
      : selector === "img,video,canvas,[role='img']" ? [preview]
        : selector === "[role='progressbar'],progress,[aria-busy='true']" ? []
          : selector === "[aria-label],[title],[role='status']" ? [] : [];
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), false,
    "do not mistake the empty-composer Like button for a sendable attachment");

  const close = makeNode({ "aria-label": "Close chat" });
  const composerAttach = makeNode({ "aria-label": "Attach a file" });
  const draftVideo = makeNode();
  draftVideo.tagName = "VIDEO";
  const outgoingVideo = makeNode();
  outgoingVideo.tagName = "VIDEO";
  const footer = {
    parentElement: null,
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "button,[role='button']" ? [send, composerAttach] : [],
    contains: node => [composer, send, composerAttach, draftVideo].includes(node),
  };
  const panelVideoNodes = [draftVideo];
  const chatPanel = {
    parentElement: null,
    querySelectorAll: selector => {
      if (selector === "[contenteditable='true'][role='textbox'],textarea") return [composer];
      if (selector === "button,[role='button']") return [close, send, composerAttach];
      if (selector.startsWith("div,span,p,a")) return [];
      if (selector === "video") return panelVideoNodes;
      return [];
    },
  };
  footer.parentElement = chatPanel;
  composer.parentElement = footer;
  globalThis.document = { querySelectorAll: () => [composer] };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), false,
    "do not treat the video still attached in the composer as a sent message");
  panelVideoNodes.push(outgoingVideo);
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), true,
    "confirm a video rendered outside the composer in the same chat");
  panelVideoNodes.splice(0);
  chatPanel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'][role='textbox'],textarea") return [composer];
    if (selector === "button,[role='button']") return [close, send, attach];
    return [];
  };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), false,
    "do not confirm a sent video when no attachment is rendered");
  console.log("PASS: Google Chrome waits for a loaded video preview and confirms only outgoing video.");
} finally {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = oldGetComputedStyle;
}
