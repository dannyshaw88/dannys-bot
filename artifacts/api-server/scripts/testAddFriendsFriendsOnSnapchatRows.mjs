import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "add-friends-section-rows-"));

try {
  const helperPath = path.join(temp, "add-friends-scroll.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/scrollAddFriendsListOneSlot.ts")],
    outfile: helperPath,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "parser-only-device-stubs",
      setup(builder) {
        builder.onResolve({ filter: /^\.\.\/\.\.\/\.\.\/androidManager$/ }, () => ({
          path: "androidManager",
          namespace: "parser-only-device-stubs",
        }));
        builder.onResolve({ filter: /^\.\.\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "parser-only-device-stubs",
        }));
        builder.onLoad({ filter: /.*/, namespace: "parser-only-device-stubs" }, ({ path: stub }) => ({
          contents: stub === "androidManager"
            ? "export const captureScreenPixels = async () => { throw new Error('Not used by row parser test'); }; export const swipe = async () => { throw new Error('Not used by row parser test'); };"
            : "export const center = node => ({ x: Math.round((node.bounds[0] + node.bounds[2]) / 2), y: Math.round((node.bounds[1] + node.bounds[3]) / 2) }); export const shortResourceId = node => node.resourceId.split('/').pop() ?? node.resourceId; export const dump = async () => { throw new Error('Not used by row parser test'); };",
          loader: "js",
        }));
      },
    }],
  });
  const { findFriendsRows, contactNameInRow } = await import(pathToFileURL(helperPath).href);
  const node = (id, label, bounds, className = "android.widget.TextView") => ({
    text: label,
    desc: label,
    resourceId: `com.snapchat.android:id/${id}`,
    className,
    packageName: "com.snapchat.android",
    clickable: false,
    focusable: true,
    focused: false,
    selected: false,
    bounds,
  });
  const makeSnapshot = ({ includeFindFriendsHeading }) => {
    const nodes = [
      node("add_friends_title", "Add friends", [240, 70, 480, 120]),
    ];
    if (includeFindFriendsHeading) {
      nodes.push(node("section-title", "Find friends", [20, 230, 360, 270]));
      nodes.push(node("action-button", "All contacts", [500, 230, 700, 270], "android.widget.Button"));
    }
    nodes.push(
      node("section-title", "Friends On Snapchat", [20, 390, 430, 430]),
      node("action-button", "All contacts", [500, 390, 700, 430], "android.widget.Button"),
    );
    const names = ["5am Call", "Abbie", "Abot Ainsley Ian Keeler"];
    names.forEach((name, index) => {
      const top = 450 + index * 130;
      nodes.push(
        node("scu-friend-cell", "", [20, top, 700, top + 120], "android.view.View"),
        node("result-title", name, [150, top + 20, 470, top + 55]),
        node("result-reason", "IN MY CONTACTS", [150, top + 58, 420, top + 85]),
        node("scu_search_action_button", "Add", [530, top + 25, 680, top + 85], "android.widget.Button"),
      );
    });
    nodes.push(
      node("section-title", "Invite to Snapchat", [20, 900, 430, 940]),
      node("scu-friend-cell", "", [20, 950, 700, 1070], "android.view.View"),
      node("result-title", "Invite-only contact", [150, 970, 470, 1005]),
      node("scu_search_action_button", "Invite", [530, 975, 680, 1035], "android.widget.Button"),
    );
    return nodes;
  };
  const expectedNames = ["5am Call", "Abbie", "Abot Ainsley Ian Keeler"];

  for (const includeFindFriendsHeading of [false, true]) {
    const nodes = makeSnapshot({ includeFindFriendsHeading });
    const rows = findFriendsRows(nodes);
    const names = rows.map(row => contactNameInRow(nodes, row));
    assert.deepEqual(
      names,
      expectedNames,
      "Friends On Snapchat uses scu-friend-cell rows, even when an All contacts control is visible.",
    );

    const addButtons = nodes.filter(node =>
      node.resourceId.split("/").at(-1) === "scu_search_action_button" &&
      /^add$/i.test((node.text || node.desc).trim()),
    );
    const matchedNames = addButtons.map(button => {
      const y = (button.bounds[1] + button.bounds[3]) / 2;
      const row = rows.find(candidate => y >= candidate.bounds[1] && y <= candidate.bounds[3]);
      return row ? contactNameInRow(nodes, row) : "";
    }).filter(Boolean);
    assert.deepEqual(matchedNames, expectedNames, "Each live Add control must map to its own contact row.");
  }

  console.log("PASS: Friends On Snapchat scu-friend-cell rows match their live Add controls, with or without the Find friends heading.");
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
