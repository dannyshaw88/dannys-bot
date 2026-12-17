import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  entryPoints: [new URL("../src/instagram/googleChromeDmPayload.ts", import.meta.url).pathname],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const { outputFiles } = result;
const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`;
const payload = await import(moduleUrl);

assert.deepEqual(payload.normalizeGoogleChromeDmMessages(["  Hello  ", "   "], ""), ["Hello"]);
assert.deepEqual(payload.normalizeGoogleChromeDmMessages([], "  Legacy caption  "), ["Legacy caption"]);
assert.deepEqual(payload.normalizeGoogleChromeDmMessages(["  "], ""), []);
assert.equal(payload.hasGoogleChromeDmSendContent([], "/local/video.mp4"), true,
  "a saved video alone is sendable");
assert.equal(payload.hasGoogleChromeDmSendContent(["Caption"], undefined), true,
  "a caption alone is sendable");
assert.equal(payload.hasGoogleChromeDmSendContent([], undefined), false,
  "an empty caption with no video is not sendable");

console.log("PASS: Google Chrome accepts video-only payloads and rejects empty sends.");
