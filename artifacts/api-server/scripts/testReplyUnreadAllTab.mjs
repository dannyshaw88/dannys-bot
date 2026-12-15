import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "reply-unread-all-tab-"));
try {
  const outfile = path.join(directory, "all-tab.mjs");
  await build({
    entryPoints: [path.join(root, "src/mobile/hst/snapchat/navigation/openAllChatsTab.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    plugins: [{
      name: "runtime-stub",
      setup(builder) {
        builder.onResolve({ filter: /\/runtime$/ }, () => ({ path: "runtime", namespace: "test" }));
        builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents: "export const shortResourceId = node => node.resourceId.split('/').pop() ?? node.resourceId;",
          loader: "js",
        }));
      },
    }],
  });
  const { findAllChatsTab } = await import(pathToFileURL(outfile).href);
  const node = (resourceId, text, bounds) => ({
    resourceId, text, desc: "", bounds, clickable: false,
  });
  const allTab = node("com.snapchat.android:id/list-picker-pill-all", "", [22, 291, 126, 390]);
  const unreadTab = node("com.snapchat.android:id/list-picker-pill-Unread", "", [126, 291, 368, 390]);
  assert.equal(findAllChatsTab([unreadTab, allTab], 2460), allTab);
  assert.equal(findAllChatsTab([unreadTab], 2460), undefined);
  assert.equal(findAllChatsTab([
    unreadTab,
    allTab,
    node("list-picker-pill-all", "", [22, 400, 126, 500]),
  ], 2460), undefined, "ambiguous live All targets must fail closed");
  assert.equal(findAllChatsTab([
    unreadTab,
    node("", "All", [30, 300, 110, 380]),
  ], 2460)?.text, "All", "a live label fallback should locate the adjacent All filter");

  const source = await fs.readFile(path.join(root, "src/mobile/hst/snapchat/tools/replyUnreadChats.ts"), "utf8");
  assert(source.includes('tapNode(context, allTab, "open the All chat filter", 0, true, "All chats list")'));
  assert(!source.includes("Android Back did not restore the all-chats list"));
  console.log("PASS: select the exact live All filter beside Unread and tap it once; no Back navigation.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
