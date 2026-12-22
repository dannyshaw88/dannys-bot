import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workspaceRoot = path.resolve(apiRoot, "../..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "mass-snap-recipients-"));
const outfile = path.join(directory, "recipients.mjs");
globalThis.__massSnapRecipientTest = { state: null, events: [] };

function parseInspectDump(source) {
  const nodes = [];
  for (const line of source.split(/\r?\n/)) {
    const attrsStart = line.indexOf("attrs=");
    if (attrsStart < 0) continue;
    let attrs;
    try {
      attrs = JSON.parse(line.slice(attrsStart + "attrs=".length));
    } catch {
      continue;
    }
    const bounds = attrs.bounds?.match(/-?\d+/g)?.map(Number);
    if (!bounds || bounds.length !== 4) continue;
    nodes.push({
      text: attrs.text ?? "",
      desc: attrs["content-desc"] ?? "",
      resourceId: attrs["resource-id"] ?? "",
      className: attrs.class ?? "",
      packageName: attrs.package ?? "",
      bounds,
      clickable: attrs.clickable === "true",
      focusable: attrs.focusable === "true",
      scrollable: attrs.scrollable === "true",
      visibleToUser: attrs["visible-to-user"] !== "false",
      selected: attrs.selected === "true",
    });
  }
  return { nodes, xml: "" };
}

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/massSnapRecipients.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "mass-snap-recipients-test-stubs",
      setup(builder) {
        builder.onResolve({ filter: /androidManager/ }, () => ({
          path: "android",
          namespace: "mass-snap-recipients-test",
        }));
        builder.onResolve({ filter: /\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "mass-snap-recipients-test",
        }));
        builder.onLoad({ filter: /.*/, namespace: "mass-snap-recipients-test" }, ({ path: importPath }) => ({
          loader: "js",
          contents: importPath === "android"
            ? `
              export const swipe = async () => globalThis.__massSnapRecipientTest.events.push("swipe");
              export const tap = async () => globalThis.__massSnapRecipientTest.events.push("android-tap");
              export const tapCalibratedNavigationControl = async () => {
                globalThis.__massSnapRecipientTest.events.push("send-tap");
                return { x: 390, y: 580 };
              };
            `
            : `
              export const center = node => ({
                x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
              });
              export const dump = async () => globalThis.__massSnapRecipientTest.state;
              export const shortResourceId = node => node.resourceId.split("/").pop() ?? node.resourceId;
              export const tapNode = async (_context, _node, action) => {
                globalThis.__massSnapRecipientTest.events.push("recipient-tap");
                const selectedName = String(action).replace(/^select Mass Snap recipient /, "");
                const selectedNode = globalThis.__massSnapRecipientTest.state.nodes.find(node => node.text === selectedName);
                if (selectedNode) selectedNode.selected = true;
                return true;
              };
            `,
        }));
      },
    }],
  });
  const { scanMassSnapRecipientList, selectMassSnapRecipients } = await import(pathToFileURL(outfile).href);
  const first = parseInspectDump(await fs.readFile(
    path.join(workspaceRoot, "attached_assets/equinox-inspect-dump-1797965810568_1797966042942.txt"),
    "utf8",
  ));
  const firstScan = scanMassSnapRecipientList(first);
  assert.equal(firstScan.sectionVisible, true, "the first Inspect capture confirms Recents and Suggested");
  assert(firstScan.scrollNode, "the list is a live scrollable element");
  assert(firstScan.rows.length >= 3, "the first Inspect capture yields multiple recipient rows");
  assert(firstScan.rows.some(row => /mr edison/i.test(row.name)));
  assert(!firstScan.rows.some(row => /my story|friends only|public/i.test(row.name)));
  assert(firstScan.rows.every(row => row.bounds[2] - row.bounds[0] >= 600));

  const second = parseInspectDump(await fs.readFile(
    path.join(workspaceRoot, "attached_assets/equinox-inspect-dump-1797966033607_1797966042942.txt"),
    "utf8",
  ));
  const secondScan = scanMassSnapRecipientList(second, true);
  assert.equal(secondScan.stopReached, true, "the second capture reaches the self/My AI/Contacts boundary");
  assert(secondScan.rows.length >= 2, "the second capture retains eligible Recents and Suggested rows");
  assert(!secondScan.rows.some(row => /\(me\)|^my ai$|^contacts$|saisunee/i.test(row.name)),
    "self, My AI, and Contacts rows are never offered for selection");
  assert(secondScan.rows.every(row =>
    row.bounds[3] <= Math.min(
      ...second.nodes
        .filter(node => /^(?:contacts|we will send your contact this link)/i.test(`${node.text} ${node.desc}`.trim()))
        .map(node => node.bounds[1]),
    ),
  ), "every candidate row stays above the Contacts section");
  const systemUiNoise = {
    text: "",
    desc: "Battery charging, 94 percent.",
    resourceId: "com.android.systemui:id/battery",
    className: "android.widget.LinearLayout",
    packageName: "com.android.systemui",
    bounds: [110, 301, 570, 392],
    visibleToUser: true,
  };
  const noisyScan = scanMassSnapRecipientList({
    ...second,
    nodes: [...second.nodes, systemUiNoise],
  }, true);
  assert.deepEqual(
    noisyScan.rows.map(row => row.name),
    secondScan.rows.map(row => row.name),
    "Android SystemUI status text is not treated as a Snapchat recipient",
  );

  const rowNode = (text, bounds, extra = {}) => ({
    text,
    desc: "",
    resourceId: "",
    className: "android.view.ViewGroup",
    packageName: "com.snapchat.android",
    bounds,
    clickable: true,
    focusable: false,
    scrollable: false,
    visibleToUser: true,
    selected: false,
    ...extra,
  });
  const boundaryState = {
    nodes: [
      rowNode("Send To...", [80, 20, 320, 60]),
      rowNode("Recents and Suggested", [10, 70, 300, 90]),
      rowNode("", [0, 80, 400, 600], { scrollable: true }),
      rowNode("", [0, 130, 400, 190]),
      rowNode("Alice", [50, 145, 180, 170]),
      rowNode("", [0, 220, 400, 280]),
      rowNode("(me)", [50, 235, 180, 260]),
      rowNode("", [0, 290, 400, 350]),
      rowNode("My AI", [50, 305, 180, 330]),
    ],
    xml: "",
  };
  const boundaryScan = scanMassSnapRecipientList(boundaryState);
  assert.equal(boundaryScan.stopReached, true, "a visible self/My AI row marks the stop boundary");
  assert(boundaryScan.rows.some(row => row.name === "Alice"),
    "the synthetic case has an unprocessed recipient above the boundary");
  globalThis.__massSnapRecipientTest.state = boundaryState;
  globalThis.__massSnapRecipientTest.events.length = 0;
  assert.equal(await selectMassSnapRecipients({
    serial: "test-device",
    onLog: () => {},
    sleep: async () => {},
    isAborted: () => false,
  }), true, "the pending recipient is selected before the boundary triggers Send");
  assert.deepEqual(
    globalThis.__massSnapRecipientTest.events,
    ["recipient-tap", "send-tap"],
    "Mass Snap selects the eligible row above self/My AI, then sends without scrolling past the boundary",
  );

  const latest = parseInspectDump(await fs.readFile(
    path.join(workspaceRoot, "attached_assets/equinox-inspect-dump-1797972390577_1797972432018.txt"),
    "utf8",
  ));
  const latestScan = scanMassSnapRecipientList(latest);
  assert.equal(latestScan.sectionVisible, true, "the latest capture confirms Recents and Suggested");
  assert(!latestScan.rows.some(row =>
    /^last snap$/i.test(row.name) || /Joshyy 32 Derby Ends.*Keiran.*Birkey252/i.test(row.name),
  ), "the Last Snap history row and its combined subtitle are never tapped");
  assert(latestScan.rows.some(row => /^keiran$/i.test(row.name)),
    "skipping Last Snap does not skip the next real recipient");
  const recipientSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/navigation/massSnapRecipients.ts"),
    "utf8",
  );
  assert(!recipientSource.includes('"Snapchat recipient row"'),
    "recipient selection does not wait through a full page-navigation settle");

  const massSnapSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/tools/massSnap.ts"),
    "utf8",
  );
  assert.match(massSnapSource, /for \(let press = 1; press <= 2; press\+\+\)/,
    "Mass Snap performs exactly two Android Back presses after sending");
  assert.match(massSnapSource, /Android Back press \$\{press\}\/2/);
  assert.doesNotMatch(massSnapSource, /Android Back three times|press <= 3; press\+\+/);
  assert(!/from\s+["'][^"']*uploadSnap/i.test(massSnapSource),
    "Mass Snap does not import Upload a Snap's tool flow");
  assert(!/findSnapStoryAudienceControl|My Story - (?:Public|Friends)/i.test(massSnapSource),
    "Mass Snap does not use the Story audience selector");
  const androidManagerSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/androidManager.ts"),
    "utf8",
  );
  const mobilePageSource = await fs.readFile(
    path.resolve(apiRoot, "../dannys-bot/src/pages/MobilePage.tsx"),
    "utf8",
  );
  assert(androidManagerSource.includes('"snapchatMassSnapSend"'),
    "the per-device navigation calibration accepts Mass Snap Send");
  assert(mobilePageSource.includes('id: "snapchatMassSnapSend", app: "Snapchat", label: "Mass Snap Send"'),
    "Mirror Controls exposes a Snapchat calibration titled Mass Snap Send");
  assert(recipientSource.includes('"snapchatMassSnapSend"'),
    "Mass Snap uses the saved Mass Snap Send point");
  assert.match(recipientSource, /tapCalibratedNavigationControl\(\s*context\.serial,\s*"snapchatMassSnapSend"/);
  assert.match(recipientSource, /Mass Snap stopped: Mass Snap Send is not calibrated for this device/);
  assert.doesNotMatch(recipientSource, /screenWidth \* 0\.92|screenHeight \* 0\.9|send_to_send_button/,
    "Mass Snap has no guessed coordinate or accessibility fallback for its final Send tap");
  assert(
    recipientSource.indexOf("const pending = scan.rows.find") <
      recipientSource.indexOf("if (scan.stopReached)"),
    "pending Recents and Suggested rows are selected before the stop boundary ends scanning",
  );

  console.log(
    `PASS: parsed all attached Snapchat Inspect captures; ` +
    `${firstScan.rows.length} initial eligible rows, ${secondScan.rows.length} rows on the boundary capture, ` +
    `Last Snap excluded, and eligible rows above self/My AI are selected before the calibrated Send tap.`,
  );
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
