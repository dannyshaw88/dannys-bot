import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, exactClickable, nodeLabel, shortResourceId, tapNode, treeLacksSnapchat } from "../runtime";
import {
  comparableContactName,
  contactNameFromNode,
  findChatComposer,
  hasContactProfileSurface,
} from "./replyUnreadChatIdentity";

type BlockResult =
  | { ok: true; state: UiState }
  | { ok: false; state: UiState; reason: string };

const normalized = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

function sameContactName(left: string, right: string): boolean {
  const normalizedLeft = comparableContactName(left);
  const normalizedRight = comparableContactName(right);
  if (normalizedLeft || normalizedRight) return normalizedLeft === normalizedRight;
  return normalized(left) === normalized(right);
}

function containsPoint(node: UiNode, x: number, y: number): boolean {
  return x >= node.bounds[0] && x <= node.bounds[2] && y >= node.bounds[1] && y <= node.bounds[3];
}

function uniqueBounds(nodes: UiNode[]): UiNode[] {
  const byBounds = new Map<string, UiNode>();
  for (const node of nodes) byBounds.set(node.bounds.join(","), node);
  return [...byBounds.values()];
}

function findMatchingChatHeader(nodes: UiNode[], displayName: string): UiNode | undefined {
  const matching = uniqueBounds(nodes.filter(node =>
    !/button|edittext/i.test(node.className) &&
    sameContactName(contactNameFromNode(node) ?? "", displayName),
  ));
  const headerNamed = matching.filter(node =>
    /(?:chat|conversation).*(?:header|title|name)|(?:header|title|name).*(?:chat|conversation)/i.test(
      shortResourceId(node),
    ),
  );
  if (headerNamed.length === 1) return headerNamed[0];
  return matching.length === 1 ? matching[0] : undefined;
}

function clickTargetForLabel(nodes: UiNode[], labelNode: UiNode): UiNode | undefined {
  if (labelNode.clickable) return labelNode;
  const point = center(labelNode);
  const candidates = nodes
    .filter(node =>
      node.clickable &&
      containsPoint(node, point.x, point.y),
    )
    .sort((left, right) =>
      (left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1]) -
      (right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1]),
    );
  if (!candidates.length) return undefined;
  const smallestArea =
    (candidates[0].bounds[2] - candidates[0].bounds[0]) *
    (candidates[0].bounds[3] - candidates[0].bounds[1]);
  const smallest = candidates.filter(node =>
    (node.bounds[2] - node.bounds[0]) * (node.bounds[3] - node.bounds[1]) === smallestArea,
  );
  return uniqueBounds(smallest).length === 1 ? smallest[0] : undefined;
}

function uniqueExactAction(
  nodes: UiNode[],
  labels: string[],
): UiNode | undefined {
  const expected = new Set(labels.map(normalized));
  const targets = uniqueBounds(nodes
    .filter(node => [node.text, node.desc].some(value => expected.has(normalized(value))))
    .map(node => clickTargetForLabel(nodes, node))
    .filter((node): node is UiNode => Boolean(node)));
  return targets.length === 1 ? targets[0] : undefined;
}

function topRightOverflowAction(
  nodes: UiNode[],
): UiNode | undefined {
  const semantic = (node: UiNode) =>
    [node.text, node.desc].some(value =>
      /^(?:more(?:\s+options?)?|options|⋯|…|\.{3})$/i.test(value.trim()),
    ) ||
    /(?:^|[_-])(?:more(?:[_-]?options?)?|overflow|three[_-]?dots|ellipsis|action[_-]?menu|menu[_-]?button)(?:$|[_-])/i
      .test(shortResourceId(node));

  const candidates = uniqueBounds(nodes
    .filter(semantic)
    .map(node => clickTargetForLabel(nodes, node))
    .filter((node): node is UiNode => Boolean(node)));
  return candidates.length === 1 ? candidates[0] : undefined;
}

function hasBlockConfirmationFor(nodes: UiNode[], displayName: string): boolean {
  const target = normalized(displayName);
  if (!target) return false;
  return nodes.some(node => {
    const value = normalized(nodeLabel(node));
    return /^block\b/.test(value) && value.includes(target);
  });
}

function unreadListVisible(nodes: UiNode[], screenHeight: number): boolean {
  const unreadTabVisible = nodes.some(node =>
    node.clickable &&
    (
      [node.text, node.desc].some(value =>
        /^unread(?:\s+messages?)?(?:\s*(?:\(\d+\)|\d+))?$/i.test(value.trim()),
      ) ||
      /(?:^|[_-])unread(?:[_-].*)?(?:tab|filter)|(?:tab|filter).*unread/i.test(node.resourceId)
    ),
  );
  return Boolean(exactClickable(nodes, ["Chat"])) &&
    unreadTabVisible &&
    !findChatComposer(nodes, screenHeight);
}

async function waitFor(
  context: SnapchatContext,
  initialState: UiState,
  predicate: (state: UiState) => boolean,
  description: string,
  attempts = 8,
): Promise<UiState> {
  let state = initialState;
  for (let attempt = 0; attempt < attempts && !context.isAborted(); attempt++) {
    if (predicate(state)) return state;
    if (attempt + 1 < attempts) {
      await context.sleep(300, "exact");
      state = await dump(context.serial);
    }
  }
  const actionNodes = state.nodes
    .filter(node => {
      const value = `${shortResourceId(node)} ${node.text} ${node.desc}`;
      return /(manage|friend|block|more|option|menu|profile|unread|chat|snap score)/i.test(value);
    })
    .slice(0, 30)
    .map(node => {
      const label = `${node.text || node.desc}`.replace(/\s+/g, " ").trim().slice(0, 48);
      return `${shortResourceId(node) || "no-id"}${node.clickable ? "*" : ""}[${node.bounds.join(",")}]${label ? `=${JSON.stringify(label)}` : ""}`;
    });
  context.onLog(
    `Reply to Unread Chats: did not confirm ${description} after ${attempts} live screen reads; ` +
    `matching live controls=${actionNodes.length ? actionNodes.join(" | ") : "none"}.`,
  );
  return state;
}

function failure(state: UiState, reason: string): BlockResult {
  return { ok: false, state, reason };
}

/**
 * Block a contact whose live Unread row is marked exactly "9+ new Snaps".
 * Every tap is made once against a freshly-read, semantically identified node.
 */
export async function blockUnreadSpammerFromOpenChat(
  context: SnapchatContext,
  displayName: string,
  screenHeight: number,
): Promise<BlockResult> {
  return android.withInputTransaction(context.serial, async () => {
    let state = await dump(context.serial);
    state = await waitFor(
      context,
      state,
      current => Boolean(findChatComposer(current.nodes, screenHeight)),
      "the selected contact's open chat composer",
    );
    if (treeLacksSnapchat(state) || !findChatComposer(state.nodes, screenHeight)) {
      return failure(state, "the right-edge row action did not open a confirmed Snapchat chat.");
    }

    const header = findMatchingChatHeader(state.nodes, displayName);
    const headerName = header ? contactNameFromNode(header) : undefined;
    if (!header || !headerName || !sameContactName(headerName, displayName)) {
      context.onLog(
        `Reply to Unread Chats: block safety check failed for ${JSON.stringify(displayName)}; ` +
        `live chat header=${JSON.stringify(headerName ?? null)}.`,
      );
      return failure(state, "the live chat header did not match the selected Unread contact.");
    }

    const headerTarget = clickTargetForLabel(state.nodes, header);
    if (!headerTarget) {
      return failure(state, "the live chat header had no unique clickable accessibility container.");
    }
    context.onLog(
      `Reply to Unread Chats: opening ${JSON.stringify(displayName)} from its live chat header ` +
      `(bounds=${headerTarget.bounds.join(",")}, resource=${shortResourceId(headerTarget) || "unlabeled"}).`,
    );
    if (!await tapNode(context, headerTarget, `open ${displayName}'s profile from the chat header`, 500, true)) {
      return failure(state, "the profile-header tap was aborted.");
    }

    state = await dump(context.serial);
    state = await waitFor(
      context,
      state,
      current =>
        !findChatComposer(current.nodes, screenHeight) &&
        hasContactProfileSurface(current) &&
        Boolean(topRightOverflowAction(current.nodes)),
      `${displayName}'s profile and top-right options control`,
    );
    if (
      findChatComposer(state.nodes, screenHeight) ||
      !hasContactProfileSurface(state) ||
      !topRightOverflowAction(state.nodes)
    ) {
      return failure(state, "the profile and its top-right three-dot control were not both confirmed.");
    }

    const overflow = topRightOverflowAction(state.nodes)!;
    context.onLog(
      `Reply to Unread Chats: opening profile options for ${JSON.stringify(displayName)} ` +
      `(bounds=${overflow.bounds.join(",")}, resource=${shortResourceId(overflow) || "unlabeled"}).`,
    );
    if (!await tapNode(context, overflow, `open ${displayName}'s profile options`, 350, true)) {
      return failure(state, "the profile-options tap was aborted.");
    }

    state = await dump(context.serial);
    state = await waitFor(
      context,
      state,
      current => Boolean(uniqueExactAction(current.nodes, ["Manage Friendship"])),
      "the Manage Friendship action",
    );
    const manageFriendship = uniqueExactAction(state.nodes, ["Manage Friendship"]);
    if (!manageFriendship) return failure(state, "Manage Friendship was absent or ambiguous.");
    if (!await tapNode(context, manageFriendship, `open ${displayName}'s Manage Friendship menu`, 350, true)) {
      return failure(state, "the Manage Friendship tap was aborted.");
    }

    state = await dump(context.serial);
    state = await waitFor(
      context,
      state,
      current => Boolean(uniqueExactAction(current.nodes, ["Block"])),
      "the first Block action under Manage Friendship",
    );
    const firstBlock = uniqueExactAction(state.nodes, ["Block"]);
    if (!firstBlock) return failure(state, "the first Block action was absent or ambiguous.");
    if (!await tapNode(context, firstBlock, `open the block confirmation for ${displayName}`, 350, true)) {
      return failure(state, "the first Block tap was aborted.");
    }

    state = await dump(context.serial);
    state = await waitFor(
      context,
      state,
      current =>
        hasBlockConfirmationFor(current.nodes, displayName) &&
        Boolean(uniqueExactAction(current.nodes, ["Block"])),
      `the named confirmation dialog for ${displayName}`,
    );
    if (!hasBlockConfirmationFor(state.nodes, displayName)) {
      return failure(state, `Snapchat did not show a Block confirmation naming ${displayName}.`);
    }
    const confirmBlock = uniqueExactAction(state.nodes, ["Block"]);
    if (!confirmBlock) return failure(state, "the final Block button was absent or ambiguous.");

    context.onLog(`Reply to Unread Chats: confirming the block of ${JSON.stringify(displayName)}.`);
    if (!await tapNode(context, confirmBlock, `confirm blocking ${displayName}`, 500, true)) {
      return failure(state, "the final Block confirmation tap was aborted.");
    }

    state = await dump(context.serial);
    state = await waitFor(
      context,
      state,
      current => unreadListVisible(current.nodes, screenHeight),
      "Snapchat's return to the Unread chat list after blocking",
    );
    if (!unreadListVisible(state.nodes, screenHeight)) {
      return failure(state, "the block was confirmed, but Snapchat did not return to the Unread list.");
    }

    context.onLog(`Reply to Unread Chats: Snapchat returned to Unread after blocking ${JSON.stringify(displayName)}.`);
    return { ok: true, state };
  });
}
