import * as android from "../../../androidManager";
import type { SnapchatContext, UiState } from "../context";
import {
  MASS_SNAP_MAX_RECIPIENTS,
  MASS_SNAP_RECIPIENT_BATCH_SIZE,
  dismissRecipientLimitIfPresent,
  isSamePointInside,
  isSnapchatNode,
  listStateLooksLikeSendTo,
  normalizeName,
  scanMassSnapRecipientList,
  selectedRecipientNames,
  selectedRecipientRowCount,
  tapMassSnapSend,
  type MassSnapRecipientsResult,
} from "./massSnapRecipients";
import { center, dump, shortResourceId, tapNode, waitForSnapchatPageSettle } from "../runtime";

const MAX_RECIPIENT_LIST_SWIPES = 120_000;

function listSignature(rows: Array<{ name: string; bounds: number[] }>): string {
  return rows
    .map(row => `${normalizeName(row.name)}@${row.bounds.join(",")}`)
    .join("|");
}

async function swipeOriginalRecipientList(
  context: SnapchatContext,
  state: UiState,
  scan: ReturnType<typeof scanMassSnapRecipientList>,
): Promise<UiState | null> {
  const scrollNode = scan.scrollNode;
  if (!scrollNode) {
    context.onLog("Mass Snap stopped: the live Send To hierarchy did not expose a scrollable recipient list.");
    return null;
  }
  const visibleRows = scan.rows.filter(row =>
    row.bounds[3] > row.bounds[1] &&
    center(row.node).x >= scrollNode.bounds[0] &&
    center(row.node).x <= scrollNode.bounds[2] &&
    center(row.node).y > scrollNode.bounds[1] &&
    center(row.node).y < scrollNode.bounds[3],
  );
  if (visibleRows.length < 2) {
    context.onLog("Mass Snap stopped: no safe live scroll area with at least two visible recipient rows was available.");
    return null;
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
    context.onLog("Mass Snap stopped: the live recipient rows did not leave enough space for a safe scroll.");
    return null;
  }
  const travel = Math.min(480, Math.max(180, Math.round(visibleSpan * 0.48)));
  const end = Math.max(top, start - travel);
  if (end >= start) {
    context.onLog("Mass Snap stopped: the measured recipient-list swipe had no safe travel distance.");
    return null;
  }
  const x = Math.round((scrollNode.bounds[0] + scrollNode.bounds[2]) / 2);
  const before = listSignature(scan.rows);
  context.onLog(
    `Mass Snap: fast-scrolling the live recipient list ${Math.round(start - end)}px ` +
    `at x=${x} (${first.name} through ${last.name}); using a 130ms swipe.`,
  );
  await android.swipe(context.serial, x, Math.round(start), x, Math.round(end), 130, false);
  await context.sleep(120, "exact");
  if (context.isAborted()) return null;
  const afterState = await dump(context.serial);
  const after = scanMassSnapRecipientList(afterState, true);
  if (listSignature(after.rows) === before && !after.stopReached) {
    context.onLog("Mass Snap stopped: the fast swipe did not expose a new recipient-list position.");
    return null;
  }
  return afterState;
}

export async function selectMassSnapRecipientsOriginal(
  context: SnapchatContext,
): Promise<MassSnapRecipientsResult> {
  const processed = new Set<string>();
  let recentsSeen = false;
  let scrollCount = 0;
  let batchSelected = 0;
  let totalSelectedRows = 0;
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
      context.onLog(
        `Mass Snap stopped: Android Back failed before continuing (${error instanceof Error ? error.message : "unknown error"}).`,
      );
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
    context.onLog(
      `Mass Snap: reopened the reordered list; continuing from the first live recipient not already selected in this run.`,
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
      context.onLog("Mass Snap stopped: the Send To page already had selected recipients; refusing to add or toggle uncertain selections.");
      return result(false);
    }
  }

  while (!context.isAborted()) {
    const scan = scanMassSnapRecipientList(state, recentsSeen);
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
      if (batchSelected > 0 && !await sendCurrentBatch("final recipient boundary reached")) return result(false);
      return result(submittedAny, true);
    }
    if (scan.stopReached && !pending) {
      context.onLog("Mass Snap: the invite-only contact boundary appeared before a confirmed self/My AI label; stopping without selecting invitees.");
      if (batchSelected > 0 && !await sendCurrentBatch("safe recipient boundary reached")) return result(false);
      return result(submittedAny);
    }
    if (totalSelectedRows >= MASS_SNAP_MAX_RECIPIENTS) {
      context.onLog(`Mass Snap: reached the ${MASS_SNAP_MAX_RECIPIENTS}-recipient safety cap without finding the self/My AI label.`);
      if (batchSelected > 0 && !await sendCurrentBatch("6,000-recipient safety cap reached")) return result(false);
      return result(submittedAny);
    }

    if (pending) {
      const targetName = normalizeName(pending.name);
      context.onLog(
        `Mass Snap: selecting ${JSON.stringify(pending.name)} from the live recipient list at row center ` +
        `(${center(pending.node).x},${center(pending.node).y}), bounds=[${pending.bounds.join(",")}].`,
      );
      try {
        const dispatched = await tapNode(context, pending.node, `select Mass Snap recipient ${pending.name}`, 0, true);
        if (!dispatched) context.onLog("Mass Snap: tap feedback was unavailable; continuing to verify the one dispatched tap without retrying.");
      } catch (error) {
        context.onLog(
          `Mass Snap: recipient tap reported an error${error instanceof Error ? ` (${error.message})` : ""}; checking the one dispatched tap without retrying.`,
        );
      }
      await context.sleep(150, "exact");
      if (context.isAborted()) return result(false);
      state = await dump(context.serial);
      const afterScan = scanMassSnapRecipientList(state, true);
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
          `Mass Snap stopped: the screen returned no Snapchat recipient rows after tapping ${pending.name}.`,
        );
        return result(false);
      }
      const remainsVisible = afterScan.rows.some(row => normalizeName(row.name) === targetName);
      const selectedInFooter = selectedRecipientNames(state).includes(targetName);
      const selectedMarker = state.nodes.some(node =>
        isSnapchatNode(node) && node.selected && isSamePointInside(pending.node, center(node)),
      );
      if (remainsVisible && !selectedInFooter && !selectedMarker) {
        context.onLog(
          `Mass Snap stopped: the one tap did not select or remove ${pending.name}; it will not repeat the tap.`,
        );
        return result(false);
      }
      context.onLog(
        `Mass Snap: the one tap selected or removed ${pending.name}; continuing from the next live recipient row without repeating it.`,
      );
      processed.add(targetName);
      batchSelected++;
      totalSelectedRows++;
      continue;
    }

    if (scrollCount >= MAX_RECIPIENT_LIST_SWIPES) {
      context.onLog(`Mass Snap stopped: the original recipient-list traversal reached its ${MAX_RECIPIENT_LIST_SWIPES}-swipe limit.`);
      return result(false);
    }
    if (scan.rows.length === 0) {
      context.onLog("Mass Snap stopped: no live recipient row was available for the original list traversal.");
      return result(false);
    }
    const progressed = await swipeOriginalRecipientList(context, state, scan);
    if (!progressed) return result(false);
    scrollCount++;
    state = progressed;
  }

  if (context.isAborted()) return result(false);
  return result(submittedAny);
}
