import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";

const browserSessionSource = await fs.readFile(
  new URL("../src/instagram/browserSession.ts", import.meta.url),
  "utf8",
);
assert.match(browserSessionSource, /recipientPage\.off\("filechooser", chooserListener\)/,
  "file chooser cleanup must use Puppeteer's supported off() API");
assert.doesNotMatch(browserSessionSource, /recipientPage as any\)\.removeListener\("filechooser"/,
  "do not call the unavailable removeListener() API on Puppeteer Page");
assert.match(browserSessionSource, /file chooser accepted/,
  "the debug log must confirm the browser accepted the selected file");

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
