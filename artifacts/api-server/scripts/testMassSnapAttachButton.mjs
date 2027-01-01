import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mass-snap-attach-button-"));
try {
  const bundlePath = path.join(tempDirectory, "mass-snap-attach-button.mjs");
  await build({
    entryPoints: [
      path.join(workspaceRoot, "artifacts/api-server/src/mobile/hst/snapchat/navigation/massSnapAttachButton.ts"),
    ],
    outfile: bundlePath,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { scanMassSnapAttachButton } = await import(pathToFileURL(bundlePath).href);

  function makeImage() {
    const width = 720;
    const height = 1600;
    const pixels = new Uint8Array(width * height * 3);
    return { width, height, channels: 3, pixels };
  }

  function drawButton(image, y, [red, green, blue]) {
    const x1 = 234;
    const x2 = 486;
    const y2 = y + 36;
    for (let row = y; row < y2; row++) {
      for (let column = x1; column < x2; column++) {
        const pixel = (row * image.width + column) * image.channels;
        image.pixels[pixel] = red;
        image.pixels[pixel + 1] = green;
        image.pixels[pixel + 2] = blue;
      }
    }
  }

  const yellowScreenshot = makeImage();
  drawButton(yellowScreenshot, 800, [254, 252, 0]);
  const yellowResult = scanMassSnapAttachButton(yellowScreenshot);
  assert.equal(yellowResult.count, 1, "a yellow button above the open keyboard is recognized");
  assert.equal(yellowResult.match.color, "yellow");
  assert.deepEqual(yellowResult.match.bounds, [234, 800, 486, 836]);
  assert.deepEqual(yellowResult.match.point, { x: 360, y: 818 });

  const blueScreenshot = makeImage();
  drawButton(blueScreenshot, 1300, [20, 130, 255]);
  const blueResult = scanMassSnapAttachButton(blueScreenshot);
  assert.equal(blueResult.count, 1, "the existing blue button variant remains recognized");
  assert.equal(blueResult.match.color, "blue");

  const ambiguousScreenshot = makeImage();
  drawButton(ambiguousScreenshot, 800, [254, 252, 0]);
  drawButton(ambiguousScreenshot, 1300, [20, 130, 255]);
  const ambiguousResult = scanMassSnapAttachButton(ambiguousScreenshot);
  assert.equal(ambiguousResult.match, undefined, "multiple button-shaped controls remain fail-closed");
  assert.equal(ambiguousResult.count, 2);

  const nonButtonScreenshot = makeImage();
  drawButton(nonButtonScreenshot, 800, [200, 40, 180]);
  const nonButtonResult = scanMassSnapAttachButton(nonButtonScreenshot);
  assert.equal(nonButtonResult.match, undefined, "unrecognized colors are never tapped");
  assert.equal(nonButtonResult.count, 0);

  console.log("PASS: Mass Snap detects blue or yellow Attach to Snap buttons and still rejects ambiguity.");
} finally {
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
