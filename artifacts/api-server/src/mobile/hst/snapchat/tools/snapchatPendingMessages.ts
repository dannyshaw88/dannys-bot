export type SnapchatSentReplyContext = {
  sentText: string;
  capturedMessages: string[];
};

export type SnapchatConversationContext = {
  transcript: string[];
  latestIncomingMessage: string;
  unansweredIncomingMessages: string[];
};

type LabelledMessage = {
  sender: "Luna" | "Contact";
  text: string;
  labelled: string;
};

function comparableMessageText(value: string): string {
  return value
    .replace(/^(?:luna|contact|you|me|received|from [^:]+)\s*(?::|sent|said)\s*/i, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function addedCurrentMessages(previous: string[], current: string[]): string[] {
  if (!previous.length) return current;
  const previousKeys = previous.map(comparableMessageText);
  const currentKeys = current.map(comparableMessageText);
  const lengths = Array.from({ length: previousKeys.length + 1 }, () =>
    Array<number>(currentKeys.length + 1).fill(0),
  );

  for (let i = previousKeys.length - 1; i >= 0; i--) {
    for (let j = currentKeys.length - 1; j >= 0; j--) {
      lengths[i][j] = previousKeys[i] === currentKeys[j]
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const additions: string[] = [];
  let i = 0;
  let j = 0;
  while (i < previousKeys.length && j < currentKeys.length) {
    if (previousKeys[i] === currentKeys[j]) {
      i++;
      j++;
    } else if (lengths[i][j + 1] >= lengths[i + 1][j]) {
      additions.push(current[j++]);
    } else {
      i++;
    }
  }
  while (j < current.length) additions.push(current[j++]);
  return additions;
}

export function labelConversationForLuna(
  transcript: string[],
  sentReplies: SnapchatSentReplyContext[],
): SnapchatConversationContext {
  const knownLunaMessages = new Set(sentReplies.map(reply => comparableMessageText(reply.sentText)));
  const labelled: LabelledMessage[] = transcript.flatMap(line => {
    const text = line.trim();
    if (!text) return [];
    const explicitLuna = text.match(/^(?:luna|you|me)(?:\s+sent|\s+said)?\s*:\s*(.+)$/i);
    const explicitContact = text.match(/^(?:contact|received|from [^:]+)(?:\s+sent|\s+said)?\s*:\s*(.+)$/i);
    const message = explicitLuna?.[1]?.trim() ?? explicitContact?.[1]?.trim() ?? text;
    const fromLuna = Boolean(explicitLuna) || (
      !explicitContact && knownLunaMessages.has(comparableMessageText(message))
    );
    return [{
      sender: fromLuna ? "Luna" : "Contact",
      text: message,
      labelled: `${fromLuna ? "Luna" : "Contact"}: ${message}`,
    }];
  });

  const latestIncomingMessage = [...labelled].reverse()
    .find(message => message.sender === "Contact")?.text ?? "";
  const lastReply = sentReplies[sentReplies.length - 1];
  let unansweredIncomingMessages: string[];
  if (!lastReply) {
    unansweredIncomingMessages = labelled
      .filter(message => message.sender === "Contact")
      .map(message => message.text);
  } else {
    const lastReplyText = comparableMessageText(lastReply.sentText);
    let lastReplyIndex = -1;
    for (let index = labelled.length - 1; index >= 0; index--) {
      if (
        labelled[index].sender === "Luna" &&
        comparableMessageText(labelled[index].text) === lastReplyText
      ) {
        lastReplyIndex = index;
        break;
      }
    }

    if (lastReplyIndex >= 0) {
      unansweredIncomingMessages = labelled
        .slice(lastReplyIndex + 1)
        .filter(message => message.sender === "Contact")
        .map(message => message.text);
    } else {
      const currentIncoming = labelled
        .filter(message => message.sender === "Contact")
        .map(message => message.text);
      unansweredIncomingMessages = addedCurrentMessages(
        lastReply.capturedMessages,
        currentIncoming,
      );
    }
  }

  return {
    transcript: labelled.map(message => message.labelled),
    latestIncomingMessage,
    unansweredIncomingMessages,
  };
}
