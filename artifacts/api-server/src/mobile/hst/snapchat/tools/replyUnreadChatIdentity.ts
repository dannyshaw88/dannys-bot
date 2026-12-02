import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { dump, shortResourceId, treeLacksSnapchat } from "../runtime";

const GENERIC_CONTACT_LABEL =
  /^(?:avatar[_\s-]*container|profile[_\s-]*(?:image|picture|avatar)|user[_\s-]*(?:image|picture|avatar)|feed[_\s-].*|camera reply|chat|chats|camera|call|video|audio|back|more|unread|new chat|search|memories|stories|spotlight)$/i;
/** Status-bar and system-window classes must never be read as a conversation header. */
const SYSTEM_SURFACE_PACKAGE = /systemui|com\.android\.(?:launcher|systemui)|com\.miui\.|com\.android\.providers/i;

const isSystemSurfaceNode = (node: UiNode) =>
  SYSTEM_SURFACE_PACKAGE.test(node.packageName) ||
  /^status_?bar|system_icons|status_bar_container/i.test(shortResourceId(node));

/**
 * Bottom edge of the live status-bar band, so header lookups stay below it.
 * Only short, top-of-screen system windows count: a full-screen system node
 * must never push the band across the whole display.
 */
function systemSurfaceBandBottom(nodes: UiNode[], screenHeight: number): number {
  let bottom = 0;
  for (const node of nodes) {
    if (!isSystemSurfaceNode(node)) continue;
    const height = node.bounds[3] - node.bounds[1];
    if (node.bounds[1] > screenHeight * 0.2 || height > screenHeight * 0.1) continue;
    bottom = Math.max(bottom, node.bounds[3]);
  }
  return bottom;
}

export function isGenericContactLabel(value: string, node?: UiNode): boolean {
  const normalized = value.trim();
  if (!normalized || GENERIC_CONTACT_LABEL.test(normalized)) return true;
  const resource = node ? shortResourceId(node) : "";
  return Boolean(resource && normalized.toLowerCase() === resource.toLowerCase() &&
    /avatar|container|image|picture|profile|username|user_name|button|icon/i.test(resource));
}

export function contactNameFromNode(node: UiNode): string | undefined {
  for (const raw of [node.text, node.desc]) {
    const value = raw.trim();
    if (!value || isGenericContactLabel(value, node)) continue;
    if (/^(?:\d+\s+)?new chats?$/i.test(value)) continue;
    if (/^(?:\d+\s+)?snaps?\s+and\s+chats?$/i.test(value)) continue;
    if (/^\d+\s*(?:s|sec|m|min|h|hr|d|day)s?$/i.test(value)) continue;
    if (/^\d{1,2}:\d{2}(?:\s*[ap]\.?m\.?)?$/i.test(value)) continue;
    return value;
  }
  return undefined;
}

export function findChatComposer(nodes: UiNode[], screenHeight: number): UiNode | undefined {
  const editFields = nodes.filter(node => /edittext/i.test(node.className));
  const byResourceId = editFields.find(node =>
    /chat_input_text_field|chat.*composer|message.*input/i.test(node.resourceId),
  );
  if (byResourceId) return byResourceId;

  const byPlaceholder = editFields.find(node =>
    /send a chat|send chat|type a message|message/i.test(`${node.text} ${node.desc}`),
  );
  if (byPlaceholder) return byPlaceholder;

  const lowerFields = editFields
    .filter(node => node.bounds[1] >= screenHeight * 0.55)
    .sort((a, b) => b.bounds[1] - a.bounds[1]);
  return lowerFields.length === 1 ? lowerFields[0] : undefined;
}

/** The name surfaced at the top of the opened conversation, for logging what Snapchat actually showed. */
export function openChatHeader(nodes: UiNode[], screenHeight: number): UiNode | undefined {
  const systemBandBottom = systemSurfaceBandBottom(nodes, screenHeight);
  return nodes.filter(node =>
    node.bounds[3] > node.bounds[1] &&
    node.bounds[1] < screenHeight * 0.2 &&
    node.bounds[1] >= systemBandBottom &&
    !isSystemSurfaceNode(node) &&
    !/button|edittext/i.test(node.className) &&
    !/back|call|camera|video|audio|search|icon|button/i.test(shortResourceId(node)) &&
    Boolean(contactNameFromNode(node)),
  ).sort((a, b) => {
    const rank = (node: UiNode) =>
      /(?:chat|conversation|header).*(?:name|title)|(?:name|title).*(?:header|chat)/i.test(shortResourceId(node)) ? 0 :
      /textview/i.test(node.className) ? 1 : 2;
    return rank(a) - rank(b) || a.bounds[1] - b.bounds[1] ||
      (a.bounds[2] - a.bounds[0]) - (b.bounds[2] - b.bounds[0]);
  })[0];
}

/** Compare contact names the way Snapchat renders them: punctuation and case differ between surfaces. */
function comparableContactName(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{P}\p{S}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

/** Compact inventory of the verification screen, so the log proves what Snapchat exposed. */
function describeScreen(state: UiState, screenHeight: number, limit = 8): string {
  const described = state.nodes
    .filter(node => node.bounds[1] < screenHeight * 0.55)
    .sort((a, b) => a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0])
    .slice(0, limit)
    .map(node => {
      const label = `${node.text} ${node.desc}`.trim().replace(/\s+/g, " ").slice(0, 30);
      const id = shortResourceId(node) || "no-id";
      return `${id}${node.clickable ? "*" : ""}[${node.bounds.join(",")}]${label ? ` "${label}"` : ""}`;
    });
  return described.length ? described.join(" | ") : "none";
}

/**
 * The opened conversation must prove which contact it belongs to. Only its own
 * header — never an extra profile visit — carries that proof, so a failure here
 * skips the contact instead of navigating somewhere unverified.
 */
function conversationHeaderFor(
  nodes: UiNode[],
  expectedDisplayName: string,
  screenHeight: number,
): { node: UiNode; name: string } | undefined {
  const expected = comparableContactName(expectedDisplayName);
  if (!expected) return undefined;
  const systemBandBottom = systemSurfaceBandBottom(nodes, screenHeight);
  return nodes
    .filter(node =>
      node.bounds[3] > node.bounds[1] &&
      node.bounds[1] < screenHeight * 0.3 &&
      node.bounds[1] >= systemBandBottom &&
      !isSystemSurfaceNode(node) &&
      !/button|edittext/i.test(node.className) &&
      !/back|call|camera|video|audio|search|icon|button|snapcode|avatar/i.test(shortResourceId(node)),
    )
    .map(node => ({ node, name: contactNameFromNode(node) }))
    .filter((candidate): candidate is { node: UiNode; name: string } =>
      typeof candidate.name === "string" &&
      candidate.name.length > 0 &&
      comparableContactName(candidate.name) === expected,
    )
    .sort((a, b) => a.node.bounds[1] - b.node.bounds[1])[0];
}

export type VerifiedUnreadConversation = {
  username: string;
  displayName: string;
  identitySource: "profile-username" | "chat-header-name";
  state: UiState;
  headerNode: UiNode;
  headerBottom: number;
  composer: UiNode;
};

export type VerifyUnreadConversationResult =
  | { ok: true; value: VerifiedUnreadConversation }
  | { ok: false; reason: string; state: UiState };

export async function verifyUnreadConversationIdentity(
  context: SnapchatContext,
  expectedDisplayName: string,
  screenHeight: number,
): Promise<VerifyUnreadConversationResult> {
  return android.withInputTransaction(context.serial, async () => {
    let state = await dump(context.serial);
    // A read that lists packages but none from Snapchat is not the screen on
    // display. Never verify — and never tap — from such a tree.
    for (let attempt = 0; attempt < 3 && !context.isAborted() && treeLacksSnapchat(state); attempt++) {
      await context.sleep(300, "exact");
      state = await dump(context.serial);
    }
    if (treeLacksSnapchat(state)) {
      return {
        ok: false,
        reason: "the screen tree carried no Snapchat content, so the conversation could not be verified",
        state,
      };
    }

    const composer = findChatComposer(state.nodes, screenHeight);
    if (!composer) {
      return {
        ok: false,
        reason: "the opened chat's composer was not exposed, so it was not a readable conversation",
        state,
      };
    }

    const header = conversationHeaderFor(state.nodes, expectedDisplayName, screenHeight);
    if (!header) {
      const shown = openChatHeader(state.nodes, screenHeight);
      context.onLog(
        `Reply to Unread Chats: the opened conversation did not show ${JSON.stringify(expectedDisplayName)} at the top` +
        `${shown ? ` (top name read as ${JSON.stringify(contactNameFromNode(shown) ?? "")})` : ""}; ` +
        `screen=${describeScreen(state, screenHeight)}.`,
      );
      return {
        ok: false,
        reason: "the opened chat's own header name did not match the selected contact",
        state,
      };
    }

    context.onLog(
      `Reply to Unread Chats: identity confirmed from the opened conversation's own header name ${JSON.stringify(header.name)}.`,
    );
    return {
      ok: true,
      value: {
        username: comparableContactName(header.name),
        displayName: header.name,
        identitySource: "chat-header-name",
        state,
        headerNode: header.node,
        headerBottom: header.node.bounds[3],
        composer,
      },
    };
  });
}
