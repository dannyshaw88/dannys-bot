import type { UiNode } from "../context";

export function isSixPlusNewSnapsLabel(value: string): boolean {
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const match = /^(\d+)\+? new snaps$/.exec(normalized);
  return Boolean(match && Number(match[1]) >= 6);
}

export function isNewFriendChatStatus(value: string): boolean {
  return /^(?:double tap to snap|you are now friends\b)/i.test(value.trim());
}

export function shouldIncludeUnreadStatus(
  status: string | undefined,
  statusLabel: string,
  replyToEverything: boolean,
  blockSpammers: boolean,
): boolean {
  if (!status) return false;
  if (status !== "media") return true;
  return replyToEverything || (blockSpammers && isSixPlusNewSnapsLabel(statusLabel));
}

export function nextUnreadChatRow<T extends { key: string; isSpammer: boolean }>(
  rows: T[],
  visited: Set<string>,
  prioritizeSpammers: boolean,
): T | undefined {
  const candidates = rows.filter(row => !visited.has(row.key));
  if (prioritizeSpammers) {
    return candidates.find(row => row.isSpammer) ?? candidates[0];
  }
  return candidates[0];
}

export function nextUnreadChatRowForRun<T extends { key: string; isSpammer: boolean }>(
  rows: T[],
  visited: Set<string>,
  blockSpammers: boolean,
  repliesRemaining: number,
): T | undefined {
  if (repliesRemaining <= 0) {
    return blockSpammers
      ? nextUnreadChatRow(rows.filter(row => row.isSpammer), visited, false)
      : undefined;
  }
  return nextUnreadChatRow(rows, visited, blockSpammers);
}

/** Return the uniquely named conversation icon inside this live row. */
export function findUnreadChatActionIcon(rowNodes: UiNode[], marker: UiNode): UiNode | undefined {
  const rowBounds = marker.bounds;
  const candidates = rowNodes.filter(node =>
    node.bounds[0] >= rowBounds[0] &&
    node.bounds[1] >= rowBounds[1] &&
    node.bounds[2] <= rowBounds[2] &&
    node.bounds[3] <= rowBounds[3] &&
    /feed_chat_button/i.test(`${node.text} ${node.desc} ${node.resourceId}`),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}
