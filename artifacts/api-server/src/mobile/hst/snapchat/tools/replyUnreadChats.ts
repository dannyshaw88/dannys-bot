import { createHash, randomUUID } from "node:crypto";
import * as android from "../../../androidManager";
import { storage } from "../../../../storage";
import {
  appendSnapchatConversationFailure,
  appendSnapchatReplyHistory,
  getSnapchatReplyHistory,
  getOrAssignSnapchatReplyCap,
  isSnapchatDateSeparatorText,
  isSnapchatFriendAddedNoticeText,
  isSnapchatMutualFriendsNoticeText,
} from "../../../snapchatReplyHistory";
import {
  generateSnapchatLunaReplyDetailed,
  type SnapchatLunaReplyResult,
} from "../../../snapchatLuna";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { exitSnapchatConversation, hasNotAddedFriendNotice } from "../navigation/exitConversation";
import { dismissAdExperiencePrompt, isAdExperiencePrompt } from "../navigation/dismissAdExperiencePrompt";
import { recoverFromUnreadSnapViewer } from "../navigation/recoverUnreadSnapViewer";
import { waitForUnreadTab } from "../navigation/openUnreadTab";
import { findAllChatsTab } from "../navigation/openAllChatsTab";
import {
  center,
  dump,
  exactClickable,
  logAction,
  randomCount,
  shortResourceId,
  tapExact,
  tapNode,
  waitForSnapchatPageSettle,
} from "../runtime";
import {
  meetsSnapchatMinimumChatAge,
  parseSnapchatDisplayedAgeHours,
} from "./replyUnreadChatAge";
import {
  normalizeSnapchatContactLabel,
  resolveReplySpinSyntax,
  stripSnapchatPeerNamePrefix,
} from "./replyUnreadChatText";
import { labelConversationForLuna } from "./snapchatPendingMessages";
import {
  contactNameFromNode,
  findChatComposer,
  isGenericContactLabel,
  verifyUnreadConversationIdentity,
} from "./replyUnreadChatIdentity";
import { blockUnreadSpammerFromOpenChat } from "./replyUnreadChatBlockSpammer";
import {
  findUnreadChatActionIcon,
  isSixPlusNewSnapsLabel,
  isNewFriendChatStatus,
  nextUnreadChatRowForRun,
  shouldIncludeUnreadStatus,
  stripNewFriendStatusFromContactLabel,
} from "./replyUnreadChatSpamRules";
import { confirmSnapchatReplySend } from "./replySendConfirmation";

const normalizedText = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
const comparableMessageText = (value: string) => value
  .replace(/^(?:luna|contact|you|me|received|from [^:]+)\s*(?::|sent|said)\s*/i, "")
  .normalize("NFKC")
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();
const isEmptyComposerValue = (value: string) => {
  const normalized = normalizedText(value);
  return !normalized || normalized === "send a chat" || normalized === "send chat";
};
const countLinksInText = (value: string) =>
  value.match(/\b(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?:\/[^\s<>"']*)?/giu)?.length ?? 0;
function normalizePromptPhrase(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function ignoredPromptPhrases(goal: string): string[] {
  const lines = goal.split(/\r?\n/);
  const headingIndex = lines.findIndex(line =>
    normalizePromptPhrase(line.replace(/^[-•*]\s*/, "")) === "ignore the following",
  );
  if (headingIndex < 0) return [];
  const phrases: string[] = [];
  for (const line of lines.slice(headingIndex + 1)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (phrases.length) break;
      continue;
    }
    if (!/^[-•*]\s*/.test(trimmed)) break;
    const phrase = normalizePromptPhrase(trimmed.replace(/^[-•*]\s*/, ""));
    if (phrase) phrases.push(phrase);
  }
  return phrases;
}

function filterPromptIgnoredTranscript(
  transcript: string[],
  goal: string,
): { messages: string[]; ignoredCount: number } {
  const phrases = ignoredPromptPhrases(goal);
  if (!phrases.length) return { messages: transcript, ignoredCount: 0 };
  const messages = transcript.filter(line => {
    const normalized = comparableMessageText(line).replace(/[^a-z0-9]+/g, " ").trim();
    return !phrases.some(phrase =>
      normalized === phrase ||
      normalized.includes(phrase) ||
      (normalized.length >= 12 && (phrase.startsWith(normalized) || phrase.endsWith(normalized))),
    );
  });
  return { messages, ignoredCount: transcript.length - messages.length };
}

async function waitForChatComposer(
  context: SnapchatContext,
  initialState: UiState,
  screenHeight: number,
): Promise<{ state: UiState; composer: UiNode } | undefined> {
  let state = initialState;
  for (let attempt = 0; attempt < 6 && !context.isAborted(); attempt++) {
    const composer = findChatComposer(state.nodes, screenHeight);
    if (composer) return { state, composer };
    if (attempt < 5) {
      await context.sleep(350, "exact");
      state = await dump(context.serial);
    }
  }
  return undefined;
}

function senderFromDescription(
  description: string,
  peerName: string,
): "Luna" | "Contact" | undefined {
  const leadingLabel = description.trim().split(/[,\n:|]/, 1)[0].trim();
  if (/^(?:me|you|luna|you sent|sent by you)$/i.test(leadingLabel)) return "Luna";
  if (peerName && normalizeSnapchatContactLabel(leadingLabel) === normalizeSnapchatContactLabel(peerName)) {
    return "Contact";
  }
  return undefined;
}

function visibleConversation(
  nodes: UiNode[],
  composerTop: number,
  peerName: string,
  headerBottom = 0,
): string[] {
  const excluded = /^(send|chat|call|video|audio|camera|back|more|typing|delivered|opened|seen|unread|new snap|today|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|message|me|you|you sent|sent by you)$/i;
  const excludedNodeMarkers = [
    "AddFriendButton.onRenderUpsells.Snap",
    "AddFriendButton.onRenderUpsells.Snap.container",
  ];
  const seen = new Set<string>();
  const hasMutualFriendsPrompt = nodes.some(node =>
    isSnapchatMutualFriendsNoticeText(`${node.text} ${node.desc}`),
  );
  const friendNoticeVisible = nodes.some(node =>
    isSnapchatFriendAddedNoticeText(`${node.text} ${node.desc}`),
  );
  const isMutualFriendsPromptControl = (node: UiNode) => {
    if (!hasMutualFriendsPrompt) return false;
    const labels = [node.text, node.desc].map(label => label.trim()).filter(Boolean);
    const buttonLike = node.clickable ||
      /button/i.test(node.className) ||
      /button|dialog|confirm/i.test(node.resourceId);
    return labels.some(label =>
      /^report or block$/i.test(label) ||
      (buttonLike && /^(?:ok|okay)$/i.test(label)),
    );
  };
  const isFriendNoticeAction = (node: UiNode) =>
    friendNoticeVisible &&
    [node.text, node.desc].some(label => /^(?:okay|ok|report or block)$/i.test(label.trim())) &&
    (node.clickable || /button/i.test(node.className) || /button|confirm|dialog/i.test(node.resourceId));
  // Snapchat renders the account's own outgoing messages flush to the right of
  // the chat and the contact's messages flush to the left. The obfuscated builds
  // carry no sender on most message nodes, so an own message was previously
  // labelled "Contact" and handed to Luna as an incoming message to answer —
  // which is why a reply could answer the account's own words instead of the
  // contact's. Only a clearly right-aligned bubble is re-attributed, so a
  // left-aligned or full-width bubble keeps its existing treatment.
  const screenRight = Math.max(0, ...nodes.map(node => node.bounds[2]));
  const screenWidth = Math.max(1, screenRight);
  const looksLikeOwnMessage = (node: UiNode) =>
    node.bounds[2] >= screenRight - screenWidth * 0.12 &&
    node.bounds[0] > screenWidth * 0.25;
  return nodes
    .filter(node => {
      const labels = [node.text, node.desc].map(label => label.trim()).filter(Boolean);
      const nodeMetadata = [node.text, node.desc, node.resourceId, node.className];
      return !nodeMetadata.some(value =>
        excludedNodeMarkers.some(marker => value.includes(marker)),
      ) &&
        !labels.some(isSnapchatFriendAddedNoticeText) &&
        !isFriendNoticeAction(node) &&
        !(hasMutualFriendsPrompt && labels.some(label =>
          isSnapchatMutualFriendsNoticeText(label) || /^do you know them\??$/i.test(label),
        )) &&
        !isMutualFriendsPromptControl(node) &&
        node.bounds[1] >= Math.max(220, headerBottom + 12) &&
        node.bounds[1] < composerTop &&
        !/edittext/i.test(node.className) &&
        (!node.text.trim() || !isGenericContactLabel(node.text, node)) &&
        (!node.desc.trim() || !isGenericContactLabel(node.desc, node));
    })
    .sort((a, b) => a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0])
    .map(node => {
      const text = node.text.trim();
      const description = node.desc.trim();
      const textPeerMessage = stripSnapchatPeerNamePrefix(node.text, peerName);
      if (textPeerMessage !== undefined) return `Contact: ${textPeerMessage}`;
      const descriptionPeerMessage = stripSnapchatPeerNamePrefix(node.desc, peerName);
      if (descriptionPeerMessage !== undefined) return `Contact: ${descriptionPeerMessage}`;
      const sender = senderFromDescription(description, peerName);
      if (text && sender) return `${sender}: ${text}`;
      if (text && description && description.toLowerCase() !== text.toLowerCase() &&
          /\b(sent|received|from|you|message|snap)\b/i.test(description)) {
        return `${description}: ${text}`;
      }
      if (text && looksLikeOwnMessage(node)) return `Luna: ${text}`;
      return text || description;
    })
    .filter(text => {
      const key = text.toLowerCase().replace(/\s+/g, " ");
      const messageText = text.replace(/^(?:luna|contact)\s*:\s*/i, "").trim();
      if (!key || isSnapchatDateSeparatorText(messageText) || excluded.test(messageText) || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(-25);
}

function formatKeyboardFailureDiagnostic(
  failure: Awaited<ReturnType<typeof android.typeViaSavedCalibrationMap>>["failure"],
): string {
  if (!failure) return "keyboard layer transition failed but the typing engine returned no failure details";
  const details = [
    `phase=${failure.phase}`,
    failure.fromLayer ? `from=${failure.fromLayer}` : "",
    failure.targetLayer ? `target=${failure.targetLayer}` : "",
    failure.transitionStep ? `step=${failure.transitionStep}` : "",
    `control=${failure.control}`,
    `cause=${failure.code}`,
    failure.x !== undefined && failure.y !== undefined ? `point=(${failure.x},${failure.y})` : "",
    failure.error ? `error=${failure.error}` : "",
  ].filter(Boolean);
  const failureLabel = failure.phase === "preflight"
    ? "keyboard calibration preflight failed"
    : "keyboard layer transition failed";
  return `${failureLabel} (${details.join("; ")})`;
}

async function tapUnreadChatNameArea(
  context: SnapchatContext,
  row: ReturnType<typeof unreadChatRows>[number],
  screenWidth: number,
  attemptId: string,
  requireChatActionIcon = false,
): Promise<{
  x: number;
  y: number;
  source: "chat-action-icon" | "name-anchor" | "row-center";
  targetBounds: [number, number, number, number];
  anchorBounds: [number, number, number, number];
  pointInsideTarget: boolean;
  pointInsideAnchor: boolean;
} | undefined> {
  if (context.isAborted()) return undefined;
  const summarizeNode = (node: UiNode) => ({
    resourceId: node.resourceId.slice(-100),
    className: node.className.split(".").pop() ?? node.className,
    label: (node.text || node.desc).replace(/\s+/g, " ").slice(0, 64),
    bounds: node.bounds,
    clickable: node.clickable,
    focusable: node.focusable,
  });
  const containsPoint = (bounds: [number, number, number, number], x: number, y: number) =>
    x >= bounds[0] && x <= bounds[2] && y >= bounds[1] && y <= bounds[3];

  if (row.chatActionNode) {
    const { x, y } = center(row.chatActionNode);
    const details = {
      attemptId,
      stage: "tap-target",
      targetName: row.displayName,
      unreadStatus: row.status,
      statusLabel: row.statusLabel,
      source: "chat-action-icon",
      point: { x, y },
      pointInsideTarget: containsPoint(row.chatActionNode.bounds, x, y),
      pointInsideAnchor: containsPoint(row.chatActionNode.bounds, x, y),
      screenWidth,
      target: summarizeNode(row.chatActionNode),
      rowMarker: row.marker ? summarizeNode(row.marker) : null,
      nameNode: row.nameNode ? summarizeNode(row.nameNode) : null,
      statusNode: summarizeNode(row.statusNode),
    };
    context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify(details)}`);
    await android.tap(context.serial, x, y, "bot", `Snapchat: open chat-only action attempt=${attemptId} for ${row.displayName}`, "automation", { exact: true });
    await waitForSnapchatPageSettle(context, "unread conversation");
    if (context.isAborted()) return undefined;
    return {
      x,
      y,
      source: "chat-action-icon",
      targetBounds: row.chatActionNode.bounds,
      anchorBounds: row.chatActionNode.bounds,
      pointInsideTarget: details.pointInsideTarget,
      pointInsideAnchor: details.pointInsideAnchor,
    };
  }
  if (requireChatActionIcon) {
    context.onLog(
      `Reply to Unread Chats: refusing to tap the row centre for ${JSON.stringify(row.displayName)} ` +
      `(${JSON.stringify(row.statusLabel)}); the live far-right chat action icon was not found.`,
    );
    return undefined;
  }
  const [rowLeft, rowTop, rowRight, rowBottom] = row.marker?.bounds ?? [
    0,
    row.statusNode.bounds[1],
    screenWidth,
    row.statusNode.bounds[3],
  ];
  const rowWidth = rowRight - rowLeft;
  // Tap the conversation name itself, not the bare row centre. On the live
  // device a tap at the horizontal middle of a full-width row landed on a
  // non-tappable region on the right-hand side of the row, the conversation
  // never opened, and the row had already been marked visited — so the run
  // reported "no more eligible unread chats" while unread conversations were
  // still listed. The name node is the row's own label, so its centre is a
  // valid tap for opening the conversation. Fall back to the row/screen centre
  // only when no name node was resolved.
  const tapAnchor = row.nameNode ?? row.statusNode;
  const anchorCenter = center(tapAnchor);
  const source = row.nameNode ? "name-anchor" as const : "row-center" as const;
  // Tap the conversation NAME, not the round profile icon. Snapchat reports the
  // name's box starting at the row's left edge while the text is drawn after the
  // avatar, so the box's centre sits on the avatar: a live dump gave a "MikeyD"
  // box of [0,532][163,578] with the avatar at [14,541][122,649], and tapping
  // (82,555) opened the contact's PROFILE instead of the chat, so no conversation
  // ever opened and the run finished with "confirmed 0/N replies". The box's own
  // width is correct, so shifting it right by the avatar's live width puts the
  // point inside the visible name text. When the reported right edge already
  // extends past the avatar, only move the left edge; shifting the whole box can
  // put the tap beyond the live name bounds. If the box ends before the avatar,
  // preserve its width and shift the full box past the avatar.
  const nameBounds = row.nameNode?.bounds;
  const avatarRight = row.avatarNode?.bounds[2] ?? 0;
  const nameShift = nameBounds && avatarRight > nameBounds[0] ? avatarRight - nameBounds[0] : 0;
  let effectiveNameLeft = nameBounds?.[0] ?? 0;
  let effectiveNameRight = nameBounds?.[2] ?? 0;
  if (nameBounds && nameShift > 0) {
    if (nameBounds[2] > avatarRight) {
      // The live label's right edge already bounds the visible text. Move only
      // its left edge past the avatar; shifting both edges can put the tap
      // beyond the label (e.g. x=334 for a live label ending at x=332).
      effectiveNameLeft = avatarRight;
    } else {
      // Some Snapchat trees report only the label's width at the row origin.
      // In that case shift both edges so the short label clears the avatar.
      effectiveNameLeft += nameShift;
      effectiveNameRight += nameShift;
    }
  }
  const x = row.nameNode && nameBounds
    ? Math.max(rowLeft + 1, Math.min(rowRight - 1, Math.round((effectiveNameLeft + effectiveNameRight) / 2)))
    : Math.round(rowWidth >= screenWidth * 0.6 ? rowLeft + rowWidth / 2 : screenWidth / 2);
  const y = Math.max(rowTop + 1, Math.min(rowBottom - 1, anchorCenter.y));
  const targetBounds: [number, number, number, number] = row.marker?.bounds ?? [
    0,
    row.statusNode.bounds[1],
    screenWidth,
    row.statusNode.bounds[3],
  ];
  const effectiveAnchorBounds: [number, number, number, number] = nameBounds
    ? [effectiveNameLeft, nameBounds[1], effectiveNameRight, nameBounds[3]]
    : tapAnchor.bounds;
  const details = {
    attemptId,
    stage: "tap-target",
    targetName: row.displayName,
    unreadStatus: row.status,
    statusLabel: row.statusLabel,
    source,
    point: { x, y },
    pointInsideTarget: containsPoint(targetBounds, x, y),
    pointInsideAnchor: containsPoint(effectiveAnchorBounds, x, y),
    rawAnchorBounds: tapAnchor.bounds,
    screenWidth,
    targetBounds,
    avatarRight,
    nameShift,
    effectiveNameBounds: nameBounds ? [effectiveNameLeft, nameBounds[1], effectiveNameRight, nameBounds[3]] : null,
    target: row.marker ? summarizeNode(row.marker) : null,
    nameNode: row.nameNode ? summarizeNode(row.nameNode) : null,
    avatarNode: row.avatarNode ? summarizeNode(row.avatarNode) : null,
    statusNode: summarizeNode(row.statusNode),
  };
  context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify(details)}`);
  await android.tap(context.serial, x, y, "bot", `Snapchat: open unread chat attempt=${attemptId} for ${row.displayName}`, "automation", { exact: true });
  await waitForSnapchatPageSettle(context, "unread conversation");
  if (context.isAborted()) return undefined;
  return {
    x,
    y,
    source,
    targetBounds,
    anchorBounds: effectiveAnchorBounds,
    pointInsideTarget: details.pointInsideTarget,
    pointInsideAnchor: details.pointInsideAnchor,
  };
}

type UnreadChatStatus = "chat" | "mixed" | "story" | "media" | "new-friend";

function hasScrollableChatList(state: UiState): boolean {
  return /scrollable="true"/i.test(state.xml) &&
    state.nodes.some(node => /RecyclerView/i.test(node.className));
}

function unreadChatStatus(value: string): UnreadChatStatus | undefined {
  if (isNewFriendChatStatus(value)) return "new-friend";
  if (/\b(?:(?:\d+)\s+)?new chats?\b/i.test(value)) return "chat";
  if (/\b(?:\d+\s+)?snaps?\s+and\s+chats?\b/i.test(value)) return "mixed";
  if (/\breplied to your chats?\b/i.test(value)) return "chat";
  if (/\breplied to your stor(?:y|ies)\b/i.test(value)) return "story";
  if (/\b(?:new|unread)\b.*\b(?:snaps?|photos?|videos?)\b/i.test(value)) return "media";
  return undefined;
}

function unreadChatRows(
  nodes: UiNode[],
  replyToEverything = false,
  blockSpammers = false,
) {
  const rowMarkers = nodes.filter(node => /ff_item/i.test(shortResourceId(node)));
  const candidates = new Map<string, {
    marker?: UiNode;
    nameNode?: UiNode;
    avatarNode?: UiNode;
    statusNode: UiNode;
    statusLabel: string;
    status: UnreadChatStatus;
    isSpammer: boolean;
    chatAgeLabel?: string;
    chatAgeHours?: number;
    displayName: string;
    key: string;
    chatActionNode?: UiNode;
    preview: string[];
  }>();

  for (const statusNode of nodes) {
    const statusLabel = [statusNode.text, statusNode.desc]
      .map(value => value.trim())
      .find(value => unreadChatStatus(value));
    if (!statusLabel) continue;

    const status = unreadChatStatus(statusLabel);
    if (!status || !shouldIncludeUnreadStatus(status, statusLabel, replyToEverything, blockSpammers)) continue;
    const isSpammer = blockSpammers && isSixPlusNewSnapsLabel(statusLabel);

    const marker = rowMarkers
      .filter(candidate =>
        candidate.bounds[0] <= statusNode.bounds[0] &&
        candidate.bounds[1] <= statusNode.bounds[1] &&
        candidate.bounds[2] >= statusNode.bounds[2] &&
        candidate.bounds[3] >= statusNode.bounds[3],
      )
      .sort((left, right) =>
        (left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1]) -
        (right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1]),
      )[0];
    const statusY = center(statusNode).y;
    const rowNodes = marker
      ? nodes.filter(node =>
          node.bounds[0] >= marker.bounds[0] &&
          node.bounds[1] >= marker.bounds[1] &&
          node.bounds[2] <= marker.bounds[2] &&
          node.bounds[3] <= marker.bounds[3],
        )
      : nodes.filter(node =>
          Math.abs(center(node).y - statusY) <= 130 &&
          Math.abs(center(node).x - center(statusNode).x) <= 520,
        );
    const nameCandidates = rowNodes
      .map(node => {
        const rawName = contactNameFromNode(node);
        return {
          node,
          displayName: rawName && status === "new-friend"
            ? stripNewFriendStatusFromContactLabel(rawName) || rawName
            : rawName,
        };
      })
      .filter((candidate): candidate is { node: UiNode; displayName: string } => {
        const { node, displayName } = candidate;
        if (!displayName || node === statusNode || unreadChatStatus(displayName)) return false;
        if (/^(unread|received|sent|opened|new|camera|chat)$/i.test(displayName)) return false;
        return true;
      })
      .sort((left, right) => {
        const leftY = center(left.node).y;
        const rightY = center(right.node).y;
        const leftIsAbove = leftY <= statusY;
        const rightIsAbove = rightY <= statusY;
        if (leftIsAbove !== rightIsAbove) return leftIsAbove ? -1 : 1;
        return Math.abs(statusY - leftY) - Math.abs(statusY - rightY);
      });
    const nameCandidate = nameCandidates[0];
    if (!nameCandidate) continue;
    const { node: nameNode, displayName } = nameCandidate;
    const ageCandidates = rowNodes.flatMap(node =>
      [node.text, node.desc]
        .map(label => label.trim())
        .filter(Boolean)
        .map(label => ({
          label,
          ageHours: parseSnapchatDisplayedAgeHours(label),
          node,
        })),
    )
      .filter((candidate): candidate is { label: string; ageHours: number; node: UiNode } =>
        candidate.ageHours !== undefined && candidate.node !== nameNode,
      )
      .sort((left, right) =>
        Math.abs(center(left.node).y - statusY) - Math.abs(center(right.node).y - statusY) ||
        right.node.bounds[2] - left.node.bounds[2],
      );
    const chatAge = ageCandidates[0];
    // Snapchat reports the conversation name's box anchored at the row's left
    // edge (live dump: "MikeyD" box [0,532][163,578]) while the text is really
    // drawn after the avatar ([14,541][122,649]). The avatar's own right edge is
    // the live, device-derived start of the name text, so it is read here rather
    // than assumed from a screen percentage.
    const avatarNode = rowNodes.find(node =>
      /avatar/i.test(`${shortResourceId(node)} ${node.text} ${node.desc}`),
    );
    const key = `name:${normalizedText(displayName)}:${status}`;
    const chatActionNode = (status === "mixed" || status === "media") && marker
      ? findUnreadChatActionIcon(rowNodes, marker)
      : undefined;
    const nameBottom = nameNode.bounds[3];
    const preview = rowNodes
      .filter(node =>
        node !== nameNode &&
        node !== statusNode &&
        !node.clickable &&
        node.bounds[1] >= nameBottom,
      )
      .map(node => node.text.trim())
      .filter(Boolean);
    const candidateKey = marker
      ? `row:${marker.bounds.join(",")}`
      : key;

    if (!candidates.has(candidateKey)) {
      candidates.set(candidateKey, {
        marker,
        nameNode,
        avatarNode,
        statusNode,
        statusLabel,
        status,
        isSpammer,
        chatAgeLabel: chatAge?.label,
        chatAgeHours: chatAge?.ageHours,
        displayName,
        key,
        chatActionNode,
        preview,
      });
    }
  }

  return [...candidates.values()];
}

function newFriendStatusScanDiagnostics(nodes: UiNode[]) {
  const rowMarkers = nodes.filter(node => /ff_item/i.test(shortResourceId(node)));
  const rowSamples = rowMarkers.slice(0, 8).map(marker => {
    const rowNodes = nodes.filter(node =>
      node.bounds[0] >= marker.bounds[0] &&
      node.bounds[1] >= marker.bounds[1] &&
      node.bounds[2] <= marker.bounds[2] &&
      node.bounds[3] <= marker.bounds[3],
    );
    const labels = [...new Set(rowNodes
      .flatMap(node => [node.text, node.desc])
      .map(label => label.trim())
      .filter(Boolean))]
      .slice(0, 8);
    return {
      resourceId: shortResourceId(marker),
      className: marker.className.split(".").pop() ?? marker.className,
      bounds: marker.bounds,
      labels,
    };
  });
  const statusSignals = nodes
    .filter(node => isNewFriendChatStatus(node.text) || isNewFriendChatStatus(node.desc))
    .slice(0, 8)
    .map(statusNode => {
      const marker = rowMarkers
        .filter(candidate =>
          candidate.bounds[0] <= statusNode.bounds[0] &&
          candidate.bounds[1] <= statusNode.bounds[1] &&
          candidate.bounds[2] >= statusNode.bounds[2] &&
          candidate.bounds[3] >= statusNode.bounds[3],
        )
        .sort((left, right) =>
          (left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1]) -
          (right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1]),
        )[0];
      const nearbyNodes = marker
        ? nodes.filter(node =>
            node.bounds[0] >= marker.bounds[0] &&
            node.bounds[1] >= marker.bounds[1] &&
            node.bounds[2] <= marker.bounds[2] &&
            node.bounds[3] <= marker.bounds[3],
          )
        : nodes.filter(node =>
            Math.abs(center(node).y - center(statusNode).y) <= 130 &&
            Math.abs(center(node).x - center(statusNode).x) <= 520,
          );
      const nearbyLabels = [...new Set(nearbyNodes
        .flatMap(node => [node.text, node.desc])
        .map(label => stripNewFriendStatusFromContactLabel(label))
        .filter(Boolean))]
        .slice(0, 8);
      return {
        text: statusNode.text.slice(0, 100),
        desc: statusNode.desc.slice(0, 140),
        resourceId: statusNode.resourceId.slice(-80),
        className: statusNode.className.split(".").pop() ?? statusNode.className,
        bounds: statusNode.bounds,
        rowBounds: marker?.bounds ?? null,
        nearbyLabels,
      };
    });
  return { rowMarkerCount: rowMarkers.length, rowSamples, statusSignals };
}

async function openUnreadChatFromLiveList(
  context: SnapchatContext,
  targetRow: ReturnType<typeof unreadChatRows>[number],
  screenWidth: number,
  screenHeight: number,
  replyToEverything: boolean,
  blockSpammers: boolean,
  attemptId: string,
): Promise<{
  state: UiState;
  tapped: boolean;
  stillOnChatList: boolean;
  targetStillVisible: boolean;
  failureReason?: string;
  beforeTapXml?: string;
}> {
  return android.withInputTransaction(context.serial, async () => {
    let state = await dump(context.serial);
    const initialComposer = findChatComposer(state.nodes, screenHeight);
    const initialChatTab = exactClickable(state.nodes, ["Chat"]);
    const stillOnChatList =
      Boolean(initialChatTab) &&
      !initialComposer;
    if (!stillOnChatList) {
      context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
        attemptId,
        stage: "preflight-not-unread-list",
        nodeCount: state.nodes.length,
        xmlLength: state.xml.length,
        snapchatPackageNodeCount: state.nodes.filter(node => /snapchat/i.test(node.packageName)).length,
        chatTab: initialChatTab ? { bounds: initialChatTab.bounds, resourceId: initialChatTab.resourceId } : null,
        composer: initialComposer ? {
          bounds: initialComposer.bounds,
          resourceId: initialComposer.resourceId,
          className: initialComposer.className,
        } : null,
      })}`);
      return { state, tapped: false, stillOnChatList: false, targetStillVisible: false };
    }

    const liveRows = unreadChatRows(state.nodes, replyToEverything, blockSpammers).filter(row =>
      row.status === targetRow.status &&
      normalizedText(row.statusLabel) === normalizedText(targetRow.statusLabel) &&
      normalizedText(row.displayName) === normalizedText(targetRow.displayName) &&
      row.isSpammer === targetRow.isSpammer,
    );
    if (liveRows.length !== 1) {
      context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
        attemptId,
        stage: "preflight-target-not-unique",
        nodeCount: state.nodes.length,
        xmlLength: state.xml.length,
        targetName: targetRow.displayName,
        unreadStatus: targetRow.status,
        statusLabel: targetRow.statusLabel,
        matchingLiveRows: liveRows.length,
        candidates: liveRows.slice(0, 3).map(row => ({
          displayName: row.displayName,
          status: row.status,
          statusLabel: row.statusLabel,
          markerBounds: row.marker?.bounds ?? null,
          nameBounds: row.nameNode?.bounds ?? null,
          statusBounds: row.statusNode.bounds,
        })),
      })}`);
      return {
        state,
        tapped: false,
        stillOnChatList: true,
        targetStillVisible: liveRows.length > 0,
      };
    }
    let liveRow = liveRows[0];
    let previousGeometry = JSON.stringify({
      marker: liveRow.marker?.bounds ?? null,
      name: liveRow.nameNode?.bounds ?? null,
      avatar: liveRow.avatarNode?.bounds ?? null,
      action: liveRow.chatActionNode?.bounds ?? null,
    });
    let stableObservations = 1;
    const geometrySamples = [JSON.parse(previousGeometry)];
    for (let sample = 0; sample < 2 && stableObservations < 2; sample++) {
      await context.sleep(300, "exact");
      if (context.isAborted()) {
        return { state, tapped: false, stillOnChatList: true, targetStillVisible: true };
      }
      const sampledState = await dump(context.serial);
      const sampledRows = unreadChatRows(sampledState.nodes, replyToEverything, blockSpammers).filter(row =>
        row.status === targetRow.status &&
        normalizedText(row.statusLabel) === normalizedText(targetRow.statusLabel) &&
        normalizedText(row.displayName) === normalizedText(targetRow.displayName) &&
        row.isSpammer === targetRow.isSpammer,
      );
      if (sampledRows.length !== 1) {
        context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
          attemptId,
          stage: "pre-tap-row-changed",
          targetName: targetRow.displayName,
          matchingLiveRows: sampledRows.length,
          geometrySamples,
        })}`);
        return {
          state: sampledState,
          tapped: false,
          stillOnChatList: true,
          targetStillVisible: sampledRows.length > 0,
          failureReason: "the row changed during the live pre-tap check; no tap was sent.",
        };
      }
      const sampledRow = sampledRows[0];
      const sampledGeometry = {
        marker: sampledRow.marker?.bounds ?? null,
        name: sampledRow.nameNode?.bounds ?? null,
        avatar: sampledRow.avatarNode?.bounds ?? null,
        action: sampledRow.chatActionNode?.bounds ?? null,
      };
      const nextGeometry = JSON.stringify(sampledGeometry);
      geometrySamples.push(sampledGeometry);
      if (nextGeometry === previousGeometry) {
        stableObservations++;
      } else {
        stableObservations = 1;
        context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
          attemptId,
          stage: "pre-tap-row-moving",
          targetName: targetRow.displayName,
          previousGeometry: JSON.parse(previousGeometry),
          currentGeometry: sampledGeometry,
        })}`);
      }
      state = sampledState;
      liveRow = sampledRow;
      previousGeometry = nextGeometry;
    }
    if (stableObservations < 2) {
      context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
        attemptId,
        stage: "pre-tap-row-unstable",
        targetName: targetRow.displayName,
        geometrySamples,
      })}`);
      return {
        state,
        tapped: false,
        stillOnChatList: true,
        targetStillVisible: true,
        failureReason: "the row kept moving during the live pre-tap check; no tap was sent.",
      };
    }
    const beforeTapState = state;
    const beforeTapXml = state.xml;

    const tapTarget = await tapUnreadChatNameArea(
      context,
      liveRow,
      screenWidth,
      attemptId,
      liveRow.isSpammer,
    );
    if (!tapTarget) {
      return { state, tapped: false, stillOnChatList: true, targetStillVisible: true };
    }
    state = await dump(context.serial);

    let postChatTab = exactClickable(state.nodes, ["Chat"]);
    let postComposer = findChatComposer(state.nodes, screenHeight);
    if (liveRow.isSpammer) {
      for (let settle = 0; settle < 5 && !postComposer && !context.isAborted(); settle++) {
        await context.sleep(300, "exact");
        state = await dump(context.serial);
        postChatTab = exactClickable(state.nodes, ["Chat"]);
        postComposer = findChatComposer(state.nodes, screenHeight);
      }
    }
    const matchingRowsAfterTap = unreadChatRows(state.nodes, replyToEverything, blockSpammers).filter(row =>
      row.status === targetRow.status &&
      normalizedText(row.statusLabel) === normalizedText(targetRow.statusLabel) &&
      normalizedText(row.displayName) === normalizedText(targetRow.displayName),
    );
    const targetStillVisibleAfterTap = matchingRowsAfterTap.length > 0;
    const remainsOnList =
      Boolean(postChatTab) &&
      !postComposer &&
      (!liveRow.isSpammer || targetStillVisibleAfterTap);
    if (!remainsOnList) {
      context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
        attemptId,
        stage: "post-tap-opened-or-changed-surface",
        targetName: liveRow.displayName,
        nodeCount: state.nodes.length,
        xmlLength: state.xml.length,
        snapchatPackageNodeCount: state.nodes.filter(node => /snapchat/i.test(node.packageName)).length,
        chatTabVisible: Boolean(postChatTab),
        composer: postComposer ? {
          bounds: postComposer.bounds,
          resourceId: postComposer.resourceId,
          className: postComposer.className,
          label: (postComposer.text || postComposer.desc).replace(/\s+/g, " ").slice(0, 64),
        } : null,
        tapTarget,
        topNodeInventory: state.nodes
          .filter(node => node.bounds[1] < screenHeight * 0.22)
          .slice(0, 12)
          .map(node => ({
            resourceId: node.resourceId.slice(-80),
            className: node.className.split(".").pop() ?? node.className,
            bounds: node.bounds,
            clickable: node.clickable,
          })),
      })}`);
      return { state, tapped: true, stillOnChatList: false, targetStillVisible: false };
    }

    const targetStillVisible = matchingRowsAfterTap.length > 0;
    context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
      attemptId,
      stage: "post-tap-still-on-unread-list",
      targetName: liveRow.displayName,
      unreadStatus: liveRow.status,
      statusLabel: liveRow.statusLabel,
      nodeCount: state.nodes.length,
      xmlLength: state.xml.length,
      snapchatPackageNodeCount: state.nodes.filter(node => /snapchat/i.test(node.packageName)).length,
      chatTab: postChatTab ? { bounds: postChatTab.bounds, resourceId: postChatTab.resourceId } : null,
      composer: null,
      targetStillVisible,
      targetBoundsBeforeTap: tapTarget.targetBounds,
      targetBoundsAfterTap: matchingRowsAfterTap[0]?.marker?.bounds ?? null,
      targetVerticalShiftPx: matchingRowsAfterTap[0]?.marker
        ? matchingRowsAfterTap[0].marker.bounds[1] - tapTarget.targetBounds[1]
        : null,
      matchingRows: matchingRowsAfterTap.slice(0, 3).map(row => ({
        markerBounds: row.marker?.bounds ?? null,
        nameBounds: row.nameNode?.bounds ?? null,
        statusBounds: row.statusNode.bounds,
      })),
      tapTarget,
      nodesAtTapPointBefore: beforeTapState.nodes
        .filter(node =>
          tapTarget.x >= node.bounds[0] && tapTarget.x <= node.bounds[2] &&
          tapTarget.y >= node.bounds[1] && tapTarget.y <= node.bounds[3],
        )
        .slice(0, 12)
        .map(node => ({
          resourceId: node.resourceId.slice(-80),
          className: node.className.split(".").pop() ?? node.className,
          bounds: node.bounds,
          clickable: node.clickable,
        })),
      nodesAtTapPoint: state.nodes
        .filter(node =>
          tapTarget.x >= node.bounds[0] && tapTarget.x <= node.bounds[2] &&
          tapTarget.y >= node.bounds[1] && tapTarget.y <= node.bounds[3],
        )
        .slice(0, 12)
        .map(node => ({
          resourceId: node.resourceId.slice(-80),
          className: node.className.split(".").pop() ?? node.className,
          bounds: node.bounds,
          clickable: node.clickable,
        })),
      topNodeInventory: state.nodes
        .filter(node => node.bounds[1] < screenHeight * 0.22)
        .slice(0, 12)
        .map(node => ({
          resourceId: node.resourceId.slice(-80),
          className: node.className.split(".").pop() ?? node.className,
          bounds: node.bounds,
          clickable: node.clickable,
        })),
    })}`);
    return { state, tapped: true, stillOnChatList: true, targetStillVisible, beforeTapXml };
  });
}

async function handleNotAddedFriendNotice(
  context: SnapchatContext,
  displayName: string,
  state: UiState,
): Promise<"not-present" | "exited" | "exit-failed"> {
  if (!hasNotAddedFriendNotice(state)) return "not-present";
  context.onLog(
    `Reply to Unread Chats: Snapchat says ${displayName} has not added this account; skipping the reply and exiting with ` +
    `two Android Back presses.`,
  );
  const exited = await exitSnapchatConversation(context).catch(() => false);
  if (!exited) {
    context.onLog(`Reply to Unread Chats stopped: could not exit ${displayName}'s conversation after Snapchat showed the friend notice.`);
    return "exit-failed";
  }
  return "exited";
}

async function generateContextualReply(
  goal: string,
  peer: string,
  transcript: string[],
  history: ReturnType<typeof getSnapchatReplyHistory>,
  incomingMessages: string[],
): Promise<SnapchatLunaReplyResult> {
  const settings = await storage.getGlobalSettings();
  const apiKey = String((settings as any).openaiApiKey ?? "").trim() || (process.env.OPENAI_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("Add an OpenAI API key in Settings → Security.");
  return generateSnapchatLunaReplyDetailed(apiKey, goal, peer, transcript, history, incomingMessages);
}

export async function runReplyUnreadChats(context: SnapchatContext): Promise<void> {
  const requested = randomCount(context.tools.replyUnreadChats.min, context.tools.replyUnreadChats.max);
  const replySettings = context.tools.replyUnreadChats;
  const ageRangeMinHours = Math.min(replySettings.respondAfterMinHours, replySettings.respondAfterMaxHours);
  const ageRangeMaxHours = Math.max(replySettings.respondAfterMinHours, replySettings.respondAfterMaxHours);
  const minimumAgeForRun = replySettings.respondAfterAgeEnabled
    ? randomCount(ageRangeMinHours, ageRangeMaxHours)
    : undefined;
  return runReplyUnreadChatsAttempt(context, requested, false, minimumAgeForRun);
}

async function recoverAdExperiencePromptAfterChatMiss(
  context: SnapchatContext,
  state: UiState,
  retryAlreadyUsed: boolean,
): Promise<{
  action: "continue" | "retry-tool" | "stop";
  state: UiState;
}> {
  if (!isAdExperiencePrompt(state)) return { action: "continue", state };

  const clearedState = await dismissAdExperiencePrompt(
    context,
    state,
    () => dump(context.serial),
  );
  if (isAdExperiencePrompt(clearedState)) return { action: "stop", state: clearedState };
  return {
    action: retryAlreadyUsed ? "continue" : "retry-tool",
    state: clearedState,
  };
}

async function runReplyUnreadChatsAttempt(
  context: SnapchatContext,
  requested: number,
  adPopupRetryUsed: boolean,
  minimumAgeForRun?: number,
): Promise<void> {
  const {
    enabled,
    replyGoal,
    replyToEverything,
    blockSpammers,
    respondAfterAgeEnabled,
    respondAfterMinHours,
    respondAfterMaxHours,
    maxRepliesEnabled,
    maxRepliesMin,
    maxRepliesMax,
    messageNewFriends,
    newFriendMessage,
  } = context.tools.replyUnreadChats;
  const newFriendText = newFriendMessage.trim();
  const ageRangeMinHours = Math.min(respondAfterMinHours, respondAfterMaxHours);
  const ageRangeMaxHours = Math.max(respondAfterMinHours, respondAfterMaxHours);
  const promptFingerprint = `sha256:${createHash("sha256").update(replyGoal, "utf8").digest("hex").slice(0, 16)}`;
  if (!enabled || (requested === 0 && !blockSpammers)) return;
  logAction(context, blockSpammers
    ? `Reply to up to ${requested} unread contacts; block eligible spam rows`
    : `Reply to up to ${requested} unread chats`);
  if (adPopupRetryUsed) {
    context.onLog("Reply to Unread Chats: restarting once after clearing Snapchat's ad-experience prompt.");
  }
  context.onLog(
    `Reply to Unread Chats: Reply to everything is ${replyToEverything ? "on (media rows open through the conversation icon)" : "off (media-only rows stay excluded except eligible spam rows when blocking is enabled)"}.`,
  );
  context.onLog(`Reply to Unread Chats: Block Spammers is ${blockSpammers ? "on (6 or more new Snaps qualify)" : "off"}.`);
  if (respondAfterAgeEnabled) {
    context.onLog(
      `Reply to Unread Chats: Respond after age is on; this run's minimum is ${minimumAgeForRun}h ` +
      `(randomly selected from ${ageRangeMinHours}–${ageRangeMaxHours}h).`,
    );
  } else {
    context.onLog("Reply to Unread Chats: Respond after age is off.");
  }
  context.onLog(maxRepliesEnabled
    ? `Reply to Unread Chats: Max replies is on; each contact gets a saved random cap from ${Math.min(maxRepliesMin, maxRepliesMax)}–${Math.max(maxRepliesMin, maxRepliesMax)} outgoing message(s).`
    : "Reply to Unread Chats: Max replies is off.");
  context.onLog(blockSpammers
    ? `Reply to Unread Chats: target ${requested} replies; eligible spam blocks are additional and do not reduce that target.`
    : `Reply to Unread Chats: target ${requested} unread contact(s), one reply per contact.`);
  if (!context.slotId && (replyGoal.trim() || (messageNewFriends && newFriendText))) {
    context.onLog("Reply to Unread Chats stopped: this Snapchat slot has no stable saved ID for private history.");
    logAction(context, "0 replies sent; the slot has no saved history ID");
    return;
  }
  if (maxRepliesEnabled && !context.targetUsername?.trim()) {
    context.onLog("Reply to Unread Chats stopped: Max replies needs the verified Snapchat account username to read saved per-contact counts.");
    return;
  }
  const slotId = context.slotId ?? "";
  if (!replyGoal.trim() && !blockSpammers && !(messageNewFriends && newFriendText)) {
    context.onLog("Reply to Unread Chats skipped: add a conversation goal in Snapchat Step 2 first.");
    logAction(context, "0 replies sent; no conversation goal is configured");
    return;
  }
  if (!replyGoal.trim() && !(messageNewFriends && newFriendText)) {
    context.onLog("Reply to Unread Chats: no conversation goal is configured; only rows showing 6 or more new Snaps will be processed for blocking.");
  }
  const recordedSkips = new Set<string>();
  let activeContact: {
    displayName: string;
    stage: string;
    capturedMessages: string[];
    attemptId: string;
    verifiedUsername?: string;
  } | null = null;
  const recordNotReplied = (
    displayName: string,
    stage: string,
    reason: string,
    capturedMessages: string[] = [],
    persist = true,
  ) => {
    const matchingActive = activeContact &&
      normalizedText(activeContact.displayName) === normalizedText(displayName)
      ? activeContact
      : null;
    const attemptId = matchingActive?.attemptId;
    if (activeContact && normalizedText(activeContact.displayName) === normalizedText(displayName)) {
      activeContact = null;
    }
    const shouldPersist = persist && Boolean(matchingActive?.verifiedUsername);
    const identity = `${normalizedText(displayName)}:${stage}:${reason}`;
    if (recordedSkips.has(identity)) return;
    recordedSkips.add(identity);
    context.onLog(
      `${attemptId ? `[Reply attempt=${attemptId}] ` : ""}outcome=skip contact=${JSON.stringify(displayName)} stage=${stage} reason=${JSON.stringify(reason)} savedFailure=${shouldPersist}`,
    );
    if (!shouldPersist) return;
    if (!context.slotId) {
      context.onLog(`Reply to Unread Chats warning: could not save the skipped-contact record for "${displayName}" because this slot has no stable saved ID.`);
      return;
    }
    try {
      appendSnapchatConversationFailure({
        slotId,
        serial: context.serial,
        accountUsername: context.targetUsername?.trim() || undefined,
        contactName: displayName,
        contactUsername: matchingActive?.verifiedUsername,
        stage,
        reason,
        capturedMessages,
        recordedAt: new Date().toISOString(),
      });
    } catch (error) {
      context.onLog(
        `Reply to Unread Chats warning: could not save the skipped-contact record for "${displayName}" (${error instanceof Error ? error.message : "write failed"}).`,
      );
    }
  };
  const newFriendMessagingAvailable = messageNewFriends && Boolean(newFriendText);
  const { h: screenHeight } = await android.getScreenSizeAsync(context.serial);
  let initialList: UiState | undefined;
  let startInNewFriendMode = false;
  const chatTabOpened = await tapExact(context, ["Chat"], "open the chat list", "Snapchat chat list");
  if (!chatTabOpened) {
    if (newFriendMessagingAvailable && !context.isAborted()) {
      const currentState = await dump(context.serial);
      const currentChatListIsAll =
        hasScrollableChatList(currentState) &&
        Boolean(findAllChatsTab(currentState.nodes, screenHeight)) &&
        !findChatComposer(currentState.nodes, screenHeight);
      if (currentChatListIsAll && !isAdExperiencePrompt(currentState)) {
        context.onLog(
          "Reply to Unread Chats: Chat tab was unavailable, but the live All chat list is already open; trying Message New Friends there.",
        );
        initialList = currentState;
        startInNewFriendMode = true;
      }
    }
    if (!initialList) {
      context.onLog("Reply to Unread Chats skipped: Chat tab was not found.");
      logAction(context, "0 replies sent; the Chat tab was unavailable");
      return;
    }
  }
  if (chatTabOpened) {
    let unreadWait = await waitForUnreadTab(context, state =>
      recoverAdExperiencePromptAfterChatMiss(context, state, adPopupRetryUsed),
    );
    if (unreadWait.status === "retry-tool") {
      context.onLog("Reply to Unread Chats: the ad-experience prompt was cleared; restarting the tool once.");
      logAction(context, "0 replies sent; the ad-experience prompt was cleared and the tool restarted");
      return runReplyUnreadChatsAttempt(context, requested, true, minimumAgeForRun);
    }
    if (
      unreadWait.status === "missing" &&
      isAdExperiencePrompt(unreadWait.state)
    ) {
      const recovery = await recoverAdExperiencePromptAfterChatMiss(
        context,
        unreadWait.state,
        adPopupRetryUsed,
      );
      if (recovery.action === "retry-tool") {
        context.onLog("Reply to Unread Chats: the ad-experience prompt appeared while waiting; restarting the tool once.");
        logAction(context, "0 replies sent; the ad-experience prompt was cleared and the tool restarted");
        return runReplyUnreadChatsAttempt(context, requested, true, minimumAgeForRun);
      }
      if (recovery.action === "stop") {
        context.onLog("Reply to Unread Chats stopped: Snapchat's ad-experience prompt could not be cleared.");
        logAction(context, "0 replies sent; the ad-experience prompt remained open");
        return;
      }
      unreadWait = await waitForUnreadTab(context);
    }
    if (
      unreadWait.status === "missing" &&
      newFriendMessagingAvailable &&
      !context.isAborted() &&
      !isAdExperiencePrompt(unreadWait.state)
    ) {
      const defaultChatList = unreadWait.state;
      const isDefaultAllChatList =
        hasScrollableChatList(defaultChatList) &&
        Boolean(exactClickable(defaultChatList.nodes, ["Chat"])) &&
        !findChatComposer(defaultChatList.nodes, screenHeight);
      if (isDefaultAllChatList) {
        context.onLog(
          "Reply to Unread Chats: Unread tab was not found; using Snapchat's default All chat list for Message New Friends.",
        );
        initialList = defaultChatList;
        startInNewFriendMode = true;
      } else {
        context.onLog(
          "Reply to Unread Chats: Message New Friends is enabled, but the default All chat list could not be verified; no new-friend message was sent.",
        );
      }
    }
    if (unreadWait.status === "stopped") {
      if (isAdExperiencePrompt(unreadWait.state)) {
        context.onLog("Reply to Unread Chats stopped: Snapchat's ad-experience prompt could not be cleared.");
        logAction(context, "0 replies sent; the ad-experience prompt remained open");
        return;
      }
      logAction(context, "0 replies sent; the Unread list could not be opened");
      return;
    }
    if (unreadWait.status !== "ready" && !initialList) {
      logAction(context, "0 replies sent; the Unread list did not open");
      return;
    }
    if (!initialList) {
      initialList = unreadWait.state;
    }
  }
  if (!initialList) {
    context.onLog("Reply to Unread Chats stopped: no verified chat list was available.");
    logAction(context, "0 replies sent; no verified chat list was available");
    return;
  }
  let list: UiState = initialList;
  const isConfirmedUnreadList = (state: UiState) =>
    Boolean(exactClickable(state.nodes, ["Chat"])) &&
    !state.nodes.some(node => /edittext/i.test(node.className) && /chat_input_text_field/i.test(node.resourceId));
  if (!startInNewFriendMode && !isConfirmedUnreadList(list) && isAdExperiencePrompt(list)) {
    const recovery = await recoverAdExperiencePromptAfterChatMiss(context, list, adPopupRetryUsed);
    if (recovery.action === "retry-tool") {
      context.onLog("Reply to Unread Chats: the ad-experience prompt was cleared; restarting the tool once.");
      logAction(context, "0 replies sent; the ad-experience prompt was cleared and the tool restarted");
      return runReplyUnreadChatsAttempt(context, requested, true, minimumAgeForRun);
    }
    if (recovery.action === "stop") {
      context.onLog("Reply to Unread Chats stopped: Snapchat's ad-experience prompt could not be cleared.");
      logAction(context, "0 replies sent; the ad-experience prompt remained open");
      return;
    }
    list = recovery.state;
  }
  if (!startInNewFriendMode && !isConfirmedUnreadList(list)) {
    context.onLog("Reply to Unread Chats stopped: the Unread chat list was not confirmed after tapping its tab.");
    logAction(context, "0 replies sent; the Unread list could not be confirmed");
    return;
  }
  const { w: screenWidth } = await android.getScreenSizeAsync(context.serial);

  let replied = 0;
  let blocked = 0;
  let noMoreEligible = false;
  let openFailures = 0;
  const visited = new Set<string>();
  let newFriendMode = startInNewFriendMode;
  const readRows = (nodes: UiNode[], includeNewFriends = false) =>
    unreadChatRows(nodes, replyToEverything, blockSpammers)
      .filter(row => includeNewFriends
        ? row.status === "new-friend"
        : row.status !== "new-friend" && (Boolean(replyGoal.trim()) || row.isSpammer));
  const scrollChatListForMoreCandidates = async (
    state: UiState,
  ): Promise<{ state: UiState; moved: boolean; reason?: string }> => {
    if (!hasScrollableChatList(state)) {
      return { state, moved: false, reason: "no live scrollable chat list was identified" };
    }
    const listNode = state.nodes
      .filter(node => /RecyclerView/i.test(node.className))
      .sort((left, right) =>
        (right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1]) -
        (left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1]),
      )[0];
    if (!listNode) return { state, moved: false, reason: "the chat list had no live RecyclerView bounds" };
    const [left, top, right, bottom] = listNode.bounds;
    const width = right - left;
    if (width < 80) return { state, moved: false, reason: "the chat list was too narrow for a safe scroll" };
    const visibleRows = state.nodes
      .filter(node =>
        /ff_item/i.test(shortResourceId(node)) &&
        node.bounds[1] >= top &&
        node.bounds[3] <= bottom,
      )
      .sort((a, b) => a.bounds[1] - b.bounds[1]);
    if (visibleRows.length === 0) {
      return { state, moved: false, reason: "no visible chat-row markers were available to anchor the scroll" };
    }
    let safeLane: { left: number; right: number }[] = [{ left: left + 1, right: right - 1 }];
    for (const row of visibleRows) {
      const occupied = state.nodes
        .filter(node =>
          node !== row &&
          node.bounds[0] >= row.bounds[0] &&
          node.bounds[1] >= row.bounds[1] &&
          node.bounds[2] <= row.bounds[2] &&
          node.bounds[3] <= row.bounds[3] &&
          node.bounds[3] - node.bounds[1] > 0,
        )
        .map(node => ({ left: node.bounds[0], right: node.bounds[2] }))
        .sort((a, b) => a.left - b.left);
      const free: { left: number; right: number }[] = [];
      let cursor = row.bounds[0];
      for (const span of occupied) {
        if (span.left - cursor >= 8) free.push({ left: cursor, right: span.left });
        cursor = Math.max(cursor, span.right);
      }
      if (row.bounds[2] - cursor >= 8) free.push({ left: cursor, right: row.bounds[2] });
      safeLane = safeLane.flatMap(lane => free
        .map(gap => ({ left: Math.max(lane.left, gap.left), right: Math.min(lane.right, gap.right) }))
        .filter(gap => gap.right - gap.left >= 8));
      if (!safeLane.length) {
        return { state, moved: false, reason: "no clear vertical swipe lane was available across the visible rows" };
      }
    }
    const lane = safeLane.sort((a, b) => (b.right - b.left) - (a.right - a.left))[0];
    const x = Math.round((lane.left + lane.right) / 2);
    const edgeInset = Math.max(12, Math.round((bottom - top) * 0.02));
    const startY = bottom - edgeInset;
    const availableTravel = startY - (top + edgeInset);
    const scrollDistance = Math.min(250, availableTravel);
    const endY = startY - scrollDistance;
    if (scrollDistance < 80) {
      return { state, moved: false, reason: "less than 80 pixels of safe scroll distance remained" };
    }
    const before = state.nodes
      .filter(node => /ff_item/i.test(shortResourceId(node)))
      .map(node => `${node.desc || node.text}:${node.bounds.join(",")}`)
      .sort()
      .join("|");
    context.onLog(
      `Reply to Unread Chats: scrolling the current live chat list inside its RecyclerView bounds ` +
      `(${left},${top})–(${right},${bottom}) using the shared clear lane at x=${x}, ` +
      `from y=${startY} to y=${endY} (${scrollDistance}px).`,
    );
    if (context.isAborted()) return { state, moved: false, reason: "the execution was aborted before scrolling" };
    await android.swipe(context.serial, x, startY, x, endY, 420, false);
    await context.sleep(650, "exact");
    if (context.isAborted()) {
      return { state: await dump(context.serial), moved: false, reason: "the execution was aborted during scrolling" };
    }
    const afterState = await dump(context.serial);
    const after = afterState.nodes
      .filter(node => /ff_item/i.test(shortResourceId(node)))
      .map(node => `${node.desc || node.text}:${node.bounds.join(",")}`)
      .sort()
      .join("|");
    return before !== after
      ? { state: afterState, moved: true }
      : { state: afterState, moved: false, reason: "the visible chat rows did not change after the scroll" };
  };
  try {
  while (!context.isAborted()) {
    let rows = readRows(list.nodes, newFriendMode);
    for (let retry = 0; rows.length === 0 && retry < 4 && !context.isAborted(); retry++) {
      await context.sleep(500, "exact");
      list = await dump(context.serial);
      rows = readRows(list.nodes, newFriendMode);
    }
    if (rows.length === 0 && isAdExperiencePrompt(list)) {
      const recovery = await recoverAdExperiencePromptAfterChatMiss(context, list, adPopupRetryUsed);
      if (recovery.action === "retry-tool") {
        context.onLog("Reply to Unread Chats: the ad-experience prompt blocked the chat list; restarting the tool once.");
        logAction(context, "0 replies sent; the ad-experience prompt was cleared and the tool restarted");
        return runReplyUnreadChatsAttempt(context, requested, true, minimumAgeForRun);
      }
      if (recovery.action === "stop") {
        context.onLog("Reply to Unread Chats stopped: Snapchat's ad-experience prompt could not be cleared.");
        logAction(context, "0 replies sent; the ad-experience prompt remained open");
        return;
      }
      list = recovery.state;
      rows = readRows(list.nodes, newFriendMode);
    }
    context.onLog(
      `Reply to Unread Chats: found ${rows.length} ${newFriendMode ? "new-friend" : "unread"} conversation row(s).`,
    );
    const ageFilteredRows = respondAfterAgeEnabled
      ? rows.filter(row =>
          row.isSpammer || meetsSnapchatMinimumChatAge(row.chatAgeHours, minimumAgeForRun ?? 0),
        )
      : rows;
    const ageSkippedCount = rows.length - ageFilteredRows.length;
    if (respondAfterAgeEnabled && ageSkippedCount > 0) {
      context.onLog(
        `Reply to Unread Chats: skipped ${ageSkippedCount} row(s) below ${minimumAgeForRun}h ` +
        `or without a readable Snapchat age label.`,
      );
    }
    const row = nextUnreadChatRowForRun(ageFilteredRows, visited, blockSpammers, requested - replied);
    if (newFriendMode && rows.length === 0) {
      const diagnostics = newFriendStatusScanDiagnostics(list.nodes);
      context.onLog(
        `Reply to Unread Chats: [NEW-FRIEND-SCAN] no contact row matched; ` +
        `${diagnostics.statusSignals.length} accessible status signal(s), ` +
        `${diagnostics.rowMarkerCount} row marker(s); statusSignals=${JSON.stringify(diagnostics.statusSignals)} ` +
        `rowSamples=${JSON.stringify(diagnostics.rowSamples)}.`,
      );
    }
    if (!row) {
      if (replied >= requested) {
        if (blockSpammers) {
          context.onLog("Reply to Unread Chats: reply target reached; no additional new-friend messages will be sent.");
        }
        break;
      }
      if (!context.isAborted()) {
        const scroll = await scrollChatListForMoreCandidates(list);
        if (scroll.moved) {
          list = scroll.state;
          continue;
        }
        list = scroll.state;
        if (scroll.reason && !context.isAborted()) {
          context.onLog(
            `Reply to Unread Chats: no additional candidate search scroll was made; ${scroll.reason}. ` +
            `${requested - replied} reply quota slot(s) remain.`,
          );
        }
      }
      if (!newFriendMode && messageNewFriends && newFriendText && replied < requested) {
        context.onLog(
          `Reply to Unread Chats: ${replied}/${requested} unread replies confirmed; switching to all chats ` +
          `to fill the remaining ${requested - replied} with the configured new-friend message.`,
        );
        const allTab = findAllChatsTab(list.nodes, screenHeight);
        if (!allTab) {
          noMoreEligible = true;
          context.onLog("Reply to Unread Chats stopped: the live All tab beside Unread was not identified; no new-friend message was sent.");
          break;
        }
        context.onLog(
          `Reply to Unread Chats: tapping the live All filter once at bounds=${allTab.bounds.join(",")}.`,
        );
        if (!await tapNode(context, allTab, "open the All chat filter", 0, true, "All chats list")) {
          noMoreEligible = true;
          context.onLog("Reply to Unread Chats stopped: the All tab tap was aborted; no new-friend message was sent.");
          break;
        }
        list = await dump(context.serial);
        const allChatsListNode = hasScrollableChatList(list);
        if (!allChatsListNode || !exactClickable(list.nodes, ["Chat"]) || findChatComposer(list.nodes, screenHeight)) {
          noMoreEligible = true;
          context.onLog("Reply to Unread Chats stopped: tapping All did not restore the chat list; no new-friend message was sent.");
          break;
        }
        const newFriendRows = readRows(list.nodes, true);
        context.onLog(
          `Reply to Unread Chats: All chat list is open; found ${newFriendRows.length} new-friend candidate row(s).`,
        );
        if (newFriendRows.length === 0) {
          const diagnostics = newFriendStatusScanDiagnostics(list.nodes);
          context.onLog(
            `Reply to Unread Chats: [NEW-FRIEND-SCAN] All list had no matched contact row; ` +
            `${diagnostics.statusSignals.length} accessible status signal(s), ` +
            `${diagnostics.rowMarkerCount} row marker(s); statusSignals=${JSON.stringify(diagnostics.statusSignals)} ` +
            `rowSamples=${JSON.stringify(diagnostics.rowSamples)}.`,
          );
        }
        newFriendMode = true;
        visited.clear();
        continue;
      }
      if (newFriendMode && !context.isAborted()) {
        noMoreEligible = replied < requested;
        if (noMoreEligible) {
          const diagnostics = newFriendStatusScanDiagnostics(list.nodes);
          context.onLog(diagnostics.statusSignals.length
            ? `Reply to Unread Chats stopped: ${diagnostics.statusSignals.length} visible new-friend status signal(s) could not be matched to a safe named contact row; no new-friend message was sent.`
            : "Reply to Unread Chats stopped: no accessible “Double tap to Snap” or “You are now friends” row was found; no new-friend message was sent.");
        }
        break;
      }
      if (replied < requested) {
        noMoreEligible = true;
        context.onLog(openFailures > 0
          ? `Reply to Unread Chats: ${openFailures} unread row(s) could not be opened and no other recognized reply-eligible unread chat remains in the list.`
          : "Reply to Unread Chats: no recognized reply-eligible unread chat remains in the list.");
      } else if (blockSpammers) {
        context.onLog("Reply to Unread Chats: reply target reached and no unprocessed 6+ new Snaps rows remain.");
      }
      break;
    }
    const identity = row.key;
    if (visited.has(identity)) break;
    visited.add(identity);
    const attemptId = randomUUID().slice(0, 12);
    activeContact = {
      displayName: row.displayName,
      stage: "opening-chat",
      capturedMessages: row.preview,
      attemptId,
    };
    context.onLog(
      `[Reply attempt=${attemptId}] selected contact=${JSON.stringify(row.displayName)} unreadLabel=${JSON.stringify(row.statusLabel)} ` +
      `chatAge=${JSON.stringify(row.chatAgeLabel ?? "unreadable")} minimumAgeHours=${minimumAgeForRun ?? "off"} ` +
      `slotId=${slotId} promptVersion=${promptFingerprint}`,
    );
    const openResult = await openUnreadChatFromLiveList(
      context,
      row,
      screenWidth,
      screenHeight,
      replyToEverything,
      blockSpammers,
      attemptId,
    );
    if (isAdExperiencePrompt(openResult.state)) {
      const recovery = await recoverAdExperiencePromptAfterChatMiss(
        context,
        openResult.state,
        adPopupRetryUsed,
      );
      if (recovery.action === "retry-tool") {
        context.onLog("Reply to Unread Chats: Snapchat's ad-experience prompt blocked the chat; restarting the tool once.");
        logAction(context, "0 replies sent; the ad-experience prompt was cleared and the tool restarted");
        return runReplyUnreadChatsAttempt(context, requested, true, minimumAgeForRun);
      }
      if (recovery.action === "stop") {
        recordNotReplied(
          row.displayName,
          "opening-chat",
          "Snapchat's ad-experience prompt blocked the conversation and could not be cleared.",
          row.preview,
        );
        logAction(context, `${replied} replies sent; the ad-experience prompt remained open`);
        return;
      }
      activeContact = null;
      visited.delete(identity);
      list = recovery.state;
      continue;
    }
    if (!openResult.tapped) {
      recordNotReplied(
        row.displayName,
        "opening-chat",
        openResult.failureReason ?? (
          context.isAborted()
            ? "automation was aborted before the live unread row could be tapped."
            : row.isSpammer
              ? "the 6+ new Snaps row did not expose one live conversation icon; no row-centre tap was made."
              : "the contact was no longer visible in a fresh Unread-list scan, so no tap was made."
        ),
        row.preview,
        !row.isSpammer,
      );
      if (openResult.stillOnChatList && !context.isAborted()) {
        list = openResult.state;
        continue;
      }
      openFailures++;
      break;
    }
    if (openResult.stillOnChatList) {
      const evidenceLabel = `snapchat-unread-open-${attemptId}`;
      const evidenceDirectory = await android.captureDebugEvidence(
        context.serial,
        evidenceLabel,
        {
          before: openResult.beforeTapXml ?? "",
          after: openResult.state.xml,
        },
      ).catch(() => null);
      context.onLog(`Reply to Unread Chats: [OPEN-DIAG] ${JSON.stringify({
        attemptId,
        stage: "failure-evidence-saved",
        targetName: row.displayName,
        captureFolder: evidenceDirectory ? evidenceDirectory.split(/[\\/]/).pop() : null,
        captureFolderWritten: Boolean(evidenceDirectory),
        beforeTreeSaved: Boolean(evidenceDirectory),
        afterTreeSaved: Boolean(evidenceDirectory),
        targetStillVisible: openResult.targetStillVisible,
      })}`);
      recordNotReplied(
        row.displayName,
        "opening-chat",
        openResult.targetStillVisible
          ? "the contact remained in the Unread list after an exact tap on its live bounds; no conversation opened."
          : "the contact left the Unread list, but no conversation composer appeared to confirm it opened.",
        row.preview,
        !row.isSpammer,
      );
      openFailures++;
      list = openResult.state;
      continue;
    }
    const openedThread = openResult.state;
    if (row.isSpammer) {
      const blockResult = await blockUnreadSpammerFromOpenChat(
        context,
        row.displayName,
        screenHeight,
      );
      activeContact = null;
      if (!blockResult.ok) {
        context.onLog(
          `Reply to Unread Chats stopped: could not safely complete the spam block for ` +
          `${JSON.stringify(row.displayName)} (${blockResult.reason}).`,
        );
        list = blockResult.state;
        break;
      }
      blocked++;
      list = blockResult.state;
      context.onProgress();
      context.onLog(
        `[Reply attempt=${attemptId}] outcome=blocked-spammer contact=${JSON.stringify(row.displayName)} ` +
        `unreadLabel=${JSON.stringify(row.statusLabel)} confirmed=true.`,
      );
      continue;
    }
    const snapRecovery = await recoverFromUnreadSnapViewer(context, row.displayName, openedThread);
    if (snapRecovery.detected) {
      recordNotReplied(
        row.displayName,
        "opening-chat",
        snapRecovery.list
          ? "a Snap viewer opened instead of the chat, so this contact was skipped."
          : "a Snap viewer opened instead of the chat and the Unread list could not be restored.",
        row.preview,
      );
      if (!snapRecovery.list) break;
      list = snapRecovery.list;
      continue;
    }
    let thread = await dump(context.serial);
    const initialComposerResult = await waitForChatComposer(context, thread, screenHeight);
    if (!initialComposerResult) {
      recordNotReplied(
        row.displayName,
        "opening-chat",
        "the tapped row did not expose a live chat composer, so no conversation or reply was confirmed.",
        [],
        false,
      );
      await exitSnapchatConversation(context).catch(() => false);
      break;
    }
    thread = initialComposerResult.state;
    const threadNotice = await handleNotAddedFriendNotice(context, row.displayName, thread);
    if (threadNotice === "exited") {
      recordNotReplied(
        row.displayName,
        "friend-status",
        "Snapchat showed that this person has not added the account, so no reply was sent.",
        [],
        false,
      );
      list = await dump(context.serial);
      continue;
    }
    if (threadNotice === "exit-failed") {
      recordNotReplied(
        row.displayName,
        "friend-status",
        "Snapchat showed that this person has not added the account, and the conversation could not be exited.",
        [],
        false,
      );
      break;
    }
    const identityCheck = await verifyUnreadConversationIdentity(
      context,
      row.displayName,
      screenHeight,
    );
    if (!identityCheck.ok) {
      context.onLog(
        `[Reply attempt=${attemptId}] verified open chat=NO; skipping before history or draft (${identityCheck.reason}).`,
      );
      recordNotReplied(
        row.displayName,
        "verify-contact",
        identityCheck.reason,
        row.preview,
        false,
      );
      await exitSnapchatConversation(context).catch(() => false);
      list = await dump(context.serial);
      continue;
    }
    const verifiedIdentity = identityCheck.value;
    const contactKey = verifiedIdentity.username;
    if (verifiedIdentity.identitySource === "profile-username") {
      activeContact.verifiedUsername = verifiedIdentity.username;
    }
    const contactLabel = verifiedIdentity.identitySource === "profile-username"
      ? `@${contactKey}`
      : JSON.stringify(contactKey);
    thread = verifiedIdentity.state;
    context.onLog(
      `[Reply attempt=${attemptId}] verified open chat=YES displayName=${JSON.stringify(verifiedIdentity.displayName)} username=${verifiedIdentity.identitySource === "profile-username" ? `@${contactKey}` : "unavailable"} identitySource=${verifiedIdentity.identitySource} slotId=${slotId}`,
    );
    const composer = verifiedIdentity.composer;
    const screenTranscript = visibleConversation(
      thread.nodes,
      composer.bounds[1],
      verifiedIdentity.displayName,
      verifiedIdentity.headerBottom,
    );
    const { messages: transcript, ignoredCount } = filterPromptIgnoredTranscript(screenTranscript, replyGoal);
    if (ignoredCount) {
      context.onLog(`Reply to Unread Chats: omitted ${ignoredCount} transcript item(s) matching this slot's prompt ignore list.`);
    }
    const transcriptCapturedAt = new Date().toISOString();
    activeContact = {
      displayName: row.displayName,
      stage: "reading-conversation",
      capturedMessages: transcript,
      attemptId,
      verifiedUsername: verifiedIdentity.username,
    };
    if (transcript.length === 0 && !newFriendMode) {
      recordNotReplied(
        row.displayName,
        "reading-conversation",
        "Luna skipped because the open conversation had no readable message context.",
        row.preview,
      );
      const exited = await exitSnapchatConversation(context).catch(() => false);
      if (!exited) {
        context.onLog(`Reply to Unread Chats stopped: could not exit the empty conversation for ${row.displayName}.`);
        break;
      }
      list = await dump(context.serial);
      continue;
    }
    let reply: string;
    const history = getSnapchatReplyHistory(
      context.targetUsername?.trim() || "",
      contactKey,
      verifiedIdentity.displayName,
    );
    context.onLog(
      `[Reply attempt=${attemptId}] history key=account:@${context.targetUsername?.trim() || "unknown"}/contact=${contactLabel}; priorReplies=${history.previousReplyCount}; legacyNameOnlyHistory=${history.legacyNameOnlyHistory}`,
    );
    // Legacy name-only records remain separate, but must not block a reply
    // whose contact username was just obtained from the opened profile.
    const modelContext = labelConversationForLuna(transcript, history.sentReplies);
    if (!newFriendMode && !modelContext.unansweredIncomingMessages.length) {
      recordNotReplied(
        row.displayName,
        "reading-conversation",
        "Luna skipped because no unanswered incoming message was found in the captured context.",
        transcript,
      );
      await exitSnapchatConversation(context).catch(() => false);
      list = await dump(context.serial);
      continue;
    }
    if (newFriendMode && history.previousReplyCount > 0) {
      recordNotReplied(
        row.displayName,
        "new-friend-history",
        "a prior reply already exists for this contact, so the new-friend message was not sent.",
        transcript,
      );
      await exitSnapchatConversation(context).catch(() => false);
      list = await dump(context.serial);
      continue;
    }
    if (maxRepliesEnabled) {
      const contactReplyCap = getOrAssignSnapchatReplyCap({
        slotId,
        serial: context.serial,
        accountUsername: context.targetUsername?.trim() || undefined,
        username: contactKey,
        displayName: verifiedIdentity.displayName,
      }, maxRepliesMin, maxRepliesMax);
      context.onLog(
        `[Reply attempt=${attemptId}] saved outgoing-reply cap=${contactReplyCap}; savedOutgoing=${history.outgoingMessageCount}.`,
      );
      if (history.outgoingMessageCount >= contactReplyCap) {
        context.onLog(
          `Reply to Unread Chats: skipping ${contactLabel}; its saved cap of ${contactReplyCap} outgoing replies has been reached.`,
        );
        const exited = await exitSnapchatConversation(context).catch(() => false);
        if (!exited) {
          context.onLog(`Reply to Unread Chats stopped: could not exit ${row.displayName}'s capped conversation.`);
          break;
        }
        activeContact = null;
        list = await dump(context.serial);
        continue;
      }
    }
    if (!newFriendMode) {
      context.onLog(
        `[Reply attempt=${attemptId}] Luna context slotId=${slotId} contact=${contactLabel} unansweredIncoming=${JSON.stringify(modelContext.unansweredIncomingMessages)} newestIncoming=${JSON.stringify(modelContext.latestIncomingMessage)} nextReply=${history.previousReplyCount + 1} promptChars=${replyGoal.length} promptVersion=${promptFingerprint} transcript=${JSON.stringify(modelContext.transcript.slice(-12))} priorReplies=${JSON.stringify(history.sentReplies.map(entry => entry.sentText))}`,
      );
      context.onLog(
        `Reply to Unread Chats: preparing a role-labelled conversation with ${history.sentReplies.length} prior Luna reply record(s); next reply #${history.previousReplyCount + 1}.`,
      );
    } else {
      context.onLog(
        `Reply to Unread Chats: verified ${contactLabel} as a new-friend contact; using the configured message (${newFriendText.length} characters).`,
      );
    }
    if (activeContact) activeContact.stage = "drafting-reply";
    try {
      const generated: SnapchatLunaReplyResult = newFriendMode
        ? { kind: "reply", text: resolveReplySpinSyntax(newFriendText) }
        : await generateContextualReply(
            resolveReplySpinSyntax(replyGoal),
            contactKey,
            modelContext.transcript,
            history,
            modelContext.unansweredIncomingMessages,
          );
      if (generated.kind === "skip") {
        recordNotReplied(
          row.displayName,
          "drafting-reply",
          `Luna skipped because ${generated.reason}.`,
          transcript,
          false,
        );
        await exitSnapchatConversation(context).catch(() => false);
        list = await dump(context.serial);
        continue;
      }
      reply = generated.text;
    } catch (error) {
      recordNotReplied(
        row.displayName,
        "drafting-reply",
        `Luna skipped because reply generation failed: ${
          error instanceof Error ? error.message : "the model request failed"
        }.`,
        transcript,
      );
      await exitSnapchatConversation(context).catch(() => false);
      break;
    }
    context.onLog(
      `[Reply attempt=${attemptId}] Luna draft (not sent yet): ${reply.replace(/[\r\n]+/g, " ")}`,
    );
    const verifiedThread = await dump(context.serial);
    const lateNotice = await handleNotAddedFriendNotice(context, row.displayName, verifiedThread);
    if (lateNotice === "exited") {
      recordNotReplied(
        row.displayName,
        "friend-status",
        "Snapchat showed that this person has not added the account before the reply was sent.",
        [],
        false,
      );
      list = await dump(context.serial);
      continue;
    }
    if (lateNotice === "exit-failed") {
      recordNotReplied(
        row.displayName,
        "friend-status",
        "Snapchat showed that this person has not added the account, and the conversation could not be exited.",
        [],
        false,
      );
      break;
    }
    const verifiedComposer = findChatComposer(verifiedThread.nodes, screenHeight);
    if (!verifiedComposer) {
      recordNotReplied(
        row.displayName,
        "before-typing",
        "the chat composer was no longer available after the reply was drafted.",
        transcript,
      );
      await exitSnapchatConversation(context).catch(() => false);
      break;
    }
    let sendState: UiState | undefined;
    let enteredReply = "";
    if (!isEmptyComposerValue(verifiedComposer.text.trim())) {
      recordNotReplied(
        row.displayName,
        "before-typing",
        "the reply field already contained a draft, so the generated reply was not sent.",
        transcript,
      );
      await exitSnapchatConversation(context).catch(() => false);
      break;
    }
    if (activeContact) activeContact.stage = "typing-reply";
    const typingProfile = context.effectiveTypingProfile(context.serial);
    if (!typingProfile) {
      context.onLog("Reply to Unread Chats stopped: no saved My Device typing profile is available; the reply was not sent.");
      recordNotReplied(
        row.displayName,
        "before-typing",
        "no saved My Device typing profile was available, so the reply was not sent.",
        transcript,
        false,
      );
      await exitSnapchatConversation(context).catch(() => false);
      break;
    }
    context.onLog(
      `Reply to Unread Chats: typing with the saved My Device profile ` +
      `(speed=${typingProfile.minMs}-${typingProfile.maxMs}ms, ` +
      `hesitation=${typingProfile.hesitationMinMs}-${typingProfile.hesitationMaxMs}ms, ` +
      `error chance=${typingProfile.errorPercentMin}-${typingProfile.errorPercentMax}%).`,
    );
    let typed: Awaited<ReturnType<typeof android.typeViaSavedCalibrationMap>> | undefined;
    try {
      typed = await android.typeViaSavedCalibrationMap(
        context.serial,
        reply,
        typingProfile,
        message => context.onLog(`Reply to Unread Chats: ${message}`),
        {
          debugLabel: "Snapchat reply",
          skipMissingKeys: true,
          compactLogs: true,
          onProgress: context.onProgress,
          batchTaps: true,
          measureTapTimings: true,
          bestEffortTyping: true,
        },
      );
      if (!typed.available) {
        context.onLog(
          `Reply to Unread Chats: no saved keyboard calibration map is available` +
          `${typed.missing.length ? `; missing keys: ${typed.missing.join(", ")}` : ""}; continuing to Enter.`,
        );
      }
      if (typed.fatal) {
        const diagnostic = formatKeyboardFailureDiagnostic(typed.failure);
        context.onLog(`Reply to Unread Chats: calibrated typing reported ${diagnostic}; continuing with the current draft.`);
      }
      if (typed.missing.length) {
        context.onLog(
          `Reply to Unread Chats: some calibrated key(s) were unavailable (${[...new Set(typed.missing)].join(", ")}); continuing.`,
        );
      }
    } catch (error) {
      context.onLog(
        `Reply to Unread Chats: calibrated typing errored` +
        `${error instanceof Error ? ` (${error.message})` : ""}; continuing with whatever reached the composer.`,
      );
    }
    sendState = await dump(context.serial);
    const composerAfterTyping = findChatComposer(sendState.nodes, screenHeight);
    enteredReply = composerAfterTyping?.text.trim() ?? "";
    if (isEmptyComposerValue(enteredReply)) {
      context.onLog("Reply to Unread Chats: no readable draft is available; still attempting Enter as requested.");
    }
    const composerBeforeSend = findChatComposer(sendState.nodes, screenHeight);
    if (!composerBeforeSend) {
      context.onLog(
        `[Reply attempt=${attemptId}] outcome=skip-before-send; the verified conversation composer was not restored; no reply was sent or counted.`,
      );
      recordNotReplied(
        row.displayName,
        "verify-before-send",
        "the verified conversation composer was not restored after checking the contact identity.",
        transcript,
        false,
      );
      await exitSnapchatConversation(context).catch(() => false);
      list = await dump(context.serial);
      continue;
    }
    if (!isEmptyComposerValue(composerBeforeSend.text.trim())) {
      enteredReply = composerBeforeSend.text.trim();
    }
    context.onLog(
      `[Reply attempt=${attemptId}] replying as ${contactLabel} (${JSON.stringify(verifiedIdentity.displayName)}); entering send action.`,
    );
    if (activeContact) activeContact.stage = "sending-reply";
    context.onLog(`[Reply attempt=${attemptId}] sending the text currently in the composer.`);
    try {
      await android.keyevent(context.serial, 66);
    } catch (error) {
      recordNotReplied(
        row.displayName,
        "sending-reply",
        `Android Enter could not be sent; the reply was not confirmed sent${error instanceof Error ? ` (${error.message})` : ""}.`,
        transcript,
      );
      await exitSnapchatConversation(context).catch(() => false);
      activeContact = null;
      list = await dump(context.serial);
      continue;
    }
    await context.sleep(500, "exact");
    const sentState = await dump(context.serial);
    const afterConversation = visibleConversation(
      sentState.nodes,
      composer.bounds[1],
      verifiedIdentity.displayName,
      verifiedIdentity.headerBottom,
    )
      .map(normalizedText).join(" ");
    const beforeConversation = transcript.map(normalizedText).join(" ");
    const composerAfterSend = findChatComposer(sentState.nodes, screenHeight);
    const sendEvidence = confirmSnapchatReplySend({
      enteredReply,
      beforeConversation,
      afterConversation,
      composerText: composerAfterSend?.text,
    });
    if (sendEvidence === "unconfirmed") {
      context.onLog(
        `[Reply attempt=${attemptId}] outcome=not-confirmed-sent; ` +
        `replyVisibleBefore=${beforeConversation.includes(normalizedText(enteredReply))} ` +
        `replyVisibleAfter=${afterConversation.includes(normalizedText(enteredReply))} ` +
        `composerPresent=${Boolean(composerAfterSend)} ` +
        `composerEmpty=${Boolean(composerAfterSend && isEmptyComposerValue(composerAfterSend.text))}; ` +
        `reply count, link state, and saved reply were not updated.`,
      );
      recordNotReplied(
        row.displayName,
        "sending-reply",
        "Snapchat did not confirm the reply was sent, so it was not counted as replied.",
        [...transcript, `Draft intended: ${enteredReply}`],
      );
      await exitSnapchatConversation(context).catch(() => false);
      list = await dump(context.serial);
      continue;
    }
    context.onLog(
      `[Reply attempt=${attemptId}] send confirmed by ${sendEvidence}; saving the reply and updating the replied count.`,
    );
    activeContact = null;
    try {
      const record = appendSnapchatReplyHistory({
        slotId,
        serial: context.serial,
        accountUsername: context.targetUsername?.trim() || undefined,
        username: contactKey,
        displayName: verifiedIdentity.displayName,
        replyNumber: history.previousReplyCount + 1,
        capturedMessages: transcript,
        capturedAt: transcriptCapturedAt,
        sentText: enteredReply,
        sentAt: new Date().toISOString(),
      });
      context.onLog(
        `[Reply attempt=${attemptId}] outcome=sent-and-saved contact=${contactLabel} replyNumber=${record.replyNumber} slotId=${slotId}.`,
      );
    } catch (error) {
      context.onLog(
        `[Reply attempt=${attemptId}] outcome=sent-but-history-save-failed; the message was sent, but its verified-contact history could not be saved (${error instanceof Error ? error.message : "write failed"}).`,
      );
    }
    replied++;
    if (!newFriendMode) {
      context.onMetric?.("snapchat_replies");
    }
    const linksSent = countLinksInText(enteredReply);
    if (linksSent > 0) {
      context.onMetric?.("snapchat_links_sent", linksSent);
      context.onLog(`[Reply attempt=${attemptId}] confirmed ${linksSent} link${linksSent === 1 ? "" : "s"} sent in the reply to ${contactLabel}.`);
    }
    const exitedToChatSurface = await exitSnapchatConversation(context).catch(() => false);
    if (!exitedToChatSurface) {
      context.onLog("Reply to Unread Chats stopped: could not return to Snapchat after sending the reply.");
      break;
    }
    list = await dump(context.serial);
    const chatListStillOpen =
      Boolean(exactClickable(list.nodes, ["Chat"])) &&
      !findChatComposer(list.nodes, screenHeight);
    if (!chatListStillOpen) {
      context.onLog("Reply to Unread Chats stopped: Snapchat did not return to the chat list after exiting the conversation.");
      break;
    }
    if (replied < requested) {
      context.onLog("Reply to Unread Chats: continuing in the existing Unread list without tapping Chat or Unread again.");
    }
  }
  } catch (error) {
    if (activeContact) {
      recordNotReplied(
        activeContact.displayName,
        activeContact.stage,
        `an unexpected automation error occurred before a reply was confirmed sent${error instanceof Error ? ` (${error.message})` : ""}.`,
        activeContact.capturedMessages,
      );
    }
    logAction(context, blockSpammers
      ? `${replied} replies sent and ${blocked} spammers blocked; the tool stopped after an error`
      : `${replied} of ${requested} replies sent; the tool stopped after an error`);
    throw error;
  }
  const stopReason = context.isAborted()
    ? "cycle stopped"
    : noMoreEligible
      ? openFailures > 0
        ? `${openFailures} unread chat(s) could not be opened and no other eligible unread chat remains`
        : "no more eligible unread chats"
      : "tool stopped early";
  const remainingReason = context.isAborted()
    ? "the automation was aborted before this unread contact was reached."
    : replied >= requested
      ? `the selected run target of ${requested} replies was reached before this contact was processed.`
      : "the run stopped before this unread contact could be processed.";
  for (const row of readRows(list.nodes, newFriendMode)) {
    if (visited.has(row.key)) continue;
    if (row.isSpammer && blockSpammers) {
      context.onLog(
        `Reply to Unread Chats: leaving ${JSON.stringify(row.displayName)} pending for a later run; ` +
        `the current run stopped before its eligible spam block was confirmed.`,
      );
      continue;
    }
    recordNotReplied(row.displayName, "run-ended", remainingReason, row.preview);
  }
  if (blockSpammers) {
    context.onLog(
      `Reply to Unread Chats: confirmed ${replied}/${requested} replies and ${blocked} additional spam block(s).`,
    );
    logAction(context, replied === requested
      ? `${replied} replies sent; ${blocked} additional spam blocks confirmed`
      : `${replied} of ${requested} replies sent; ${blocked} spam blocks confirmed; ${
        stopReason
      }`);
  } else {
    context.onLog(
      `Reply to Unread Chats: confirmed ${replied}/${requested} replies` +
      `${messageNewFriends && newFriendText ? " (new-friend messages counted toward the same target)" : ""}.`,
    );
    logAction(context, replied === requested
      ? `${replied} replies sent`
      : `${replied} of ${requested} replies sent; ${
        stopReason
      }`);
  }
}
