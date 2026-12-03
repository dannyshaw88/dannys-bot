import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, shortResourceId, treeLacksSnapchat } from "../runtime";

const GENERIC_CONTACT_LABEL =
  /^(?:avatar[_\s-]*container|profile[_\s-]*(?:image|picture|avatar)|user[_\s-]*(?:image|picture|avatar)|feed[_\s-].*|camera reply|chat|chats|camera|call|video|audio|back|more|unread|new chat|search|memories|stories|spotlight)$/i;
const USERNAME_PATTERN = /^@?([a-z0-9._-]{3,15})$/i;
/** Status-bar and system-window classes must never be read as a chat header. */
const SYSTEM_SURFACE_PACKAGE = /systemui|com\.android\.(?:launcher|systemui)|com\.miui\.|com\.android\.providers/i;

const isSystemSurfaceNode = (node: UiNode) =>
  SYSTEM_SURFACE_PACKAGE.test(node.packageName) ||
  /^status_?bar|system_icons|status_bar_container/i.test(shortResourceId(node));

/**
 * Bottom edge of the live status-bar band, so header lookups stay below it.
 * Only short, top-of-screen system windows count: MIUI exposes a full-screen
 * transparent systemui window whose bottom edge covers the whole display, and
 * that must never push the band down over the chat header.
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

/** Read the opened conversation, not the possibly stale Unread-list name. */
export function openChatHeader(nodes: UiNode[], screenHeight: number): UiNode | undefined {
  const systemBandBottom = systemSurfaceBandBottom(nodes, screenHeight);
  return nodes.filter(node =>
    node.bounds[3] > node.bounds[1] &&
    node.bounds[1] < screenHeight * 0.3 &&
    node.bounds[1] >= systemBandBottom &&
    !isSystemSurfaceNode(node) &&
    !/button|edittext/i.test(node.className) &&
    !/back|call|camera|video|audio|search|icon|button|snapcode|avatar/i.test(shortResourceId(node)) &&
    Boolean(contactNameFromNode(node)),
  ).sort((a, b) => {
    const rank = (node: UiNode) =>
      /(?:chat|conversation|header).*(?:name|title)|(?:name|title).*(?:header|chat)/i.test(shortResourceId(node)) ? 0 :
      /textview/i.test(node.className) ? 1 : 2;
    return rank(a) - rank(b) || a.bounds[1] - b.bounds[1] ||
      (a.bounds[2] - a.bounds[0]) - (b.bounds[2] - b.bounds[0]);
  })[0];
}

/**
 * The contact's @username from their profile. It is the only identity Snapchat
 * shows that is unique to the person, so it is what the conversation history and
 * the failure records are keyed by.
 */
function profileUsername(state: UiState, screenHeight: number): string | undefined {
  const matches = new Set<string>();
  for (const node of state.nodes) {
    if (node.bounds[1] > screenHeight * 0.55) continue;
    const resource = shortResourceId(node);
    const explicitUsername = /(?:^|[_-])(?:profile[_-]?)?username(?:$|[_-])|user_name|handle/i.test(resource);
    for (const raw of [node.text, node.desc]) {
      const candidate = raw.trim().replace(/^username\s*:\s*/i, "").replace(/^@/, "");
      const match = candidate.match(USERNAME_PATTERN);
      if (!match) continue;
      if (!explicitUsername && !raw.trim().startsWith("@") && !/^username\s*:/i.test(raw.trim())) continue;
      matches.add(match[1].toLowerCase());
    }
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

export function hasContactProfileSurface(state: UiState): boolean {
  return state.nodes.some(node =>
    /profile|snapcode|friend_profile|user_profile/i.test(node.resourceId) ||
    /\b(?:snap score|add friend|my friends|friend profile)\b/i.test(`${node.text} ${node.desc}`),
  );
}

/**
 * The chat header's tappable container, not always the bare name label that
 * carries the text. Prefer the smallest clickable node that still contains the
 * header name's centre inside the header row, so the header's own action
 * surface is hit; fall back to the name node itself when nothing encloses it.
 */
export function clickableHeaderTarget(
  nodes: UiNode[],
  header: UiNode,
  screenHeight: number,
): UiNode | undefined {
  if (header.clickable) return header;
  const point = center(header);
  return nodes
    .filter(node => {
      if (!node.clickable) return false;
      const [left, top, right, bottom] = node.bounds;
      if (point.x < left || point.x > right || point.y < top || point.y > bottom) return false;
      return bottom - top <= screenHeight * 0.15;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0];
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

/** Compare contact names the way Snapchat renders them: punctuation and case differ between surfaces. */
export function comparableContactName(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{P}\p{S}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

export type VerifiedUnreadConversation = {
  username: string;
  displayName: string;
  /** Whether the key came from the contact's live profile handle or the opened chat's own header name. */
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
    // Never read or tap while the tree holds only system windows: the previous
    // build read the status-bar clock as the chat header and tapped it, opening
    // Android's notification shade instead of the contact's profile.
    for (let attempt = 0; attempt < 3 && !context.isAborted() && treeLacksSnapchat(state); attempt++) {
      await context.sleep(300, "exact");
      state = await dump(context.serial);
    }
    if (treeLacksSnapchat(state)) {
      return {
        ok: false,
        reason: "the screen tree carried no Snapchat content, so the chat header was not tapped",
        state,
      };
    }

    // A live composer proves the tapped row really opened a conversation before
    // any header tap is attempted.
    if (!findChatComposer(state.nodes, screenHeight)) {
      context.onLog(
        `Reply to Unread Chats: the conversation did not open (no chat composer); screen=${describeScreen(state, screenHeight)}.`,
      );
      return {
        ok: false,
        reason: "the tapped unread row did not open a conversation",
        state,
      };
    }

    const header = openChatHeader(state.nodes, screenHeight);
    if (!header) {
      context.onLog(
        `Reply to Unread Chats: the opened chat's name at the top was not exposed; screen=${describeScreen(state, screenHeight)}.`,
      );
      return {
        ok: false,
        reason: "the opened chat's name at the top was not exposed",
        state,
      };
    }
    const headerName = contactNameFromNode(header);
    const displayName = headerName || expectedDisplayName;
    if (
      headerName &&
      comparableContactName(headerName) !== comparableContactName(expectedDisplayName)
    ) {
      context.onLog(
        `Reply to Unread Chats: opened conversation shows ${JSON.stringify(headerName)}, while the tapped row was ${JSON.stringify(expectedDisplayName)}; the profile username will confirm the contact.`,
      );
    }

    const profileTapTarget = clickableHeaderTarget(state.nodes, header, screenHeight) ?? header;
    const { x, y } = center(profileTapTarget);
    await android.tap(
      context.serial,
      x,
      y,
      "bot",
      `Snapchat: open profile from the chat header for ${displayName}`,
      "automation",
      { exact: true },
    );

    let username: string | undefined;
    for (let attempt = 0; attempt < 9 && !context.isAborted(); attempt++) {
      await context.sleep(350, "exact");
      state = await dump(context.serial);
      username = profileUsername(state, screenHeight);
      if (username) break;
    }

    const composerStillVisible = Boolean(findChatComposer(state.nodes, screenHeight));
    const profileSurface = hasContactProfileSurface(state);
    const profileOpened = !composerStillVisible || (Boolean(username) && profileSurface);
    if (profileOpened) {
      await android.keyevent(context.serial, 4).catch(() => undefined);
      for (let attempt = 0; attempt < 9 && !context.isAborted(); attempt++) {
        state = await dump(context.serial);
        if (findChatComposer(state.nodes, screenHeight)) break;
        await context.sleep(350, "exact");
      }
    } else {
      username = undefined;
    }

    const restoredHeader = openChatHeader(state.nodes, screenHeight) ?? header;
    const composer = findChatComposer(state.nodes, screenHeight);
    if (!composer) {
      return {
        ok: false,
        reason: "the chat composer has not returned after leaving the profile",
        state,
      };
    }
    if (username) {
      context.onLog(
        `Reply to Unread Chats: contact @${username} confirmed from ${JSON.stringify(displayName)}'s profile; using the username as this contact's identity.`,
      );
      return {
        ok: true,
        value: {
          username,
          displayName,
          identitySource: "profile-username",
          state,
          headerNode: restoredHeader,
          headerBottom: restoredHeader.bounds[3],
          composer,
        },
      };
    }

    // The profile trip is the primary identity source. When Snapchat renders no
    // readable Username field, record exactly what the screen exposed and only
    // continue when the opened conversation itself proves which contact it is.
    context.onLog(
      `Reply to Unread Chats: no readable profile username for ${JSON.stringify(displayName)} ` +
      `(profileOpened=${profileOpened}, profileSurface=${profileSurface}, headerTap=[${profileTapTarget.bounds.join(",")}], ` +
      `screen=${describeScreen(state, screenHeight)}).`,
    );
    const headerNameMatches =
      Boolean(headerName) &&
      !isGenericContactLabel(headerName!) &&
      comparableContactName(headerName!) === comparableContactName(expectedDisplayName);
    if (!headerNameMatches) {
      return {
        ok: false,
        reason:
          "Snapchat did not expose one unambiguous username on the selected contact's profile, " +
          "and the opened chat's header name did not match the selected contact",
        state,
      };
    }
    context.onLog(
      `Reply to Unread Chats: Snapchat exposed no Username field for ${JSON.stringify(displayName)}; ` +
      `continuing with the opened chat's header name as this contact's history key.`,
    );
    return {
      ok: true,
      value: {
        username: comparableContactName(displayName),
        displayName,
        identitySource: "chat-header-name",
        state,
        headerNode: restoredHeader,
        headerBottom: restoredHeader.bounds[3],
        composer,
      },
    };
  });
}
