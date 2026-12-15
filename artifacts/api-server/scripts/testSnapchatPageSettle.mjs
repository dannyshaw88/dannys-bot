import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-page-settle-"));
const originalRandom = Math.random;

try {
  const outfile = path.join(directory, "runtime.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/runtime.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "page-settle-dependencies",
      setup(builder) {
        builder.onResolve({ filter: /^\.{1,2}\// }, args => ({
          path: args.path,
          namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("androidManager")
            ? "export async function dumpUi(){return ''}; export async function tap(){}; export function widget(){};"
            : importPath.endsWith("dismissIncomingCall")
              ? "export async function dismissIncomingCallIfPresent(_context,state){return state};"
              : "export function decodeXmlText(value){return value};",
          loader: "js",
        }));
      },
    }],
  });
  const runtime = await import(pathToFileURL(outfile).href);
  const randomValues = [0, 0.5, 0.999999];
  Math.random = () => randomValues.shift();
  assert.equal(runtime.randomSnapchatPageSettleMs(), 5_000);
  assert.equal(runtime.randomSnapchatPageSettleMs(), 6_250);
  assert.equal(runtime.randomSnapchatPageSettleMs(), 7_500);

  const waits = [];
  const logs = [];
  Math.random = () => 0.999999;
  const actual = await runtime.waitForSnapchatPageSettle({
    sleep: async (milliseconds, mode) => waits.push({ milliseconds, mode }),
    onLog: message => logs.push(message),
  }, "Discover viewer");
  assert.equal(actual, 7_500);
  assert.deepEqual(waits, [{ milliseconds: 7_500, mode: "exact" }]);
  assert(logs.some(message => message.includes("7500ms") && message.includes("Discover viewer")));
  console.log("PASS: Snapchat page settle waits are random whole milliseconds from 5000 through 7500.");
} finally {
  Math.random = originalRandom;
  await fs.rm(directory, { recursive: true, force: true });
}
