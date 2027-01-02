import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, shortResourceId } from "../runtime";

export type AddFriendsScrollReplayIO = {
  dump: (serial: string) => Promise<UiState>;
  swipe: (
    serial: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMs?: number,
    applyLegacyJitter?: boolean,
  ) => Promise<void>;
};

const realReplayIO: AddFriendsScrollReplayIO = {
  dump,
  swipe: android.swipe,
};

const observedForwardScrollRatioBySerial = new Map<string, number>();

function forwardScrollRatio(serial: string): number {
  return observedForwardScrollRatioBySerial.get(serial) ?? 1;
}

function calibratedForwardDistance(serial: string, desiredContentTravel: number): number {
  const knownRatio = observedForwardScrollRatioBySerial.get(serial);
  return Math.round(desiredContentTravel / (knownRatio ?? 1));
}

function calibratedForwardSwipeDuration(_serial: string, fingerTravel: number): number {
  // Learning from a prior requested duration let one slow/misread swipe teach
  // every later swipe to be slow too, up to five seconds. Keep movement
  // duration bounded so a list scroll does not become a contact-row hold.
  return Math.max(300, Math.min(900, Math.round(fingerTravel * 2.8)));
}

function recordForwardScrollRatio(
  serial: string,
  rowTopBefore: number,
  rowTopAfter: number,
  fingerTravel: number,
): void {
  const contentTravel = rowTopBefore - rowTopAfter;
  if (contentTravel <= 8 || fingerTravel <= 0) return;
  observedForwardScrollRatioBySerial.set(
    serial,
    Math.max(0.2, Math.min(3, contentTravel / fingerTravel)),
  );
}

export function findFriendListHeading(nodes: UiNode[]): UiNode | undefined {
  const findFriendsHeading = findSectionHeading(nodes, /^find\s+friends$/i);
  const hasAllContactsTitle = nodes.some(node =>
    [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
  ) && !findFriendsHeading;
  const hasFriendsOnSnapchatHeading = !findFriendsHeading && nodes.some(node =>
    [node.text, node.desc].some(value => /^friends\s+on\s+snapchat$/i.test(value.trim())),
  );
  const isAllContacts = hasAllContactsTitle || hasFriendsOnSnapchatHeading;
  if (isAllContacts) {
    return nodes.find(node =>
      [node.text, node.desc].some(value => /^already\s+on\s+snapchat$/i.test(value.trim())),
    ) ?? nodes.find(node =>
      [node.text, node.desc].some(value => /^friends\s+on\s+snapchat$/i.test(value.trim())),
    ) ?? nodes.find(node =>
      [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
    );
  }
  return findFriendsHeading ?? nodes.find(node =>
    !node.clickable &&
    [node.text, node.desc].some(value => /^all contacts$/i.test(value.trim())),
  );
}

function isAllContactsSectionLabel(value: string): boolean {
  const normalized = normalizeSectionHeading(value);
  return /^(?:already\s+on\s+snapchat|friends\s+on\s+snapchat|all\s+contacts|find\s+friends|invite\s+to\s+snapchat)$/i
    .test(normalized);
}

function normalizeSectionHeading(value: string): string {
  return value
    .trim()
    .replace(/\s*(?:\(\s*\d+\s+new\s*\)|\d+\s+new)$/i, "")
    .trim();
}

function isSectionHeadingNode(node: UiNode): boolean {
  return !node.clickable &&
    (shortResourceId(node) === "section-title" || /(?:^|\.)TextView$/i.test(node.className));
}

function findSectionHeading(nodes: UiNode[], label: RegExp): UiNode | undefined {
  return nodes.find(node =>
    isSectionHeadingNode(node) &&
    [node.text, node.desc].some(value => label.test(normalizeSectionHeading(value))),
  );
}

function allContactsFriendRows(nodes: UiNode[], heading: UiNode): UiNode[] {
  const inviteHeading = nodes.find(node =>
    [node.text, node.desc].some(value => /^invite\s+to\s+snapchat$/i.test(value.trim())),
  );
  const rowBottom = inviteHeading?.bounds[1] ?? Number.POSITIVE_INFINITY;
  const placeholders = nodes.filter(node =>
    /^(?:add_button|add button)$/i.test((node.text || node.desc).trim()) &&
    node.bounds[3] > heading.bounds[3] &&
    node.bounds[1] < rowBottom,
  );
  const priority = (node: UiNode) =>
    /FrameLayout/i.test(node.className) ? 0 :
    /ViewGroup/i.test(node.className) ? 1 :
    /(?:^|\.)View$/i.test(node.className) ? 2 : 3;
  const rows = new Map<string, UiNode>();
  for (const placeholder of placeholders) {
    const placeholderCenter = center(placeholder);
    const placeholderHeight = Math.max(1, placeholder.bounds[3] - placeholder.bounds[1]);
    const containers = nodes.filter(node =>
      node !== placeholder &&
      priority(node) < 3 &&
      // Reject a list/header wrapper that begins far above the live Add row.
      placeholder.bounds[1] - node.bounds[1] <= placeholderHeight &&
      node.bounds[0] <= placeholderCenter.x &&
      node.bounds[1] <= placeholderCenter.y &&
      node.bounds[2] >= placeholderCenter.x &&
      node.bounds[3] >= placeholderCenter.y &&
      node.bounds[3] > heading.bounds[3] &&
      node.bounds[1] < rowBottom &&
      !placeholders.some(other => {
        if (other === placeholder) return false;
        const otherCenter = center(other);
        return otherCenter.x >= node.bounds[0] &&
          otherCenter.x <= node.bounds[2] &&
          otherCenter.y >= node.bounds[1] &&
          otherCenter.y <= node.bounds[3];
      }) &&
      node.bounds[2] > node.bounds[0] &&
      node.bounds[3] > node.bounds[1] &&
      nodes.some(label =>
        label !== node &&
        label.bounds[0] >= node.bounds[0] &&
        label.bounds[1] >= node.bounds[1] &&
        label.bounds[2] <= node.bounds[2] &&
        label.bounds[3] <= node.bounds[3] &&
        Boolean(label.text.trim()) &&
        !isAllContactsSectionLabel(label.text || label.desc) &&
        !/^(?:avatar|add_button|add button|in my contacts)$/i.test(label.text.trim()),
      ),
    ).sort((a, b) =>
      Math.abs(a.bounds[1] - placeholder.bounds[1]) -
        Math.abs(b.bounds[1] - placeholder.bounds[1]) ||
      ((a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1])) -
        ((b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1])) ||
      priority(a) - priority(b),
    );
    const row = containers[0];
    if (row) rows.set(row.bounds.join(","), row);
  }
  return [...rows.values()].sort((a, b) => a.bounds[1] - b.bounds[1]);
}

export function findFriendsRows(nodes: UiNode[]): UiNode[] {
  const isFriendsOnSnapchatLabel = (node: UiNode) =>
    [node.text, node.desc].some(value => /^friends\s+on\s+snapchat$/i.test(value.trim()));
  const findFriendsHeading = findSectionHeading(nodes, /^find\s+friends$/i);
  const rowsInSection = (heading: UiNode, rowIds: Set<string>): UiNode[] => {
    const titleIndex = nodes.indexOf(heading);
    if (titleIndex < 0) return [];
    const nextSectionIndex = nodes.findIndex((node, index) =>
      index > titleIndex &&
      isSectionHeadingNode(node) &&
      (
        shortResourceId(node) === "section-title" ||
        isAllContactsSectionLabel(node.text || node.desc)
      ),
    );
    return nodes
      .slice(titleIndex + 1, nextSectionIndex < 0 ? nodes.length : nextSectionIndex)
      .filter(node =>
        rowIds.has(shortResourceId(node)) &&
        node.bounds[2] > node.bounds[0] &&
        node.bounds[3] > node.bounds[1],
      )
      .sort((a, b) => a.bounds[1] - b.bounds[1]);
  };

  // Snapchat's Add Friends page can expose the actual contact list under
  // "Friends On Snapchat" using scu-friend-cell rows. This is still the normal
  // Find Friends page; the "All contacts" button beside the heading is only a
  // route control, not proof that the All Contacts list is open.
  if (findFriendsHeading) {
    const recommendationRows = rowsInSection(
      findFriendsHeading,
      new Set(["scu_search_friend_cell"]),
    );
    if (recommendationRows.length > 0) return recommendationRows;
  }

  const friendsOnSnapchatHeading = nodes.find(node =>
    shortResourceId(node) === "section-title" &&
    isFriendsOnSnapchatLabel(node),
  ) ?? nodes.find(node =>
    !node.clickable &&
    /(?:^|\.)TextView$/i.test(node.className) &&
    isFriendsOnSnapchatLabel(node),
  );
  if (friendsOnSnapchatHeading) {
    return rowsInSection(
      friendsOnSnapchatHeading,
      new Set(["scu-friend-cell", "scu_search_friend_cell"]),
    );
  }

  const allContactsHeading = nodes.find(node =>
    [node.text, node.desc].some(value => /^already\s+on\s+snapchat$/i.test(value.trim())),
  ) ?? nodes.find(node =>
    shortResourceId(node) === "section-title" &&
    [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
  );
  const isExplicitAllContactsSection = nodes.some(node =>
    [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
  ) && !findFriendsHeading;
  if ((allContactsHeading || isExplicitAllContactsSection) && !findFriendsHeading) {
    const heading = allContactsHeading ?? nodes.find(node =>
      [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
    );
    if (heading) return allContactsFriendRows(nodes, heading);
  }

  return [];
}

export function contactNameInRow(nodes: UiNode[], row: UiNode): string {
  const resultTitle = nodes.find(node =>
    shortResourceId(node) === "result-title" &&
    node.bounds[0] >= row.bounds[0] &&
    node.bounds[1] >= row.bounds[1] &&
    node.bounds[2] <= row.bounds[2] &&
    node.bounds[3] <= row.bounds[3],
  );
  if (resultTitle) return resultTitle.text.trim() || resultTitle.desc.trim();
  const isAllContactsTitle = nodes.some(node =>
    [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
  ) && !findSectionHeading(nodes, /^find\s+friends$/i);
  const hasFriendsOnSnapchatHeading = !findSectionHeading(nodes, /^find\s+friends$/i) && nodes.some(node =>
    [node.text, node.desc].some(value => /^friends\s+on\s+snapchat$/i.test(value.trim())),
  );
  const isAllContacts = isAllContactsTitle || hasFriendsOnSnapchatHeading;
  if (!isAllContacts) return "";
  return nodes
    .filter(node =>
      node.bounds[0] >= row.bounds[0] &&
      node.bounds[1] >= row.bounds[1] &&
      node.bounds[2] <= row.bounds[2] &&
      node.bounds[3] <= row.bounds[3] &&
      Boolean(node.text.trim()) &&
      !/^(?:avatar|add_button|add button|in my contacts)$/i.test(node.text.trim()) &&
      !isAllContactsSectionLabel(node.text || node.desc),
    )
    .sort((a, b) => a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0])[0]
    ?.text.trim() ?? "";
}

/** Move the first recommendation into the same screen position it will occupy below its heading. */
export async function revealAddFriendsSuggestions(
  context: SnapchatContext,
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
  replayIO: AddFriendsScrollReplayIO = realReplayIO,
): Promise<UiNode[]> {
  const incoming = findSectionHeading(nodes, /^added\s+me$/i);
  const suggestions = findSectionHeading(nodes, /^find\s+friends$/i);
  if (!incoming || !suggestions) {
    context.onLog(
      `Add Friends: initial section reveal not needed; ` +
      `Added Me heading=${incoming ? "found" : "not found"}, ` +
      `Find friends heading=${suggestions ? "found" : "not found"}.`,
    );
    return nodes;
  }
  if (incoming.bounds[1] >= suggestions.bounds[1]) {
    context.onLog("Add Friends: Added Me is not above Find friends; no initial section swipe is needed.");
    return nodes;
  }

  const firstSuggestion = findFriendsRows(nodes).find(row =>
    row.bounds[3] > suggestions.bounds[3] &&
    row.bounds[1] < screenHeight * 0.85,
  );
  const anchorName = firstSuggestion && contactNameInRow(nodes, firstSuggestion);
  if (!firstSuggestion || !anchorName ||
      !Number.isFinite(screenWidth) || screenWidth <= 0 ||
      !Number.isFinite(screenHeight) || screenHeight <= 0) {
    context.onLog("Add Friends: could not identify the first Find friends contact; no section scroll was sent.");
    return [];
  }

  // Keep the contact's offset under its heading and align that live row with
  // the Added Me heading's starting position. Sticky headings alone are not a
  // reliable signal that the list content has settled.
  const destination = incoming.bounds[1] + firstSuggestion.bounds[1] - suggestions.bounds[1];
  const tolerance = Math.max(24, Math.round(screenHeight * 0.02));
  const minimumTravel = Math.max(36, Math.round(screenHeight * 0.025));
  const minimumGestureY = Math.ceil(screenHeight * 0.12);
  const maximumGestureY = Math.floor(screenHeight * 0.82);
  const maximumTravel = maximumGestureY - minimumGestureY;
  if (maximumTravel < minimumTravel) {
    context.onLog(`Add Friends: no safe swipe lane can reach the first Find friends contact ${anchorName}; no contact action was sent.`);
    return [];
  }
  let current = nodes;
  for (let attempt = 0; attempt < 4 && !context.isAborted(); attempt++) {
    const row = findFriendsRows(current).find(candidate =>
      normalizeContactName(contactNameInRow(current, candidate)) === normalizeContactName(anchorName),
    );
    if (!row) {
      context.onLog(`Add Friends: first Find friends contact ${anchorName} disappeared during section positioning; no contact action was sent.`);
      return [];
    }
    const alignmentError = row.bounds[1] - destination;
    if (Math.abs(alignmentError) <= tolerance) {
      context.onLog(`Add Friends: first Find friends contact ${anchorName} reached its starting position (y=${row.bounds[1]}, target=${destination}).`);
      return current;
    }
    if (alignmentError < -tolerance) {
      context.onLog(`Add Friends: first Find friends contact ${anchorName} overshot its target by ${Math.abs(alignmentError)}px; refusing a backward swipe.`);
      return [];
    }

    const observedRatio = observedForwardScrollRatioBySerial.get(context.serial);
    let requestedDistance = observedRatio
      // Snap's scroll distance changes with gesture speed, so use a cautious
      // portion of the learned estimate and measure again rather than fling past
      // the target with one large correction.
      ? Math.round((alignmentError / observedRatio) * 0.75)
      : Math.max(minimumTravel, Math.round(alignmentError * 0.43));
    if (requestedDistance < minimumTravel) {
      const minimumExpectedMovement = minimumTravel * (observedRatio ?? 1);
      if (minimumExpectedMovement <= alignmentError + tolerance) {
        requestedDistance = minimumTravel;
      }
    }
    if (requestedDistance < minimumTravel) {
      context.onLog(`Add Friends: ${anchorName} needs only ${requestedDistance}px more travel, below the safe swipe threshold; no section scroll was sent.`);
      return [];
    }
    const distance = Math.min(requestedDistance, maximumTravel);
    const lane = blankRowLane(current, row, screenWidth, Math.max(8, Math.round(screenWidth * 0.01)));
    if (lane.fallback) {
      context.onLog(
        `Add Friends stopped: no verified blank swipe lane was exposed while positioning ${anchorName}; no swipe was sent.`,
      );
      return [];
    }
    const gesture = fitVerticalGesture(
      center(row).y,
      -distance,
      minimumGestureY,
      maximumGestureY,
    );
    const durationMs = calibratedForwardSwipeDuration(context.serial, gesture.distance);
    const previousTop = row.bounds[1];
    context.onLog(
      `Add Friends: positioning first Find friends contact ${anchorName} ` +
      `(row y=${previousTop}, target=${destination}, swipe=${gesture.distance}px/${durationMs}ms` +
      `${observedRatio ? `, learned movement ratio=${observedRatio.toFixed(2)}` : ", initial calibration swipe"}).`,
    );
    await replayIO.swipe(context.serial, lane.x, gesture.startY, lane.x, gesture.endY, durationMs, false);
    await context.sleep(750, "exact");
    current = (await replayIO.dump(context.serial)).nodes;
    const movedAnchor = findFriendsRows(current).find(candidate =>
      normalizeContactName(contactNameInRow(current, candidate)) === normalizeContactName(anchorName),
    );
    if (!movedAnchor) {
      context.onLog(`Add Friends: first Find friends contact ${anchorName} was no longer exposed after the positioning swipe; no contact action was sent.`);
      return [];
    }
    const measuredContentMovement = previousTop - movedAnchor.bounds[1];
    recordForwardScrollRatio(context.serial, previousTop, movedAnchor.bounds[1], gesture.distance);
    context.onLog(
      `Add Friends: ${anchorName} moved ${Math.round(measuredContentMovement)}px ` +
      `for ${gesture.distance}px finger travel; next target residual=${Math.round(movedAnchor.bounds[1] - destination)}px` +
      `${observedForwardScrollRatioBySerial.has(context.serial)
        ? `, learned movement ratio=${observedForwardScrollRatioBySerial.get(context.serial)!.toFixed(2)}`
        : ", movement ratio not yet reliable"}.`,
    );
  }
  if (!context.isAborted()) {
    const finalRow = findFriendsRows(current).find(candidate =>
      normalizeContactName(contactNameInRow(current, candidate)) === normalizeContactName(anchorName),
    );
    if (finalRow && Math.abs(finalRow.bounds[1] - destination) <= tolerance) {
      context.onLog(
        `Add Friends: first Find friends contact ${anchorName} reached its starting position ` +
        `(y=${finalRow.bounds[1]}, target=${destination}) after four measured swipes.`,
      );
      return current;
    }
  }
  context.onLog(`Add Friends: first Find friends contact ${anchorName} did not reach its starting position after four measured swipes; no contact action was sent.`);
  return [];
}

function normalizeContactName(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff\ufe0e\ufe0f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");
}

function blankRowLane(
  nodes: UiNode[],
  row: UiNode,
  screenWidth: number,
  minimumLaneWidth = 8,
): { x: number; leftWidth: number; rightWidth: number; fallback: boolean } {
  if (row.clickable) {
    return { x: 0, leftWidth: 0, rightWidth: 0, fallback: true };
  }
  const children = nodes.filter(node => {
    const insideRow =
      node !== row &&
      node.bounds[0] >= row.bounds[0] &&
      node.bounds[1] >= row.bounds[1] &&
      node.bounds[2] <= row.bounds[2] &&
      node.bounds[3] <= row.bounds[3];
    if (!insideRow) return false;
    const spansWholeRow =
      node.bounds[0] <= row.bounds[0] + 4 &&
      node.bounds[2] >= row.bounds[2] - 4;
    const hasVisibleContent =
      Boolean(node.text.trim() || node.desc.trim()) ||
      /(?:TextView|EditText|ImageView|Button|SurfaceView|TextureView)/i.test(node.className) ||
      /(?:avatar|friend-cell-dismiss|result-title|add-button|camera-button)/i.test(node.resourceId);
    // A full-row clickable wrapper can open a profile on touch. Focusable-only
    // wrappers do not claim touch input and may still contain safe blank lanes.
    if (spansWholeRow && !hasVisibleContent && !node.clickable) return false;
    return true;
  });
  const edgePoint = (side: "left" | "right") => {
    const inset = Math.max(2, Math.round(screenWidth * 0.02));
    const point = side === "left" ? inset : screenWidth - inset;
    return Math.max(row.bounds[0] + 2, Math.min(row.bounds[2] - 2, point));
  };
  const isBlocked = (x: number) => children.some(node =>
    node.bounds[0] - 2 <= x && node.bounds[2] + 2 >= x,
  );
  if (screenWidth <= 0) {
    return { x: 0, leftWidth: 0, rightWidth: 0, fallback: true };
  }
  if (children.length === 0) {
    return {
      x: edgePoint("left"),
      leftWidth: 0,
      rightWidth: 0,
      fallback: true,
    };
  }

  const visibleContent = children.filter(node =>
    node.resourceId !== "all-contacts-add-action-zone",
  );
  const firstContentX = Math.min(...visibleContent.map(node => node.bounds[0]));
  const lastContentX = Math.max(...visibleContent.map(node => node.bounds[2]));
  const inset = Math.round(screenWidth * 0.04);
  const lanes = [
    {
      min: Math.max(row.bounds[0] + 4, inset + 4),
      max: Math.min(firstContentX - 4, screenWidth - inset - 4),
    },
    {
      min: Math.max(lastContentX + 4, inset + 4),
      max: Math.min(row.bounds[2] - 4, screenWidth - inset - 4),
    },
  ];
  // Subtract row-local blockers from the blank side gutters. All Contacts
  // inherits the Add-button X from Find Friends, so its known action column is
  // represented as a blocker even when Snapchat exposes no button node there.
  // Treating the whole right gutter as clear could otherwise swipe directly
  // through the live Add controls and leave the next contact unmoved.
  const clearSegments = (lane: { min: number; max: number }) => {
    if (lane.max <= lane.min) return [];
    let segments = [{ min: lane.min, max: lane.max }];
    for (const blocker of children) {
      const blockedMin = blocker.bounds[0] - 2;
      const blockedMax = blocker.bounds[2] + 2;
      segments = segments.flatMap(segment => {
        if (blockedMax <= segment.min || blockedMin >= segment.max) return [segment];
        const remaining = [];
        if (blockedMin > segment.min) remaining.push({ min: segment.min, max: blockedMin });
        if (blockedMax < segment.max) remaining.push({ min: blockedMax, max: segment.max });
        return remaining;
      });
    }
    return segments.filter(segment => segment.max > segment.min);
  };
  const laneSegments = lanes.map(clearSegments);
  const maxSegmentWidth = (segments: Array<{ min: number; max: number }>) =>
    Math.max(0, ...segments.map(segment => segment.max - segment.min));
  const leftWidth = maxSegmentWidth(laneSegments[0]);
  const rightWidth = maxSegmentWidth(laneSegments[1]);
  const safeLane = laneSegments.flat().find(segment =>
    segment.max - segment.min >= minimumLaneWidth,
  );
  if (!safeLane) {
    const widestLane = laneSegments.flat()
      .sort((left, right) => (right.max - right.min) - (left.max - left.min))[0];
    if (widestLane) {
      return {
        x: Math.round((widestLane.min + widestLane.max) / 2),
        leftWidth,
        rightWidth,
        fallback: true,
      };
    }
    const preferredSide = firstContentX - row.bounds[0] >= row.bounds[2] - lastContentX
      ? "left"
      : "right";
    const preferredPoint = edgePoint(preferredSide);
    const alternatePoint = edgePoint(preferredSide === "left" ? "right" : "left");
    return {
      x: !isBlocked(preferredPoint) ? preferredPoint : alternatePoint,
      leftWidth,
      rightWidth,
      fallback: true,
    };
  }
  return {
    x: Math.round((safeLane.min + safeLane.max) / 2),
    leftWidth,
    rightWidth,
    fallback: false,
  };
}

function hasFriendProfileActionSheet(nodes: UiNode[]): boolean {
  const labels = nodes.flatMap(node => [node.text, node.desc])
    .map(value => value.trim().toLowerCase());
  return labels.includes("block") &&
    labels.includes("report") &&
    labels.some(value => value.startsWith("send profile to"));
}

function closestNamedRow(
  nodes: UiNode[],
  rows: UiNode[],
  name: string,
  referenceY: number,
): UiNode | undefined {
  const normalizedName = normalizeContactName(name);
  return rows
    .filter(row => normalizeContactName(contactNameInRow(nodes, row)) === normalizedName)
    .sort((a, b) =>
      Math.abs(center(a).y - referenceY) - Math.abs(center(b).y - referenceY),
    )[0];
}

function closestVisibleRow(
  rows: UiNode[],
  referenceY: number,
  listTop: number,
  safeTop: number,
  safeBottom: number,
): UiNode | undefined {
  return rows
    .filter(row =>
      row.bounds[1] > Math.max(listTop, safeTop) &&
      row.bounds[3] < safeBottom,
    )
    .sort((a, b) =>
      Math.abs(center(a).y - referenceY) - Math.abs(center(b).y - referenceY),
    )[0];
}

function fitVerticalGesture(
  anchorY: number,
  fingerDelta: number,
  minimumY: number,
  maximumY: number,
): { startY: number; endY: number; distance: number } {
  const lower = Math.max(1, Math.min(minimumY, maximumY - 1));
  const upper = Math.max(lower + 1, maximumY);
  const requestedDistance = Math.max(1, Math.round(Math.abs(fingerDelta)));
  const distance = Math.min(requestedDistance, upper - lower);
  const midpoint = Math.max(
    lower + distance / 2,
    Math.min(upper - distance / 2, anchorY),
  );
  const delta = Math.sign(fingerDelta || -1) * distance;
  return {
    startY: Math.round(midpoint - delta / 2),
    endY: Math.round(midpoint + delta / 2),
    distance,
  };
}

function liveListHeaderSwipePath(
  nodes: UiNode[],
  firstVisibleRow: UiNode | undefined,
  distance: number,
  screenWidth: number,
  screenHeight: number,
): { x: number; startY: number; endY: number; distance: number; laneWidth: number } | null {
  if (!firstVisibleRow || distance <= 0 || screenWidth <= 0 || screenHeight <= 0) return null;
  const container = nodes.filter(node =>
    (node.scrollable === true || shortResourceId(node) === "add_friends_by_username") &&
    node.bounds[0] <= firstVisibleRow.bounds[0] &&
    node.bounds[1] <= firstVisibleRow.bounds[1] &&
    node.bounds[2] >= firstVisibleRow.bounds[2] &&
    node.bounds[3] >= firstVisibleRow.bounds[3],
  ).sort((left, right) =>
    (left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1]) -
    (right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1]),
  )[0];
  if (!container) return null;
  const safeTop = Math.ceil(screenHeight * 0.12);
  const safeBottom = Math.floor(screenHeight * 0.82);
  // A 4px gap is inside Android's touch slop: the down event can still land
  // on the clickable contact row and open its profile instead of scrolling.
  // Keep the complete gesture and its touch slop above the live row.
  const rowTouchClearance = Math.max(12, Math.round(screenHeight * 0.006));
  const startY = firstVisibleRow.bounds[1] - rowTouchClearance;
  const endY = startY - Math.round(distance);
  const minimumY = Math.max(container.bounds[1] + 4, safeTop);
  const maximumY = Math.min(container.bounds[3] - 4, safeBottom);
  if (startY > maximumY || endY < minimumY || endY >= startY) return null;

  const minimumX = Math.max(container.bounds[0] + 4, Math.ceil(screenWidth * 0.04) + 4);
  const maximumX = Math.min(container.bounds[2] - 4, screenWidth - Math.ceil(screenWidth * 0.04) - 4);
  const bandTop = endY;
  const bandBottom = startY;
  const blockers = nodes.filter(node => {
    if (node === container ||
        node.bounds[1] >= bandBottom ||
        node.bounds[3] <= bandTop) return false;
    return node.clickable ||
      Boolean(node.text.trim() || node.desc.trim()) ||
      /(?:TextView|EditText|ImageView|ImageButton|Button|Switch|CheckBox)/i.test(node.className);
  });
  let segments = [{ min: minimumX, max: maximumX }];
  for (const blocker of blockers) {
    const blockedMin = blocker.bounds[0] - 2;
    const blockedMax = blocker.bounds[2] + 2;
    segments = segments.flatMap(segment => {
      if (blockedMax <= segment.min || blockedMin >= segment.max) return [segment];
      const remaining: Array<{ min: number; max: number }> = [];
      if (blockedMin > segment.min) remaining.push({ min: segment.min, max: blockedMin });
      if (blockedMax < segment.max) remaining.push({ min: blockedMax, max: segment.max });
      return remaining;
    });
  }
  const minimumLaneWidth = Math.max(8, Math.round(screenWidth * 0.01));
  const lane = segments
    .filter(segment => segment.max - segment.min >= minimumLaneWidth)
    .sort((a, b) => (b.max - b.min) - (a.max - a.min))[0];
  if (!lane) return null;

  return {
    x: Math.round((lane.min + lane.max) / 2),
    startY,
    endY,
    distance: startY - endY,
    laneWidth: Math.round(lane.max - lane.min),
  };
}

async function recoverFromFriendProfileSheet(
  context: SnapchatContext,
  nodes: UiNode[],
  expectedNextName: string,
  replayIO: AddFriendsScrollReplayIO,
): Promise<UiNode[] | null> {
  if (!hasFriendProfileActionSheet(nodes)) return null;
  context.onLog(
    "Add Friends: a list swipe opened a contact options sheet; pressing Android Back once before continuing.",
  );
  try {
    await android.keyevent(context.serial, 4);
  } catch (error) {
    context.onLog(
      `Add Friends: could not close the accidental contact options sheet` +
      `${error instanceof Error ? ` (${error.message})` : ""}.`,
    );
    return [];
  }
  await context.sleep(500, "exact");
  if (context.isAborted()) return [];
  const refreshed = (await replayIO.dump(context.serial)).nodes;
  if (hasFriendProfileActionSheet(refreshed)) {
    context.onLog("Add Friends: the contact options sheet remained open after Back; no contact action was sent.");
    return [];
  }
  const heading = findFriendListHeading(refreshed);
  const nextRow = closestNamedRow(
    refreshed,
    findFriendsRows(refreshed),
    expectedNextName,
    Number.POSITIVE_INFINITY,
  );
  if (!heading || !nextRow) {
    context.onLog(
      `Add Friends: the options sheet closed, but the live list did not confirm ${expectedNextName}; ` +
      "continuing without selecting a different contact.",
    );
    return [];
  }
  context.onLog(
    `Add Friends: closed the accidental options sheet and confirmed ${expectedNextName} is still on the live list.`,
  );
  return refreshed;
}

export async function scrollAddFriendsListOneSlot(
  context: SnapchatContext,
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
  friendName: string,
  actionLabel = "adding",
  replayIO: AddFriendsScrollReplayIO = realReplayIO,
  expectedNextContactName?: string,
  expectedTargetTop?: number,
  priorHeadingBottom?: number,
  refuseFallbackSwipe = false,
): Promise<boolean> {
  let activeNodes = nodes;
  let initialRows = findFriendsRows(activeNodes);
  let title = findFriendListHeading(activeNodes);
  const safeTop = Math.ceil(screenHeight * 0.12);
  const safeBottom = Math.floor(screenHeight * 0.82);
  let listTop = title?.bounds[3] ?? 0;
  const alignmentTolerance = Math.max(18, Math.round(screenHeight * 0.012));
  const minimumCorrectionTravel = Math.max(36, Math.round(screenHeight * 0.025));
  let visibleRows = initialRows.filter(row =>
    row.bounds[1] > Math.max(listTop, safeTop) &&
    row.bounds[3] < safeBottom,
  );
  if (!Number.isFinite(screenWidth) || screenWidth <= 0 ||
      !Number.isFinite(screenHeight) || screenHeight <= 0) {
    context.onLog(`Add Friends: invalid screen dimensions after ${actionLabel}; scroll could not be dispatched.`);
    return false;
  }
  for (let refresh = 0; refresh < 3 && (!title || visibleRows.length === 0); refresh++) {
    if (context.isAborted()) return false;
    await context.sleep(350, "exact");
    activeNodes = (await replayIO.dump(context.serial)).nodes;
    initialRows = findFriendsRows(activeNodes);
    title = findFriendListHeading(activeNodes);
    listTop = title?.bounds[3] ?? 0;
    visibleRows = initialRows.filter(row =>
      row.bounds[1] > Math.max(listTop, safeTop) &&
      row.bounds[3] < safeBottom,
    );
  }
  if (!title || visibleRows.length === 0) {
    context.onLog(
      `Add Friends: list rows stayed unavailable after three refreshes following ${actionLabel} ${friendName}; ` +
      `refusing an unverified fallback scroll.`,
    );
    return false;
  }
  const normalizedFriendName = normalizeContactName(friendName);
  const matchingRows = visibleRows.filter(row =>
    normalizeContactName(contactNameInRow(activeNodes, row)) === normalizedFriendName,
  );
  const targetRow = matchingRows[0];
  const targetRowIndex = targetRow ? initialRows.indexOf(targetRow) : -1;
  const followingRow = targetRowIndex >= 0 ? initialRows[targetRowIndex + 1] : undefined;
  const expectedNextName = expectedNextContactName?.trim() ||
    (followingRow ? contactNameInRow(activeNodes, followingRow) : "");
  const expectedNextRow = expectedNextName
    ? initialRows.find(row =>
      normalizeContactName(contactNameInRow(activeNodes, row)) === normalizeContactName(expectedNextName),
    )
    : undefined;
  if (!expectedNextName || !expectedNextRow) {
    const visibleContactNames = initialRows
      .map(row => contactNameInRow(activeNodes, row))
      .filter(Boolean)
      .slice(0, 8);
    const visibleRowsSummary = `${initialRows.length} live Find Friends row(s)` +
      (visibleContactNames.length ? `: ${visibleContactNames.join(", ")}` : " with no readable names");
    context.onLog(!expectedNextName
      ? `Add Friends: no next contact name was captured before ${actionLabel} ${friendName}; ` +
        `${visibleRowsSummary}; refusing to guess from the row container height.`
      : `Add Friends: expected next contact “${expectedNextName}” was absent from the fresh list after ` +
        `${actionLabel} ${friendName}; ${visibleRowsSummary}; refusing to guess from the row container height.`,
    );
    return false;
  }
  let expectedNextTop = Number.isFinite(expectedTargetTop)
    ? expectedTargetTop!
    : visibleRows[0].bounds[1];
  let headingBottom = title.bounds[3];
  const isAllContactsPage = refuseFallbackSwipe || (
    activeNodes.some(node =>
      [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
    ) && !activeNodes.some(node =>
      [node.text, node.desc].some(value => /^find\s+friends$/i.test(value.trim())),
    ) && !activeNodes.some(node =>
      [node.text, node.desc].some(value => /^friends\s+on\s+snapchat$/i.test(value.trim())),
    )
  ) || (
    !activeNodes.some(node =>
      [node.text, node.desc].some(value => /^find\s+friends$/i.test(value.trim())),
    ) && activeNodes.some(node =>
      [node.text, node.desc].some(value => /^already\s+on\s+snapchat$/i.test(value.trim())),
    )
  );
  if (Number.isFinite(priorHeadingBottom) && priorHeadingBottom! >= safeTop && headingBottom >= safeTop) {
    expectedNextTop += headingBottom - priorHeadingBottom!;
  }
  const refreshHeadingTarget = (source: UiNode[]) => {
    const liveTitle = findFriendListHeading(source);
    // RecyclerView can retain off-screen section nodes. They are not the
    // visible pinned header and must never drag the target above the viewport.
    if (!liveTitle || liveTitle.bounds[3] < safeTop || headingBottom < safeTop) return;
    const shift = liveTitle.bounds[3] - headingBottom;
    if (shift !== 0) {
      expectedNextTop += shift;
      context.onLog(`Add Friends: live contact-list heading moved ${shift}px; next-contact target updated to ${expectedNextTop}.`);
    }
    headingBottom = liveTitle.bounds[3];
    listTop = headingBottom;
  };
  const preSwipeAlignmentError = expectedNextRow.bounds[1] - expectedNextTop;
  if (Math.abs(preSwipeAlignmentError) <= alignmentTolerance) {
    context.onLog(
      `Add Friends: after ${actionLabel} ${friendName}, ${expectedNextName} is already at the prior top position ` +
      `(y=${expectedNextRow.bounds[1]}, target=${expectedNextTop}); no scroll needed.`,
    );
    return true;
  }
  if (preSwipeAlignmentError < -alignmentTolerance) {
    context.onLog(
      `Add Friends: after ${actionLabel} ${friendName}, ${expectedNextName} is already ` +
      `${Math.abs(preSwipeAlignmentError)}px above the prior top position; refusing a backward swipe.`,
    );
    return false;
  }
  const targetDistance = Math.round(preSwipeAlignmentError);
  const swipeDistance = calibratedForwardDistance(context.serial, targetDistance);
  if (swipeDistance < minimumCorrectionTravel) {
    context.onLog(
      `Add Friends: after ${actionLabel} ${friendName}, ${expectedNextName} needs a ` +
      `${swipeDistance}px move, below the safe minimum; no swipe sent.`,
    );
    return false;
  }
  const minimumLaneWidth = Math.max(8, Math.round(screenWidth * 0.01));
  const headerPath = liveListHeaderSwipePath(
    activeNodes,
    expectedNextRow,
    swipeDistance,
    screenWidth,
    screenHeight,
  );
  if (refuseFallbackSwipe && !headerPath) {
    const firstVisibleTop = visibleRows[0]?.bounds[1];
    const scrollableCount = activeNodes.filter(node => node.scrollable).length;
    context.onLog(
      `Add Friends stopped: the live scrollable list did not expose a clear header lane above its contact rows; ` +
      `scrollable views=${scrollableCount}, first visible row top=${firstVisibleTop ?? "unknown"}, ` +
      `next contact=${expectedNextName}, row top=${expectedNextRow.bounds[1]}, target=${expectedNextTop}, ` +
      `requested swipe=${swipeDistance}px; no contact-row swipe or guessed fallback was sent.`,
    );
    return false;
  }
  const swipeLane = headerPath
    ? {
      x: headerPath.x,
      leftWidth: headerPath.laneWidth,
      rightWidth: 0,
      fallback: false,
    }
    : blankRowLane(activeNodes, expectedNextRow, screenWidth, minimumLaneWidth);
  if (swipeLane.fallback) {
    context.onLog(
      `Add Friends stopped: the live list did not expose a clear header lane or safe side gutter after ` +
      `${actionLabel} ${friendName}; no swipe was sent.`,
    );
    return false;
  }
  const swipeX = swipeLane.x;
  const anchorY = center(expectedNextRow).y - swipeDistance / 2;
  const gesture = headerPath ?? fitVerticalGesture(
    anchorY,
    -swipeDistance,
    Math.max(listTop + 6, safeTop),
    safeBottom,
  );
  const { startY, endY } = gesture;
  const durationMs = calibratedForwardSwipeDuration(context.serial, gesture.distance);
  if (context.isAborted()) return false;
  context.onLog(
    `Add Friends: after ${actionLabel} ${friendName}, moving ${expectedNextName} ` +
      `${Math.round(preSwipeAlignmentError)}px to the prior contact's top ` +
    `(row top=${expectedNextRow.bounds[1]}, target=${expectedNextTop}, row bounds=${expectedNextRow.bounds.join(",")}); ` +
      `sending swipe ${gesture.distance}px/${durationMs}ms at x=${swipeX}, y=${startY}→${endY} ` +
      (headerPath
        ? `(inside the live list's measured clear header lane, ${headerPath.laneWidth}px wide; above the exact next contact).`
        : `(side gutters left=${swipeLane.leftWidth}px, right=${swipeLane.rightWidth}px).`),
  );
  await replayIO.swipe(context.serial, swipeX, startY, swipeX, endY, durationMs, false);
  await context.sleep(750, "exact");
  if (context.isAborted()) return false;

  let afterSwipeNodes = (await replayIO.dump(context.serial)).nodes;
  if (hasFriendProfileActionSheet(afterSwipeNodes)) {
    const recovered = await recoverFromFriendProfileSheet(
      context,
      afterSwipeNodes,
      expectedNextName,
      replayIO,
    );
    return Boolean(recovered?.length);
  }
  refreshHeadingTarget(afterSwipeNodes);
  let afterSwipeRows = findFriendsRows(afterSwipeNodes);
  let nextRowAfterSwipe = closestNamedRow(
    afterSwipeNodes,
    afterSwipeRows,
    expectedNextName,
    expectedNextTop,
  );
  if (!nextRowAfterSwipe) {
    context.onLog(isAllContactsPage
      ? `Add Friends: the All Contacts tree did not identify ${expectedNextName} after the swipe; ` +
        `this does not mean the contact was removed. Refreshing its live row position.`
      : `Add Friends: ${expectedNextName} was not exposed after the swipe; refusing to act on another row.`,
    );
    await context.sleep(500, "exact");
    afterSwipeNodes = (await replayIO.dump(context.serial)).nodes;
    refreshHeadingTarget(afterSwipeNodes);
    afterSwipeRows = findFriendsRows(afterSwipeNodes);
    nextRowAfterSwipe = closestNamedRow(
      afterSwipeNodes,
      afterSwipeRows,
      expectedNextName,
      expectedNextTop,
    );
  }

  let currentNodes = afterSwipeNodes;
  let currentNextRow = nextRowAfterSwipe;
  if (!currentNextRow) return false;
  let currentNextName = expectedNextName;
  let previousNextTop = expectedNextRow.bounds[1];
  let previousGestureDistance = gesture.distance;
  const maxSafeCorrection = Math.max(targetDistance * 3, Math.round(screenHeight * 0.25));
  if (expectedNextName && contactNameInRow(currentNodes, currentNextRow) === expectedNextName) {
    recordForwardScrollRatio(
      context.serial,
      previousNextTop,
      currentNextRow.bounds[1],
      gesture.distance,
    );
  }
  const initialAlignmentError = currentNextRow.bounds[1] - expectedNextTop;
  if (initialAlignmentError < -alignmentTolerance) {
    context.onLog(
      `Add Friends: ${currentNextName} overshot the top by ${Math.abs(initialAlignmentError)}px; ` +
      `refusing a backward swipe.`,
    );
    return false;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const alignmentError = currentNextRow.bounds[1] - expectedNextTop;
    if (Math.abs(alignmentError) <= alignmentTolerance) {
      context.onLog(
        `Add Friends: ${currentNextName} reached the top contact position ` +
        `(y=${currentNextRow.bounds[1]}, expected y=${expectedNextTop}) after ${attempt - 1} correction(s).`,
      );
      return true;
    }
    if (alignmentError < -alignmentTolerance) {
      context.onLog(
        `Add Friends: ${currentNextName} overshot the top by ${Math.abs(alignmentError)}px; ` +
        `refusing a backward correction.`,
      );
      return false;
    }

    const measuredContentMovement = previousNextTop - currentNextRow.bounds[1];
    const movementRatio = measuredContentMovement > 8
      ? measuredContentMovement / previousGestureDistance
      : forwardScrollRatio(context.serial);
    const requestedCorrectionDistance = Math.round(alignmentError / movementRatio);
    if (requestedCorrectionDistance < minimumCorrectionTravel) {
      context.onLog(
        `Add Friends: ${currentNextName} is close to the top but needs a ` +
        `${requestedCorrectionDistance}px correction; refusing a short or backward swipe.`,
      );
      return false;
    }
    const correctionDistance = Math.min(requestedCorrectionDistance, maxSafeCorrection);
    const correctionVisibleRows = findFriendsRows(currentNodes).filter(row =>
      row.bounds[1] > Math.max(listTop, safeTop) &&
      row.bounds[3] < safeBottom,
    ).sort((a, b) => a.bounds[1] - b.bounds[1]);
    const correctionPath = liveListHeaderSwipePath(
      currentNodes,
      currentNextRow,
      correctionDistance,
      screenWidth,
      screenHeight,
    );
    if (refuseFallbackSwipe && !correctionPath) {
      context.onLog(
        `Add Friends stopped: no clear live header lane remained for the All Contacts correction; no swipe was sent.`,
      );
      return false;
    }
    const correctionLane = correctionPath
      ? { x: correctionPath.x, leftWidth: correctionPath.laneWidth, rightWidth: 0, fallback: false }
      : blankRowLane(currentNodes, currentNextRow, screenWidth, minimumLaneWidth);
    const correctionX = correctionLane.x;
    if (correctionLane.fallback) {
      context.onLog(
        `Add Friends stopped: the live list did not expose a clear header lane or safe side gutter for the ` +
        `correction after ${actionLabel} ${friendName}; no swipe was sent.`,
      );
      return false;
    }
    const correctionAnchorY = center(currentNextRow).y - correctionDistance / 2;
    const correctionFingerDelta = -correctionDistance;
    const correctionGesture = correctionPath ?? fitVerticalGesture(
      correctionAnchorY,
      correctionFingerDelta,
      Math.max(listTop + 6, safeTop),
      safeBottom,
    );
    const { startY: correctionStartY, endY: correctionEndY } = correctionGesture;
    const correctionDurationMs = calibratedForwardSwipeDuration(
      context.serial,
      correctionGesture.distance,
    );

    context.onLog(
      `Add Friends: the previous ${previousGestureDistance}px swipe moved content ${measuredContentMovement}px; ` +
      `sending correction ${attempt} of 3 for ${correctionGesture.distance}px/${correctionDurationMs}ms ` +
      `to move ${currentNextName} to the top` +
      (correctionPath
        ? ` through the live list's measured clear header lane at x=${correctionPath.x}.`
        : "."),
    );
    await replayIO.swipe(
      context.serial,
      correctionX,
      correctionStartY,
      correctionX,
      correctionEndY,
      correctionDurationMs,
      false,
    );
    await context.sleep(750, "exact");
    if (context.isAborted()) return false;
    const afterCorrectionState = await replayIO.dump(context.serial);
    const afterCorrectionNodes = afterCorrectionState.nodes;
    if (hasFriendProfileActionSheet(afterCorrectionNodes)) {
      const recovered = await recoverFromFriendProfileSheet(
        context,
        afterCorrectionNodes,
        expectedNextName,
        replayIO,
      );
      return Boolean(recovered?.length);
    }
    refreshHeadingTarget(afterCorrectionNodes);
    const correctedRows = findFriendsRows(afterCorrectionNodes);
    const alignedNextRow = closestNamedRow(
      afterCorrectionNodes,
      correctedRows,
      expectedNextName,
      expectedNextTop,
    );
    if (!alignedNextRow) {
      context.onLog(isAllContactsPage
        ? `Add Friends: ${expectedNextName} was not identified in the All Contacts tree after correction; ` +
          `it is not treated as removed, and the caller will scan current live rows.`
        : `Add Friends: ${expectedNextName} disappeared during correction; refusing to substitute another contact.`,
      );
      return false;
    }
    if (expectedNextName && contactNameInRow(afterCorrectionNodes, alignedNextRow) === expectedNextName) {
      recordForwardScrollRatio(
        context.serial,
        currentNextRow.bounds[1],
        alignedNextRow.bounds[1],
        correctionGesture.distance,
      );
    }
    previousNextTop = currentNextRow.bounds[1];
    previousGestureDistance = correctionGesture.distance;
    currentNextRow = alignedNextRow;
    currentNodes = afterCorrectionNodes;
    currentNextName = expectedNextName;
  }
  const finalError = currentNextRow.bounds[1] - expectedNextTop;
  context.onLog(
    Math.abs(finalError) <= 8
      ? `Add Friends: ${currentNextName} reached the top contact position.`
      : `Add Friends: ${currentNextName} is still at y=${currentNextRow.bounds[1]} ` +
        `(target y=${expectedNextTop}; residual ${finalError}px); no backward swipe was sent.`,
  );
  return Math.abs(finalError) <= alignmentTolerance;
}

export async function alignAddFriendsContactToTop(
  context: SnapchatContext,
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
  friendName: string,
  replayIO: AddFriendsScrollReplayIO = realReplayIO,
): Promise<boolean> {
  const safeTop = Math.ceil(screenHeight * 0.12);
  const safeBottom = Math.floor(screenHeight * 0.82);
  const minimumTravel = Math.max(36, Math.round(screenHeight * 0.025));
  const tolerance = Math.max(18, Math.round(screenHeight * 0.012));
  const maximumTravel = Math.max(minimumTravel, Math.round(screenHeight * 0.25));
  let currentNodes = nodes;
  const title = findFriendListHeading(currentNodes);
  if (!title) {
    context.onLog(`Add Friends: Find friends heading was not exposed before acting on ${friendName}.`);
    return false;
  }
  const listTop = title.bounds[3];
  const findRows = (sourceNodes: UiNode[]) => {
    const rows = findFriendsRows(sourceNodes);
    const target = rows
      .filter(row =>
        normalizeContactName(contactNameInRow(sourceNodes, row)) === normalizeContactName(friendName) &&
        row.bounds[3] > Math.max(listTop, safeTop) &&
        row.bounds[1] < screenHeight * 0.85,
      )
      .sort((a, b) => a.bounds[1] - b.bounds[1])[0];
    const firstVisible = rows
      .filter(row =>
        row.bounds[1] > Math.max(listTop, safeTop) &&
        row.bounds[3] < safeBottom,
      )
      .sort((a, b) => a.bounds[1] - b.bounds[1])[0];
    return { target, firstVisible };
  };
  let { target, firstVisible } = findRows(currentNodes);
  if (!target || !firstVisible) {
    context.onLog(`Add Friends: could not locate ${friendName} and the first visible card before its action.`);
    return false;
  }
  const targetTop = firstVisible.bounds[1];
  let previousTargetTop = target.bounds[1];
  let previousGestureDistance = 0;
  const minimumLaneWidth = Math.max(8, Math.round(screenWidth * 0.01));

  for (let attempt = 0; attempt <= 3; attempt++) {
    const alignmentError = target.bounds[1] - targetTop;
    if (Math.abs(alignmentError) <= tolerance) {
      context.onLog(
        `Add Friends: ${friendName} is at the first contact position before its action ` +
        `(y=${target.bounds[1]}, target y=${targetTop}).`,
      );
      return true;
    }
    if (alignmentError < -tolerance) {
      context.onLog(
        `Add Friends: ${friendName} is already ${Math.abs(alignmentError)}px above the first contact position; ` +
        `refusing a backward swipe.`,
      );
      return false;
    }
    const observedMovement = previousTargetTop - target.bounds[1];
    const movementRatio = previousGestureDistance > 0 && observedMovement > 8
      ? observedMovement / previousGestureDistance
      : forwardScrollRatio(context.serial);
    const requestedTravel = Math.round(alignmentError / movementRatio);
    const isFirstUncalibratedSwipe =
      attempt === 0 && observedForwardScrollRatioBySerial.get(context.serial) === undefined;
    const gestureDistance = Math.min(
      isFirstUncalibratedSwipe ? Math.round(requestedTravel * 0.65) : requestedTravel,
      maximumTravel,
    );
    if (gestureDistance < minimumTravel) {
      context.onLog(
        `Add Friends: ${friendName} is close to the first position but needs a ${gestureDistance}px correction; ` +
        `refusing a short or backward swipe.`,
      );
      return false;
    }
    const headerPath = liveListHeaderSwipePath(
      currentNodes,
      target,
      gestureDistance,
      screenWidth,
      screenHeight,
    );
    const lane = headerPath
      ? { x: headerPath.x, leftWidth: headerPath.laneWidth, rightWidth: 0, fallback: false }
      : blankRowLane(currentNodes, target, screenWidth, minimumLaneWidth);
    if (lane.fallback) {
      context.onLog(
        `Add Friends stopped: no verified blank swipe lane was exposed while positioning ${friendName}; no swipe was sent.`,
      );
      return false;
    }
    const fingerDelta = -gestureDistance;
    const gesture = headerPath ?? fitVerticalGesture(
      center(target).y,
      fingerDelta,
      Math.max(listTop + 6, safeTop),
      safeBottom,
    );
    const durationMs = calibratedForwardSwipeDuration(context.serial, gesture.distance);
    context.onLog(
      `Add Friends: positioning ${friendName} at the first contact position before its action ` +
      `(row y=${target.bounds[1]}, target y=${targetTop}, swipe ${gesture.distance}px/${durationMs}ms at x=${lane.x}, ` +
      `y=${gesture.startY}→${gesture.endY}` +
      (headerPath ? ` through the live list's measured header lane (${headerPath.laneWidth}px wide)).` : ")."),
    );
    if (context.isAborted()) return false;
    await replayIO.swipe(
      context.serial,
      lane.x,
      gesture.startY,
      lane.x,
      gesture.endY,
      durationMs,
      false,
    );
    previousTargetTop = target.bounds[1];
    previousGestureDistance = gesture.distance;
    await context.sleep(750, "exact");
    if (context.isAborted()) return false;
    currentNodes = (await replayIO.dump(context.serial)).nodes;
    ({ target, firstVisible } = findRows(currentNodes));
    if (!target || !firstVisible) {
      context.onLog(`Add Friends: ${friendName} was not exposed after its positioning swipe.`);
      return false;
    }
    recordForwardScrollRatio(
      context.serial,
      previousTargetTop,
      target.bounds[1],
      gesture.distance,
    );
  }

  context.onLog(
    `Add Friends: ${friendName} did not reach the first contact position after three positioning corrections; ` +
    `the action was not sent.`,
  );
  return false;
}

export async function alignFirstAddFriendsContactToTop(
  context: SnapchatContext,
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
  expectedTop: number,
  actionLabel: string,
  previousRowHeight?: number,
  replayIO: AddFriendsScrollReplayIO = realReplayIO,
): Promise<boolean> {
  const title = findFriendListHeading(nodes);
  const safeTop = Math.ceil(screenHeight * 0.12);
  const safeBottom = Math.floor(screenHeight * 0.82);
  const listTop = title?.bounds[3] ?? 0;
  const minimumSwipeTravel = Math.max(36, Math.round(screenHeight * 0.025));
  const alignmentTolerance = Math.max(18, Math.round(screenHeight * 0.012));
  const getFirstVisibleNamedRow = (currentNodes: UiNode[]) =>
    closestVisibleRow(
      // A dismissed feedback card retains scu_search_friend_cell, but has
      // feedback-title instead of result-title. It must be scrolled past, not
      // mistaken for the next contact already sitting at the expected top.
      findFriendsRows(currentNodes).filter(row => Boolean(contactNameInRow(currentNodes, row))),
      expectedTop,
      listTop,
      safeTop,
      safeBottom,
    );

  let currentNodes = nodes;
  let currentRow = getFirstVisibleNamedRow(currentNodes);
  if (!title || !currentRow || !Number.isFinite(expectedTop)) {
    const fallbackHeight = Number.isFinite(previousRowHeight) && previousRowHeight! > 0
      ? Math.round(previousRowHeight!)
      : minimumSwipeTravel;
    const fallbackTop = Number.isFinite(expectedTop) ? expectedTop : safeTop;
    const fallbackX = Math.max(2, Math.min(screenWidth - 2, Math.round(screenWidth * 0.02)));
    const gesture = fitVerticalGesture(
      fallbackTop + fallbackHeight / 2,
      -Math.max(fallbackHeight, minimumSwipeTravel),
      safeTop,
      safeBottom,
    );
    context.onLog(
      `Add Friends: after ${actionLabel}, the live row was not exposed; ` +
      `sending a fallback scroll using the prior contact's ${fallbackHeight}px row height at x=${fallbackX}.`,
    );
    if (context.isAborted()) return false;
    await replayIO.swipe(context.serial, fallbackX, gesture.startY, fallbackX, gesture.endY, 300, false);
    await context.sleep(750, "exact");
    return true;
  }
  const nextName = contactNameInRow(currentNodes, currentRow) || "next visible contact";
  let previousTop = currentRow.bounds[1];
  let previousGestureDistance = Math.abs(previousTop - expectedTop);
  if (previousGestureDistance <= alignmentTolerance) {
    context.onLog(
      `Add Friends: after ${actionLabel}, ${nextName} is already at the previous contact's top position ` +
      `(y=${previousTop}, expected y=${expectedTop}); no extra swipe was needed.`,
    );
    return true;
  }

  const maxSafeDistance = Math.max(minimumSwipeTravel, Math.round(screenHeight * 0.25));
  const minimumBlankLaneWidth = Math.max(8, Math.round(screenWidth * 0.01));
  for (let swipeNumber = 0; swipeNumber <= 3; swipeNumber++) {
    const alignmentError = currentRow.bounds[1] - expectedTop;
    if (Math.abs(alignmentError) <= alignmentTolerance) {
      context.onLog(
        `Add Friends: after ${actionLabel}, ${nextName} reached the previous contact's top position ` +
        `(y=${currentRow.bounds[1]}, expected y=${expectedTop}) after ${swipeNumber} correction(s).`,
      );
      return true;
    }
    if (alignmentError < -alignmentTolerance) {
      context.onLog(
        `Add Friends: after ${actionLabel}, ${nextName} is already ${Math.abs(alignmentError)}px above ` +
        `the target; refusing a backward swipe.`,
      );
      return false;
    }

    const measuredMovement = previousTop - currentRow.bounds[1];
    const movementRatio = previousGestureDistance > 0 && measuredMovement > 8
      ? measuredMovement / previousGestureDistance
      : forwardScrollRatio(context.serial);
    const requestedDistance = Math.round(alignmentError / movementRatio);
    if (requestedDistance < minimumSwipeTravel) {
      context.onLog(
        `Add Friends: after ${actionLabel}, ${nextName} is close to the target but needs a ` +
        `${requestedDistance}px correction; refusing a short or backward swipe.`,
      );
      return false;
    }
    const maxCorrectionDistance = Math.max(maxSafeDistance, previousGestureDistance * 3);
    const distance = Math.min(
      requestedDistance,
      swipeNumber === 0 ? maxSafeDistance : maxCorrectionDistance,
    );
    if (distance < minimumSwipeTravel) {
      context.onLog(
        `Add Friends: after ${actionLabel}, ${nextName} would need a ${distance}px first swipe; ` +
        `refusing a short or backward swipe.`,
      );
      return false;
    }
    const fingerDelta = -distance;
    const anchorY = center(currentRow).y;
    const headerPath = liveListHeaderSwipePath(
      currentNodes,
      currentRow,
      distance,
      screenWidth,
      screenHeight,
    );
    const swipeLane = headerPath
      ? { x: headerPath.x, leftWidth: headerPath.laneWidth, rightWidth: 0, fallback: false }
      : blankRowLane(currentNodes, currentRow, screenWidth, minimumBlankLaneWidth);
    if (swipeLane.fallback) {
      context.onLog(
        `Add Friends stopped: the live list did not expose a clear header lane or safe side gutter after ` +
        `${actionLabel}; no swipe was sent.`,
      );
      return false;
    }
    const swipeX = swipeLane.x;
    const gesture = headerPath ?? fitVerticalGesture(
      anchorY,
      fingerDelta,
      Math.max(listTop + 6, safeTop),
      safeBottom,
    );
    const durationMs = calibratedForwardSwipeDuration(context.serial, gesture.distance);
    const { startY, endY } = gesture;
    if (context.isAborted()) return false;

    const gestureLabel = swipeNumber === 0
      ? "initial alignment swipe"
      : `movement-scaled correction ${swipeNumber} of 3`;
    context.onLog(
      `Add Friends: after ${actionLabel}, ${gestureLabel} for ${nextName}: ` +
      `${gesture.distance}px/${durationMs}ms in ${headerPath ? "measured list header" : "blank side"} lane ` +
      `x=${swipeX}, y=${startY}→${endY}; ` +
      `row top=${currentRow.bounds[1]}, target=${expectedTop}.`,
    );
    await replayIO.swipe(context.serial, swipeX, startY, swipeX, endY, durationMs, false);
    previousTop = currentRow.bounds[1];
    previousGestureDistance = distance;
    await context.sleep(750, "exact");
    if (context.isAborted()) return false;
    const afterSwipeState = await replayIO.dump(context.serial);
    currentNodes = afterSwipeState.nodes;
    const previousRowTop = previousTop;
    const refreshedRows = findFriendsRows(currentNodes)
      .filter(row => Boolean(contactNameInRow(currentNodes, row)));
    const refreshedRow = closestNamedRow(
      currentNodes,
      refreshedRows,
      nextName,
      expectedTop,
    ) ?? closestVisibleRow(refreshedRows, expectedTop, listTop, safeTop, safeBottom);
    if (!refreshedRow) {
      context.onLog(
        `Add Friends: alignment swipe sent; waiting for the visible contact row to settle.`,
      );
      await context.sleep(500, "exact");
      currentNodes = (await replayIO.dump(context.serial)).nodes;
      currentRow = getFirstVisibleNamedRow(currentNodes);
      if (!currentRow) return true;
      continue;
    }
    currentRow = refreshedRow;
    recordForwardScrollRatio(
      context.serial,
      previousRowTop,
      currentRow.bounds[1],
      gesture.distance,
    );
  }

  const residual = currentRow.bounds[1] - expectedTop;
  context.onLog(
    `Add Friends: after ${actionLabel}, ${nextName} is at y=${currentRow.bounds[1]} ` +
    `(target y=${expectedTop}; residual ${residual}px) after three corrections.`,
  );
  return Math.abs(residual) <= alignmentTolerance;
}
