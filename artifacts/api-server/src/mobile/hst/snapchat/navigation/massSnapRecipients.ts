import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, shortResourceId, tapNode } from "../runtime";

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
  sectionVisible: boolean;
  listSignature: string;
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
  const contactsHeading = state.nodes.find(node =>
    isSnapchatNode(node) &&
    matchingSectionText(node, /^contacts$/i) &&
    !/TextView/i.test(node.className) &&
    node.bounds[1] > listContentTop,
  );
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
    ((matchingSectionText(node, /^my ai$/i) ||
      matchingSectionText(node, /\(\s*me\s*\)$/i)) &&
      center(node).y > listContentTop) ||
    (node === contactsHeading) ||
    (matchingSectionText(node, /^we will send your contact this link\b/i) &&
      !/TextView/i.test(node.className) && node.bounds[1] > listContentTop),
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
        Boolean(text) &&
        !/(?:TextView|EditText)/i.test(node.className) &&
        !/^recents and suggested$/i.test(text) &&
        !/^contacts$/i.test(text) &&
        !/^we will send your contact this link\b/i.test(text) &&
        !/^last snap$/i.test(text) &&
        !/^my ai$/i.test(text) &&
        !/\(\s*me\s*\)$/i.test(text) &&
        y > (recentsHeading?.bounds[3] ?? listContentTop) &&
        y < stopY &&
        (!contactsHeading || y < contactsHeading.bounds[1]);
    });

    for (const label of names) {
      const point = center(label);
      const widthFloor = (scrollNode?.bounds[2] ?? 0) - (scrollNode?.bounds[0] ?? 0);
      const rowContainers = state.nodes.filter(node => {
        if (!isSnapchatNode(node) || node === label || /(?:TextView|EditText|javaClass)/i.test(node.className)) return false;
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
  const visibleNames = rows.map(row => normalizeName(row.name));
  const listSignature = `${sectionVisible ? "R" : "-"}:${visibleNames.join("|")}:` +
    `${stopReached ? "STOP" : ""}`;
  return { rows, scrollNode, stopReached, sectionVisible, listSignature };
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

export function findMassSnapSendChevron(
  state: UiState,
): { point: { x: number; y: number }; bounds: [number, number, number, number] } | null {
  const footer = state.nodes.find(node =>
    isSnapchatNode(node) && shortResourceId(node) === "send_to_confirmation_bar",
  );
  const send = state.nodes.find(node =>
    isSnapchatNode(node) &&
    node.visibleToUser !== false &&
    node.clickable &&
    shortResourceId(node) === "send_to_send_button" &&
    /^send$/i.test(node.desc.trim() || node.text.trim()),
  );
  if (!footer || !send) return null;

  const point = center(send);
  const footerWidth = footer.bounds[2] - footer.bounds[0];
  const footerHeight = footer.bounds[3] - footer.bounds[1];
  const insideFooter =
    point.x >= footer.bounds[0] && point.x <= footer.bounds[2] &&
    point.y >= footer.bounds[1] && point.y <= footer.bounds[3];
  const bottomRight =
    point.x >= footer.bounds[0] + footerWidth * 0.75 &&
    point.y >= footer.bounds[1] + footerHeight * 0.5;
  return insideFooter && bottomRight
    ? { point, bounds: send.bounds }
    : null;
}

function scanSignature(scan: RecipientListScan): string {
  return scan.rows.map(row => normalizeName(row.name)).join("|");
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

export async function selectMassSnapRecipients(context: SnapchatContext): Promise<boolean> {
  let state = await dump(context.serial);
  if (!listStateLooksLikeSendTo(state)) {
    context.onLog("Mass Snap stopped: Snapchat's Send To list and Recents and Suggested section were not both confirmed.");
    return false;
  }
  if (selectedRecipientNames(state).length) {
    context.onLog("Mass Snap stopped: the Send To page already had selected recipients; refusing to add or toggle uncertain selections.");
    return false;
  }

  const processed = new Set<string>();
  let recentsSeen = false;
  let stopSeen = false;
  let scrollCount = 0;

  while (!context.isAborted()) {
    let scan = scanMassSnapRecipientList(state, recentsSeen);
    recentsSeen ||= scan.sectionVisible;
    if (!recentsSeen) {
      context.onLog("Mass Snap stopped: Recents and Suggested could not be confirmed in the live Send To hierarchy.");
      return false;
    }
    const pending = scan.rows.find(row => !processed.has(normalizeName(row.name)));
    if (pending) {
      const key = normalizeName(pending.name);
      context.onLog(
        `Mass Snap: selecting ${JSON.stringify(pending.name)} from Recents and Suggested at row center ` +
        `(${center(pending.node).x},${center(pending.node).y}), bounds=[${pending.bounds.join(",")}].`,
      );
      // Recipient selection leaves Send To open; confirm the selected state
      // below instead of imposing the 5–7.5s page-navigation settle delay.
      if (!await tapNode(context, pending.node, `select Mass Snap recipient ${pending.name}`, 0, true)) {
        return false;
      }
      processed.add(key);
      await context.sleep(150, "exact");
      if (context.isAborted()) return false;
      state = await dump(context.serial);
      if (!selectedRecipientConfirmed(state, pending)) {
        context.onLog(
          `Mass Snap stopped: Snapchat did not expose ${JSON.stringify(pending.name)} as selected after one row tap; no second tap was sent.`,
        );
        return false;
      }
      continue;
    }

    if (scan.stopReached) {
      stopSeen = true;
      context.onLog(
        `Mass Snap: reached the live ${(scan.rows.length ? "self/My AI/Contacts boundary" : "Contacts boundary")}; ` +
        `${processed.size} Recents and Suggested recipient(s) selected after ${scrollCount} fast scroll(s). ` +
        "No Contact-section row was tapped.",
      );
      break;
    }
    const before = scan.listSignature;
    if (!await swipeMassSnapList(context, state, scan)) return false;
    scrollCount++;
    state = await dump(context.serial);
    scan = scanMassSnapRecipientList(state, true);
    if (!scan.stopReached && scan.listSignature === before) {
      context.onLog("Mass Snap stopped: the recipient list did not advance after the verified fast swipe.");
      return false;
    }
  }

  if (context.isAborted()) return false;
  if (!stopSeen || !processed.size) {
    context.onLog("Mass Snap stopped: no safe recipient boundary and selected contact set were both confirmed; no Snap was sent.");
    return false;
  }
  const sendTarget = findMassSnapSendChevron(await dump(context.serial));
  if (!sendTarget) {
    context.onLog("Mass Snap stopped: Snapchat's live bottom-right Send chevron was not exposed after recipient selection.");
    return false;
  }
  context.onLog(
    `Mass Snap: ${processed.size} recipient(s) selected; tapping the live bottom-right Send chevron ` +
    `at (${sendTarget.point.x},${sendTarget.point.y}), bounds=[${sendTarget.bounds.join(",")}].`,
  );
  await android.tap(
    context.serial,
    sendTarget.point.x,
    sendTarget.point.y,
    "bot",
    "Snapchat: send to selected Mass Snap recipients with the bottom-right chevron",
    "automation",
    { exact: true },
  );
  return true;
}
