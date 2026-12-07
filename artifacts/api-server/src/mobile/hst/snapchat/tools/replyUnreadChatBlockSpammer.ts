import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, exactClickable, nodeLabel, shortResourceId, tapNode, treeLacksSnapchat } from "../runtime";
import {
  clickableHeaderTarget,
  comparableContactName,
  contactNameFromNode,
  findChatComposer,
  hasContactProfileSurface,
  openChatHeader,
} from "./replyUnreadChatIdentity";

type BlockResult =
  | { ok: true; state: UiState }
  | { ok: false; state: UiState; reason: string };

const normalized = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
const FRIENDSHIP_MENU_LABELS = ["Manage Friendship", "Report or manage friendship"];

function friendshipMenuLabel(node: UiNode): string {
  const label = [node.text, node.desc]
    .find(value => FRIENDSHIP_MENU_LABELS.some(expected => normalized(value) === normalized(expected)));
  return label ?? "friendship menu";
}

function containsPoint(node: UiNode, x: number, y: number): boolean {
  return x >= node.bounds[0] && x <= node.bounds[2] && y >= node.bounds[1] && y <= node.bounds[3];
}

function uniqueBounds(nodes: UiNode[]): UiNode[] {
  const byBounds = new Map<string, UiNode>();
  for (const node of nodes) byBounds.set(node.bounds.join(","), node);
  return [...byBounds.values()];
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
  const menuResource = (node: UiNode) =>
    /(?:^|[_-])unified_profile_icon_button_action_menu(?:$|[_-])/i.test(shortResourceId(node));
  const exactMenus = uniqueBounds(nodes.filter(menuResource));
  if (exactMenus.length === 1) {
    return clickTargetForLabel(nodes, exactMenus[0]) ?? exactMenus[0];
  }
  if (exactMenus.length > 1) return undefined;

  const semantic = (node: UiNode) =>
    [node.text, node.desc].some(value =>
      /^(?:more(?:\s+options?)?|options|⋯|…|\.{3})$/i.test(value.trim()),
    ) ||
    /(?:^|[_-])(?:more(?:[_-]?options?)?|overflow|three[_-]?dots|ellipsis|action[_-]?menu|menu[_-]?button)(?:$|[_-])/i
      .test(shortResourceId(node));

  const candidates = uniqueBounds(nodes
    .filter(semantic)
    // This exact Snapchat resource ID is the visible overflow action in some
    // app builds, although its accessibility node is not marked clickable.
    // Use its live node bounds only when no clickable container was exposed.
    .map(node => clickTargetForLabel(nodes, node) ?? (menuResource(node) ? node : undefined))
    .filter((node): node is UiNode => Boolean(node)));
  return candidates.length === 1 ? candidates[0] : undefined;
}

function hasBlockConfirmationFor(nodes: UiNode[], ...contactNames: string[]): boolean {
  const targets = contactNames
    .map(value => comparableContactName(value) || normalized(value))
    .filter(Boolean);
  if (!targets.length) return false;
  return nodes.some(node => {
    const rawValue = normalized(nodeLabel(node));
    const comparableValue = comparableContactName(nodeLabel(node));
    return /^block\b/.test(rawValue) && targets.every(target => {
      const comparableTarget = comparableContactName(target);
      return comparableTarget
        ? comparableValue.includes(comparableTarget)
        : rawValue.includes(normalized(target));
    });
  });
}

function blockConfirmationAction(
  nodes: UiNode[],
  ...contactNames: string[]
): UiNode | undefined {
  const namedTitles = nodes.filter(node => {
    const rawValue = normalized(nodeLabel(node));
    const comparableValue = comparableContactName(nodeLabel(node));
    return /^block\b/.test(rawValue) && contactNames.some(name => {
      const target = comparableContactName(name);
      return target
        ? comparableValue.includes(target)
        : rawValue.includes(normalized(name));
    });
  });
  if (!namedTitles.length) return undefined;

  const exactLabels = (label: string) => nodes.filter(node =>
    [node.text, node.desc].some(value => normalized(value) === normalized(label)),
  );
  const blockLabels = exactLabels("Block");
  const learnMoreLabels = exactLabels("Learn more");
  const cancelLabels = exactLabels("Cancel");
  const aligned = (left: UiNode, right: UiNode) =>
    Math.abs(center(left).x - center(right).x) <=
    Math.max(left.bounds[2] - left.bounds[0], right.bounds[2] - right.bounds[0]) / 2;

  const scopedTargets = blockLabels.flatMap(blockLabel => {
    const target = clickTargetForLabel(nodes, blockLabel);
    if (!target) return [];
    const belongsToNamedDialog = namedTitles.some(title =>
      title.bounds[3] <= blockLabel.bounds[1] &&
      learnMoreLabels.some(learnMore =>
        blockLabel.bounds[3] <= learnMore.bounds[1] &&
        cancelLabels.some(cancel =>
          learnMore.bounds[3] <= cancel.bounds[1] &&
          aligned(blockLabel, learnMore) &&
          aligned(learnMore, cancel),
        ),
      ),
    );
    return belongsToNamedDialog ? [target] : [];
  });
  const uniqueTargets = uniqueBounds(scopedTargets);
  return uniqueTargets.length === 1 ? uniqueTargets[0] : undefined;
}

function unreadListVisible(nodes: UiNode[], screenHeight: number): boolean {
  const unreadTabVisible = nodes.some(node =>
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
 * Block a contact whose live Unread row shows six or more new Snaps.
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

    // Use the exact same live header lookup and tap target as the reply identity
    // flow. The display name in the Unread row may be truncated or differ from
    // the chat header's accessible label.
    const header = openChatHeader(state.nodes, screenHeight);
    const headerName = header ? contactNameFromNode(header) : undefined;
    if (!header || !headerName) {
      context.onLog(
        `Reply to Unread Chats: block safety check failed for ${JSON.stringify(displayName)}; ` +
        `the shared live-header selector found no contact name.`,
      );
      return failure(state, "the shared live chat header selector found no contact name.");
    }
    const headerTarget = clickableHeaderTarget(state.nodes, header, screenHeight) ?? header;
    if (comparableContactName(headerName) !== comparableContactName(displayName)) {
      context.onLog(
        `Reply to Unread Chats: Unread label ${JSON.stringify(displayName)} differs from the live chat header ` +
        `${JSON.stringify(headerName)}; using the same header tap as reply identity and requiring both names in the Block confirmation.`,
      );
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
        hasContactProfileSurface(current) &&
        Boolean(topRightOverflowAction(current.nodes)),
      `${displayName}'s profile and top-right options control`,
    );
    if (
      !hasContactProfileSurface(state) ||
      !topRightOverflowAction(state.nodes)
    ) {
      context.onLog(
        `Reply to Unread Chats: profile check for ${JSON.stringify(displayName)} ` +
        `profileSurface=${hasContactProfileSurface(state)} ` +
        `chatComposerStillExposed=${Boolean(findChatComposer(state.nodes, screenHeight))} ` +
        `topRightOptions=${Boolean(topRightOverflowAction(state.nodes))}.`,
      );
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
      current => Boolean(uniqueExactAction(current.nodes, FRIENDSHIP_MENU_LABELS)),
      "the Manage Friendship or Report or manage friendship action",
    );
    const manageFriendship = uniqueExactAction(state.nodes, FRIENDSHIP_MENU_LABELS);
    if (!manageFriendship) {
      return failure(state, "both supported friendship menu labels were absent or ambiguous.");
    }
    const friendshipLabel = friendshipMenuLabel(manageFriendship);
    context.onLog(
      `Reply to Unread Chats: opening ${displayName}'s friendship options via ` +
      `${JSON.stringify(friendshipLabel)}.`,
    );
    if (!await tapNode(context, manageFriendship, `open ${displayName}'s ${friendshipLabel} menu`, 350, true)) {
      return failure(state, `the ${friendshipLabel} tap was aborted.`);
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
        hasBlockConfirmationFor(current.nodes, displayName, headerName) &&
        Boolean(blockConfirmationAction(current.nodes, displayName, headerName)),
      `the named confirmation dialog for ${displayName}`,
    );
    if (!hasBlockConfirmationFor(state.nodes, displayName, headerName)) {
      return failure(state, `Snapchat did not show a Block confirmation matching ${displayName} and ${headerName}.`);
    }
    const confirmBlock = blockConfirmationAction(state.nodes, displayName, headerName);
    if (!confirmBlock) return failure(state, "the named dialog's Block button was absent or ambiguous.");

    context.onLog(`Reply to Unread Chats: confirming the block of ${JSON.stringify(displayName)}.`);
    if (!await tapNode(context, confirmBlock, `confirm blocking ${displayName}`, 0, true)) {
      return failure(state, "the final Block confirmation tap was aborted.");
    }

    context.onLog(
      "Reply to Unread Chats: waiting 5 seconds for Snapchat to settle the Unread list after the confirmed block.",
    );
    await context.sleep(5_000, "exact");
    if (context.isAborted()) {
      return failure(state, "the block was confirmed, but the cycle was aborted before the Unread-list check.");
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
