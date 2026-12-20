import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-link-drag-setting-"));
const outfile = path.join(tempDirectory, "snapchat-settings.mjs");

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/settings/snapchat/index.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });

  const { snapchatToolsSettingsSchema } = await import(pathToFileURL(outfile).href);
  const defaults = snapchatToolsSettingsSchema.parse({});
  assert.equal(defaults.uploadSnap.linkCardDragPixels, null);
  assert.equal(defaults.uploadVideo.linkCardDragPixels, null);

  for (const tool of ["uploadSnap", "uploadVideo"]) {
    assert.equal(
      snapchatToolsSettingsSchema.parse({ [tool]: { linkCardDragPixels: 9999 } })[tool].linkCardDragPixels,
      9999,
      `${tool} accepts the maximum four-digit drag value`,
    );
    assert.equal(
      snapchatToolsSettingsSchema.parse({ [tool]: { linkCardDragPixels: null } })[tool].linkCardDragPixels,
      null,
      `${tool} preserves an empty value for the 500px runtime default`,
    );
    assert.throws(
      () => snapchatToolsSettingsSchema.parse({ [tool]: { linkCardDragPixels: 10000 } }),
      `${tool} rejects values above 9999px`,
    );
    assert.throws(
      () => snapchatToolsSettingsSchema.parse({ [tool]: { linkCardDragPixels: 0 } }),
      `${tool} rejects a zero-pixel drag`,
    );
  }

  console.log("PASS: Snapchat link-card drag settings default to blank, accept 1–9999px, and reject out-of-range values.");
} finally {
  await fs.rm(tempDirectory, { recursive: true, force: true });
}
