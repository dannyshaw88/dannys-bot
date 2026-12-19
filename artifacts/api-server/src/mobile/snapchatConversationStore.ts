import fs from "node:fs";
import path from "node:path";
import { sqlite } from "@workspace/db";

export type SnapchatReplyHistoryEntry = {
  slotId: string;
  serial: string;
  accountUsername?: string;
  username: string;
  displayName: string;
  capturedMessages: string[];
  sentText: string;
  sentAt: string;
  replyNumber: number;
};

export type SnapchatUnansweredAuditEntry = {
  slotId: string;
  serial: string;
  accountUsername?: string;
  contactName: string;
  contactUsername?: string;
  stage: string;
  reason: string;
  capturedMessages: string[];
  recordedAt: string;
};

type ConversationMessage = {
  sender: "Contact" | "Luna" | "FAILED";
  text: string;
  timestamp: string;
  timestampKind: "observed" | "sent" | "failed";
  sequence: number;
  replyNumber?: number;
  reason?: string;
};

type SnapchatConversation = {
  slotId: string;
  serial: string;
  accountUsername?: string;
  username: string;
  displayName: string;
  replyCap?: { min: number; max: number; limit: number };
  aliases: string[];
  messages: ConversationMessage[];
  lastSnapshot: string[];
  updatedAt: string;
  nextSequence: number;
};

type SnapshotMessage = {
  sender: "Contact" | "Luna";
  text: string;
};

type LegacyEvent =
  | { kind: "reply"; timestamp: string; entry: SnapchatReplyHistoryEntry }
  | { kind: "failure"; timestamp: string; entry: SnapchatUnansweredAuditEntry };

const LEGACY_NON_CONVERSATION_STAGES = new Set(["unread-list", "run-ended"]);

function storePath(): string {
  return path.join(path.dirname(sqlite.name), "snapchat-conversations.jsonl");
}

function legacyReplyPath(): string {
  return path.join(path.dirname(sqlite.name), "snapchat-reply-history.jsonl");
}

function legacyFailurePath(): string {
  return path.join(path.dirname(sqlite.name), "snapchat-unanswered-audit.jsonl");
}

function readJsonLines<T>(filePath: string): T[] {
  try {
    return fs.readFileSync(filePath, "utf8").split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line) as T]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

function decodeContactEntities(value: string): string {
  return value.replace(/&#(x[\da-f]+|\d+);/gi, (entity, code: string) => {
    const codePoint = code[0].toLowerCase() === "x"
      ? Number.parseInt(code.slice(1), 16)
      : Number.parseInt(code, 10);
    if (
      !Number.isInteger(codePoint) ||
      codePoint < 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return entity;
    }
    return String.fromCodePoint(codePoint);
  });
}

function normalizeContact(value: string): string {
  return decodeContactEntities(value)
    .replace(/^@/, "")
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\u2060\ufeff\ufe0e\ufe0f]/g, "")
    .trim()
    .toLocaleLowerCase();
}

function accountKey(identity: { accountUsername?: string; slotId: string }): string {
  const value = normalizeContact(identity.accountUsername?.trim() ?? "");
  return value && value !== normalizeContact(identity.slotId) ? value : "";
}

function sameAccount(
  left: { accountUsername?: string; slotId: string; serial: string },
  right: { accountUsername?: string; slotId: string; serial: string },
): boolean {
  const leftKey = accountKey(left);
  const rightKey = accountKey(right);
  // Unattributed legacy records stay separate from all named accounts.
  if (leftKey || rightKey) return Boolean(leftKey && rightKey && leftKey === rightKey);
  return left.slotId === right.slotId && left.serial === right.serial;
}

function parseTime(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

function isOutgoingDeliveredAudit(entry: SnapchatUnansweredAuditEntry): boolean {
  return entry.stage === "unread-list" &&
    /^Snapchat marks the row Delivered\b/i.test(entry.reason);
}

function isConversationFailure(entry: SnapchatUnansweredAuditEntry): boolean {
  return Boolean(entry.contactName?.trim()) &&
    !LEGACY_NON_CONVERSATION_STAGES.has(entry.stage) &&
    !(entry.stage === "drafting-reply" && /^Luna skipped because model category=/i.test(entry.reason)) &&
    !isOutgoingDeliveredAudit(entry);
}

export function isSnapchatFriendAddedNoticeText(value: string): boolean {
  const normalized = decodeContactEntities(value)
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return /\byou've added\b.{1,160}\bas a friend\b/i.test(normalized) ||
    /\bif this was by mistake, you can block or report them\b/i.test(normalized);
}

export function isSnapchatMutualFriendsNoticeText(value: string): boolean {
  const normalized = decodeContactEntities(value)
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return /\byou and .+?(?:don't|do not) have many mutual friends\b/i.test(normalized);
}

const SNAPCHAT_MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december|jan\\.?|feb\\.?|mar\\.?|apr\\.?|jun\\.?|jul\\.?|aug\\.?|sep\\.?|sept\\.?|oct\\.?|nov\\.?|dec\\.?)";
const SNAPCHAT_WEEKDAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)";

export function isSnapchatDateSeparatorText(value: string): boolean {
  const normalized = decodeContactEntities(value)
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,]+$/g, "");
  if (!normalized) return false;
  if (/^(?:today|yesterday)$/i.test(normalized)) return true;
  if (/^(?:today|yesterday)(?:\s+at\s+\d{1,2}:\d{2}(?:\s*[ap]m)?)?$/i.test(normalized)) {
    return true;
  }
  const ordinalDay = "\\d{1,2}(?:st|nd|rd|th)?";
  const timeSuffix = "(?:,?\\s+\\d{1,2}:\\d{2}(?:\\s*[ap]m)?)?";
  return new RegExp(`^(?:(?:${SNAPCHAT_WEEKDAY}),?\\s+)?${SNAPCHAT_MONTH}\\s+${ordinalDay}(?:,?\\s+\\d{4})?${timeSuffix}$`, "i").test(normalized) ||
    new RegExp(`^(?:(?:${SNAPCHAT_WEEKDAY}),?\\s+)?${ordinalDay}\\s+${SNAPCHAT_MONTH}(?:,?\\s+\\d{4})?${timeSuffix}$`, "i").test(normalized) ||
    new RegExp(`^(?:${SNAPCHAT_WEEKDAY})(?:,?\\s+\\d{1,2}(?::\\d{2})?(?:\\s*[ap]m)?|\\s+at\\s+\\d{1,2}:\\d{2}(?:\\s*[ap]m)?)?$`, "i").test(normalized) ||
    new RegExp(`^(?:(?:${SNAPCHAT_WEEKDAY}),?\\s+)?(?:\\d{1,2}[./-]\\d{1,2}(?:[./-]\\d{2,4})?|\\d{4}-\\d{1,2}-\\d{1,2})${timeSuffix}$`, "i").test(normalized);
}

function isFriendNoticeActionLabel(value: string): boolean {
  return /^(?:okay|ok|report or block)$/i.test(value.trim());
}

function cleanSnapshot(
  capturedMessages: string[],
  conversation: SnapchatConversation,
): SnapshotMessage[] {
  const lines = capturedMessages.map(line => line.trim()).filter(Boolean);
  const hasSafetyPrompt = lines.some(isSnapchatMutualFriendsNoticeText);
  const hasFriendAddedNotice = lines.some(isSnapchatFriendAddedNoticeText);
  const sentTexts = new Set(
    conversation.messages
      .filter(message => message.sender === "Luna")
      .map(message => normalizeContact(message.text)),
  );
  const aliases = new Set(conversation.aliases.map(normalizeContact));

  return lines.flatMap(rawLine => {
    let text = rawLine;
    let sender: SnapshotMessage["sender"] = "Contact";

    const directedLine = text.match(/^(?:luna|you|me)\s*(?:sent|said)?\s*:\s*(.+)$/i);
    if (directedLine) {
      sender = "Luna";
      text = directedLine[1].trim();
    } else {
      const receivedLine = text.match(/^(?:received|from [^:]+|contact)\s*:\s*(.+)$/i);
      if (receivedLine) text = receivedLine[1].trim();
    }

    const normalized = normalizeContact(text);
    const unlabelledText = text.replace(/^(?:contact|luna)\s*:\s*/i, "").trim();
    if (
      !normalized ||
      aliases.has(normalized) ||
      sentTexts.has(normalized) ||
      isSnapchatDateSeparatorText(text) ||
      /^draft intended:/i.test(text) ||
      /^don.t miss chats from .+enable notifications!?$/i.test(text) ||
      isSnapchatFriendAddedNoticeText(text) ||
      isSnapchatMutualFriendsNoticeText(text) ||
      (hasFriendAddedNotice && isFriendNoticeActionLabel(unlabelledText)) ||
      (hasSafetyPrompt && (/^do you know them\??$/i.test(unlabelledText) || isFriendNoticeActionLabel(unlabelledText))) ||
      /^@?.+ has not added you as a friend yet/i.test(text) ||
      /^you are now friends\b/i.test(text) ||
      /^double[\s-]+tap to snap$/i.test(text) ||
      /^(?:new chat|unread|received|opened|delivered|sent)(?:\s+\d+\s*(?:s|sec|m|min|h|hr|d|day)s?)?$/i.test(text) ||
      /^(?:report or block|report or block|camera|stickers|memories|games|start an audio call|start a video call|send a chat|send chat|map|stories|spotlight|search|notification|add friends?)$/i.test(text) ||
      /^boundlus\.com$/i.test(text) ||
      /\|\s*boundlus$/i.test(text) ||
      (hasSafetyPrompt && /^(?:ok|okay)$/i.test(text))
    ) {
      return [];
    }
    return [{ sender, text }];
  });
}

function snapshotKey(message: SnapshotMessage): string {
  return `${message.sender}\u0000${normalizeContact(message.text)}`;
}

function isDateSeparatorSnapshotKey(value: string): boolean {
  const separator = value.indexOf("\u0000");
  return separator >= 0 &&
    value.slice(0, separator) === "Contact" &&
    isSnapchatDateSeparatorText(value.slice(separator + 1));
}

function getNewSnapshotMessages(previous: string[], current: SnapshotMessage[]): SnapshotMessage[] {
  if (!previous.length) return current;
  const currentKeys = current.map(snapshotKey);
  const lengths = Array.from({ length: previous.length + 1 }, () =>
    Array<number>(currentKeys.length + 1).fill(0),
  );
  for (let i = previous.length - 1; i >= 0; i--) {
    for (let j = currentKeys.length - 1; j >= 0; j--) {
      lengths[i][j] = previous[i] === currentKeys[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const additions: SnapshotMessage[] = [];
  let i = 0;
  let j = 0;
  while (i < previous.length && j < currentKeys.length) {
    if (previous[i] === currentKeys[j]) {
      i++;
      j++;
    } else if (lengths[i][j + 1] >= lengths[i + 1][j]) {
      additions.push(current[j]);
      j++;
    } else {
      i++;
    }
  }
  while (j < current.length) additions.push(current[j++]);
  return additions;
}

function appendSnapshot(
  conversation: SnapchatConversation,
  capturedMessages: string[],
  observedAt: string,
): SnapshotMessage[] {
  const snapshot = cleanSnapshot(capturedMessages, conversation);
  const previousSnapshot = conversation.lastSnapshot.filter(key => !isDateSeparatorSnapshotKey(key));
  if (previousSnapshot.length !== conversation.lastSnapshot.length) {
    conversation.lastSnapshot = previousSnapshot;
  }
  const fresh = getNewSnapshotMessages(previousSnapshot, snapshot);
  for (const message of fresh) {
    conversation.messages.push({
      sender: message.sender,
      text: message.text,
      timestamp: observedAt,
      timestampKind: "observed",
      sequence: conversation.nextSequence++,
    });
  }
  if (snapshot.length) conversation.lastSnapshot = snapshot.map(snapshotKey);
  return snapshot;
}

function findOrCreateConversation(
  conversations: SnapchatConversation[],
  identity: {
    slotId: string;
    serial: string;
    accountUsername?: string;
    username: string;
    displayName: string;
  },
): SnapchatConversation {
  const usernameKey = normalizeContact(identity.username);
  const displayNameKey = normalizeContact(identity.displayName);
  // When verified usernames differ from display names, only the username may
  // match a conversation; display names can be stale or shared by other users.
  const identityAliases = usernameKey && usernameKey !== displayNameKey
    ? [usernameKey]
    : [usernameKey, displayNameKey].filter(Boolean);
  const aliases = [...new Set([identity.username, identity.displayName]
    .map(normalizeContact)
    .filter(Boolean))];
  let conversation = conversations.find(existing =>
    sameAccount(existing, identity) &&
    identityAliases.some(alias =>
      normalizeContact(existing.username) === alias,
    ),
  );
  if (!conversation) {
    conversation = {
      slotId: identity.slotId,
      serial: identity.serial,
      accountUsername: identity.accountUsername,
      username: identity.username || identity.displayName || "Unknown",
      displayName: identity.displayName || identity.username || "Unknown",
      aliases,
      messages: [],
      lastSnapshot: [],
      updatedAt: "",
      nextSequence: 1,
    };
    conversations.push(conversation);
  } else {
    for (const alias of aliases) {
      if (!conversation.aliases.some(existingAlias => normalizeContact(existingAlias) === alias)) {
        conversation.aliases.push(alias);
      }
    }
    if (
      identity.username &&
      (!conversation.username ||
        normalizeContact(identity.username) !== normalizeContact(identity.displayName))
    ) {
      conversation.username = identity.username;
    }
    conversation.displayName ||= identity.displayName;
    if (identity.accountUsername) conversation.accountUsername = identity.accountUsername;
    conversation.slotId = identity.slotId;
    conversation.serial = identity.serial;
  }
  return conversation;
}

function addReply(
  conversations: SnapchatConversation[],
  entry: Omit<SnapchatReplyHistoryEntry, "replyNumber"> & { replyNumber?: number; capturedAt?: string },
): SnapchatReplyHistoryEntry {
  const usernameKey = normalizeContact(entry.username);
  const displayNameKey = normalizeContact(entry.displayName);
  // Keep counts tied to the verified username, never a display-name alias.
  const aliases = new Set(
    usernameKey && usernameKey !== displayNameKey
      ? [usernameKey]
      : [entry.username, entry.displayName].map(normalizeContact).filter(Boolean),
  );
  const highestReplyNumber = conversations
    .filter(conversation =>
      sameAccount(conversation, entry) &&
      [...aliases].some(alias => normalizeContact(conversation.username) === alias),
    )
    .flatMap(conversation => conversation.messages)
    .reduce((max, message) =>
      Math.max(max, message.sender === "Luna" ? message.replyNumber ?? 0 : 0),
    0);
  const conversation = findOrCreateConversation(conversations, {
    slotId: entry.slotId,
    serial: entry.serial,
    accountUsername: entry.accountUsername,
    username: entry.username,
    displayName: entry.displayName,
  });
  appendSnapshot(
    conversation,
    entry.capturedMessages,
    entry.capturedAt || entry.sentAt,
  );
  const replyNumber = entry.replyNumber ?? highestReplyNumber + 1;
  conversation.messages.push({
    sender: "Luna",
    text: entry.sentText,
    timestamp: entry.sentAt,
    timestampKind: "sent",
    sequence: conversation.nextSequence++,
    replyNumber,
  });
  conversation.updatedAt = entry.sentAt;
  return { ...entry, replyNumber };
}

function addFailure(
  conversations: SnapchatConversation[],
  entry: SnapchatUnansweredAuditEntry,
): void {
  if (!isConversationFailure(entry)) return;
  const conversation = findOrCreateConversation(conversations, {
    slotId: entry.slotId,
    serial: entry.serial,
    accountUsername: entry.accountUsername,
    username: entry.contactUsername || entry.contactName,
    displayName: entry.contactName,
  });
  appendSnapshot(conversation, entry.capturedMessages, entry.recordedAt);
  const duplicate = conversation.messages.some(message =>
    message.sender === "FAILED" &&
    message.timestamp === entry.recordedAt &&
    message.reason === entry.reason,
  );
  if (duplicate) return;
  conversation.messages.push({
    sender: "FAILED",
    text: "FAILED",
    timestamp: entry.recordedAt,
    timestampKind: "failed",
    sequence: conversation.nextSequence++,
    reason: entry.reason,
  });
  conversation.updatedAt = entry.recordedAt;
}

function sortConversations(conversations: SnapchatConversation[]): SnapchatConversation[] {
  return conversations
    .map(conversation => ({
      ...conversation,
      messages: [...conversation.messages].sort((a, b) =>
        parseTime(b.timestamp) - parseTime(a.timestamp) || b.sequence - a.sequence,
      ),
    }))
    .sort((a, b) => parseTime(b.updatedAt) - parseTime(a.updatedAt));
}

function writeConversations(conversations: SnapchatConversation[]): void {
  const filePath = storePath();
  const tempPath = `${filePath}.tmp`;
  const ordered = sortConversations(conversations);
  fs.writeFileSync(
    tempPath,
    ordered.map(conversation => JSON.stringify(conversation)).join("\n") + (ordered.length ? "\n" : ""),
    "utf8",
  );
  fs.renameSync(tempPath, filePath);
}

function archiveLegacyFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const backupPath = `${filePath}.migrated-backup`;
  if (fs.existsSync(backupPath)) return;
  try { fs.renameSync(filePath, backupPath); } catch { /* Keep the original as a backup if it cannot be moved. */ }
}

function readConversations(): SnapchatConversation[] {
  const filePath = storePath();
  if (fs.existsSync(filePath)) {
    return readJsonLines<SnapchatConversation>(filePath);
  }

  const replies = readJsonLines<SnapchatReplyHistoryEntry>(legacyReplyPath());
  const failures = readJsonLines<SnapchatUnansweredAuditEntry>(legacyFailurePath())
    .filter(isConversationFailure);
  const events: LegacyEvent[] = [
    ...replies.map(entry => ({ kind: "reply" as const, timestamp: entry.sentAt, entry })),
    ...failures.map(entry => ({ kind: "failure" as const, timestamp: entry.recordedAt, entry })),
  ].sort((a, b) => parseTime(a.timestamp) - parseTime(b.timestamp));
  const conversations: SnapchatConversation[] = [];
  for (const event of events) {
    if (event.kind === "reply") {
      addReply(conversations, event.entry);
    } else {
      addFailure(conversations, event.entry);
    }
  }

  // Keep legacy source files as backups, but make the bundled conversation store canonical.
  writeConversations(conversations);
  archiveLegacyFile(legacyReplyPath());
  archiveLegacyFile(legacyFailurePath());
  return sortConversations(conversations);
}

function formatHistoryTimestamp(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "TIME UNKNOWN";
  const twoDigits = (part: number) => String(part).padStart(2, "0");
  return `${twoDigits(date.getUTCHours())}:${twoDigits(date.getUTCMinutes())}-${twoDigits(date.getUTCDate())}/${twoDigits(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

function historyMessagesForConversation(conversation: SnapchatConversation): ConversationMessage[] {
  const isModelSkip = (message: ConversationMessage) =>
    message.sender === "FAILED" &&
    /^Luna skipped because model category=/i.test(message.reason ?? "");
  const isNonConversationSkip = (message: ConversationMessage) =>
    message.sender === "FAILED" &&
    /(?:has not added the account|remained in the unread list|did not expose a live chat composer|did not open a conversation|snap viewer opened instead of the chat)/i.test(message.reason ?? "");
  const friendNoticeTimestamps = new Set(
    conversation.messages
      .filter(message =>
        message.sender === "Contact" && isSnapchatFriendAddedNoticeText(message.text),
      )
      .map(message => message.timestamp),
  );
  const mutualFriendsNoticeTimestamps = new Set(
    conversation.messages
      .filter(message =>
        message.sender === "Contact" && isSnapchatMutualFriendsNoticeText(message.text),
      )
      .map(message => message.timestamp),
  );
  const nonConversationSkipTimestamps = new Set(
    conversation.messages.filter(isNonConversationSkip).map(message => message.timestamp),
  );
  return conversation.messages.filter(message => {
    if (isModelSkip(message)) return false;
    if (isNonConversationSkip(message)) return false;
    if (nonConversationSkipTimestamps.has(message.timestamp) && message.sender === "Contact") return false;
    if (message.sender !== "Contact") return true;
    if (isSnapchatDateSeparatorText(message.text)) return false;
    if (isSnapchatMutualFriendsNoticeText(message.text)) return false;
    if (
      mutualFriendsNoticeTimestamps.has(message.timestamp) &&
      (/^do you know them\??$/i.test(message.text) || isFriendNoticeActionLabel(message.text))
    ) return false;
    if (isSnapchatFriendAddedNoticeText(message.text)) return false;
    return !friendNoticeTimestamps.has(message.timestamp) ||
      !isFriendNoticeActionLabel(message.text);
  });
}

function formatConversation(conversation: SnapchatConversation): string {
  const displayName = decodeContactEntities(conversation.displayName);
  const username = decodeContactEntities(conversation.username);
  const messages = historyMessagesForConversation(conversation).sort((a, b) =>
    parseTime(a.timestamp) - parseTime(b.timestamp) || a.sequence - b.sequence,
  );
  if (!messages.length) return "";
  const accountUsername = conversation.accountUsername;
  const accountSlot = accountUsername && accountUsername !== conversation.slotId
    ? accountUsername.startsWith("@")
      ? accountUsername
      : `@${accountUsername}`
    : conversation.slotId || "Unknown";
  const messageLines = messages.flatMap(message => {
    const timestamp = formatHistoryTimestamp(message.timestamp);
    if (message.sender === "Luna") {
      if (message.timestampKind !== "sent") {
        return [`SEEN ${timestamp} | Luna: ${message.text}`];
      }
      return [
        `MESSAGE ${message.replyNumber ?? "?"} | ${timestamp} | Luna`,
        message.text,
      ];
    }
    if (message.sender === "FAILED") {
      return [`FAILED | ${timestamp} | ${message.reason || "Reply was not sent."}`];
    }
    return [`SEEN ${timestamp} | ${displayName}: ${message.text}`];
  });
  return [
    `Username: ${username || displayName || "Unknown"}`,
    `Device ID: ${conversation.serial || "Unknown"}`,
    `Account slot: ${accountSlot}`,
    ...messageLines,
    "",
    "------------------------------------------------------------",
    "",
  ].join("\n");
}

export function containsSnapchatBoundlusLink(text: string): boolean {
  let decoded = text;
  for (let pass = 0; pass < 2; pass++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  return /(?:^|[^a-z0-9.-])(?:www\.)?boundlus\.com(?:$|[/?#\s.)\]},!?;:])/i.test(decoded);
}

export function getSnapchatReplyHistory(
  accountUsername: string,
  contactKey: string,
  displayName?: string,
): {
  previousReplyCount: number;
  outgoingMessageCount: number;
  sentReplies: Array<{ replyNumber: number; capturedMessages: string[]; conversation: string[]; sentText: string }>;
  legacyNameOnlyHistory: boolean;
} {
  const expected = normalizeContact(contactKey);
  const expectedAccount = normalizeContact(accountUsername.trim());
  const allConversations = readConversations();
  const conversations = allConversations.filter(entry =>
    Boolean(expectedAccount) &&
    accountKey(entry) === expectedAccount &&
    normalizeContact(entry.username) === expected,
  );
  const replies = conversations.flatMap(conversation =>
    historyMessagesForConversation(conversation)
      .filter(message => message.sender === "Luna" && message.timestampKind === "sent")
      .map(message => ({ conversation, message })),
  ).sort((a, b) =>
    (a.message.replyNumber ?? 0) - (b.message.replyNumber ?? 0) ||
    parseTime(a.message.timestamp) - parseTime(b.message.timestamp),
  );
  const outgoingMessages = conversations.flatMap(conversation =>
    historyMessagesForConversation(conversation)
      .filter(message =>
        message.sender === "Luna" &&
        (message.timestampKind === "sent" || message.timestampKind === "observed"),
      ),
  );
  const expectedDisplayName = normalizeContact(displayName ?? "");
  const legacyNameOnlyHistory = !replies.length && Boolean(expectedDisplayName) &&
    allConversations.some(entry =>
      Boolean(expectedAccount) &&
      accountKey(entry) === expectedAccount &&
      normalizeContact(entry.displayName) === expectedDisplayName &&
      normalizeContact(entry.username) === expectedDisplayName &&
      entry.messages.some(message => message.sender === "Luna" && message.timestampKind === "sent"),
    );
  return {
    previousReplyCount: replies.reduce((max, item) => Math.max(max, item.message.replyNumber ?? 0), 0),
    outgoingMessageCount: outgoingMessages.length,
    sentReplies: replies.slice(-10).map(({ conversation, message }) => ({
      replyNumber: message.replyNumber ?? 0,
      capturedMessages: historyMessagesForConversation(conversation)
        .filter(prior =>
          prior.sender === "Contact" && prior.sequence < message.sequence,
        )
        .map(prior => prior.text),
      // The whole conversation as it stood before this reply, both sides
      // labelled, so Luna receives the complete prior conversation as context
      // on a later run instead of only the reply text and the contact's lines.
      conversation: historyMessagesForConversation(conversation)
        .filter(prior => prior.sequence < message.sequence)
        .sort((left, right) => left.sequence - right.sequence)
        .map(prior => `${prior.sender === "Luna" ? "Luna" : "Contact"}: ${prior.text}`),
      sentText: message.text,
    })),
    legacyNameOnlyHistory,
  };
}

export function getOrAssignSnapchatReplyCap(
  identity: {
    slotId: string;
    serial: string;
    accountUsername?: string;
    username: string;
    displayName: string;
  },
  configuredMin: number,
  configuredMax: number,
  random: () => number = Math.random,
): number {
  const first = Math.max(1, Math.trunc(Number.isFinite(configuredMin) ? configuredMin : 1));
  const second = Math.max(1, Math.trunc(Number.isFinite(configuredMax) ? configuredMax : 1));
  const min = Math.min(first, second);
  const max = Math.max(first, second);
  const conversations = readConversations();
  const conversation = findOrCreateConversation(conversations, identity);
  const saved = conversation.replyCap;
  if (
    saved &&
    saved.min === min &&
    saved.max === max &&
    Number.isInteger(saved.limit) &&
    saved.limit >= min &&
    saved.limit <= max
  ) {
    return saved.limit;
  }

  const sampled = random();
  const roll = Number.isFinite(sampled)
    ? Math.max(0, Math.min(1 - Number.EPSILON, sampled))
    : 0;
  const limit = min + Math.floor(roll * (max - min + 1));
  conversation.replyCap = { min, max, limit };
  writeConversations(conversations);
  return limit;
}

export function exportSnapchatReplyHistory(slotId: string): string {
  const conversations = readConversations()
    .filter(conversation => conversation.slotId === slotId)
    .map(formatConversation)
    .filter(Boolean);
  return conversations.length
    ? conversations.join("")
    : "No Snapchat conversations recorded for this account slot.\n";
}

export function exportAllSnapchatReplyHistory(): string {
  const conversations = readConversations().map(formatConversation).filter(Boolean);
  return conversations.length
    ? conversations.join("")
    : "No Snapchat conversations recorded.\n";
}

export function clearSnapchatReplyHistory(slotId: string): void {
  writeConversations(readConversations().filter(conversation => conversation.slotId !== slotId));
  for (const filePath of [legacyReplyPath(), legacyFailurePath()]) {
    const backupPath = `${filePath}.migrated-backup`;
    if (!fs.existsSync(backupPath)) continue;
    const remaining = readJsonLines<{ slotId?: string }>(backupPath)
      .filter(entry => entry.slotId !== slotId);
    const tempPath = `${backupPath}.tmp`;
    fs.writeFileSync(
      tempPath,
      remaining.map(entry => JSON.stringify(entry)).join("\n") + (remaining.length ? "\n" : ""),
      "utf8",
    );
    fs.renameSync(tempPath, backupPath);
  }
}

export function appendSnapchatReplyHistory(
  entry: Omit<SnapchatReplyHistoryEntry, "replyNumber"> & { replyNumber?: number; capturedAt?: string },
): SnapchatReplyHistoryEntry {
  const conversations = readConversations();
  const record = addReply(conversations, entry);
  writeConversations(conversations);
  return record;
}

export function appendSnapchatConversationFailure(entry: SnapchatUnansweredAuditEntry): void {
  if (!isConversationFailure(entry)) return;
  const conversations = readConversations();
  addFailure(conversations, entry);
  writeConversations(conversations);
}
