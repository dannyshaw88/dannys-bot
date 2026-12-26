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
globalThis.__massSnapRecipientTest = {
  state: null,
  states: [],
  events: [],
  rowScrolls: [],
  targetRowTaps: [],
  limitAfterRecipientTap: null,
  limitDialogNodes: [],
  logs: [],
  suppressSelectionMarker: false,
  expectedInitialSkip: 0,
  expectedPadding: 0,
  removeTappedRow: false,
  returnFalseForRecipientTap: false,
};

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
              export const getScreenSizeAsync = async () => ({ w: 1080, h: 1600 });
              export const swipe = async (_serial, x1, y1, x2, y2, durationMs) => {
                const test = globalThis.__massSnapRecipientTest;
                const safeTop = 192;
                const safeBottom = 1360;
                const dispatchedY1 = Math.min(safeBottom, Math.max(safeTop, y1));
                const dispatchedY2 = Math.min(safeBottom, Math.max(safeTop, y2));
                test.events.push("swipe");
                test.rowScrolls.push({
                  pixels: Math.abs(y2 - y1),
                  dispatchedPixels: Math.abs(dispatchedY2 - dispatchedY1),
                  startY: y1,
                  endY: y2,
                  durationMs,
                  xChanged: x1 !== x2,
                });
                if (dispatchedY1 !== dispatchedY2) {
                  test.onSwipe?.({
                    pixels: Math.abs(y2 - y1),
                    dispatchedPixels: Math.abs(dispatchedY2 - dispatchedY1),
                  });
                }
              };
              export const tap = async () => globalThis.__massSnapRecipientTest.events.push("android-tap");
              export const keyevent = async (_serial, key) => globalThis.__massSnapRecipientTest.events.push("keyevent-" + key);
              export const tapCalibratedNavigationControl = async () => {
                const test = globalThis.__massSnapRecipientTest;
                test.events.push("send-tap");
                if (test.events.filter(event => event === "send-tap").length % 2 === 0) test.onReopen?.();
                return { x: 390, y: 580 };
              };
            `
            : `
              export const center = node => ({
                x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
              });
              export const dump = async () => {
                const test = globalThis.__massSnapRecipientTest;
                return test.states.length ? test.states.shift() : test.state;
              };
              export const shortResourceId = node => node.resourceId.split("/").pop() ?? node.resourceId;
              export const waitForSnapchatPageSettle = async (_context, page) =>
                globalThis.__massSnapRecipientTest.events.push("settle-" + page);
              export const tapNode = async (_context, targetNode, action) => {
                const test = globalThis.__massSnapRecipientTest;
                if (String(action).includes("dismiss Snapchat recipient limit")) {
                  test.events.push("cancel-tap");
                  test.state = {
                    ...test.state,
                    nodes: test.state.nodes.filter(node =>
                      node.resourceId.split("/").pop() !== "cancel_button" &&
                      !/^cannot add more snapchatters!?$/i.test((node.text || node.desc).trim()) &&
                      !/^cancel$/i.test((node.text || node.desc).trim()),
                    ),
                  };
                  return true;
                }
                const selectedLabel = test.state.nodes
                  .filter(node => {
                    const point = {
                      x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                      y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
                    };
                    return node !== targetNode &&
                      Boolean(node.text.trim() || node.desc.trim()) &&
                      point.x >= targetNode.bounds[0] && point.x <= targetNode.bounds[2] &&
                      point.y >= targetNode.bounds[1] && point.y <= targetNode.bounds[3];
                  })
                  .sort((a, b) => a.bounds[1] - b.bounds[1])[0];
                const selectedName = selectedLabel?.text || selectedLabel?.desc || "";
                if (test.massSnapPages && String(action).startsWith("select Mass Snap recipient row ")) {
                  if (test.selectedNames.size % 200 === 0) {
                    const visibleContactLabels = test.state.nodes
                      .filter(node => test.pageNames.includes(node.text))
                      .sort((a, b) => a.bounds[1] - b.bounds[1]);
                    const topLabel = visibleContactLabels[0];
                    const expectedIndex = test.selectedNames.size + test.expectedInitialSkip +
                      Math.floor(test.selectedNames.size / 200) * test.expectedPadding;
                    test.targetRowTaps.push({
                      alreadySelected: test.selectedNames.size,
                      expectedName: test.pageNames[expectedIndex],
                      selectedName,
                      selectedY: Math.round((selectedLabel.bounds[1] + selectedLabel.bounds[3]) / 2),
                      viewportBottom: test.tightListBottom ?? 1900,
                      topName: topLabel?.text ?? "",
                      topY: topLabel ? Math.round((topLabel.bounds[1] + topLabel.bounds[3]) / 2) : -1,
                    });
                  }
                  test.selectedNames.add(selectedName);
                  test.pageNames = test.pageNames.filter(name => name !== selectedName);
                  test.pageIndex = Math.min(test.pageIndex, test.pageNames.length);
                  test.state = test.renderPage();
                  test.events.push("recipient-tap");
                  return !test.returnFalseForRecipientTap;
                }
                test.events.push("recipient-tap");
                const recipientTapCount = test.events.filter(event => event === "recipient-tap").length;
                if (test.limitAfterRecipientTap === recipientTapCount) {
                  test.state = { ...test.state, nodes: [...test.state.nodes, ...test.limitDialogNodes] };
                  return true;
                }
                const state = test.state;
                const selectedNode = state.nodes.find(node => node.text === selectedName);
                if (selectedNode && !test.suppressSelectionMarker) {
                  const x = (selectedNode.bounds[0] + selectedNode.bounds[2]) / 2;
                  const y = (selectedNode.bounds[1] + selectedNode.bounds[3]) / 2;
                  const rowContainer = state.nodes
                    .filter(node =>
                      node !== selectedNode &&
                      node.packageName === "com.snapchat.android" &&
                      node.bounds[0] <= x && node.bounds[2] >= x &&
                      node.bounds[1] <= y && node.bounds[3] >= y &&
                      node.bounds[2] - node.bounds[0] >= 600 &&
                      node.bounds[3] - node.bounds[1] >= 50 &&
                      node.bounds[3] - node.bounds[1] <= 240,
                    )
                    .sort((a, b) =>
                      ((a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1])) -
                      ((b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1])),
                    )[0];
                  if (rowContainer) rowContainer.selected = true;
                  else selectedNode.selected = true;
                }
                if (test.removeTappedRow) {
                  const selectedNode = test.state.nodes.find(node => node.text === selectedName);
                  const selectedCenter = selectedNode
                    ? {
                        x: Math.round((selectedNode.bounds[0] + selectedNode.bounds[2]) / 2),
                        y: Math.round((selectedNode.bounds[1] + selectedNode.bounds[3]) / 2),
                      }
                    : null;
                  const rowContainer = selectedCenter
                    ? test.state.nodes.find(node =>
                        node !== selectedNode &&
                        node.bounds[0] <= selectedCenter.x && node.bounds[2] >= selectedCenter.x &&
                        node.bounds[1] <= selectedCenter.y && node.bounds[3] >= selectedCenter.y &&
                        node.bounds[2] - node.bounds[0] >= 600 &&
                        node.bounds[3] - node.bounds[1] >= 50 &&
                        node.bounds[3] - node.bounds[1] <= 240,
                      )
                    : null;
                  test.state.nodes = test.state.nodes.filter(node =>
                    node !== selectedNode && node !== rowContainer,
                  );
                }
                return !test.returnFalseForRecipientTap;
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
  const separatedNode = (text, bounds, extra = {}) => ({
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
  const separatedSectionAndList = {
    nodes: [
      separatedNode("Send To...", [300, 20, 780, 70], { className: "android.widget.TextView" }),
      separatedNode("Recents and Suggested", [50, 200, 500, 250], { className: "android.widget.TextView" }),
      separatedNode("", [0, 300, 1080, 1500], { scrollable: true }),
      separatedNode("", [22, 340, 1058, 440]),
      separatedNode("Alice", [80, 360, 400, 400]),
      separatedNode("", [22, 450, 1058, 550]),
      separatedNode("Bob", [80, 470, 400, 510]),
    ],
    xml: "",
  };
  const separatedScan = scanMassSnapRecipientList(separatedSectionAndList);
  assert.equal(separatedScan.scrollNode?.bounds[1], 300,
    "the scrollable recipient list is found even when its bounds start below the section heading");
  assert.deepEqual(separatedScan.rows.map(row => row.name), ["Alice", "Bob"],
    "recipient rows remain available when the heading is outside the scrollable list");

  const second = parseInspectDump(await fs.readFile(
    path.join(workspaceRoot, "attached_assets/equinox-inspect-dump-1797966033607_1797966042942.txt"),
    "utf8",
  ));
  const secondScan = scanMassSnapRecipientList(second, true);
  assert.equal(secondScan.stopReached, true, "the second capture reaches the self/My AI/Contacts boundary");
  assert(secondScan.rows.length >= 2, "the second capture retains eligible Recents and Suggested rows");
  assert(!secondScan.rows.some(row => /\(me\)|^my ai$|^contacts$|saisunee/i.test(row.name)),
    "self, My AI, and Contacts rows are never offered for selection");
  assert(secondScan.rows.length > 0, "eligible contacts remain visible while the recipient scan passes the Contacts section");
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
  const topState = {
    nodes: [
      rowNode("Send To...", [300, 20, 780, 70], { className: "android.widget.TextView" }),
      rowNode("Recents and Suggested", [50, 300, 500, 350], { className: "android.widget.TextView" }),
      rowNode("", [0, 280, 1080, 2300], { scrollable: true }),
      rowNode("", [22, 400, 1058, 500]),
      rowNode("Alice", [80, 420, 400, 460]),
    ],
    xml: "",
  };
  const noSelectionMarkerState = {
    nodes: [
      rowNode("Send To...", [300, 20, 780, 70], { className: "android.widget.TextView" }),
      rowNode("Recents and Suggested", [50, 300, 500, 350], { className: "android.widget.TextView" }),
      rowNode("", [0, 280, 1080, 2300], { scrollable: true }),
      rowNode("", [22, 400, 1058, 500]),
      rowNode("Alice", [80, 420, 400, 460]),
      rowNode("", [22, 510, 1058, 610]),
      rowNode("(Me)", [80, 530, 250, 570]),
      rowNode("", [22, 620, 1058, 720]),
      rowNode("My AI", [80, 640, 250, 680]),
    ],
    xml: "",
  };
  const freshNoSelectionMarkerState = {
    ...noSelectionMarkerState,
    nodes: noSelectionMarkerState.nodes.map(node => ({ ...node, bounds: [...node.bounds] })),
  };
  const markerTest = globalThis.__massSnapRecipientTest;
  markerTest.state = {
    ...freshNoSelectionMarkerState,
    nodes: freshNoSelectionMarkerState.nodes.map(node => ({ ...node, bounds: [...node.bounds] })),
  };
  markerTest.states = [];
  markerTest.events.length = 0;
  markerTest.logs.length = 0;
  markerTest.suppressSelectionMarker = true;
  markerTest.removeTappedRow = true;
  markerTest.returnFalseForRecipientTap = true;
  const noSelectionMarkerResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => markerTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
  });
  assert.equal(noSelectionMarkerResult.success, true,
    "a missing accessibility selected marker does not abort after a successfully dispatched recipient tap");
  assert.equal(noSelectionMarkerResult.submittedAny, true,
    "the single dispatched recipient tap continues through the final Send");
  assert.equal(noSelectionMarkerResult.terminalLabelReached, true,
    "the live (Me)/My AI boundary still controls normal completion");
  assert.deepEqual(markerTest.events, ["recipient-tap", "send-tap"],
    "the recipient receives one selection tap and the Snap is submitted without a second tap");
  assert(markerTest.logs.some(message => message.includes("tap feedback was unavailable; continuing")),
    "a false tap result does not stop the row-by-row selection loop");
  assert(markerTest.logs.some(message =>
    message.includes("the one tap selected or removed"),
  ), "the recipient loop advances after live row removal despite missing selection feedback");
  markerTest.suppressSelectionMarker = true;
  markerTest.removeTappedRow = false;
  markerTest.returnFalseForRecipientTap = false;
  markerTest.state = {
    ...freshNoSelectionMarkerState,
    nodes: freshNoSelectionMarkerState.nodes.map(node => ({ ...node, bounds: [...node.bounds] })),
  };
  markerTest.events.length = 0;
  markerTest.logs.length = 0;
  const unconfirmedTapResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => markerTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
  });
  assert.equal(unconfirmedTapResult.success, false,
    "a tap that leaves the row unselected and present stops the run safely");
  assert.deepEqual(markerTest.events, ["recipient-tap"],
    `an unconfirmed tap is never repeated on the same recipient: ${markerTest.logs.join("\n")}`);
  assert(markerTest.logs.some(message => message.includes("will not repeat the tap")));
  markerTest.suppressSelectionMarker = false;
  markerTest.removeTappedRow = false;
  markerTest.returnFalseForRecipientTap = false;
  console.log("PASS: a missing selected marker no longer blocks a dispatched one-tap selection or final Send.");

  const boundaryState = {
    nodes: [
      rowNode("Send To …", [176, 123, 926, 227], {
        resourceId: "com.snapchat.android:id/input_field_edit_text",
        className: "android.widget.EditText",
      }),
      rowNode("", [926, 131, 1014, 219], {
        desc: "New Group",
        className: "android.widget.ImageView",
      }),
      rowNode("Recents and Suggested", [50, 270, 500, 310], { className: "android.widget.TextView" }),
      rowNode("", [0, 100, 1080, 2300], { scrollable: true }),
      rowNode("", [22, 104, 1058, 260]),
      rowNode("Back arrow", [400, 160, 680, 200]),
      rowNode("", [22, 138, 1058, 297]),
      rowNode("Arbutus, United States · 10h ago", [182, 180, 931, 238], { className: "javaClass" }),
      rowNode("", [22, 159, 1058, 318]),
      rowNode("Aberdeen, United States · 11h ago", [182, 210, 931, 270], { className: "javaClass" }),
      rowNode("", [22, 300, 1058, 400]),
      rowNode("Danny Is Typing...", [80, 320, 460, 360]),
      rowNode("", [22, 410, 1058, 510]),
      rowNode("Alice", [80, 430, 400, 470]),
      rowNode("", [22, 520, 1058, 620]),
      rowNode("Bob", [80, 540, 400, 580]),
      rowNode("", [22, 630, 1058, 730]),
      rowNode("Carol", [80, 650, 400, 690]),
      rowNode("", [22, 740, 1058, 840]),
      rowNode("Daisy", [80, 760, 400, 800]),
      rowNode("", [22, 850, 1058, 950]),
      rowNode("Eve", [80, 870, 400, 910]),
      rowNode("", [22, 960, 1058, 1060]),
      rowNode("Frank", [80, 980, 400, 1020]),
      rowNode("", [22, 1070, 1058, 1170]),
      rowNode("Grace", [80, 1090, 400, 1130]),
      rowNode("", [22, 1180, 1058, 1280]),
      rowNode("Heidi", [80, 1200, 400, 1240]),
      rowNode("", [22, 1290, 1058, 1390]),
      rowNode("Ivan", [80, 1310, 400, 1350]),
      rowNode("", [22, 1400, 1058, 1500]),
      rowNode("(me)", [80, 1420, 250, 1460]),
      rowNode("", [22, 1510, 1058, 1610]),
      rowNode("My AI", [80, 1530, 250, 1570]),
    ],
    xml: "",
  };
  const boundaryScan = scanMassSnapRecipientList(boundaryState, true);
  assert.equal(boundaryScan.stopReached, true, "a visible self/My AI row marks the stop boundary");
  assert.deepEqual(
    boundaryScan.rows.map(row => row.name),
    ["Danny Is Typing...", "Alice", "Bob", "Carol", "Daisy", "Eve", "Frank", "Grace", "Heidi", "Ivan"],
    "header-bound location/activity labels and New Group are skipped while ten real recipients remain eligible",
  );
  assert(!boundaryScan.rows.some(row => /^back arrow$/i.test(row.name)),
    "the sticky Back arrow is excluded instead of being treated as a recipient");
  assert(boundaryScan.rows.some(row => row.name === "Alice"),
    "the boundary dump still contains the previously selected recipient");
  const selectedAlice = boundaryState.nodes.find(node => node.text === "Alice");
  selectedAlice.selected = true;
  globalThis.__massSnapRecipientTest.state = boundaryState;
  globalThis.__massSnapRecipientTest.states = [];
  globalThis.__massSnapRecipientTest.events.length = 0;
  globalThis.__massSnapRecipientTest.logs.length = 0;
  globalThis.__massSnapRecipientTest.removeTappedRow = true;
  const boundaryResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => globalThis.__massSnapRecipientTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
  });
  assert.equal(boundaryResult.success, true,
    `after recipient selection reaches self/My AI, Mass Snap dispatches calibrated Send\n${globalThis.__massSnapRecipientTest.logs.slice(-40).join("\n")}`);
  assert.equal(boundaryResult.terminalLabelReached, true, "the verified self/My AI label selects the normal final exit");
  assert.deepEqual(
    globalThis.__massSnapRecipientTest.events,
    [...Array(10).fill("recipient-tap"), "send-tap"],
    `all ten eligible recipients are selected before Send, skipping header controls and Back-arrow chrome\n${globalThis.__massSnapRecipientTest.logs.slice(-40).join("\n")}`,
  );
  globalThis.__massSnapRecipientTest.removeTappedRow = false;

  const pagedNames = Array.from({ length: 205 }, (_, index) => `Contact ${String(index + 1).padStart(3, "0")}`);
  const pageFor = (pageIndex, names) => {
    const nodes = [
      rowNode("Send To …", [176, 123, 926, 227], {
        resourceId: "com.snapchat.android:id/input_field_edit_text",
        className: "android.widget.EditText",
      }),
      rowNode("Recents and Suggested", [22, 260, 502, 300], { className: "javaClass" }),
      rowNode("Contacts", [50, 320, 300, 350], { className: "android.widget.TextView" }),
      rowNode("", [22, 310, 1058, globalThis.__massSnapRecipientTest.tightListBottom ?? 1900], { scrollable: true }),
      rowNode("", [0, 1989, 1080, 2330], {
        resourceId: "com.snapchat.android:id/send_to_confirmation_bar",
      }),
    ];
    const firstIndex = pageIndex;
    for (let index = firstIndex; index < Math.min(firstIndex + 10, names.length); index++) {
      const top = (globalThis.__massSnapRecipientTest.tightListBottom ? 360 : 660) +
        (index - firstIndex) * 88;
      nodes.push(
        rowNode("", [14, top, 1058, top + 80], {
          selected: globalThis.__massSnapRecipientTest.selectedNames.has(names[index]),
        }),
        rowNode(names[index], [182, top + 20, 931, top + 60], { className: "javaClass" }),
      );
    }
    if (globalThis.__massSnapRecipientTest.tightListBottom && names.length - firstIndex <= 3) {
      const terminalTop = 360 + (names.length - firstIndex) * 88;
      nodes.push(
        rowNode("", [22, terminalTop, 1058, terminalTop + 80]),
        rowNode("(Me)", [182, terminalTop + 10, 931, terminalTop + 50], { className: "javaClass" }),
      );
    } else if (!globalThis.__massSnapRecipientTest.tightListBottom && firstIndex + 10 >= names.length) {
      nodes.push(
        rowNode("", [22, 1540, 1058, 1590]),
        rowNode("(Me)", [182, 1550, 931, 1580], { className: "javaClass" }),
        rowNode("", [22, 1590, 1058, 1640]),
        rowNode("My AI", [182, 1600, 931, 1630], { className: "javaClass" }),
      );
    }
    return { nodes, xml: "" };
  };
  const batchTest = globalThis.__massSnapRecipientTest;
  batchTest.state = null;
  batchTest.states = [];
  batchTest.events.length = 0;
  batchTest.rowScrolls.length = 0;
  batchTest.targetRowTaps.length = 0;
  batchTest.logs.length = 0;
  batchTest.selectedNames = new Set();
  batchTest.tightListBottom = null;
  batchTest.expectedInitialSkip = 0;
  batchTest.expectedPadding = 0;
  batchTest.pageIndex = 0;
  batchTest.pageNames = pagedNames;
  batchTest.allPageNames = pagedNames;
  batchTest.massSnapPages = true;
  batchTest.renderPage = () => pageFor(batchTest.pageIndex, batchTest.pageNames);
  batchTest.state = batchTest.renderPage();
  batchTest.onSwipe = ({ pixels }) => {
    batchTest.pageIndex = Math.min(
      Math.max(0, batchTest.pageNames.length - 1),
      batchTest.pageIndex + Math.max(1, Math.round(pixels / 88)),
    );
    batchTest.state = batchTest.renderPage();
  };
  batchTest.onReopen = () => {
    batchTest.pageIndex = 0;
    const sent = batchTest.allPageNames.filter(name => batchTest.selectedNames.has(name)).reverse();
    const remaining = batchTest.allPageNames.filter(name => !batchTest.selectedNames.has(name));
    batchTest.pageNames = [...sent, ...remaining];
    batchTest.tightListBottom = 650;
    batchTest.state = batchTest.renderPage();
  };
  const pagedResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => batchTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
    tools: { massSnap: { ignoreRowsEnabled: false, ignoreRowsPerBatch: 210 } },
  });
  assert.equal(pagedResult.success, true,
    `the 205-recipient list completes across multiple submissions\n${batchTest.logs.slice(-80).join("\n")}`);
  assert.equal(pagedResult.terminalLabelReached, true, "the final list reaches the live (Me)/My AI boundary");
  assert.equal(batchTest.selectedNames.size, 205,
    `all 205 live contact rows are selected once, including rows under Contacts\n${batchTest.logs.join("\n")}`);
  assert.equal(batchTest.events.filter(event => event === "send-tap").length, 3,
    "the 205 recipients are submitted as 200 and 5, with one calibrated Send tap to reopen the list");
  assert.equal(batchTest.events.filter(event => event === "keyevent-4").length, 1,
    "continuing after the first batch uses exactly one Android Back press");
  assert.equal(batchTest.events.filter(event => event === "recipient-tap").length, 205,
    "the first 200 selected rows are skipped on reopening rather than tapped again");
  assert.deepEqual(
    batchTest.targetRowTaps.map(target => target.alreadySelected),
    [0, 200],
    "the zero-skip first target and first post-200 continuation target are each identified once",
  );
  assert.deepEqual(
    batchTest.targetRowTaps.map(target => target.expectedName),
    ["Contact 001", "Contact 201"],
    "with Skip recipient rows off, Mass Snap starts at the first contact and resumes after only the 200 already submitted",
  );
  assert(batchTest.logs.some(message =>
    message.includes("Skip recipient rows is OFF") &&
    message.includes("initial target is row 1"),
  ), "the run log states that the optional row skip is disabled and starts at row 1");
  assert(batchTest.targetRowTaps.every(target =>
    target.selectedName === target.expectedName &&
    target.selectedY >= 360 &&
    target.selectedY < target.viewportBottom &&
    target.selectedY === target.topY,
  ), `the numeric row targets are tapped from their fresh live recipient rows: ${JSON.stringify(batchTest.targetRowTaps)}`);
  assert(batchTest.logs.some(message =>
    message.includes("row-count target 201 is live at visible position") &&
    message.includes("bringing it to the top by measured row count"),
  ), "the numeric target is moved to the top before its one selection tap");
  assert(batchTest.rowScrolls.length > 0 && batchTest.rowScrolls.every(scroll =>
    scroll.pixels >= 88 && scroll.pixels <= 440 && scroll.pixels % 88 === 0 &&
    scroll.dispatchedPixels === scroll.pixels &&
    scroll.startY <= 1360 && scroll.endY >= 192 &&
    scroll.durationMs >= 300 && scroll.durationMs <= 700 && !scroll.xChanged,
  ), "catch-up scrolls advance a bounded number of exact rows without endpoint clamping");
  assert(batchTest.logs.some(message => message.includes("reducing the catch-up scroll from 5 to 2 row(s)")),
    "a five-row catch-up shrinks to retain a live row for movement verification");

  batchTest.state = null;
  batchTest.states = [];
  batchTest.events.length = 0;
  batchTest.logs.length = 0;
  batchTest.selectedNames = new Set();
  batchTest.pageIndex = 0;
  batchTest.pageNames = pagedNames;
  batchTest.allPageNames = pagedNames;
  batchTest.tightListBottom = null;
  batchTest.renderPage = () => pageFor(batchTest.pageIndex, batchTest.pageNames);
  batchTest.state = batchTest.renderPage();
  batchTest.onSwipe = null;
  batchTest.onReopen = () => {
    batchTest.pageIndex = 0;
    const sent = batchTest.allPageNames.filter(name => batchTest.selectedNames.has(name)).reverse();
    const remaining = batchTest.allPageNames.filter(name => !batchTest.selectedNames.has(name));
    batchTest.pageNames = [...sent, ...remaining];
    batchTest.tightListBottom = 650;
    batchTest.state = batchTest.renderPage();
  };
  const noScrollProgressResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => batchTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
    tools: { massSnap: { ignoreRowsEnabled: false, ignoreRowsPerBatch: 210 } },
  });
  assert.equal(noScrollProgressResult.success, false,
    "a requested scroll with no live list movement fails promptly instead of guessing the target");
  assert.equal(batchTest.events.filter(event => event === "recipient-tap").length, 200,
    "the unresolved offset is not tapped after the no-movement swipe");
  assert(batchTest.logs.some(message => message.includes("did not move the live recipient rows")),
    "the run logs the actual scroll failure rather than a guessed row count");

  const offsetNames = Array.from({ length: 635 }, (_, index) => `Offset Contact ${String(index + 1).padStart(3, "0")}`);
  batchTest.state = null;
  batchTest.states = [];
  batchTest.events.length = 0;
  batchTest.rowScrolls.length = 0;
  batchTest.targetRowTaps.length = 0;
  batchTest.logs.length = 0;
  batchTest.selectedNames = new Set();
  batchTest.tightListBottom = null;
  batchTest.expectedInitialSkip = 210;
  batchTest.expectedPadding = 10;
  batchTest.pageIndex = 0;
  batchTest.pageNames = offsetNames;
  batchTest.allPageNames = offsetNames;
  batchTest.renderPage = () => pageFor(batchTest.pageIndex, batchTest.pageNames);
  batchTest.state = batchTest.renderPage();
  batchTest.onSwipe = ({ pixels }) => {
    batchTest.pageIndex = Math.min(
      Math.max(0, batchTest.pageNames.length - 1),
      batchTest.pageIndex + Math.max(1, Math.round(pixels / 88)),
    );
    batchTest.state = batchTest.renderPage();
  };
  batchTest.onReopen = () => {
    batchTest.pageIndex = 0;
    const sent = batchTest.allPageNames.filter(name => batchTest.selectedNames.has(name)).reverse();
    const remaining = batchTest.allPageNames.filter(name => !batchTest.selectedNames.has(name));
    batchTest.pageNames = [...sent, ...remaining];
    batchTest.state = batchTest.renderPage();
  };
  const offsetResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => batchTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
    tools: { massSnap: { ignoreRowsEnabled: true, ignoreRowsPerBatch: 210 } },
  });
  assert.equal(offsetResult.success, true,
    `the 210/420/630 row offsets complete against a reordered list\n${batchTest.logs.slice(-80).join("\n")}`);
  assert.equal(offsetResult.terminalLabelReached, true, "the 210-row offset run reaches the live terminal label");
  assert.equal(batchTest.selectedNames.size, 405, "the three enabled offsets select 200, 200, and 5 unique rows");
  assert.deepEqual(
    batchTest.targetRowTaps.map(target => target.alreadySelected),
    [0, 200, 400],
    "the initial 211th-row target and the 421st/631st continuation targets are each reached once",
  );
  assert(batchTest.targetRowTaps.every(target =>
    target.selectedName === target.expectedName &&
    target.selectedY >= 360 &&
    target.selectedY < target.viewportBottom &&
    target.selectedY === target.topY,
  ), `each 210/420/630 target is tapped from its freshly scanned live row: ${JSON.stringify(batchTest.targetRowTaps)}`);
  assert.equal(
    batchTest.events.filter(event => event === "send-tap").length,
    5,
    "two full batches plus the final five rows require two reopen taps and three submissions",
  );
  assert.equal(batchTest.events.filter(event => event === "keyevent-4").length, 2,
    "each continuation uses one Android Back press");
  assert(batchTest.rowScrolls.length > 0 && batchTest.rowScrolls.every(scroll =>
    scroll.pixels >= 88 && scroll.pixels <= 440 && scroll.pixels % 88 === 0 &&
    scroll.dispatchedPixels === scroll.pixels &&
    scroll.startY <= 1360 && scroll.endY >= 192 &&
    scroll.durationMs >= 300 && scroll.durationMs <= 700 && !scroll.xChanged,
  ), "the 210/420/630 offsets use bounded exact-row catch-up scrolling");
  assert(batchTest.logs.some(message => message.includes("next row-count target is 420")),
    "the second batch advances the cumulative target to 420");
  assert(batchTest.logs.some(message => message.includes("next row-count target is 630")),
    "the third batch advances the cumulative target to 630");

  const dynamicNames = Array.from({ length: 8 }, (_, index) => `Dynamic Contact ${index + 1}`);
  batchTest.state = null;
  batchTest.states = [];
  batchTest.events.length = 0;
  batchTest.rowScrolls.length = 0;
  batchTest.targetRowTaps.length = 0;
  batchTest.logs.length = 0;
  batchTest.selectedNames = new Set();
  batchTest.pageIndex = 0;
  batchTest.pageNames = dynamicNames;
  batchTest.massSnapPages = true;
  batchTest.renderPage = () => pageFor(
    0,
    batchTest.pageNames.filter(name => !batchTest.selectedNames.has(name)),
  );
  batchTest.state = batchTest.renderPage();
  batchTest.onSwipe = null;
  batchTest.onReopen = null;
  const dynamicResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => batchTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
    tools: { massSnap: { ignoreRowsEnabled: false, ignoreRowsPerBatch: 210 } },
  });
  assert.equal(dynamicResult.success, true,
    `the list can remove each selected row without skipping its successor\n${batchTest.logs.slice(-40).join("\n")}`);
  assert.equal(dynamicResult.terminalLabelReached, true, "the changing list still reaches its terminal label");
  assert.equal(batchTest.selectedNames.size, dynamicNames.length,
    "all recipients are selected once even when each selected row leaves the list");
  assert.equal(batchTest.events.filter(event => event === "recipient-tap").length, dynamicNames.length,
    "the selector does not skip every other row after Snapchat removes selected recipients");
  assert.equal(
    batchTest.logs.filter(message => message.includes("the one tap selected or removed")).length,
    dynamicNames.length,
    "every row advances only after the live target is selected or removed",
  );

  batchTest.massSnapPages = false;
  batchTest.onSwipe = null;
  batchTest.onReopen = null;

  const limitFixtureNodes = [
    rowNode("Send To …", [176, 123, 926, 227], {
      resourceId: "com.snapchat.android:id/input_field_edit_text",
      className: "android.widget.EditText",
    }),
    rowNode("New Group", [926, 131, 1014, 219], { className: "android.widget.ImageView" }),
    rowNode("Recents and Suggested", [22, 260, 502, 300], { className: "javaClass" }),
    rowNode("", [0, 100, 1080, 1900], { scrollable: true }),
    rowNode("", [0, 1989, 1080, 2330], {
      resourceId: "com.snapchat.android:id/send_to_confirmation_bar",
    }),
    rowNode("Add a Chat ...", [146, 2033, 1047, 2165], { className: "android.widget.EditText" }),
    ...["One", "Two", "Three", "Four", "Five", "Six"].flatMap((name, index) => {
      const top = 340 + index * 110;
      return [
        rowNode("", [22, top, 1058, top + 100]),
        rowNode(name, [182, top + 25, 931, top + 75], { className: "javaClass" }),
      ];
    }),
    rowNode("", [22, 1040, 1058, 1140]),
    rowNode("(me)", [182, 1060, 931, 1120], { className: "javaClass" }),
    rowNode("", [22, 1150, 1058, 1250]),
    rowNode("My AI", [182, 1170, 931, 1230], { className: "javaClass" }),
  ];
  const limitContextState = { nodes: limitFixtureNodes, xml: "" };
  globalThis.__massSnapRecipientTest.state = limitContextState;
  globalThis.__massSnapRecipientTest.states = [];
  globalThis.__massSnapRecipientTest.events.length = 0;
  globalThis.__massSnapRecipientTest.logs.length = 0;
  globalThis.__massSnapRecipientTest.removeTappedRow = true;
  const limitReopenNodes = limitFixtureNodes.map(node => ({
    ...node,
    bounds: [...node.bounds],
    selected: false,
  }));
  globalThis.__massSnapRecipientTest.onSwipe = () => {
    const test = globalThis.__massSnapRecipientTest;
    test.state = {
      ...test.state,
      nodes: test.state.nodes.map(node => {
        const resource = node.resourceId.split("/").pop();
        if (node.scrollable || resource === "send_to_confirmation_bar" ||
          node.bounds[1] < 320 || node.bounds[1] >= 1900) {
          return node;
        }
        return {
          ...node,
          bounds: [node.bounds[0], node.bounds[1] - 110, node.bounds[2], node.bounds[3] - 110],
        };
      }),
    };
  };
  globalThis.__massSnapRecipientTest.onReopen = () => {
    globalThis.__massSnapRecipientTest.state = {
      nodes: limitReopenNodes.map(node => ({ ...node, bounds: [...node.bounds], selected: false })),
      xml: "",
    };
  };
  globalThis.__massSnapRecipientTest.limitAfterRecipientTap = 6;
  globalThis.__massSnapRecipientTest.limitDialogNodes = [
    rowNode("Cannot add more Snapchatters!", [217, 1099, 862, 1172], { className: "android.widget.TextView" }),
    rowNode("", [201, 1194, 878, 1334], {
      resourceId: "com.snapchat.android:id/cancel_button",
      className: "android.widget.FrameLayout",
      clickable: true,
    }),
    rowNode("Cancel", [460, 1194, 618, 1331], { className: "android.widget.TextView" }),
  ];
  const limitResult = await selectMassSnapRecipients({
    serial: "test-device",
    onLog: message => globalThis.__massSnapRecipientTest.logs.push(message),
    sleep: async () => {},
    isAborted: () => false,
  });
  assert.equal(limitResult.success, true, "the limit dialog is cancelled and the already selected recipients are sent");
  assert.deepEqual(
    globalThis.__massSnapRecipientTest.events,
    [
      ...Array(6).fill("recipient-tap"),
      "cancel-tap",
      "send-tap",
      "settle-Mass Snap batch 1 sent",
      "keyevent-4",
      "send-tap",
      "settle-Mass Snap recipient list after batch",
      ...Array(5).fill("swipe"),
      "recipient-tap",
      "send-tap",
    ],
    "after a recipient-limit partial batch, Mass Snap resumes after one Back and submits the remaining recipient",
  );
  globalThis.__massSnapRecipientTest.removeTappedRow = false;
  assert(
    globalThis.__massSnapRecipientTest.logs.some(message =>
      /limit appeared with 5 recipient\(s\) selected/.test(message),
    ),
    "the run logs the five confirmed recipients as the observed account limit",
  );
  globalThis.__massSnapRecipientTest.limitAfterRecipientTap = null;
  globalThis.__massSnapRecipientTest.onSwipe = null;
  globalThis.__massSnapRecipientTest.onReopen = null;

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
  assert.match(massSnapSource, /for \(let press = 1; press <= 3; press\+\+\)/,
    "Mass Snap performs exactly three Android Back presses after sending");
  assert.match(massSnapSource, /Android Back press \$\{press\}\/3/);
  assert.match(massSnapSource, /Android Back three times/);
  assert.match(massSnapSource, /if \(!terminalLabelReached\)[\s\S]*Android Back press 1\/1/);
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
  assert(recipientSource.includes("MASS_SNAP_RECIPIENT_BATCH_SIZE = 200"));
  assert(recipientSource.includes("MASS_SNAP_MAX_RECIPIENTS = 6000"));
  assert(recipientSource.includes("if (scan.selfOrMyAiReached && !pending)"),
    "the confirmed (Me)/My AI marker is required for the regular final exit");
  assert(recipientSource.includes("if (scan.stopReached && !pending)"),
    "invite-only contacts remain a stop boundary when the terminal self/My AI marker is missing");
  assert(recipientSource.includes('await android.keyevent(context.serial, 4)') &&
    recipientSource.includes("reopenRecipientList"),
    "a 200-person batch reopens the list after one Back press");

  console.log(
    `PASS: parsed all attached Snapchat Inspect captures; ` +
    `${firstScan.rows.length} initial eligible rows, ${secondScan.rows.length} boundary rows, ` +
    `Last Snap excluded, and batch submission and terminal-label handling are verified.`,
  );
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
