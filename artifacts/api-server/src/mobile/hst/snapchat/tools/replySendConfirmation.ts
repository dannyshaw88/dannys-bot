function normalizeMessage(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function containsReplyText(messages: string, reply: string): boolean {
  return normalizeMessage(messages).includes(reply);
}

export type SnapchatReplySendEvidence =
  | "new-message-visible"
  | "composer-cleared"
  | "unconfirmed";

export function confirmSnapchatReplySend(input: {
  enteredReply: string;
  beforeConversation: string;
  afterConversation: string;
  composerText: string | null | undefined;
}): SnapchatReplySendEvidence {
  const reply = normalizeMessage(input.enteredReply);
  if (!reply) return "unconfirmed";

  const wasAlreadyVisible = containsReplyText(input.beforeConversation, reply);
  const visibleAfterSend = containsReplyText(input.afterConversation, reply);
  if (visibleAfterSend && !wasAlreadyVisible) return "new-message-visible";

  const composerStillVisible = input.composerText !== null && input.composerText !== undefined;
  const normalizedComposer = normalizeMessage(input.composerText ?? "");
  const composerCleared = composerStillVisible &&
    (!normalizedComposer || /^(?:send a chat|send chat)$/.test(normalizedComposer));
  if (composerCleared) return "composer-cleared";

  return "unconfirmed";
}
