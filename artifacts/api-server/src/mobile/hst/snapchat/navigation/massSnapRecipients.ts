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
    .map(node => {
      const contentTop = Math.max(listContentTop, sendToHeaderBottom, node.bounds[1]);
      const recipientLabelCount = state.nodes.filter(label => {
        if (!isSnapchatNode(label) || label.visibleToUser === false) return false;
        const text = (label.text || label.desc).trim();
        if (!text ||
          /^(?:recents and suggested|contacts|last snap|back(?:\s+arrow)?|new group|my ai|.*\(\s*me\s*\))$/i.test(text) ||
          /^we will send your contact this link\b/i.test(text) ||
          /(?:TextView|EditText)/i.test(label.className)) {
          return false;
        }
        const point = center(label);
        return point.x >= node.bounds[0] &&
          point.x <= node.bounds[2] &&
          point.y > contentTop &&
          point.y < node.bounds[3];
      }).length;
      const area = (node.bounds[2] - node.bounds[0]) * (node.bounds[3] - node.bounds[1]);
      return { node, recipientLabelCount, area };
    })
    .filter(candidate => candidate.recipientLabelCount > 0)
    .sort((a, b) =>
      b.recipientLabelCount - a.recipientLabelCount ||
      a.area - b.area,
    )[0]?.node;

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
      const rowCenterY = Math.round((bounds[1] + bounds[3]) / 2);
      if (rowCenterY <= visibleListTop || rowCenterY >= visibleListBottom) continue;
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
  return { rows, scrollNode, stopReached, selfOrMyAiReached, sectionVisible };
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

function measuredRowsAdvanced(
  beforeRows: RecipientRow[],
  afterRows: RecipientRow[],
): number {
  const afterByName = new Map<string, number[]>();
  for (const [index, row] of afterRows.entries()) {
    const key = normalizeName(row.name);
    const positions = afterByName.get(key) ?? [];
    positions.push(index);
    afterByName.set(key, positions);
  }
  const deltas: number[] = [];
  for (const [index, row] of beforeRows.entries()) {
    const positions = afterByName.get(normalizeName(row.name));
    if (!positions?.length) continue;
    deltas.push(index - positions.shift()!);
  }
  if (!deltas.length) return 0;
  deltas.sort((a, b) => a - b);
  const medianRows = deltas[Math.floor(deltas.length / 2)];
  return Math.max(0, medianRows);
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
    center(row.node).y > viewportTop &&
    center(row.node).y < viewportBottom &&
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
  const rowsThatKeepOverlap = Math.max(1, visibleRows.length - 1);
  const rowsToScroll = Math.min(requestedRowCount, rowsThatFit, rowsThatKeepOverlap);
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
      `to fit the live bounds and retain a row for movement verification.`,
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
  const durationMs = Math.min(700, 250 + rowsToScroll * 55);
  context.onLog(
    `Mass Snap: scrolling ${rowsToScroll} measured row(s) (${scrollPixels}px) at x=${x}, ` +
    `from y=${start} to y=${end}; duration=${durationMs}ms, inside the safe screen range.`,
  );
  await android.swipe(context.serial, x, Math.round(start), x, Math.round(end), durationMs, false);
  await context.sleep(120, "exact");
  if (context.isAborted()) return null;
  const afterState = await dump(context.serial);
  const afterScan = scanMassSnapRecipientList(afterState, true);
  const rowsAdvanced = measuredRowsAdvanced(visibleRows, afterScan.rows);
  if (rowsAdvanced < 1) {
    context.onLog(
      `Mass Snap stopped: the ${rowsToScroll}-row scroll did not move the live recipient rows; ` +
      `the row target will not be guessed or tapped.`,
    );
    return null;
  }
  context.onLog(
    `Mass Snap: live recipient rows moved by ${rowsAdvanced} measured row(s); ` +
    `the numeric cursor advances by the observed movement.`,
  );
  return { state: afterState, rowsAdvanced };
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
  let rowTargetLogged = rowSkipTarget === 0;
  let activeVisibleRowIndex: number | null = null;
  let emptyActiveRowScans = 0;
  context.onLog(
    `Mass Snap: Skip recipient rows is ${ignoreRowsEnabled ? "ON" : "OFF"} for this slot; ` +
    `initial target is row ${rowSkipTarget + 1}. ` +
    (ignoreRowsEnabled
      ? `The optional setting adds ${configuredRowsPerBatch} initial skipped row(s) and ${partialBatchPadding} extra row(s) after each full batch.`
      : "The optional skip is off; it starts at row 1 and only advances past recipients already submitted in prior batches."),
  );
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
    rowTargetLogged = false;
    activeVisibleRowIndex = null;
    emptyActiveRowScans = 0;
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
    const preselectedCount = selectedRecipientNames(state).length;
    if (preselectedCount) {
      batchSelected = Math.min(MASS_SNAP_RECIPIENT_BATCH_SIZE, preselectedCount);
      totalSelectedRows = batchSelected;
      context.onLog(
        `Mass Snap: found ${batchSelected} already selected recipient(s); continuing the numeric row loop without aborting.`,
      );
    }
  }

  while (!context.isAborted()) {
    let scan = scanMassSnapRecipientList(state, recentsSeen);
    recentsSeen ||= scan.sectionVisible;
    if (!recentsSeen) {
      context.onLog("Mass Snap stopped: Recents and Suggested could not be confirmed in the live Send To hierarchy.");
      return result(false);
    }

    if (activeVisibleRowIndex === null && nextRowOrdinal < listFirstRowOrdinal) {
      context.onLog(
        `Mass Snap: the measured scroll passed the next row target by ${listFirstRowOrdinal - nextRowOrdinal} row(s); ` +
        `continuing from the current row-count position without matching names.`,
      );
      nextRowOrdinal = listFirstRowOrdinal;
    }
    const pendingIndex = activeVisibleRowIndex ?? nextRowOrdinal - listFirstRowOrdinal;
    const pendingRow = Number.isInteger(pendingIndex) && pendingIndex >= 0
      ? scan.rows[pendingIndex]
      : undefined;
    const pending = pendingRow
      ? { row: pendingRow, ordinal: nextRowOrdinal }
      : undefined;

    if (pending && !rowTargetLogged) {
      rowTargetLogged = true;
      context.onLog(
        `Mass Snap: row-count target ${pending.ordinal + 1} is live at visible position ${pendingIndex + 1}; ` +
        `bringing it to the top by measured row count before tapping.`,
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
      if (activeVisibleRowIndex === null && pendingIndex > 0) {
        const rowsToAlign = Math.min(MASS_SNAP_TARGET_ALIGN_SCROLL_ROWS, pendingIndex);
        context.onLog(
          `Mass Snap: moving target row ${pending.ordinal + 1} upward by ${rowsToAlign} measured row(s) ` +
          `before selection.`,
        );
        const alignment = await scrollMassSnapListByRows(context, state, scan, rowsToAlign);
        if (alignment) {
          scrollCount++;
          listFirstRowOrdinal += alignment.rowsAdvanced;
          state = alignment.state;
          continue;
        }
        context.onLog("Mass Snap stopped: the target did not reach the top of the live recipient list.");
        return result(false);
      }
      context.onLog(
        `Mass Snap: selecting row ${pending.ordinal + 1} of the current list from its live row center ` +
        `(${center(pending.row.node).x},${center(pending.row.node).y}), bounds=[${pending.row.bounds.join(",")}].`,
      );
      try {
        const tapDispatched = await tapNode(
          context,
          pending.row.node,
          `select Mass Snap recipient row ${pending.ordinal + 1}`,
          0,
          true,
        );
        if (!tapDispatched) {
          context.onLog("Mass Snap: tap feedback was unavailable; continuing to the next row without stopping.");
        }
      } catch (error) {
        context.onLog(
          `Mass Snap: tap reported an error${error instanceof Error ? ` (${error.message})` : ""}; ` +
          `continuing to the next row without retrying.`,
        );
      }
      await context.sleep(150, "exact");
      if (context.isAborted()) return result(false);
      state = await dump(context.serial);
      const afterTapScan = scanMassSnapRecipientList(state, true);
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
      if (!state.nodes.some(isSnapchatNode)) {
        context.onLog(
          `Mass Snap stopped: the screen returned no Snapchat recipient rows after tapping ${pending.row.name}.`,
        );
        return result(false);
      }
      const targetName = normalizeName(pending.row.name);
      const targetStillVisibleAt = afterTapScan.rows.findIndex(
        row => normalizeName(row.name) === targetName,
      );
      const footerNames = new Set(selectedRecipientNames(state));
      const targetSelectedMarker = state.nodes.some(node =>
        isSnapchatNode(node) &&
        node.selected &&
        isSamePointInside(pending.row.node, center(node)),
      );
      if (targetStillVisibleAt >= 0 && !footerNames.has(targetName) && !targetSelectedMarker) {
        context.onLog(
          `Mass Snap stopped: the one tap did not select or remove ${pending.row.name}; ` +
          `it will not repeat the tap or count that recipient.`,
        );
        return result(false);
      }
      context.onLog(
        `Mass Snap: the one tap selected or removed ${pending.row.name}; ` +
        `continuing from the next live recipient row without repeating the tap.`,
      );
      activeVisibleRowIndex = targetStillVisibleAt >= 0
        ? targetStillVisibleAt + 1
        : Math.max(0, pendingIndex);
      emptyActiveRowScans = 0;
      nextRowOrdinal = pending.ordinal;
      batchSelected++;
      totalSelectedRows++;
      continue;
    }

    if (activeVisibleRowIndex !== null) {
      if (scan.rows.length > 0) {
        activeVisibleRowIndex = Math.min(activeVisibleRowIndex, scan.rows.length - 1);
        emptyActiveRowScans = 0;
        context.onLog(
          `Mass Snap: continuing the confirmed row sequence at visible row ${activeVisibleRowIndex + 1}.`,
        );
        continue;
      }
      emptyActiveRowScans++;
      if (emptyActiveRowScans >= 3) {
        context.onLog(
          "Mass Snap stopped: no live recipient row appeared after three fresh screen reads; " +
          "the row-by-row loop will not run forever.",
        );
        return result(false);
      }
      context.onLog(
        `Mass Snap: waiting for a live recipient row (${emptyActiveRowScans}/3) before continuing.`,
      );
      await context.sleep(250, "exact");
      if (context.isAborted()) return result(false);
      state = await dump(context.serial);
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
  }

  if (context.isAborted()) return result(false);
  return result(submittedAny);
}
