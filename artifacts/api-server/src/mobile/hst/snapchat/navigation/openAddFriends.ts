import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode } from "../context";
import {
  center,
  dump,
  nodeLabel,
  shortResourceId,
  tapNode,
} from "../runtime";

const ADD_FRIENDS_BANNER_RECHECK_MS = 5_000;

export function hasSnapchatChatComposer(nodes: UiNode[]): boolean {
  return nodes.some(node =>
    /edittext/i.test(node.className) && /chat_input_text_field/i.test(node.resourceId),
  );
}

type AddFriendsEntryMatch = {
  node: UiNode;
  method: "clickable resource ID" | "clickable accessible label" | "clickable label parent" | "label center fallback";
  labelNode?: UiNode;
};

function findAddFriendsEntryMatch(nodes: UiNode[]): AddFriendsEntryMatch | undefined {
  const byResource = nodes.find(node =>
    node.clickable && shortResourceId(node) === "neon_add_friend_button_container",
  );
  if (byResource) return { node: byResource, method: "clickable resource ID" };

  const label = nodes.find(node => /^add\s+friends?$/i.test(nodeLabel(node)));
  if (!label) return undefined;
  if (label.clickable) return { node: label, method: "clickable accessible label", labelNode: label };

  const point = center(label);
  const labelArea = (label.bounds[2] - label.bounds[0]) * (label.bounds[3] - label.bounds[1]);
  const clickableParent = nodes
    .filter(node => {
      if (!node.clickable) return false;
      const [left, top, right, bottom] = node.bounds;
      const area = (right - left) * (bottom - top);
      return point.x >= left && point.x <= right &&
        point.y >= top && point.y <= bottom &&
        area >= labelArea;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0];
  return clickableParent
    ? { node: clickableParent, method: "clickable label parent", labelNode: label }
    : { node: label, method: "label center fallback", labelNode: label };
}

export function findAddFriendsEntry(nodes: UiNode[]): UiNode | undefined {
  return findAddFriendsEntryMatch(nodes)?.node;
}

function describeAddFriendsEntryLookup(nodes: UiNode[]): string {
  const resourceNodes = nodes.filter(node =>
    shortResourceId(node) === "neon_add_friend_button_container",
  );
  const labelNodes = nodes.filter(node =>
    /^add\s+friends?$/i.test(nodeLabel(node)),
  );
  const clickableLabelParents = labelNodes.flatMap(label => {
    const point = center(label);
    const labelArea = (label.bounds[2] - label.bounds[0]) * (label.bounds[3] - label.bounds[1]);
    return nodes.filter(node => {
      if (!node.clickable) return false;
      const [left, top, right, bottom] = node.bounds;
      const area = (right - left) * (bottom - top);
      return point.x >= left && point.x <= right &&
        point.y >= top && point.y <= bottom &&
        area >= labelArea;
    });
  });
  const relevantNodes = [...new Set([...resourceNodes, ...labelNodes])]
    .slice(0, 6)
    .map(node => {
      const label = nodeLabel(node).replace(/\s+/g, " ").trim().slice(0, 48);
      return `${shortResourceId(node) || "<no-id>"} ${node.className || "<unknown-class>"} ` +
        `clickable=${node.clickable} bounds=${JSON.stringify(node.bounds)} label=${JSON.stringify(label)}`;
    });
  const snapchatNodeCount = nodes.filter(node => /snapchat/i.test(node.packageName)).length;
  return [
    `treeNodes=${nodes.length}`,
    `snapchatNodes=${snapchatNodeCount}`,
    `resourceIdMatches=${resourceNodes.length}`,
    `exactAddFriendsLabels=${labelNodes.length}`,
    `clickableParentsOfLabels=${clickableLabelParents.length}`,
    `candidates=[${relevantNodes.join("; ") || "none"}]`,
  ].join("; ");
}

function describeAddFriendsSurface(nodes: UiNode[]): string {
  const friendActions = nodes.filter(node =>
    shortResourceId(node) === "scu_search_action_button" &&
    [node.text, node.desc].some(value => value.trim().toLowerCase() === "add"),
  ).length;
  const friendRows = nodes.filter(node =>
    shortResourceId(node) === "scu_search_friend_cell",
  ).length;
  return [
    `SnapchatNodes=${nodes.filter(node => /snapchat/i.test(node.packageName)).length}`,
    `cameraPage=${nodes.some(node => shortResourceId(node) === "camera_page")}`,
    `AddFriendsEntry=${Boolean(findAddFriendsEntryMatch(nodes))}`,
    `friendRows=${friendRows}`,
    `AddActions=${friendActions}`,
    `chatComposer=${hasSnapchatChatComposer(nodes)}`,
  ].join("; ");
}

function describeTapTarget(node: UiNode, method: AddFriendsEntryMatch["method"]): string {
  const { x, y } = center(node);
  const label = nodeLabel(node).replace(/\s+/g, " ").trim().slice(0, 48);
  return [
    `match=${method}`,
    `targetId=${shortResourceId(node) || "<none>"}`,
    `class=${node.className || "<unknown>"}`,
    `clickable=${node.clickable}`,
    `bounds=${JSON.stringify(node.bounds)}`,
    `tapPoint=(${x},${y})`,
    `label=${JSON.stringify(label)}`,
  ].join("; ");
}

function describeBlocker(node: UiNode): string {
  return [
    `package=${node.packageName || "<unknown>"}`,
    `id=${shortResourceId(node) || "<none>"}`,
    `class=${node.className || "<unknown>"}`,
    `bounds=${JSON.stringify(node.bounds)}`,
  ].join("; ");
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, " ").slice(0, 240);
}

export function findAddFriendsBanner(
  nodes: UiNode[],
  target: UiNode,
  screenWidth: number,
  screenHeight: number,
): UiNode | undefined {
  const point = center(target);
  const targetWidth = target.bounds[2] - target.bounds[0];
  const targetHeight = target.bounds[3] - target.bounds[1];
  const targetArea = targetWidth * targetHeight;
  const screenArea = screenWidth * screenHeight;
  const incomingActivity = /\b(?:is|are)\s+typing\b|\btyping(?:\s*\.{1,3}|\s*…)?\b|\b(?:sent|sending|received|delivered)\s+(?:(?:you|me)\s+)?(?:(?:a|an)\s+)?(?:snap|chat|photo|video|message)\b|\bnew\s+(?:snap|chat|message)\b/i;
  const isLargeTopOverlay = (node: UiNode) => {
    const [left, top, right, bottom] = node.bounds;
    const width = right - left;
    const height = bottom - top;
    const area = width * height;
    return top <= screenHeight * 0.25 &&
      bottom <= screenHeight * 0.45 &&
      width >= screenWidth * 0.4 &&
      height >= Math.max(targetHeight * 1.4, 36) &&
      area >= targetArea * 2.5 &&
      area < screenArea * 0.5;
  };
  const coversPoint = (node: UiNode, x: number, y: number) =>
    x >= node.bounds[0] && x <= node.bounds[2] &&
    y >= node.bounds[1] && y <= node.bounds[3];
  const eventLabels = nodes.filter(node =>
    incomingActivity.test(`${node.text} ${node.desc}`) &&
    node.bounds[1] <= screenHeight * 0.35 &&
    node.bounds[3] <= screenHeight * 0.45,
  );

  return nodes.find(node => {
    if (node === target) return false;
    if (!coversPoint(node, point.x, point.y) || !isLargeTopOverlay(node)) return false;

    const identity = `${node.packageName} ${node.className} ${node.resourceId}`;
    const explicitBanner = /camera_sticky_toast|banner|snackbar|toast|heads.?up|notification/i.test(identity);
    const systemNotification = /com\.android\.systemui/i.test(node.packageName);
    const containsIncomingActivity = eventLabels.some(label => {
      const eventPoint = center(label);
      return coversPoint(node, eventPoint.x, eventPoint.y);
    });
    return explicitBanner || systemNotification || containsIncomingActivity;
  });
}

function findFriendSuggestionsControl(nodes: UiNode[], labels: string | string[]): UiNode | undefined {
  const wanted = new Set((Array.isArray(labels) ? labels : [labels]).map(label => label.trim().toLowerCase()));
  const textNode = nodes.find(node =>
    [node.text, node.desc].some(value => wanted.has(value.trim().toLowerCase())),
  );
  if (!textNode) return undefined;
  if (textNode.clickable) return textNode;

  const point = center(textNode);
  return nodes
    .filter(node => {
      if (!node.clickable) return false;
      const [left, top, right, bottom] = node.bounds;
      return point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0];
}

async function handleFriendSuggestionsPrompt(
  context: SnapchatContext,
  nodes: UiNode[],
): Promise<{ nodes: UiNode[]; ok: boolean }> {
  const enableButton = findFriendSuggestionsControl(nodes, "Enable Friend Suggestions");
  if (!enableButton) return { nodes, ok: true };

  context.onLog("Snapchat: enabling Friend Suggestions from the Add Friends page.");
  if (!await tapNode(context, enableButton, "enable Friend Suggestions", 500, true)) {
    return { nodes, ok: false };
  }

  let state = await dump(context.serial);
  for (let attempt = 0; attempt < 5; attempt++) {
    const warningVisible = state.nodes.some(node =>
      [node.text, node.desc].some(value =>
        /think carefully before adding and accepting friends/i.test(value),
      ),
    );
    if (warningVisible) {
      const okayButton = findFriendSuggestionsControl(state.nodes, ["OK", "Okay"]);
      if (!okayButton) {
        context.onLog("Snapchat: the Friend Suggestions warning appeared, but its Okay control was not found.");
        return { nodes: state.nodes, ok: false };
      }
      context.onLog("Snapchat: confirming Friend Suggestions with OK.");
      if (!await tapNode(context, okayButton, "confirm Friend Suggestions with OK", 700, true)) {
        return { nodes: state.nodes, ok: false };
      }
      return { nodes: (await dump(context.serial)).nodes, ok: true };
    }
    if (!state.nodes.some(node =>
      [node.text, node.desc].some(value =>
        value.trim().toLowerCase() === "enable friend suggestions",
      ),
    )) {
      context.onLog("Snapchat: the Friend Suggestions prompt closed without showing the confirmation.");
      return { nodes: state.nodes, ok: false };
    }
    await context.sleep(300, "exact");
    state = await dump(context.serial);
  }

  context.onLog("Snapchat: the Friend Suggestions confirmation did not appear; stopping this friend tool safely.");
  return { nodes: state.nodes, ok: false };
}

async function openAddFriendsForAction(
  context: SnapchatContext,
): Promise<boolean> {
  let state = await dump(context.serial);
  if (hasSnapchatChatComposer(state.nodes)) {
    context.onLog("Add Friends navigation: starting on a Snapchat chat composer; checking whether Back can return to Camera.");
    if (await android.isKeyboardShown(context.serial).catch(() => false)) {
      await android.keyevent(context.serial, 4);
      await context.sleep(300, "exact");
      state = await dump(context.serial);
    }
    if (hasSnapchatChatComposer(state.nodes)) {
      context.onLog("Add Friends navigation: chat composer remains open after closing the keyboard; pressing Back once.");
      await android.keyevent(context.serial, 4);
      await context.sleep(400, "exact");
      state = await dump(context.serial);
    }
    if (hasSnapchatChatComposer(state.nodes)) {
      context.onLog("Add Friends navigation stopped: the chat composer is still open after Back; no icon tap was attempted.");
      return false;
    }
    context.onLog(`Add Friends navigation: chat composer closed; current screen ${describeAddFriendsSurface(state.nodes)}.`);
  }

  const initialSuggestions = await handleFriendSuggestionsPrompt(context, state.nodes);
  if (!initialSuggestions.ok) {
    context.onLog("Add Friends navigation stopped while handling the Friend Suggestions prompt; no entry-icon tap was attempted.");
    return false;
  }
  state = { ...state, nodes: initialSuggestions.nodes };

  const friendActionIsVisible = (nodes: UiNode[]) => nodes.some(node =>
    shortResourceId(node) === "scu_search_action_button" &&
    [node.text, node.desc].some(value => value.trim().toLowerCase() === "add"),
  );
  const friendRowIsVisible = (nodes: UiNode[]) =>
    nodes.some(node => shortResourceId(node) === "scu_search_friend_cell");
  const existingFriendActions = state.nodes.filter(node =>
    shortResourceId(node) === "scu_search_action_button" &&
    [node.text, node.desc].some(value => value.trim().toLowerCase() === "add"),
  ).length;
  const existingFriendRows = state.nodes.filter(node =>
    shortResourceId(node) === "scu_search_friend_cell",
  ).length;
  if (friendActionIsVisible(state.nodes) || friendRowIsVisible(state.nodes)) {
    context.onLog(
      `Add Friends navigation: already on a friend-list surface; friendRows=${existingFriendRows}, AddActions=${existingFriendActions}.`,
    );
    return true;
  }

  let entryMatch = findAddFriendsEntryMatch(state.nodes);
  if (!entryMatch) {
    context.onLog(
      `Add Friends navigation failed before tapping: no clickable resource-ID match or exact “Add friends” label. ` +
      `${describeAddFriendsEntryLookup(state.nodes)}; screen=${describeAddFriendsSurface(state.nodes)}.`,
    );
    return false;
  }
  let screenSize: { w: number; h: number };
  try {
    screenSize = await android.getScreenSizeAsync(context.serial);
  } catch (error) {
    context.onLog(`Add Friends navigation failed before tapping: could not read phone screen size: ${describeError(error)}.`);
    throw error;
  }
  const { w: screenWidth, h: screenHeight } = screenSize;
  context.onLog(
    `Add Friends navigation: found the entry control; ${describeTapTarget(entryMatch.node, entryMatch.method)}; ` +
    `screen=${screenWidth}x${screenHeight}.`,
  );
  for (let check = 1; check <= 10; check++) {
    const blocker = findAddFriendsBanner(state.nodes, entryMatch.node, screenWidth, screenHeight);
    if (!blocker) {
      context.onLog(
        `Add Friends navigation: tap allowed on check ${check}/10; no recognized banner covers the tap point.`,
      );
      context.onLog(
        `Add Friends navigation: sending one tap; ${describeTapTarget(entryMatch.node, entryMatch.method)}.`,
      );
      let tapCompleted: boolean;
      try {
        tapCompleted = await tapNode(
          context,
          entryMatch.node,
          "open Add Friends from its live accessibility bounds",
          0,
          false,
          "Add Friends page",
        );
      } catch (error) {
        context.onLog(
          `Add Friends navigation failed during tap dispatch: ${describeError(error)}; ` +
          `target=${describeTapTarget(entryMatch.node, entryMatch.method)}.`,
        );
        throw error;
      }
      if (!tapCompleted) {
        context.onLog("Add Friends navigation stopped after tap dispatch because the automation was aborted.");
        return false;
      }
      state = await dump(context.serial);
      const addActionsAfterTap = state.nodes.filter(node =>
        shortResourceId(node) === "scu_search_action_button" &&
        [node.text, node.desc].some(value => value.trim().toLowerCase() === "add"),
      ).length;
      const friendRowsAfterTap = state.nodes.filter(node =>
        shortResourceId(node) === "scu_search_friend_cell",
      ).length;
      context.onLog(
        `Add Friends navigation: tap call completed; post-tap screen: ${describeAddFriendsSurface(state.nodes)}.`,
      );
      if (addActionsAfterTap > 0 || friendRowsAfterTap > 0) {
        context.onLog(
          `Add Friends navigation: friend-list markers appeared after the tap; ` +
          `friendRows=${friendRowsAfterTap}, AddActions=${addActionsAfterTap}.`,
        );
      } else if (findAddFriendsEntryMatch(state.nodes)) {
        context.onLog(
          "Add Friends navigation diagnosis: the Camera Add friends entry is still present after the tap, " +
          "and no friend-list rows or Add actions appeared.",
        );
      } else {
        context.onLog(
          "Add Friends navigation diagnosis: no friend-list rows or Add actions appeared, and the Camera entry is no longer visible.",
        );
      }
      const suggestions = await handleFriendSuggestionsPrompt(context, state.nodes);
      if (!suggestions.ok) {
        context.onLog("Add Friends navigation stopped while handling the post-tap Friend Suggestions prompt.");
      }
      return suggestions.ok;
    }
    context.onLog(
      `Add Friends navigation: tap blocked on check ${check}/10 by ${describeBlocker(blocker)}.`,
    );
    if (check === 10) {
      context.onLog("Add Friends navigation failed: the same tap point remained blocked after 10 checks; no tap was sent.");
      return false;
    }
    await context.sleep(ADD_FRIENDS_BANNER_RECHECK_MS, "exact");
    state = await dump(context.serial);
    const suggestions = await handleFriendSuggestionsPrompt(context, state.nodes);
    if (!suggestions.ok) {
      context.onLog(`Add Friends navigation stopped on banner check ${check + 1}/10 while handling a prompt; no icon tap was sent.`);
      return false;
    }
    state = { ...state, nodes: suggestions.nodes };
    const actionsAfterWait = state.nodes.filter(node =>
      shortResourceId(node) === "scu_search_action_button" &&
      [node.text, node.desc].some(value => value.trim().toLowerCase() === "add"),
    ).length;
    const rowsAfterWait = state.nodes.filter(node =>
      shortResourceId(node) === "scu_search_friend_cell",
    ).length;
    if (friendActionIsVisible(state.nodes) || friendRowIsVisible(state.nodes)) {
      context.onLog(
        `Add Friends navigation: friend-list markers appeared while waiting for the banner to clear; ` +
        `friendRows=${rowsAfterWait}, AddActions=${actionsAfterWait}.`,
      );
      return true;
    }
    entryMatch = findAddFriendsEntryMatch(state.nodes);
    if (!entryMatch) {
      context.onLog(
        `Add Friends navigation failed on banner check ${check + 1}/10: the entry control disappeared and no friend-list markers appeared. ` +
        `${describeAddFriendsEntryLookup(state.nodes)}; screen=${describeAddFriendsSurface(state.nodes)}.`,
      );
      return false;
    }
  }
  return false;
}

/**
 * Navigate from Snapchat Camera when needed, then let each tool use its live
 * row-level Add or Accept controls without page/resource-marker confirmation.
 */
export function openAddFriendsForSuggestions(context: SnapchatContext): Promise<boolean> {
  return openAddFriendsForAction(context);
}
