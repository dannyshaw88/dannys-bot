import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const browserSessionSource = await fs.readFile(
  new URL("../src/instagram/browserSession.ts", import.meta.url),
  "utf8",
);
assert.match(browserSessionSource, /videoInput\.uploadFile\(options\.videoPath\)/,
  "send the saved video through the live file input directly");
assert.doesNotMatch(browserSessionSource, /chooser\.accept\(\[options\.videoPath\]\)/,
  "do not open a native file chooser to select the saved video");
assert.doesNotMatch(browserSessionSource, /recipientPage\.once\("filechooser"/,
  "do not click through Facebook's native file chooser in the DM attachment flow");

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
  diagnoseGoogleChromeDmVideoFileInputs,
  findGoogleChromeDmAttachFileControl,
  findGoogleChromeDmVideoFileInput,
  inspectGoogleChromeDmSentVideo,
  inspectGoogleChromeDmVideoDraft,
} = controls;
for (const fn of [
  diagnoseGoogleChromeDmVideoFileInputs,
  findGoogleChromeDmAttachFileControl,
  findGoogleChromeDmVideoFileInput,
  inspectGoogleChromeDmSentVideo,
  inspectGoogleChromeDmVideoDraft,
]) {
  assert.equal(typeof new Function(`return (${fn.toString()})`)(), "function",
    "page-evaluated functions must remain self-contained after serialization");
}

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

  const videoInput = makeNode({ accept: "image/*,video/*" });
  videoInput.type = "file";
  globalThis.document = {
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "input[type='file']"
        ? [videoInput]
        : [],
  };
  assert.equal(findGoogleChromeDmVideoFileInput(composer), videoInput,
    "select the unique file input that accepts video without opening a chooser");
  const imageOnlyInput = makeNode({ accept: "image/*" });
  globalThis.document = {
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "input[type='file']"
        ? [videoInput, imageOnlyInput]
        : [],
  };
  assert.equal(findGoogleChromeDmVideoFileInput(composer), videoInput,
    "ignore unrelated image-only inputs");
  globalThis.document = {
    querySelectorAll: selector => selector === "[contenteditable='true'][role='textbox'],textarea"
      ? [composer]
      : selector === "input[type='file']"
        ? [videoInput, makeNode({ accept: "video/*" })]
        : [],
  };
  assert.equal(findGoogleChromeDmVideoFileInput(composer), false,
    "refuse to upload when multiple file inputs accept video");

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
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "repeat-me.mp4"), true);
  assert.equal(inspectGoogleChromeDmVideoDraft(composer, "different.mp4"), false);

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
  console.log("PASS: Google Chrome locates the recipient's file control and confirms selected/sent video state.");
} finally {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = oldGetComputedStyle;
}
