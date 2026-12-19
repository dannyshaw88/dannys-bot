import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const browserSessionSource = await fs.readFile(
  new URL("../src/instagram/browserSession.ts", import.meta.url),
  "utf8",
);
assert.match(browserSessionSource, /attachGoogleChromeDmVideo\(/,
  "the Send DMs flow must click Attach Media and select the saved video through the chooser");
const videoSelectionIndex = browserSessionSource.indexOf("await attachGoogleChromeDmVideo(");
const videoWaitIndex = browserSessionSource.indexOf("await waitForGoogleChromeDmFixedDelay(20,", videoSelectionIndex);
const sendLookupIndex = browserSessionSource.indexOf(
  'findGoogleChromeDmControl, { timeout: 5_000, polling: 100 }, composer, "send"',
  videoWaitIndex,
);
assert.ok(videoSelectionIndex >= 0 && videoWaitIndex > videoSelectionIndex && sendLookupIndex > videoWaitIndex,
  "select the saved video, wait 20 seconds, and then look for the live Send control");
assert.doesNotMatch(browserSessionSource, /inspectGoogleChromeDmVideoDraft/,
  "do not block Send on the file input retaining a file after Facebook consumes it");
assert.doesNotMatch(browserSessionSource.slice(videoSelectionIndex, sendLookupIndex), /15_000/,
  "do not insert the previous 15-second file-input confirmation between attachment and Send");
const sendClickIndex = browserSessionSource.indexOf("await sendElement.click()");
const sendProbeIndex = browserSessionSource.indexOf('await captureWorkflowProbe("send-clicked")', sendClickIndex);
const outgoingConfirmationIndex = browserSessionSource.indexOf(
  "waiting for the outgoing ${outgoingContent}",
  sendClickIndex,
);
assert.ok(sendClickIndex >= 0 && sendProbeIndex > sendClickIndex && outgoingConfirmationIndex > sendProbeIndex,
  "probe and confirm delivery immediately after Send without adding a post-Send wait");
assert.doesNotMatch(browserSessionSource.slice(sendClickIndex, outgoingConfirmationIndex), /waitForGoogleChromeDmFixedDelay/,
  "the 20-second holds apply before Send, not after it");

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
  findGoogleChromeDmControl,
  findGoogleChromeDmAttachFileControl,
  inspectGoogleChromeDmSentVideo,
} = controls;
for (const fn of [
  findGoogleChromeDmControl,
  findGoogleChromeDmAttachFileControl,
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
  const send = makeNode({ "aria-label": "Send" });
  const panel = {
    parentElement: null,
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "button,[role='button']"
        ? [attach, send]
        : [],
  };
  composer.parentElement = panel;
  globalThis.document = { querySelectorAll: () => [composer] };
  assert.equal(findGoogleChromeDmAttachFileControl(composer), attach,
    "find the live attachment control by its label inside the composer panel");
  assert.equal(findGoogleChromeDmControl(composer, "send"), send,
    "find the blue chevron's accessible Send control inside the same composer panel");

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

  const close = makeNode({ "aria-label": "Close chat" });
  const video = makeNode();
  panel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'][role='textbox'],textarea") return [composer];
    if (selector === "button,[role='button']") return [close];
    if (selector.startsWith("div,span,p,a")) return [];
    if (selector === "video") return [video];
    return [];
  };
  globalThis.document = { querySelectorAll: () => [composer] };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), true,
    "confirm a video element inside the same chat panel");
  panel.querySelectorAll = selector => {
    if (selector === "[contenteditable='true'][role='textbox'],textarea") return [composer];
    if (selector === "button,[role='button']") return [close];
    return [];
  };
  assert.equal(inspectGoogleChromeDmSentVideo("repeat-me.mp4"), false,
    "do not confirm a sent video when no attachment is rendered");
  console.log("PASS: Google Chrome finds the recipient's attachment and Send controls and confirms sent video state.");
} finally {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = oldGetComputedStyle;
}
