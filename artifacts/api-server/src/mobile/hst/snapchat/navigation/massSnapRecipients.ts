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
  // Snapchat marks the recipient row container selected; its child name label
  // can remain unselected, and the footer may omit/truncate names in long lists.
  if (state.nodes.some(node =>
    isSnapchatNode(node) &&
    node.selected &&
    node.bounds.every((value, index) => value === row.bounds[index]),
  )) {
    return true;
  }
  if (selectedRecipientNames(state).some(name => name === key || name.includes(key) || key.includes(name))) {
    return true;
  }
  return state.nodes.some(node =>
    node.selected && normalizeName(node.text || node.desc) === key,
  );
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

async function swipeMassSnapList(
  context: SnapchatContext,
  state: UiState,
  scan: RecipientListScan,
): Promise<boolean> {
  const scrollNode = scan.scrollNode;
  if (!scrollNode) {
    context.onLog("Mass Snap stopped: the live Send To hierarchy did not expose a scrollable recipient list.");
    return false;
  }
  const visibleRows = scan.rows.filter(row =>
    row.bounds[3] > row.bounds[1] &&
    row.bounds[0] >= scrollNode.bounds[0] &&
    row.bounds[2] <= scrollNode.bounds[2],
  );
  if (visibleRows.length < 2) {
    context.onLog("Mass Snap stopped: no safe live scroll area with at least two visible recipient rows was available.");
    return false;
  }
  const first = visibleRows[0];
  const last = visibleRows[visibleRows.length - 1];
  const footer = state.nodes.find(node => shortResourceId(node) === "send_to_confirmation_bar");
  const navBar = state.nodes.find(node => shortResourceId(node) === "navigation_bar_frame");
  const bottom = Math.min(
    scrollNode.bounds[3],
    footer?.bounds[1] ?? Number.POSITIVE_INFINITY,
    navBar?.bounds[1] ?? Number.POSITIVE_INFINITY,
  );
  const start = Math.min(center(last.node).y, bottom - 24);
  const top = Math.max(center(first.node).y, first.bounds[1] + 12);
  const visibleSpan = start - top;
  if (visibleSpan < 180) {
    context.onLog("Mass Snap stopped: the live recipient rows did not leave enough space for a safe scroll gesture.");
    return false;
  }
  const travel = Math.min(480, Math.max(180, Math.round(visibleSpan * 0.48)));
  const end = Math.max(top, start - travel);
  if (end >= start) {
    context.onLog("Mass Snap stopped: the measured recipient-list swipe had no safe travel distance.");
    return false;
  }
  const x = Math.round((scrollNode.bounds[0] + scrollNode.bounds[2]) / 2);
  const before = scanSignature(scan);
  context.onLog(
    `Mass Snap: fast-scrolling the live Recents and Suggested list ${Math.round(start - end)}px ` +
    `at x=${x} (${first.name} through ${last.name}); using a 130ms swipe and 120ms settle.`,
  );
  await android.swipe(context.serial, x, Math.round(start), x, Math.round(end), 130, false);
  await context.sleep(120, "exact");
  if (context.isAborted()) return false;
  const afterState = await dump(context.serial);
  const after = scanMassSnapRecipientList(afterState, true);
  if (scanSignature(after) === before && !after.stopReached) {
    context.onLog("Mass Snap stopped: the fast swipe did not expose a new recipient-list position.");
    return false;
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
  const processed = new Set<string>();
  let recentsSeen = false;
  let scrollCount = 0;
  let batchSelected = 0;
  let batchesSent = 0;
  let submittedAny = false;
  let state = await dump(context.serial);
  const result = (success: boolean, terminalLabelReached = false): MassSnapRecipientsResult => ({
    success,
    submittedAny,
    terminalLabelReached,
  });

  const sendCurrentBatch = async (reason: string): Promise<boolean> => {
    if (batchSelected <= 0) return false;
    context.onLog(
      `Mass Snap: submitting batch ${batchesSent + 1} with ${batchSelected} newly selected recipient(s) (${reason}).`,
    );
    if (!await tapMassSnapSend(context)) return false;
    batchesSent++;
    submittedAny = true;
    batchSelected = 0;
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
    const unknownSelections = selectedRecipientNames(state)
      .filter(name => !processed.has(name));
    if (unknownSelections.length) {
      context.onLog(
        `Mass Snap stopped: reopened recipient list contains an unrecognized selected recipient (${unknownSelections[0]}); no selection was toggled.`,
      );
      return false;
    }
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

    const pending = scan.rows.find(row => !processed.has(normalizeName(row.name)));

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
      if (processed.size >= MASS_SNAP_MAX_RECIPIENTS) {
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

    if (processed.size >= MASS_SNAP_MAX_RECIPIENTS) {
      context.onLog(`Mass Snap: reached the ${MASS_SNAP_MAX_RECIPIENTS}-recipient safety cap without finding the self/My AI label.`);
      if (batchSelected > 0 && !await sendCurrentBatch("6,000-recipient safety cap reached")) return result(false);
      return result(submittedAny);
    }

    if (pending) {
      const key = normalizeName(pending.name);
      context.onLog(
        `Mass Snap: selecting ${JSON.stringify(pending.name)} from the live recipient list at row center ` +
        `(${center(pending.node).x},${center(pending.node).y}), bounds=[${pending.bounds.join(",")}].`,
      );
      // Recipient selection leaves Send To open. Dispatch one tap and use the
      // fresh tree for limit/list progression, but do not require Snapchat to
      // expose a selected marker: some live rows omit that state after a valid
      // selection tap.
      if (!await tapNode(context, pending.node, `select Mass Snap recipient ${pending.name}`, 0, true)) {
        return result(false);
      }
      await context.sleep(150, "exact");
      if (context.isAborted()) return result(false);
      state = await dump(context.serial);
      const limitResult = await dismissRecipientLimitIfPresent(context, state, processed.size);
      if (limitResult.status === "failed") return result(false);
      if (limitResult.status === "dismissed") {
        state = limitResult.state;
        batchSelected = selectedRecipientRowCount(state);
        if (batchSelected <= 0) {
          context.onLog("Mass Snap stopped: Snapchat's recipient limit appeared without any confirmed selected recipients.");
          return result(false);
        }
        if (!await sendCurrentBatch("Snapchat recipient limit reached")) return result(false);
        if (processed.size >= MASS_SNAP_MAX_RECIPIENTS) return result(submittedAny);
        if (!await reopenRecipientList()) return result(false);
        continue;
      }
      if (!selectedRecipientConfirmed(state, pending)) {
        context.onLog(
          `Mass Snap: Snapchat did not expose a selected marker for ${JSON.stringify(pending.name)} after the dispatched tap; counting that one tap without retrying.`,
        );
      }
      processed.add(key);
      batchSelected++;
      continue;
    }

    const before = scan.listSignature;
    if (!await swipeMassSnapList(context, state, scan)) return result(false);
    scrollCount++;
    state = await dump(context.serial);
    scan = scanMassSnapRecipientList(state, true);
    if (!scan.stopReached && scan.listSignature === before) {
      context.onLog("Mass Snap stopped: the recipient list did not advance after the verified fast swipe.");
      return result(false);
    }
  }

  if (context.isAborted()) return result(false);
  return result(submittedAny);
}
