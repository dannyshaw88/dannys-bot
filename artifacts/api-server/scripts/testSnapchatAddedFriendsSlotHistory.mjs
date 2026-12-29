import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-added-slot-history-"));
process.env.EQUINOX_DATA_DIR = path.join(directory, "data");

try {
  const outfile = path.join(directory, "addedFriendSlotHistory.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/tools/addedFriendSlotHistory.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [{
      name: "isolated-db",
      setup(builder) {
        builder.onResolve({ filter: /storage$/ }, () => ({ path: "db", namespace: "test" }));
        builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents: "export const sqlite = { name: '/tmp/test.db' };",
          loader: "js",
        }));
      },
    }],
  });
  const history = await import(pathToFileURL(outfile).href);
  const slotOne = "stable-slot-one";
  const slotTwo = "stable-slot-two";
  const source = index => index % 2 === 0 ? "Add Friends" : "Accept Friends";
  for (let index = 0; index < 205; index++) {
    history.appendSnapchatAddedFriendSlotHistory(slotOne, {
      displayName: `Friend ${index}`,
      source: source(index),
      addedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    });
  }
  history.appendSnapchatAddedFriendSlotHistory(slotTwo, {
    displayName: "Other slot friend",
    source: "Add Friends",
    addedAt: new Date().toISOString(),
  });

  const slotOneExport = history.exportSnapchatAddedFriendSlotHistory(slotOne);
  const slotOneLines = slotOneExport.trimEnd().split("\n");
  assert.equal(slotOneLines[0], "# ISO timestamp | Tool | Display name");
  assert.equal(slotOneLines.length, 201, "The export contains a header and only the latest 200 names.");
  assert.match(slotOneLines[1], /Friend 5$/);
  assert.match(slotOneLines.at(-1), /Friend 204$/);
  assert(!slotOneExport.includes("Other slot friend"), "One slot cannot export another slot's names.");

  const slotTwoExport = history.exportSnapchatAddedFriendSlotHistory(slotTwo);
  assert(slotTwoExport.includes("Other slot friend"));
  assert(!slotTwoExport.includes("Friend 204"), "Slot histories remain separated by stable slot ID.");
  assert.equal(
    history.exportSnapchatAddedFriendSlotHistory("empty-slot"),
    "# ISO timestamp | Tool | Display name\n",
    "An empty slot still downloads a correctly formatted text file.",
  );
  console.log("PASS: Added export uses the requested slot's stable ID, keeps the latest 200 records, and preserves the shared text format.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
