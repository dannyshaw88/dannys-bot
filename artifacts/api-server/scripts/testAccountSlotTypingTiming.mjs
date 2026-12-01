import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const route = await fs.readFile(path.join(root, "src/routes/mobile.ts"), "utf8");
const section = route
  .split('app.post("/api/mobile/devices/:serial/input/type-calibrated"')[1]
  .split("// Keep phone-number validation")[0];
assert.match(section, /android\.inputText\(serial, input\.text\)/);
assert.doesNotMatch(section, /typeViaSavedCalibrationMap|effectiveTypingProfile/);
const handlerText = section.slice(section.indexOf("async"), section.lastIndexOf("});") + 1);
const { code } = await transform(`const handler = ${handlerText};`, { loader: "ts" });
const logs = [];
let response;
const calls = [];
const handler = new Function("inputTextSchema", "p", "android", `${code}; return handler;`)(
  { parse: value => value }, () => "TEST_ONLY",
  { inputText: async (serial, text) => calls.push({ serial, text }) },
);
await handler({ body: { text: "dummy-secret" }, log: { info: message => logs.push(message) } },
  { json: value => { response = value; }, status: () => { throw new Error("Unexpected failed response"); } });
assert.deepEqual(calls, [{ serial: "TEST_ONLY", text: "dummy-secret" }]);
assert.deepEqual(response, { ok: true, method: "uiautomator2" });
assert(logs.some(line => line.includes("characterCount=12")));
assert(logs.every(line => !line.includes("dummy-secret")));
console.log("PASS: account-slot typing uses UiAutomator2 and does not log entered text.");
