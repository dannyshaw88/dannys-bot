import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-upload-snap-extras-"));
const outfile = path.join(directory, "caption-helper.mjs");

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/addImageSnapCaption.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "upload-snap-caption-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /androidManager/ }, () => ({
          path: "android-manager",
          namespace: "upload-snap-caption-fixtures",
        }));
        builder.onResolve({ filter: /\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "upload-snap-caption-fixtures",
        }));
        builder.onLoad({ filter: /.*/, namespace: "upload-snap-caption-fixtures" }, ({ path: importPath }) => ({
          loader: "js",
          contents: importPath === "runtime"
            ? `
              export const center = node => ({
                x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
              });
              export const dump = async () => ({
                nodes: [{ text: "Send To", desc: "", clickable: true, bounds: [0, 0, 20, 20], resourceId: "", className: "" }],
              });
            `
            : `
              let keyboardOpen = false;
              let shouldCalibrationFail = false;
              globalThis.__uploadSnapCaptionTest = {
                calibrationIds: [],
                typedTexts: [],
                setCalibrationFailure(value) { shouldCalibrationFail = value; },
                reset() {
                  this.calibrationIds.length = 0;
                  this.typedTexts.length = 0;
                  keyboardOpen = false;
                  shouldCalibrationFail = false;
                },
              };
              export const isKeyboardShown = async () => keyboardOpen;
              export const tapCalibratedNavigationControl = async (_serial, control) => {
                globalThis.__uploadSnapCaptionTest.calibrationIds.push(control);
                if (shouldCalibrationFail) throw new Error("missing test calibration");
                keyboardOpen = true;
                return { x: 12, y: 34 };
              };
              export const typeViaSavedCalibrationMap = async (_serial, text) => {
                globalThis.__uploadSnapCaptionTest.typedTexts.push(text);
                return { available: true, ok: true, fatal: false, missing: [] };
              };
              export const tapCalibratedKeyboardKey = async () => true;
            `,
        }));
      },
    }],
  });

  const helper = await import(pathToFileURL(outfile).href);
  const state = globalThis.__uploadSnapCaptionTest;

  const messages = [];
  const context = {
    serial: "test-phone",
    onLog: message => messages.push(message),
    sleep: async () => {},
    effectiveTypingProfile: () => ({}),
    onProgress: () => {},
  };

  assert.equal(await helper.addImageSnapCaption(context, "image caption"), true);
  assert.deepEqual(state.calibrationIds, ["snapchatUploadSnapClickText"]);
  assert.deepEqual(state.typedTexts, ["image caption"]);
  assert(messages.some(message => message.includes("caption entered")));

  state.reset();
  const originalRandom = Math.random;
  Math.random = () => 0.99;
  try {
    assert.equal(
      await helper.addImageSnapCaption(context, "Take a {photo|snap} of [sunset|sunrise]"),
      true,
    );
  } finally {
    Math.random = originalRandom;
  }
  assert.deepEqual(state.typedTexts, ["Take a snap of sunrise"],
    "Upload a Snap resolves both curly-brace and square-bracket spintax before typing");

  state.reset();
  state.setCalibrationFailure(true);
  messages.length = 0;
  assert.equal(await helper.addImageSnapCaption(context, "caption must not be typed"), false);
  assert.deepEqual(state.calibrationIds, ["snapchatUploadSnapClickText"]);
  assert.deepEqual(state.typedTexts, []);
  assert(messages.some(message => message.includes("is not calibrated")));

  const source = await fs.readFile(path.join(apiRoot, "src/mobile/hst/snapchat/navigation/addImageSnapCaption.ts"), "utf8");
  assert(source.includes('"snapchatUploadSnapClickText"'), "Upload a Snap must use its separate text calibration");
  assert(!source.includes('"snapchatClickText"'), "Upload a Snap must not reuse Upload a Video's Text calibration");

  console.log("PASS: Upload a Snap caption uses its own calibrated Text control and keeps failures closed.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
