import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, shortResourceId, tapNode, waitForSnapchatPageSettle } from "../runtime";

const normalizeName = (value: string) =>
  value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const isSnapchatNode = (node: UiNode) => node.packageName === "com.snapchat.android";

type RecipientRow = {
  name: string;
  node: UiNode;
  bounds: [number, number, number, number];
};

type RecipientListScan = {
  rows: RecipientRow[];
  scrollNode?: UiNode;
  stopReached: boolean;
  selfOrMyAiReached: boolean;
  sectionVisible: boolean;
  listSignature: string;
};

export const MASS_SNAP_RECIPIENT_BATCH_SIZE = 200;
export const MASS_SNAP_MAX_RECIPIENTS = 6000;
const MASS_SNAP_MAX_ROW_SCROLLS = 120_000;
const MASS_SNAP_RESTORE_SCROLL_ROWS = 5;
const MASS_SNAP_TARGET_ALIGN_SCROLL_ROWS = 2;

export type MassSnapRecipientsResult = {
  success: boolean;
  submittedAny: boolean;
  terminalLabelReached: boolean;
};

function isSamePointInside(outer: UiNode, point: { x: number; y: number }): boolean {
  return point.x >= outer.bounds[0] && point.x <= outer.bounds[2] &&
    point.y >= outer.bounds[1] && point.y <= outer.bounds[3];
}

function matchingSectionText(node: UiNode, pattern: RegExp): boolean {
  return [node.text, node.desc].some(value => pattern.test(value.trim()));
}

export function scanMassSnapRecipientList(state: UiState, recentsAlreadySeen = false): RecipientListScan {
  const recentsHeading = state.nodes.find(node =>
    isSnapchatNode(node) &&
    matchingSectionText(node, /^recents and suggested$/i),
  );
  const sectionVisible = Boolean(recentsHeading);
  const contactsTab = state.nodes.find(node =>
    isSnapchatNode(node) && shortResourceId(node) === "list-picker-pill-Contacts",
  );
  const listContentTop = recentsHeading?.bounds[3] ?? contactsTab?.bounds[3] ?? 0;
  const sendToHeaderControls = state.nodes.filter(node =>
    isSnapchatNode(node) &&
    (shortResourceId(node) === "input_field_edit_text" ||
      matchingSectionText(node, /^send to\b/i) ||
      matchingSectionText(node, /^new group$/i)),
  );
  const sendToHeaderBottom = sendToHeaderControls.length
    ? Math.max(...sendToHeaderControls.map(node => node.bounds[3]))
    : 0;
  const candidateScrollNodes = state.nodes.filter(node =>
    isSnapchatNode(node) &&
    node.scrollable &&
    node.bounds[2] > node.bounds[0] &&
    node.bounds[3] > node.bounds[1],
  );
  const scrollNode = candidateScrollNodes
    .filter(node => !recentsHeading || isSamePointInside(node, center(recentsHeading)))
    .sort((a, b) =>
      ((a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1])) -
      ((b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1])),
    )[0];

  const sentinelNodes = state.nodes.filter(node =>
    isSnapchatNode(node) &&
    node.visibleToUser !== false &&
    (
      ((matchingSectionText(node, /^my ai$/i) ||
        matchingSectionText(node, /\(\s*me\s*\)$/i)) &&
        center(node).y > listContentTop) ||
      (matchingSectionText(node, /^we will send your contact this link\b/i) &&
        !/TextView/i.test(node.className) && node.bounds[1] > listContentTop)
    ),
  );
  const selfOrMyAiNodes = state.nodes.filter(node =>
    isSnapchatNode(node) &&
    node.visibleToUser !== false &&
    center(node).y > listContentTop &&
    (matchingSectionText(node, /^my ai$/i) || matchingSectionText(node, /\(\s*me\s*\)$/i)),
  );
  const lastSnapRowBounds = new Set(
    state.nodes
      .filter(node =>
        isSnapchatNode(node) &&
        matchingSectionText(node, /^last snap$/i) &&
        center(node).y > listContentTop,
      )
      .map(lastSnap => {
        const point = center(lastSnap);
        const row = state.nodes
          .filter(node => {
            if (!isSnapchatNode(node) || node === lastSnap || /(?:TextView|javaClass|EditText)/i.test(node.className)) {
              return false;
            }
            const width = node.bounds[2] - node.bounds[0];
            const height = node.bounds[3] - node.bounds[1];
            return width > 0 && height >= 50 && height <= 240 &&
              width >= (scrollNode ? scrollNode.bounds[2] - scrollNode.bounds[0] : 1) * 0.65 &&
              isSamePointInside(node, point);
          })
          .sort((a, b) =>
            ((a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1])) -
            ((b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1])),
          )[0];
        return (row ?? lastSnap).bounds.join(",");
      }),
  );
  const sentinelRowTops = sentinelNodes.map(sentinel => {
    const point = center(sentinel);
    const rowParents = state.nodes.filter(node => {
      if (node === sentinel || /(?:TextView|javaClass|EditText)/i.test(node.className)) return false;
      const width = node.bounds[2] - node.bounds[0];
      const height = node.bounds[3] - node.bounds[1];
      return width > 0 && height >= 50 && height <= 240 &&
        width >= (scrollNode ? scrollNode.bounds[2] - scrollNode.bounds[0] : 1) * 0.65 &&
        isSamePointInside(node, point);
    }).sort((a, b) =>
      ((a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1])) -
      ((b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1])),
    );
    return rowParents[0]?.bounds[1] ?? sentinel.bounds[1];
  });
  const stopY = sentinelRowTops.length ? Math.min(...sentinelRowTops) : Number.POSITIVE_INFINITY;
  const footer = state.nodes.find(node => shortResourceId(node) === "send_to_confirmation_bar");
  const navBar = state.nodes.find(node => shortResourceId(node) === "navigation_bar_frame");
  const visibleListTop = Math.max(
    scrollNode?.bounds[1] ?? 0,
    listContentTop,
    sendToHeaderBottom,
  );
  const visibleListBottom = Math.min(
    scrollNode?.bounds[3] ?? Number.POSITIVE_INFINITY,
    footer?.bounds[1] ?? Number.POSITIVE_INFINITY,
    navBar?.bounds[1] ?? Number.POSITIVE_INFINITY,
    stopY,
  );
  const canReadSection = recentsAlreadySeen || sectionVisible;

  const grouped = new Map<string, { bounds: [number, number, number, number]; labels: UiNode[]; row: UiNode }>();
  if (canReadSection) {
    const names = state.nodes.filter(node => {
      const text = node.text.trim() || node.desc.trim();
      const y = center(node).y;
      return isSnapchatNode(node) &&
        node.visibleToUser !== false &&
        Boolean(text) &&
        !/(?:TextView|EditText)/i.test(node.className) &&
        !/^recents and suggested$/i.test(text) &&
        !/^contacts$/i.test(text) &&
        !/^we will send your contact this link\b/i.test(text) &&
        !/^last snap$/i.test(text) &&
        !/^back(?:\s+arrow)?$/i.test(text) &&
        !/^new group$/i.test(text) &&
        !/^my ai$/i.test(text) &&
        !/\(\s*me\s*\)$/i.test(text) &&
        y > Math.max(recentsHeading?.bounds[3] ?? listContentTop, sendToHeaderBottom) &&
        y < stopY;
    });

    for (const label of names) {
      const point = center(label);
      const widthFloor = (scrollNode?.bounds[2] ?? 0) - (scrollNode?.bounds[0] ?? 0);
      const rowContainers = state.nodes.filter(node => {
      if (!isSnapchatNode(node) || node.visibleToUser === false || node === label || /(?:TextView|EditText|javaClass)/i.test(node.className)) return false;
        const width = node.bounds[2] - node.bounds[0];
        const height = node.bounds[3] - node.bounds[1];
        return width >= widthFloor * 0.65 &&
          height >= 50 && height <= 240 &&
          isSamePointInside(node, point);
      }).sort((a, b) =>
        ((a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1])) -
        ((b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1])),
      );
      const row = rowContainers[0];
      const bounds = row?.bounds ?? label.bounds;
      if (bounds[1] < sendToHeaderBottom) continue;
      if (bounds[1] >= stopY) continue;
      if (bounds[3] <= visibleListTop || bounds[1] >= visibleListBottom) continue;
      if (lastSnapRowBounds.has(bounds.join(","))) continue;
      const key = bounds.join(",");
      const entry = grouped.get(key) ?? { bounds, labels: [], row: row ?? label };
      entry.labels.push(label);
      grouped.set(key, entry);
    }
  }

  const rows = [...grouped.values()]
    .map(entry => {
      const labels = entry.labels
        .map(node => ({ node, value: (node.text || node.desc).trim() }))
        .filter(item => item.value)
        .sort((a, b) => a.node.bounds[1] - b.node.bounds[1]);
      return labels.length
        ? { name: labels[0].value, node: entry.row, bounds: entry.bounds }
        : null;
    })
    .filter((row): row is RecipientRow => Boolean(row))
    .sort((a, b) => a.bounds[1] - b.bounds[1]);

  const stopReached = sentinelNodes.some(node =>
    node.visibleToUser !== false &&
    (!recentsHeading || center(node).y > center(recentsHeading).y),
  );
  const selfOrMyAiReached = selfOrMyAiNodes.some(node =>
    !recentsHeading || center(node).y > center(recentsHeading).y,
  );
  const visibleRows = rows.map(row => `${normalizeName(row.name)}@${row.bounds.join(",")}`);
  const listSignature = `${sectionVisible ? "R" : "-"}:${visibleRows.join("|")}:` +
    `${stopReached ? "STOP" : ""}:${selfOrMyAiReached ? "SELF" : ""}`;
  return { rows, scrollNode, stopReached, selfOrMyAiReached, sectionVisible, listSignature };
}

function selectedRecipientNames(state: UiState): string[] {
  const footer = state.nodes.find(node => shortResourceId(node) === "send_to_confirmation_bar");
  if (!footer) return [];
  return state.nodes
    .filter(node => {
      if (!isSnapchatNode(node)) return false;
      const text = (node.text || node.desc).trim();
      const y = center(node).y;
      return Boolean(text) &&
        isSamePointInside(footer, center(node)) &&
        y < footer.bounds[3] &&
        !/^add a chat/i.test(text) &&
        !/^send$/i.test(text);
    })
    .map(node => normalizeName(node.text || node.desc))
    .filter(Boolean);
}

function selectedRecipientConfirmed(state: UiState, row: RecipientRow): boolean {
  const key = normalizeName(row.name);
  if (!key) return false;
  const currentRow = scanMassSnapRecipientList(state, true).rows.find(
    candidate => normalizeName(candidate.name) === key,
  );
  // Match the selected container to the same live row label. Bounds alone can
  // point at a different contact if Snapchat changes the list after a tap.
  if (state.nodes.some(node =>
    isSnapchatNode(node) &&
    node.selected &&
    currentRow &&
    node.bounds.every((value, index) => value === currentRow.bounds[index]),
  )) {
    return true;
  }
  if (selectedRecipientNames(state).some(name => name === key || name.includes(key) || key.includes(name))) {
    return true;
  }
  return state.nodes.some(node => isSnapchatNode(node) && node.selected &&
    normalizeName(node.text || node.desc) === key);
}

function selectedRecipientKeys(state: UiState): Set<string> {
  const keys = new Set(selectedRecipientNames(state));
  const scan = scanMassSnapRecipientList(state, true);
  for (const row of scan.rows) {
    const key = normalizeName(row.name);
    if (!key) continue;
    if (state.nodes.some(node =>
      isSnapchatNode(node) &&
      node.selected &&
      (node.bounds.every((value, index) => value === row.bounds[index]) ||
        isSamePointInside(row.node, center(node)) ||
        normalizeName(node.text || node.desc) === key),
    )) {
      keys.add(key);
    }
  }
  return keys;
}

function listStateLooksLikeSendTo(state: UiState): boolean {
  return state.nodes.some(node =>
    isSnapchatNode(node) &&
    /^send to\b/i.test(node.text.trim() || node.desc.trim()),
  ) && state.nodes.some(node =>
    isSnapchatNode(node) &&
    matchingSectionText(node, /^recents and suggested$/i),
  );
}

function hasRecipientLimitDialog(state: UiState): boolean {
  return state.nodes.some(node =>
    isSnapchatNode(node) &&
    /^cannot add more snapchatters!?$/i.test((node.text || node.desc).trim()),
  );
}

function selectedRecipientRowCount(state: UiState): number {
  const scan = scanMassSnapRecipientList(state, true);
  const listWidth = scan.scrollNode
    ? scan.scrollNode.bounds[2] - scan.scrollNode.bounds[0]
    : Math.max(0, ...state.nodes.filter(isSnapchatNode).map(node => node.bounds[2] - node.bounds[0]));
  const excludedLabels = /^(?:recents and suggested|contacts|last snap|back(?:\s+arrow)?|new group|my ai|.*\(\s*me\s*\)|cannot add more snapchatters!?|cancel)$/i;
  return new Set(
    state.nodes
      .filter(node => {
        const width = node.bounds[2] - node.bounds[0];
        const height = node.bounds[3] - node.bounds[1];
        if (!isSnapchatNode(node) || !node.selected ||
          width < listWidth * 0.65 || height < 50 || height > 240) {
          return false;
        }
        return state.nodes.some(label => {
          const text = (label.text || label.desc).trim();
          return label !== node &&
            isSnapchatNode(label) &&
            Boolean(text) &&
            !excludedLabels.test(text) &&
            isSamePointInside(node, center(label));
        });
      })
      .map(node => node.bounds.join(",")),
  ).size;
}

function sendToConfirmationSurfaceIsVisible(state: UiState): boolean {
  const sendToHeaderVisible = state.nodes.some(node =>
    isSnapchatNode(node) &&
    (shortResourceId(node) === "input_field_edit_text" ||
      /^send to\b/i.test((node.text || node.desc).trim())),
  );
  const confirmationBarVisible = state.nodes.some(node =>
    isSnapchatNode(node) && shortResourceId(node) === "send_to_confirmation_bar",
  );
  return sendToHeaderVisible && confirmationBarVisible;
}

type RecipientLimitResult =
  | { status: "not-present" }
  | { status: "failed" }
  | { status: "dismissed"; state: UiState; selectedCount: number };

async function dismissRecipientLimitIfPresent(
  context: SnapchatContext,
  state: UiState,
  confirmedRecipientCount: number,
): Promise<RecipientLimitResult> {
  if (!hasRecipientLimitDialog(state)) return { status: "not-present" };

  const selectedCount = Math.max(confirmedRecipientCount, selectedRecipientRowCount(state));
  context.onLog(
    `Mass Snap: Snapchat's recipient limit appeared with ${selectedCount} recipient(s) selected; ` +
    `this run gauges the current limit at ${selectedCount}.`,
  );
  const cancelButton = state.nodes.find(node =>
    isSnapchatNode(node) &&
    node.clickable &&
    node.visibleToUser !== false &&
    shortResourceId(node) === "cancel_button" &&
    state.nodes.some(label =>
      isSnapchatNode(label) &&
      /^cancel$/i.test((label.text || label.desc).trim()) &&
      isSamePointInside(node, center(label)),
    ),
  );
  if (!cancelButton) {
    context.onLog("Mass Snap stopped: the recipient-limit dialog was visible, but its live Cancel button was not available.");
    return { status: "failed" };
  }
  if (!await tapNode(context, cancelButton, "dismiss Snapchat recipient limit", 0, true)) {
    context.onLog("Mass Snap stopped: tapping the recipient-limit Cancel button was interrupted.");
    return { status: "failed" };
  }
  await context.sleep(180, "exact");
  const afterCancel = await dump(context.serial);
  if (hasRecipientLimitDialog(afterCancel)) {
    context.onLog("Mass Snap stopped: the recipient-limit dialog remained open after one Cancel tap.");
    return { status: "failed" };
  }
  if (!sendToConfirmationSurfaceIsVisible(afterCancel)) {
    context.onLog("Mass Snap stopped: Cancel dismissed the dialog, but Snapchat's Send To confirmation surface was not verified.");
    return { status: "failed" };
  }
  context.onLog(
    `Mass Snap: dismissed the recipient-limit dialog with its live Cancel button; ` +
    `continuing to calibrated Send for ${selectedCount} selected recipient(s).`,
  );
  return { status: "dismissed", state: afterCancel, selectedCount };
}

function scanSignature(scan: RecipientListScan): string {
  return scan.rows
    .map(row => `${normalizeName(row.name)}@${row.bounds.join(",")}`)
    .join("|");
}

function rowsAdvancedInForwardScroll(
  previous: RecipientListScan,
  current: RecipientListScan,
): number {
  const rowKey = (row: RecipientRow) =>
    normalizeName(row.name) || row.name.normalize("NFKC").trim().toLocaleLowerCase();
  const before = previous.rows.map(rowKey);
  const after = current.rows.map(rowKey);
  const maximumOverlap = Math.min(before.length, after.length);
  for (let overlap = maximumOverlap; overlap > 0; overlap--) {
    let matches = true;
    for (let index = 0; index < overlap; index++) {
      if (before[before.length - overlap + index] !== after[index]) {
        matches = false;
        break;
      }
    }
    if (matches) return before.length - overlap;
  }
  // Names are used only to count overlap between adjacent screens in this one
  // unchanged list traversal. The overlap cursor is discarded after each send,
  // so a last-sent reorder never depends on matching names from the prior batch.
  return before.length;
}

function measuredRecipientRowPitch(rows: RecipientRow[]): number | null {
  const centers = rows
    .map(row => center(row.node).y)
    .sort((a, b) => a - b);
  const pitches = centers
    .slice(1)
    .map((value, index) => value - centers[index])
    .filter(pitch => pitch >= 35 && pitch <= 240)
    .sort((a, b) => a - b);
  if (!pitches.length) return null;
  return Math.round(pitches[Math.floor(pitches.length / 2)]);
}

async function scrollMassSnapListByRows(
  context: SnapchatContext,
  state: UiState,
  scan: RecipientListScan,
  requestedRows: number,
): Promise<{ state: UiState; rowsAdvanced: number } | null> {
  const scrollNode = scan.scrollNode;
  if (!scrollNode) {
    context.onLog("Mass Snap stopped: the live Send To hierarchy did not expose a scrollable recipient list.");
    return null;
  }
  const footer = state.nodes.find(node => shortResourceId(node) === "send_to_confirmation_bar");
  const navBar = state.nodes.find(node => shortResourceId(node) === "navigation_bar_frame");
  const recentsHeading = state.nodes.find(node =>
    isSnapchatNode(node) && matchingSectionText(node, /^recents and suggested$/i),
  );
  const sendToHeaderBottom = Math.max(
    0,
    ...state.nodes
      .filter(node =>
        isSnapchatNode(node) &&
        (shortResourceId(node) === "input_field_edit_text" ||
          matchingSectionText(node, /^send to\b/i) ||
          matchingSectionText(node, /^new group$/i)),
      )
      .map(node => node.bounds[3]),
  );
  const viewportTop = Math.max(
    scrollNode.bounds[1],
    recentsHeading?.bounds[3] ?? 0,
    sendToHeaderBottom,
  );
  const viewportBottom = Math.min(
    scrollNode.bounds[3],
    footer?.bounds[1] ?? Number.POSITIVE_INFINITY,
    navBar?.bounds[1] ?? Number.POSITIVE_INFINITY,
  );
  const visibleRows = scan.rows.filter(row =>
    row.bounds[3] > row.bounds[1] &&
    center(row.node).x >= scrollNode.bounds[0] &&
    center(row.node).x <= scrollNode.bounds[2] &&
    row.bounds[3] > viewportTop &&
    row.bounds[1] < viewportBottom,
  );
  if (visibleRows.length < 2) {
    context.onLog(
      `Mass Snap stopped: no safe live scroll area with at least two visible recipient rows was available ` +
      `(scannedRows=${scan.rows.length}, visibleRows=${visibleRows.length}, ` +
      `scrollBounds=[${scrollNode.bounds.join(",")}], viewportY=${viewportTop}-${viewportBottom}, ` +
      `rowBounds=${scan.rows.slice(0, 5).map(row => `[${row.bounds.join(",")}]`).join(";")}).`,
    );
    return null;
  }
  const rowPitch = measuredRecipientRowPitch(visibleRows);
  if (rowPitch === null) {
    context.onLog("Mass Snap stopped: the live recipient rows did not provide a safe pixel distance.");
    return null;
  }
  const requestedRowCount = Math.max(1, Math.min(MASS_SNAP_RESTORE_SCROLL_ROWS, Math.trunc(requestedRows)));
  const { h: screenHeight } = await android.getScreenSizeAsync(context.serial);
  if (!Number.isFinite(screenHeight) || screenHeight <= 0) {
    context.onLog("Mass Snap stopped: the phone's live screen height was unavailable for a safe row scroll.");
    return null;
  }
  // android.swipe clamps endpoints to 12%–85% of the display height. Keep both
  // points in that range before dispatch; otherwise a row near the bottom can
  // have both endpoints clamped to the same y-coordinate and produce no scroll.
  const safeTop = Math.max(1, Math.round(screenHeight * 0.12));
  const safeBottom = Math.min(screenHeight - 1, Math.round(screenHeight * 0.85));
  const bottom = viewportBottom;
  const start = Math.min(bottom - 24, safeBottom);
  const top = Math.max(
    scrollNode.bounds[1] + 20,
    recentsHeading?.bounds[3] ? recentsHeading.bounds[3] + 12 : 0,
    sendToHeaderBottom + 12,
    safeTop,
  );
  const availablePixels = Math.floor(start - top - 1);
  const rowsThatFit = Math.floor(availablePixels / rowPitch);
  const rowsToScroll = Math.min(requestedRowCount, rowsThatFit);
  if (rowsToScroll < 1) {
    context.onLog(
      `Mass Snap stopped: even a one-row (${rowPitch}-pixel) scroll did not fit between the live list bounds ` +
      `and safe screen range ${safeTop}-${safeBottom}.`,
    );
    return null;
  }
  if (rowsToScroll < requestedRowCount) {
    context.onLog(
      `Mass Snap: reducing the catch-up scroll from ${requestedRowCount} to ${rowsToScroll} row(s) ` +
      `to fit the live list bounds.`,
    );
  }
  const scrollPixels = rowPitch * rowsToScroll;
  const end = start - scrollPixels;
  if (end <= top || end >= start) {
    context.onLog(
      `Mass Snap stopped: a ${rowsToScroll}-row (${scrollPixels}-pixel) scroll did not fit between the live list bounds ` +
      `and safe screen range ${safeTop}-${safeBottom}.`,
    );
    return null;
  }
  const x = Math.round((scrollNode.bounds[0] + scrollNode.bounds[2]) / 2);
  const before = scanSignature(scan);
  const durationMs = Math.min(700, 250 + rowsToScroll * 55);
  context.onLog(
    `Mass Snap: scrolling ${rowsToScroll} measured row(s) (${scrollPixels}px) at x=${x}, ` +
    `from y=${start} to y=${end}; duration=${durationMs}ms, inside the safe screen range.`,
  );
  await android.swipe(context.serial, x, Math.round(start), x, Math.round(end), durationMs, false);
  await context.sleep(120, "exact");
  if (context.isAborted()) return null;
  const afterState = await dump(context.serial);
  const after = scanMassSnapRecipientList(afterState, true);
  if (scanSignature(after) === before && !after.stopReached) {
    context.onLog("Mass Snap stopped: the one-row pixel scroll did not move the live recipient list.");
    return null;
  }
  const rowsAdvanced = rowsAdvancedInForwardScroll(scan, after);
  if (rowsAdvanced > rowsToScroll) {
    context.onLog(
      `Mass Snap stopped: the ${rowsToScroll}-row scroll moved ${rowsAdvanced} rows, so the numeric cursor cannot safely continue.`,
    );
    return null;
  }
  context.onLog(
    `Mass Snap: row-count cursor advanced by ${rowsAdvanced} row(s) after requesting ${rowsToScroll}.`,
  );
  return { state: afterState, rowsAdvanced };
}

function rowWasRemovedAtPosition(
  before: RecipientListScan,
  after: RecipientListScan,
  index: number,
  selectedConfirmed: boolean,
): boolean {
  if (index < 0 || index >= before.rows.length) return false;
  const sameRow = (left: RecipientRow | undefined, right: RecipientRow | undefined) =>
    Boolean(left && right && normalizeName(left.name) === normalizeName(right.name));
  for (let beforeIndex = 0; beforeIndex < index; beforeIndex++) {
    if (!sameRow(before.rows[beforeIndex], after.rows[beforeIndex])) return false;
  }
  const followers = before.rows.slice(index + 1);
  if (!followers.length) {
    const replacement = after.rows[index];
    if (sameRow(before.rows[index], replacement)) return false;
    return after.selfOrMyAiReached || after.stopReached || selectedConfirmed;
  }
  const comparable = Math.min(followers.length, Math.max(0, after.rows.length - index));
  if (!comparable) return false;
  for (let offset = 0; offset < comparable; offset++) {
    if (!sameRow(followers[offset], after.rows[index + offset])) return false;
  }
  return true;
}

async function tapMassSnapSend(context: SnapchatContext): Promise<boolean> {
  context.onLog("Mass Snap: tapping the saved Mass Snap Send calibration now.");
  try {
    const point = await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatMassSnapSend",
      message => context.onLog(`Mass Snap: ${message}`),
      "Snapchat: tap the calibrated Mass Snap Send chevron",
    );
    context.onLog(`Mass Snap: calibrated Send tap sent at (${point.x},${point.y}).`);
    return true;
  } catch (error) {
    context.onLog(
      `Mass Snap stopped: Mass Snap Send is not calibrated for this device${error instanceof Error ? ` (${error.message})` : ""}.`,
    );
    return false;
  }
}

export async function selectMassSnapRecipients(context: SnapchatContext): Promise<MassSnapRecipientsResult> {
  const massSnapSettings = context.tools?.massSnap;
  const ignoreRowsEnabled = massSnapSettings?.ignoreRowsEnabled === true;
  const configuredRowsPerBatch = Math.max(
    MASS_SNAP_RECIPIENT_BATCH_SIZE,
    Math.min(6_000, Math.trunc(massSnapSettings?.ignoreRowsPerBatch ?? 210)),
  );
  const rowSkipStep = ignoreRowsEnabled
    ? configuredRowsPerBatch
    : MASS_SNAP_RECIPIENT_BATCH_SIZE;
  const partialBatchPadding = ignoreRowsEnabled
    ? configuredRowsPerBatch - MASS_SNAP_RECIPIENT_BATCH_SIZE
    : 0;
  let recentsSeen = false;
  let scrollCount = 0;
  let batchSelected = 0;
  let totalSelectedRows = 0;
  let batchesSent = 0;
  let submittedAny = false;
  let listFirstRowOrdinal = 0;
  let rowSkipTarget = ignoreRowsEnabled ? rowSkipStep : 0;
  let nextRowOrdinal = rowSkipTarget;
  let targetRowAligned = rowSkipTarget === 0;
  let alignmentTargetKey: string | null = null;
  let state = await dump(context.serial);
  const result = (success: boolean, terminalLabelReached = false): MassSnapRecipientsResult => ({
    success,
    submittedAny,
    terminalLabelReached,
  });

  const sendCurrentBatch = async (reason: string): Promise<boolean> => {
    if (batchSelected <= 0) return false;
    const submittedBatchCount = batchSelected;
    context.onLog(
      `Mass Snap: submitting batch ${batchesSent + 1} with ${batchSelected} newly selected recipient(s) (${reason}).`,
    );
    if (!await tapMassSnapSend(context)) return false;
    batchesSent++;
    submittedAny = true;
    batchSelected = 0;
    rowSkipTarget += submittedBatchCount + partialBatchPadding;
    nextRowOrdinal = rowSkipTarget;
    return true;
  };

  const reopenRecipientList = async (): Promise<boolean> => {
    await waitForSnapchatPageSettle(context, `Mass Snap batch ${batchesSent} sent`);
    context.onLog("Mass Snap: using one Android Back press before reopening the recipient list.");
    try {
      await android.keyevent(context.serial, 4);
    } catch (error) {
      context.onLog(`Mass Snap stopped: Android Back failed before continuing (${error instanceof Error ? error.message : "unknown error"}).`);
      return false;
    }
    await context.sleep(2_500, "exact");
    if (context.isAborted()) return false;
    if (!await tapMassSnapSend(context)) return false;
    await waitForSnapchatPageSettle(context, "Mass Snap recipient list after batch");
    state = await dump(context.serial);
    if (!listStateLooksLikeSendTo(state)) {
      context.onLog("Mass Snap stopped: the calibrated Send tap did not return to a verified recipient list.");
      return false;
    }
    listFirstRowOrdinal = 0;
    targetRowAligned = false;
    alignmentTargetKey = null;
    context.onLog(
      `Mass Snap: reopened the reordered list; the next row-count target is ${rowSkipTarget} ` +
      `(full 200-row batches advance ${rowSkipStep}; shorter batches advance by their count plus ${partialBatchPadding} buffer row(s)).`,
    );
    return true;
  };

  const initialLimit = await dismissRecipientLimitIfPresent(context, state, 0);
  if (initialLimit.status === "failed") return result(false);
  if (initialLimit.status === "dismissed") {
    if (!initialLimit.selectedCount) {
      context.onLog("Mass Snap stopped: the recipient-limit dialog closed, but no selected recipients were confirmed.");
      return result(false);
    }
    batchSelected = initialLimit.selectedCount;
    totalSelectedRows = batchSelected;
    state = initialLimit.state;
  } else {
    if (!listStateLooksLikeSendTo(state)) {
      context.onLog("Mass Snap stopped: Snapchat's Send To list and Recents and Suggested section were not both confirmed.");
      return result(false);
    }
    if (selectedRecipientNames(state).length) {
      context.onLog("Mass Snap stopped: the Send To page already had selected recipients; refusing to add or toggle uncertain selections.");
      return result(false);
    }
  }

  while (!context.isAborted()) {
    let scan = scanMassSnapRecipientList(state, recentsSeen);
    recentsSeen ||= scan.sectionVisible;
    if (!recentsSeen) {
      context.onLog("Mass Snap stopped: Recents and Suggested could not be confirmed in the live Send To hierarchy.");
      return result(false);
    }

    if (nextRowOrdinal < listFirstRowOrdinal) {
      context.onLog(
        `Mass Snap: the measured scroll passed the next row target by ${listFirstRowOrdinal - nextRowOrdinal} row(s); ` +
        `continuing from the current row-count position without matching names.`,
      );
      nextRowOrdinal = listFirstRowOrdinal;
    }
    const pendingIndex = nextRowOrdinal - listFirstRowOrdinal;
    const pendingRow = Number.isInteger(pendingIndex) && pendingIndex >= 0
      ? scan.rows[pendingIndex]
      : undefined;
    const pending = pendingRow
      ? { row: pendingRow, ordinal: nextRowOrdinal }
      : undefined;

    if (pending && !targetRowAligned) {
      alignmentTargetKey ??= normalizeName(pending.row.name);
      const targetMatches = scan.rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => normalizeName(row.name) === alignmentTargetKey);
      if (!alignmentTargetKey || targetMatches.length !== 1) {
        context.onLog(
          `Mass Snap stopped: the offset target could not be identified as one unique live row; ` +
          `it will not be tapped from an uncertain list position.`,
        );
        return result(false);
      }
      const targetIndex = targetMatches[0].index;
      if (targetIndex > 0) {
        if (targetIndex === 1) {
          listFirstRowOrdinal = nextRowOrdinal - targetIndex;
          targetRowAligned = true;
          context.onLog(
            `Mass Snap: offset target row ${pending.ordinal + 1} is the second visible recipient; ` +
            `skipping a one-row scroll and selecting its freshly scanned live row.`,
          );
          continue;
        }
        if (scrollCount >= MASS_SNAP_MAX_ROW_SCROLLS) {
          listFirstRowOrdinal = nextRowOrdinal - targetIndex;
          targetRowAligned = true;
          context.onLog(
            `Mass Snap: target alignment reached the scroll limit; selecting its uniquely scanned live row ` +
            `at position ${targetIndex + 1} instead of aborting.`,
          );
          continue;
        }
        const rowsToAlign = Math.min(MASS_SNAP_TARGET_ALIGN_SCROLL_ROWS, targetIndex);
        context.onLog(
          `Mass Snap: offset target row ${pending.ordinal + 1} is at live position ${targetIndex + 1} ` +
          `(center y=${center(targetMatches[0].row.node).y}); moving that same row upward by ` +
          `${rowsToAlign} measured row(s) without scrolling past it.`,
        );
        const progress = await scrollMassSnapListByRows(context, state, scan, rowsToAlign);
        if (context.isAborted()) return result(false);
        if (!progress) {
          listFirstRowOrdinal = nextRowOrdinal - targetIndex;
          targetRowAligned = true;
          context.onLog(
            `Mass Snap: target alignment could not scroll; selecting its uniquely scanned live row ` +
            `at position ${targetIndex + 1} instead of aborting.`,
          );
          continue;
        }
        const afterAlignmentScan = scanMassSnapRecipientList(progress.state, true);
        const afterMatches = afterAlignmentScan.rows
          .map((row, index) => ({ row, index }))
          .filter(({ row }) => normalizeName(row.name) === alignmentTargetKey);
        if (afterMatches.length !== 1) {
          context.onLog(
            `Mass Snap stopped: target alignment made the offset target ambiguous; ` +
            `it will not tap an uncertain live row.`,
          );
          return result(false);
        }
        scrollCount++;
        listFirstRowOrdinal = nextRowOrdinal - afterMatches[0].index;
        state = progress.state;
        if (afterMatches[0].index >= targetIndex) {
          targetRowAligned = true;
          context.onLog(
            `Mass Snap: target alignment made no upward progress; selecting the same uniquely scanned live row ` +
            `at position ${afterMatches[0].index + 1} instead of aborting.`,
          );
        }
        continue;
      }
      listFirstRowOrdinal = nextRowOrdinal;
      targetRowAligned = true;
      context.onLog(
        `Mass Snap: offset target row ${pending.ordinal + 1} is confirmed at the top visible recipient ` +
        `(center y=${center(targetMatches[0].row.node).y}); tapping its freshly scanned row.`,
      );
    }

    if (batchSelected >= MASS_SNAP_RECIPIENT_BATCH_SIZE) {
      if (scan.selfOrMyAiReached && !pending) {
        context.onLog("Mass Snap: the live recipient list reached the self/My AI label after the final selected recipient.");
        if (!await sendCurrentBatch("final recipient boundary reached")) return result(false);
        return result(true, true);
      }
      if (scan.stopReached && !pending) {
        context.onLog("Mass Snap: the invite-only contact boundary appeared before a confirmed self/My AI label; stopping without selecting invitees.");
        if (!await sendCurrentBatch("safe recipient boundary reached")) return result(false);
        return result(true);
      }
      if (totalSelectedRows >= MASS_SNAP_MAX_RECIPIENTS) {
        context.onLog(`Mass Snap: reached the ${MASS_SNAP_MAX_RECIPIENTS}-recipient safety cap without finding the self/My AI label.`);
        if (batchSelected > 0 && !await sendCurrentBatch("6,000-recipient safety cap reached")) return result(false);
        return result(submittedAny);
      }
      if (!await sendCurrentBatch("200-recipient batch limit reached")) return result(false);
      if (!await reopenRecipientList()) return result(false);
      continue;
    }

    if (scan.selfOrMyAiReached && !pending) {
      context.onLog("Mass Snap: the live recipient list reached the self/My AI label; no further recipients will be selected.");
      if (batchSelected > 0 && !await sendCurrentBatch("final recipient boundary reached")) {
        return result(false);
      }
      return result(submittedAny, true);
    }

    if (scan.stopReached && !pending) {
      context.onLog("Mass Snap: the invite-only contact boundary appeared before a confirmed self/My AI label; stopping without selecting invitees.");
      if (batchSelected > 0 && !await sendCurrentBatch("safe recipient boundary reached")) {
        return result(false);
      }
      return result(submittedAny);
    }

    if (totalSelectedRows >= MASS_SNAP_MAX_RECIPIENTS) {
      context.onLog(`Mass Snap: reached the ${MASS_SNAP_MAX_RECIPIENTS}-recipient safety cap without finding the self/My AI label.`);
      if (batchSelected > 0 && !await sendCurrentBatch("6,000-recipient safety cap reached")) return result(false);
      return result(submittedAny);
    }

    if (pending) {
      context.onLog(
        `Mass Snap: selecting row ${pending.ordinal + 1} of the current list from its live row center ` +
        `(${center(pending.row.node).x},${center(pending.row.node).y}), bounds=[${pending.row.bounds.join(",")}].`,
      );
      const selectedBeforeTap = selectedRecipientKeys(state);
      // Recipient selection leaves Send To open. Dispatch one tap and use the
      // fresh tree for limit/list progression, but do not require Snapchat to
      // expose a selected marker: some live rows omit that state after a valid
      // selection tap.
      if (!await tapNode(context, pending.row.node, `select Mass Snap recipient row ${pending.ordinal + 1}`, 0, true)) {
        return result(false);
      }
      await context.sleep(150, "exact");
      if (context.isAborted()) return result(false);
      state = await dump(context.serial);
      const limitResult = await dismissRecipientLimitIfPresent(context, state, totalSelectedRows);
      if (limitResult.status === "failed") return result(false);
      if (limitResult.status === "dismissed") {
        state = limitResult.state;
        const previousBatchSelected = batchSelected;
        batchSelected = Math.min(
          MASS_SNAP_RECIPIENT_BATCH_SIZE,
          Math.max(batchSelected, selectedRecipientRowCount(state)),
        );
        totalSelectedRows += batchSelected - previousBatchSelected;
        if (!await sendCurrentBatch("Snapchat recipient limit reached")) return result(false);
        if (totalSelectedRows >= MASS_SNAP_MAX_RECIPIENTS) return result(submittedAny);
        if (!await reopenRecipientList()) return result(false);
        continue;
      }
      const afterTapScan = scanMassSnapRecipientList(state, true);
      const selectedAfterTap = selectedRecipientKeys(state);
      const tappedKey = normalizeName(pending.row.name);
      const exactFooterConfirmation = selectedRecipientNames(state).includes(tappedKey);
      const newlySelectedOtherRows = [...selectedAfterTap].filter(key =>
        !selectedBeforeTap.has(key) && key !== tappedKey,
      );
      if (newlySelectedOtherRows.length && !exactFooterConfirmation) {
        context.onLog(
          `Mass Snap stopped: tapping row ${pending.ordinal + 1} changed selection state on another visible row; ` +
          `the tapped recipient is not confirmed in the selected-recipient footer, and the other row(s) were ` +
          `${newlySelectedOtherRows.map(key => JSON.stringify(key)).join(", ")}.`,
        );
        return result(false);
      }
      if (newlySelectedOtherRows.length && exactFooterConfirmation) {
        context.onLog(
          `Mass Snap: Snapchat's selected-recipient footer exactly confirms ${JSON.stringify(pending.row.name)}; ` +
          `ignoring conflicting visible-row marker(s) ${newlySelectedOtherRows.map(key => JSON.stringify(key)).join(", ")}.`,
        );
      }
      const selectionConfirmed = exactFooterConfirmation || selectedRecipientConfirmed(state, pending.row);
      if (!selectionConfirmed) {
        context.onLog(
          `Mass Snap: Snapchat did not expose a selected marker for ${JSON.stringify(pending.row.name)} ` +
          `(row ${pending.ordinal + 1}) after the dispatched tap; counting that one tap without retrying.`,
        );
      }
      const matchingTapRows = afterTapScan.rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => normalizeName(row.name) === tappedKey);
      if (matchingTapRows.length === 1) {
        const currentIndex = matchingTapRows[0].index;
        listFirstRowOrdinal = pending.ordinal - currentIndex;
        nextRowOrdinal = pending.ordinal + 1;
        if (currentIndex !== pendingIndex) {
          context.onLog(
            `Mass Snap: the tapped row moved from visible index ${pendingIndex + 1} to ${currentIndex + 1}; ` +
            `continuing after that same row in the current list.`,
          );
        }
      } else if (matchingTapRows.length > 1) {
        context.onLog(
          `Mass Snap stopped: the tapped row label became ambiguous after selection; ` +
          `refusing to choose between matching live rows.`,
        );
        return result(false);
      } else if (exactFooterConfirmation) {
        nextRowOrdinal = pending.ordinal;
        context.onLog(
          `Mass Snap: the exact selected-recipient footer confirms ${JSON.stringify(pending.row.name)}, ` +
          `and that row left the live list; continuing from its vacated row position without comparing sibling names.`,
        );
      } else if (rowWasRemovedAtPosition(scan, afterTapScan, pendingIndex, selectionConfirmed)) {
        nextRowOrdinal = pending.ordinal;
        context.onLog(
          `Mass Snap: the selected row left the recipient list; continuing from its vacated visible position ` +
          `so the following row is not skipped.`,
        );
      } else {
        const rowsMovedByTap = rowsAdvancedInForwardScroll(scan, afterTapScan);
        if (rowsMovedByTap > 0 && rowsMovedByTap < scan.rows.length) {
          listFirstRowOrdinal += rowsMovedByTap;
          nextRowOrdinal = pending.ordinal + 1;
          context.onLog(
            `Mass Snap: the live list shifted ${rowsMovedByTap} row(s) during selection; ` +
            `the numeric cursor now follows the fresh visible rows.`,
          );
        } else {
          context.onLog(
            `Mass Snap stopped: the recipient list changed unpredictably after row ${pending.ordinal + 1}; ` +
            `stopping rather than risk skipping or toggling another contact.`,
          );
          return result(false);
        }
      }
      batchSelected++;
      totalSelectedRows++;
      continue;
    }

    if (scrollCount >= MASS_SNAP_MAX_ROW_SCROLLS) {
      context.onLog(
        `Mass Snap stopped: the row-count cursor reached its ${MASS_SNAP_MAX_ROW_SCROLLS}-scroll safety limit.`,
      );
      return result(false);
    }
    const rowsToRestore = Math.max(
      1,
      Math.min(
        MASS_SNAP_RESTORE_SCROLL_ROWS,
        pendingIndex - scan.rows.length + 1,
      ),
    );
    const progress = await scrollMassSnapListByRows(context, state, scan, rowsToRestore);
    if (!progress) return result(false);
    scrollCount++;
    listFirstRowOrdinal += progress.rowsAdvanced;
    state = progress.state;
    if (progress.rowsAdvanced === 0) {
      context.onLog(
        `Mass Snap: the list moved within the same visible rows; keeping row ${listFirstRowOrdinal + 1} ` +
        `as the count cursor until a new row enters.`,
      );
    }
  }

  if (context.isAborted()) return result(false);
  return result(submittedAny);
}
