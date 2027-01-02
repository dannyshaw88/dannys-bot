import fs from "node:fs";
import path from "node:path";
import * as android from "../../../androidManager";
import type { SnapchatAddFriendsCycleState, SnapchatContext, UiNode, UiState } from "../context";
import { hasSnapchatChatComposer, openAddFriendsForSuggestions } from "../navigation/openAddFriends";
import { handleFriendRequestLimit } from "../navigation/handleFriendRequestCooldown";
import {
  scrollAddFriendsListOneSlot,
  findFriendsRows,
  findFriendListHeading,
  contactNameInRow,
  revealAddFriendsSuggestions,
} from "../navigation/scrollAddFriendsListOneSlot";
import { sqlite } from "../../../../storage";
import { appendSnapchatAddedFriendSlotHistory } from "./addedFriendSlotHistory";
import { dailyAddFriendsState } from "./addFriendsDailyLimit";
import { center, dump, logAction, randomCount, shortResourceId, tapNode, waitBetweenActions } from "../runtime";

const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
const STALE_RESERVATION_MS = 30 * 60 * 1000;
// Packaged Electron sets EQUINOX_DATA_DIR to app.getPath("userData"), under %APPDATA%\Aura Farming.
const ADDED_FRIENDS_FILE = path.join(
  process.env.EQUINOX_DATA_DIR || path.dirname(sqlite.name),
  "snapchat-added-friends.txt",
);
const ADDED_FRIENDS_HEADER = "# ISO timestamp | Tool | Display name\n";

type AddedFriendRecord = {
  displayName: string;
  source: "Add Friends" | "Accept Friends";
  addedAt: string;
};

let legacyHistoryMigrated = false;
const pendingNameReservations = new Map<string, number>();

function normalizeFriendDisplayName(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff\ufe0e\ufe0f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");
}

function ensureAddedFriendsDirectory(): void {
  fs.mkdirSync(path.dirname(ADDED_FRIENDS_FILE), { recursive: true });
}

function ensureAddedFriendsFile(): void {
  ensureAddedFriendsDirectory();
  try {
    fs.writeFileSync(ADDED_FRIENDS_FILE, ADDED_FRIENDS_HEADER, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  pruneExpiredAddedFriendHistory();
}

function pruneExpiredAddedFriendHistory(): void {
  const cutoff = Date.now() - FIVE_DAYS_MS;
  const lines = fs.readFileSync(ADDED_FRIENDS_FILE, "utf8").split(/\r?\n/);
  const kept = lines.filter(line => {
    const timestampSeparator = line.indexOf(" | ");
    const sourceSeparator = timestampSeparator < 0 ? -1 : line.indexOf(" | ", timestampSeparator + 3);
    if (timestampSeparator < 0 || sourceSeparator < 0) return true;
    const addedAt = Date.parse(line.slice(0, timestampSeparator).trim());
    const source = line.slice(timestampSeparator + 3, sourceSeparator).trim();
    const displayName = line.slice(sourceSeparator + 3).trim();
    if (
      !Number.isFinite(addedAt) ||
      (source !== "Add Friends" && source !== "Accept Friends") ||
      !displayName
    ) return true;
    return addedAt >= cutoff;
  });
  if (kept.length !== lines.length) {
    fs.writeFileSync(ADDED_FRIENDS_FILE, kept.join("\n"), "utf8");
  }
}

function cleanDisplayNameForFile(value: string): string {
  return value.replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim();
}

function appendHistoryRecord(record: AddedFriendRecord): void {
  ensureAddedFriendsFile();
  fs.appendFileSync(
    ADDED_FRIENDS_FILE,
    `${record.addedAt} | ${record.source} | ${cleanDisplayNameForFile(record.displayName)}\n`,
    "utf8",
  );
}

function readAddedFriendsFile(): AddedFriendRecord[] {
  ensureAddedFriendsFile();
  const contents = fs.readFileSync(ADDED_FRIENDS_FILE, "utf8");
  return contents.split(/\r?\n/).flatMap(line => {
    const timestampSeparator = line.indexOf(" | ");
    const sourceSeparator = timestampSeparator < 0 ? -1 : line.indexOf(" | ", timestampSeparator + 3);
    if (timestampSeparator < 0 || sourceSeparator < 0) return [];
    const addedAt = line.slice(0, timestampSeparator).trim();
    const source = line.slice(timestampSeparator + 3, sourceSeparator).trim();
    const displayName = line.slice(sourceSeparator + 3).trim();
    if (
      !Number.isFinite(Date.parse(addedAt)) ||
      (source !== "Add Friends" && source !== "Accept Friends") ||
      !displayName
    ) return [];
    return [{ displayName, source, addedAt }];
  });
}

function historyRecordKey(record: AddedFriendRecord): string {
  return `${normalizeFriendDisplayName(record.displayName)}\u0000${record.source}\u0000${Date.parse(record.addedAt)}`;
}

function migrateLegacyDatabaseHistory(): void {
  ensureAddedFriendsFile();
  if (legacyHistoryMigrated) return;
  const entries = readAddedFriendsFile();
  const existing = new Set(entries.map(historyRecordKey));
  try {
    const legacyEntries = sqlite.prepare(`
      SELECT display_name AS displayName, source, added_at AS addedAt
      FROM snapchat_added_friend_history
      WHERE status = 'added'
    `).all() as Array<{ displayName: string; source: AddedFriendRecord["source"]; addedAt: number }>;
    for (const row of legacyEntries) {
      if (
        typeof row.displayName !== "string" ||
        (row.source !== "Add Friends" && row.source !== "Accept Friends") ||
        !Number.isFinite(Number(row.addedAt))
      ) continue;
      const record: AddedFriendRecord = {
        displayName: row.displayName,
        source: row.source,
        addedAt: new Date(row.addedAt).toISOString(),
      };
      const key = historyRecordKey(record);
      if (existing.has(key)) continue;
      appendHistoryRecord(record);
      existing.add(key);
    }
  } catch (error) {
    if (!(error instanceof Error) || !/no such table: snapchat_added_friend_history/i.test(error.message)) {
      throw error;
    }
  }
  legacyHistoryMigrated = true;
}

function appendAddedFriendName(
  displayName: string,
  source: AddedFriendRecord["source"],
  slotId?: string,
): boolean {
  const cleanDisplayName = displayName.trim();
  if (!normalizeFriendDisplayName(cleanDisplayName)) return false;
  migrateLegacyDatabaseHistory();
  const record: AddedFriendRecord = {
    displayName: cleanDisplayName,
    source,
    addedAt: new Date().toISOString(),
  };
  appendHistoryRecord(record);
  return appendSnapchatAddedFriendSlotHistory(slotId, record);
}

function wasRecentlyAddedToFarm(displayName: string): boolean {
  const normalizedName = normalizeFriendDisplayName(displayName);
  if (!normalizedName) return false;
  const now = Date.now();
  const reservationAt = pendingNameReservations.get(normalizedName);
  if (reservationAt !== undefined && now - reservationAt < STALE_RESERVATION_MS) return true;
  if (reservationAt !== undefined) pendingNameReservations.delete(normalizedName);
  migrateLegacyDatabaseHistory();
  return readAddedFriendsFile().some(record =>
    normalizeFriendDisplayName(record.displayName) === normalizedName &&
    now - Date.parse(record.addedAt) <= FIVE_DAYS_MS,
  );
}

function reserveFriendName(displayName: string, identityAliases: string[] = []): string | null {
  const normalizedName = normalizeFriendDisplayName(displayName);
  const identityKeys = [displayName, ...identityAliases]
    .map(normalizeFriendDisplayName)
    .filter(Boolean);
  if (!normalizedName || identityKeys.some(name => wasRecentlyAddedToFarm(name))) return null;
  pendingNameReservations.set(normalizedName, Date.now());
  return normalizedName;
}

function finishFriendReservation(reservationKey: string, displayName: string, slotId?: string): boolean {
  const savedToSlotHistory = appendAddedFriendName(displayName, "Add Friends", slotId);
  pendingNameReservations.delete(reservationKey);
  return savedToSlotHistory;
}

function releaseFriendReservation(reservationKey: string): void {
  pendingNameReservations.delete(reservationKey);
}

function normalizeAvoidText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff\ufe0e\ufe0f]/g, "")
    .toLocaleLowerCase("en-US");
}

function normalizeAvoidWords(value: string): string[] {
  return normalizeAvoidText(value)
    .split(/\s+/)
    .map(word => word.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
}

function normalizeAvoidSymbols(value: string): string {
  return normalizeAvoidText(value).replace(/[\p{L}\p{N}\s]/gu, "");
}

function containsExactAvoidEntry(words: string[], entry: string[]): boolean {
  if (!entry.length || entry.length > words.length) return false;
  return words.some((_, start) =>
    entry.every((word, offset) => words[start + offset] === word),
  );
}

function recordAddedFriendName(displayName: string, slotId?: string): boolean {
  return appendAddedFriendName(displayName, "Add Friends", slotId);
}

export async function runAddFriends(
  context: SnapchatContext,
  requestedCount?: number,
  cycleState?: SnapchatAddFriendsCycleState,
): Promise<boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked"> {
  return runAddFriendsFromList(
    context,
    () => openAddFriendsForSuggestions(context),
    requestedCount,
    cycleState,
  );
}

async function runAddFriendsFromList(
  context: SnapchatContext,
  openFriendList: () => Promise<boolean>,
  requestedCount?: number,
  cycleState?: SnapchatAddFriendsCycleState,
): Promise<boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked"> {
  const requestedBase = requestedCount ?? randomCount(context.tools.addFriends.min, context.tools.addFriends.max);
  const requested = cycleState
    ? Math.min(
      Math.max(0, Math.floor(requestedBase)),
      Math.max(0, cycleState.totalTarget - cycleState.addedCount),
    )
    : requestedBase;
  if (!context.tools.addFriends.enabled || requested === 0) return false;
  const onlyUsersContainingEnabled = context.tools.addFriends.onlyUsersContainingEnabled === true;
  const onlyUsersContainingText = typeof context.tools.addFriends.onlyUsersContainingWords === "string"
    ? context.tools.addFriends.onlyUsersContainingWords
    : "";
  const onlyUsersContainingTerms = onlyUsersContainingEnabled
    ? onlyUsersContainingText
      .split(",")
      .map(term => normalizeFriendDisplayName(term))
      .filter(Boolean)
    : [];
  const dailyLimitReached = () => {
    if (!context.tools.addFriends.maxFollowsEnabled) return false;
    const day = dailyAddFriendsState(context);
    context.onLog(`Add Friends: Max Follows ${day.count}/${day.limit} for ${day.date}.`);
    if (day.limit !== null && day.count >= day.limit) {
      logAction(context, `Add Friends skipped: daily Max Follows reached (${day.count}/${day.limit}); resumes next day.`);
      return true;
    }
    return false;
  };
  if (onlyUsersContainingEnabled && onlyUsersContainingTerms.length === 0) {
    context.onLog("Add Friends: Users Containing is enabled, but no comma-separated words are loaded; no friend requests will be sent.");
    logAction(context, "0 friends added; Users Containing has no valid words");
    return false;
  }
  if (dailyLimitReached()) return false;
  if (onlyUsersContainingEnabled) {
    context.onLog(`Add Friends: Users Containing is active with ${onlyUsersContainingTerms.length} word(s).`);
  }
  logAction(context, `Add ${requested} friends`);
  if (!await openFriendList()) {
    logAction(context, "0 friends added; could not open the friend list");
    return false;
  }
  const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
  let needsInitialSectionReveal = !cycleState ||
    (
      cycleState.addedCount === 0 &&
      cycleState.processedFriendKeys.size === 0 &&
      !cycleState.nextFriendName?.trim()
    );
  let pendingState: UiState | undefined;
  let added = 0;
  let noMoreAvailable = false;
  let resumeBlocked = false;
  let positioningBlocked = false;
  const attemptedFriends = new Set<string>(cycleState?.processedFriendKeys ?? []);
  const markAttempted = (friendKey: string) => {
    attemptedFriends.add(friendKey);
    cycleState?.processedFriendKeys.add(friendKey);
  };
  const setNextFriend = (friendName?: string) => {
    if (cycleState) cycleState.nextFriendName = friendName?.trim() || undefined;
  };
  const recoveryAttempts = new Map<string, number>();
  const skipAdded = context.tools.addFriends.skipAdded === true;
  const dismissNonEnglish = context.tools.addFriends.dismissNonEnglish === true;
  const avoidUsersContaining = context.tools.addFriends.avoidUsersContainingEnabled === true;
  const avoidWordsText = typeof context.tools.addFriends.avoidUsersContainingWords === "string"
    ? context.tools.addFriends.avoidUsersContainingWords
    : "";
  const avoidTerms = avoidUsersContaining
    ? avoidWordsText
      .split(",")
      .map(label => ({
        label: label.trim(),
        words: normalizeAvoidWords(label),
        symbols: normalizeAvoidSymbols(label),
      }))
      .filter(term => term.words.length > 0 || term.symbols.length > 0)
    : [];
  if (avoidUsersContaining && avoidTerms.length === 0) {
    context.onLog("Add Friends: Avoid Users Containing is enabled, but no comma-separated words are loaded.");
  }
  const wasRecentlyAdded = (friendName: string, identityAliases: string[] = []): boolean | null => {
    if (!skipAdded) return false;
    try {
      return [friendName, ...identityAliases]
        .map(value => value.trim())
        .filter(Boolean)
        .some(value => wasRecentlyAddedToFarm(value));
    } catch {
      context.onLog("Add Friends stopped: the farm-wide Skip Added list could not be read; no more friend requests will be sent.");
      return null;
    }
  };
  const findAddCandidates = (nodes: UiNode[]) => {
    const suggestionRows = findFriendsRows(nodes);
    const addButtons = nodes.filter(node =>
      [node.text, node.desc].some(value => /^add$/i.test(value.trim())) &&
      node.bounds[2] > node.bounds[0] && node.bounds[3] > node.bounds[1] &&
      node.bounds[3] <= screenHeight * 0.85,
    );
    const candidates = addButtons.flatMap(candidate => {
      const candidateY = center(candidate).y;
      const row = suggestionRows.find(node =>
        candidateY >= node.bounds[1] && candidateY <= node.bounds[3],
      );
      if (!row) return [];
      const friendName = contactNameInRow(nodes, row);
      const friendKey = normalizeFriendDisplayName(friendName);
      const identityNodes = nodes.filter(node =>
        node.bounds[0] >= row.bounds[0] &&
        node.bounds[1] >= row.bounds[1] &&
        node.bounds[2] <= row.bounds[2] &&
        node.bounds[3] <= row.bounds[3] &&
        (
          shortResourceId(node) === "result-title" ||
          /(?:^|[_-])(?:username|user-name|display-name|display_name)(?:$|[_-])/i.test(shortResourceId(node))
        ),
      );
      const identityText = [...new Set([
        friendName,
        ...identityNodes.flatMap(node => [node.text, node.desc]),
      ].map(value => value.trim()).filter(Boolean))];
      return friendName ? [{ candidate, friendName, friendKey, row, identityText }] : [];
    });
    return { addButtons, candidates };
  };
  const contactNameForRow = (nodes: UiNode[], row: UiNode): string => {
    return contactNameInRow(nodes, row);
  };
  const suggestionHeadingBottom = (nodes: UiNode[]): number | undefined => findFriendListHeading(nodes)?.bounds[3];
  const nextContactNameAfter = (nodes: UiNode[], friendName: string): string | undefined => {
    const rows = findFriendsRows(nodes);
    const currentIndex = rows.findIndex(row =>
      normalizeFriendDisplayName(contactNameForRow(nodes, row)) === normalizeFriendDisplayName(friendName),
    );
    if (currentIndex < 0) return undefined;
    const nextRow = rows[currentIndex + 1];
    return nextRow ? contactNameForRow(nodes, nextRow) || undefined : undefined;
  };
  const positionSavedNextFriend = async (
    initialState: UiState,
  ): Promise<{ state: UiState; selected?: ReturnType<typeof findAddCandidates>["candidates"][number]; blocked: boolean }> => {
    const savedNextName = cycleState?.nextFriendName?.trim();
    if (!savedNextName) return { state: initialState, blocked: false };
    const savedNextKey = normalizeFriendDisplayName(savedNextName);
    const maxScrolls = Math.min(
      500,
      Math.max(4, (cycleState?.processedFriendKeys.size ?? 0) + 3),
    );
    let activeState = initialState;
    for (let scrollCount = 0; scrollCount <= maxScrolls; scrollCount++) {
      const candidates = findAddCandidates(activeState.nodes).candidates;
      const exactCandidate = candidates.find(candidate => candidate.friendKey === savedNextKey);
      if (exactCandidate) {
        if (attemptedFriends.has(exactCandidate.friendKey)) {
          context.onLog(
            `Add Friends: saved next contact ${savedNextName} is already marked processed; ` +
            `no contact was selected for this split session.`,
          );
          return { state: activeState, blocked: true };
        }
        return { state: activeState, selected: exactCandidate, blocked: false };
      }

      const rows = findFriendsRows(activeState.nodes)
        .map(row => ({ row, name: contactNameForRow(activeState.nodes, row) }))
        .filter(({ name }) => Boolean(name));
      if (rows.some(({ name }) => normalizeFriendDisplayName(name) === savedNextKey)) {
        context.onLog(
          `Add Friends: saved next contact ${savedNextName} is visible without a live Add control; ` +
          `no other contact was selected for this split session.`,
        );
        return { state: activeState, blocked: true };
      }
      if (scrollCount >= maxScrolls) break;

      const headingBottom = suggestionHeadingBottom(activeState.nodes) ?? 0;
      const safeTop = Math.max(headingBottom, screenHeight * 0.12);
      const safeBottom = screenHeight * 0.82;
      const visibleRows = rows.filter(({ row }) =>
        row.bounds[1] > safeTop && row.bounds[3] < safeBottom,
      );
      const first = visibleRows[0];
      const second = visibleRows[1];
      if (!first || !second) break;
      const firstKey = normalizeFriendDisplayName(first.name);
      const secondKey = normalizeFriendDisplayName(second.name);
      if (!firstKey || !secondKey || firstKey === secondKey) break;

      const advanced = await scrollAddFriendsListOneSlot(
        context,
        activeState.nodes,
        screenWidth,
        screenHeight,
        first.name,
        "resuming a split Add Friends session",
        undefined,
        second.name,
        first.row.bounds[1],
        headingBottom,
      );
      if (!advanced || context.isAborted()) break;
      const nextState = await dump(context.serial);
      const nextRows = findFriendsRows(nextState.nodes)
        .map(row => ({ row, name: contactNameForRow(nextState.nodes, row) }))
        .filter(({ name }) => Boolean(name));
      const nextTopKey = nextRows[0] ? normalizeFriendDisplayName(nextRows[0].name) : "";
      if (nextTopKey !== secondKey && nextTopKey !== savedNextKey) {
        context.onLog(
          `Add Friends: the live list did not advance to the measured next contact while resuming ` +
          `${savedNextName}; no contact was selected for this split session.`,
        );
        return { state: nextState, blocked: true };
      }
      activeState = nextState;
    }
    context.onLog(
      `Add Friends: could not safely reach the exact saved next contact ${savedNextName}; ` +
      `no different contact was selected for this split session.`,
    );
    return { state: activeState, blocked: true };
  };
  const positionFriendForAction = async (
    state: UiState,
    selectedFriend: { friendName: string; friendKey: string; row: UiNode; candidate: UiNode },
  ): Promise<{
    state: UiState;
    selected: { friendName: string; friendKey: string; row: UiNode; candidate: UiNode; identityText: string[] };
  } | null> => {
    const sameBounds = (left: UiNode, right: UiNode) =>
      left.bounds.every((value, index) => value === right.bounds[index]);
    const liveSelected = findAddCandidates(state.nodes).candidates.find(candidate =>
      candidate.friendKey === selectedFriend.friendKey &&
      sameBounds(candidate.row, selectedFriend.row) &&
      sameBounds(candidate.candidate, selectedFriend.candidate),
    );
    if (!liveSelected) return null;
    context.onLog(
      `Add Friends: confirmed ${liveSelected.friendName}'s live row and Add control in the current screen; ` +
      `acting in place without repositioning the list.`,
    );
    return { state, selected: liveSelected };
  };
  const getAvoidedTerm = (selectedFriend: { identityText: string[] }): string | undefined => {
    const match = avoidTerms.find(term =>
      selectedFriend.identityText.some(value => {
        const wordMatch = term.words.length === 0 ||
          containsExactAvoidEntry(normalizeAvoidWords(value), term.words);
        const symbolMatch = term.symbols.length === 0 ||
          normalizeAvoidText(value).includes(term.symbols);
        return wordMatch && symbolMatch;
      }),
    );
    return match?.label;
  };
  const getOnlyUsersContainingMatch = (
    selectedFriend: { identityText: string[] },
  ): { term: string; identity: string } | undefined => {
    if (!onlyUsersContainingEnabled) return undefined;
    for (const term of onlyUsersContainingTerms) {
      const identity = selectedFriend.identityText.find(value =>
        normalizeFriendDisplayName(value).includes(term),
      );
      if (identity) return { term, identity };
    }
    return undefined;
  };
  const getNonEnglishLetter = (selectedFriend: { identityText: string[] }): string | undefined =>
    selectedFriend.identityText
      .flatMap(value => [...value.normalize("NFKC")])
      // Match writing letters outside the English A–Z alphabet; punctuation,
      // symbols, digits, and emoji never qualify on their own.
      .find(character => /\p{L}/u.test(character) && !/^[A-Za-z]$/.test(character));
  const describeNonEnglishLetter = (character: string): string => {
    const codePoint = character.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0") ?? "unknown";
    return `non-English writing letter ${JSON.stringify(character)} (U+${codePoint})`;
  };
  const dismissSuggestion = async (
    state: UiState,
    selectedFriend: { friendName: string; friendKey: string; row: UiNode; candidate: UiNode },
    matchDescription: string,
    requireDismissControl = false,
  ): Promise<boolean> => {
    const positioned = await positionFriendForAction(state, selectedFriend);
    if (!positioned) {
      setNextFriend(selectedFriend.friendName);
      positioningBlocked = true;
      context.onLog(
        `Add Friends: could not safely position ${selectedFriend.friendName} before its ${requireDismissControl ? "required Dismiss" : "filter action"}; ` +
        `keeping it as the next pending contact and stopping this session without tapping or skipping it.`,
      );
      return false;
    }
    state = positioned.state;
    selectedFriend = positioned.selected;
    const { friendName, friendKey, row } = selectedFriend;
    const previousTopY = row.bounds[1];
    const expectedNextName = nextContactNameAfter(state.nodes, friendName);
    setNextFriend(expectedNextName);
    const priorHeadingBottom = suggestionHeadingBottom(state.nodes);
    const rowBounds = row.bounds;
    const addButtonCenterY = center(selectedFriend.candidate).y;
    const addButtonHeight = selectedFriend.candidate.bounds[3] - selectedFriend.candidate.bounds[1];
    const sameRowTolerance = Math.max(8, Math.round(addButtonHeight * 0.25));
    const dismiss = state.nodes.find(node =>
      shortResourceId(node) === "friend-cell-dismiss" &&
      /^(hide|dismiss)$/i.test(node.desc.trim() || node.text.trim()) &&
      node.bounds[0] >= rowBounds[0] &&
      node.bounds[1] >= rowBounds[1] &&
      node.bounds[2] <= rowBounds[2] &&
      node.bounds[3] <= rowBounds[3] &&
      Math.abs(center(node).y - addButtonCenterY) <= sameRowTolerance,
    );
    if (!dismiss) {
      if (requireDismissControl) {
        setNextFriend(friendName);
        positioningBlocked = true;
        context.onLog(
          `Add Friends stopped: ${friendName} is on the farm-wide list, but its live Hide control was not exposed; ` +
          `keeping it as the next pending contact without adding or scrolling past it.`,
        );
        return false;
      }
      context.onLog(
        `Add Friends: action for ${friendName} is Skip because its row Hide control was not exposed; ` +
        `it matched ${matchDescription}.`,
      );
      await context.sleep(3000, "exact");
      if (context.isAborted()) return false;
      const liveState = await dump(context.serial);
      if (context.isAborted()) return false;
      if (liveState.nodes.length === 0) {
        context.onLog(
          `Add Friends: the post-Skip screen dump is empty; retrying the list read and per-contact scroll fallback.`,
        );
      }
      const advanced = await scrollAddFriendsListOneSlot(
        context,
        liveState.nodes,
        screenWidth,
        screenHeight,
        friendName,
        `skipping a suggestion matched by ${matchDescription}`,
        undefined,
        expectedNextName,
        previousTopY,
        priorHeadingBottom,
      );
      if (!advanced) {
        setNextFriend(friendName);
        positioningBlocked = true;
        context.onLog("Add Friends: could not confirm the next contact after Skip; keeping this contact pending and stopping this session.");
        return false;
      }
      markAttempted(friendKey);
      await context.onAddFriendsStepComplete?.({ action: "skip", friendName });
      return !context.isAborted();
    }
    context.onLog(`Add Friends: action for ${friendName} is Dismiss; matched ${matchDescription}.`);
    if (context.isAborted()) return false;
    const dismissPoint = center(dismiss);
    try {
      context.onLog(
        `Add Friends: using live Hide-node center (${dismissPoint.x},${dismissPoint.y}); saved Dismiss calibration is not used.`,
      );
      await android.tap(
        context.serial,
        dismissPoint.x,
        dismissPoint.y,
        "manual",
        `Snapchat: dismiss matched suggestion ${friendName} at its live Hide control`,
        "automation",
      );
    } catch (error) {
      setNextFriend(friendName);
      positioningBlocked = true;
      context.onLog(
        `Add Friends stopped: the live Hide control could not be tapped safely` +
        `${error instanceof Error ? ` (${error.message})` : ""}; keeping ${friendName} as the next pending contact.`,
      );
      return false;
    }
    markAttempted(friendKey);
    context.onLog(
      `Add Friends: waiting at least 5 seconds after Dismiss before reading row changes and deciding whether to scroll.`,
    );
    await context.sleep(5000, "exact");
    if (context.isAborted()) return false;
    const afterDismiss = await dump(context.serial);
    if (context.isAborted()) return false;
    const dismissedFriendStillExposed = findAddCandidates(afterDismiss.nodes).candidates.some(candidate =>
      candidate.friendKey === selectedFriend.friendKey,
    );
    context.onLog(
      `Add Friends: dismissed ${friendName} (${matchDescription}); aligning the first remaining contact ` +
      `to the dismissed contact's former top position.`,
    );
    if (!expectedNextName) {
      context.onLog("Add Friends: next contact was not identifiable before Dismiss; stopping without an unverified scroll.");
      await context.onAddFriendsStepComplete?.({ action: "dismiss", friendName });
      return false;
    }
    if (!await scrollAddFriendsListOneSlot(
      context,
      afterDismiss.nodes,
      screenWidth,
      screenHeight,
      friendName,
      "dismissing",
      undefined,
      expectedNextName,
      previousTopY,
      priorHeadingBottom,
    )) {
      // Dismiss can leave a feedback card in place, so the measured
      // post-dismiss corridor may be blocked even though the exact next
      // suggestion is still visible. Re-enter normal row selection only when
      // a fresh dump confirms that exact contact and its live Add control.
      const refreshed = await dump(context.serial);
      if (context.isAborted()) return false;
      const expectedNextKey = normalizeFriendDisplayName(expectedNextName);
      const exactNextCandidate = findAddCandidates(refreshed.nodes).candidates.find(candidate =>
        normalizeFriendDisplayName(candidate.friendName) === expectedNextKey,
      );
      if (findFriendListHeading(refreshed.nodes) && exactNextCandidate) {
        context.onLog(
          `Add Friends: post-Dismiss alignment was blocked, but a fresh Find Friends list confirms ` +
          `${expectedNextName} and its live Add control; returning to the normal per-row position check.`,
        );
        await context.onAddFriendsStepComplete?.({ action: "dismiss", friendName });
        return !context.isAborted();
      }
      context.onLog(
        `Add Friends: post-Dismiss alignment failed and the fresh list did not confirm the exact next contact ` +
        `${expectedNextName} with a live Add control; no other row was selected.`,
      );
      await context.onAddFriendsStepComplete?.({ action: "dismiss", friendName });
      return false;
    }
    if (dismissedFriendStillExposed) {
      context.onLog(
        `Add Friends: the fresh snapshot still exposes ${friendName}'s Add row after Hide; ` +
        `that contact is marked attempted, and the exact next contact ${expectedNextName} was verified ` +
        `at the target position, so continuing without another Add tap.`,
      );
    }
    await context.onAddFriendsStepComplete?.({ action: "dismiss", friendName });
    return !context.isAborted();
  };

  while (added < requested && !context.isAborted()) {
    if (dailyLimitReached()) break;
    let state = pendingState ?? await dump(context.serial);
    pendingState = undefined;
    if (needsInitialSectionReveal) {
      needsInitialSectionReveal = false;
      const revealedNodes = await revealAddFriendsSuggestions(
        context,
        state.nodes,
        screenWidth,
        screenHeight,
      );
      if (revealedNodes.length === 0) {
        positioningBlocked = true;
        context.onLog(
          "Add Friends stopped before the first Add: the first Find friends contact could not be safely positioned beneath the section heading.",
        );
        break;
      }
      state = { ...state, nodes: revealedNodes };
    }
    const cooldownResult = await handleFriendRequestLimit(context, "Add Friends", state.nodes);
    if (cooldownResult) {
      logAction(context, `${added} of ${requested} friends added; paused by Snapchat's friend-request limit`);
      return cooldownResult;
    }
    if (
      cycleState &&
      cycleState.processedFriendKeys.size > 0 &&
      !cycleState.nextFriendName
    ) {
      resumeBlocked = true;
      context.onLog(
        "Add Friends: the next contact could not be identified from the last processed row; " +
        "stopping this session without selecting another contact.",
      );
      break;
    }
    let { addButtons, candidates } = findAddCandidates(state.nodes);
    let selected = cycleState?.nextFriendName
      ? candidates.find(({ friendKey }) =>
        friendKey === normalizeFriendDisplayName(cycleState.nextFriendName!) &&
        !attemptedFriends.has(friendKey),
      )
      : candidates.find(({ friendKey }) => !attemptedFriends.has(friendKey));
    if (cycleState?.nextFriendName && !selected) {
      const resumed = await positionSavedNextFriend(state);
      if (resumed.blocked) {
        resumeBlocked = true;
        break;
      }
      state = resumed.state;
      ({ addButtons, candidates } = findAddCandidates(state.nodes));
      selected = candidates.find(({ friendKey }) =>
        friendKey === normalizeFriendDisplayName(cycleState.nextFriendName!) &&
        !attemptedFriends.has(friendKey),
      );
    }
    const candidate = selected?.candidate;
    if (!selected || !candidate) {
      if (cycleState?.nextFriendName) {
        resumeBlocked = true;
        context.onLog(
          `Add Friends: the exact saved next contact ${cycleState.nextFriendName} did not expose a live Add row; ` +
          `no different contact was selected.`,
        );
        break;
      }
      noMoreAvailable = true;
      context.onLog(addButtons.length
        ? `Add Friends: no unattempted friend-row Add controls remain (${addButtons.length} Add label(s), ${candidates.length} matched contact(s)); continuing to the next tool.`
        : "Add Friends: no friend-row Add controls are currently exposed; continuing to the next tool.");
      break;
    }
    const nonEnglishLetterBeforeWait = dismissNonEnglish ? getNonEnglishLetter(selected) : undefined;
    if (nonEnglishLetterBeforeWait) {
      if (!await dismissSuggestion(
        state,
        selected,
        describeNonEnglishLetter(nonEnglishLetterBeforeWait),
      )) break;
      continue;
    }
    if (onlyUsersContainingEnabled && !getOnlyUsersContainingMatch(selected)) {
      if (!await dismissSuggestion(
        state,
        selected,
        "does not contain any configured Users Containing word",
      )) break;
      continue;
    }
    const avoidedBeforeWait = getAvoidedTerm(selected);
    if (avoidedBeforeWait) {
      if (!await dismissSuggestion(state, selected, `Avoid Users Containing entry “${avoidedBeforeWait}”`)) break;
      continue;
    }
    const alreadyAddedBeforeWait = wasRecentlyAdded(selected.friendName, selected.identityText);
    if (alreadyAddedBeforeWait === null) {
      logAction(context, `${added} friends added; stopped because the Skip Added list could not be read`);
      return false;
    }
    if (alreadyAddedBeforeWait) {
      if (!await dismissSuggestion(
        state,
        selected,
        "found on the farm-wide list",
      )) break;
      continue;
    }
    const { friendName, friendKey } = selected;
    setNextFriend(nextContactNameAfter(state.nodes, friendName));
    const positioned = await positionFriendForAction(state, selected);
    if (!positioned) {
      setNextFriend(friendName);
      positioningBlocked = true;
      context.onLog(
        `Add Friends: could not safely position ${friendName}; keeping it as the next pending contact ` +
        `and stopping this session without an Add tap.`,
      );
      break;
    }
    state = positioned.state;
    selected = positioned.selected;
    const onlyUsersContainingMatch = getOnlyUsersContainingMatch(selected);
    if (onlyUsersContainingEnabled && !onlyUsersContainingMatch) {
      if (!await dismissSuggestion(
        state,
        selected,
        "does not contain any configured Users Containing word in the fresh contact row",
      )) break;
      continue;
    }
    const currentCandidate = selected.candidate;
    const expectedNextName = nextContactNameAfter(state.nodes, selected.friendName);
    setNextFriend(expectedNextName);
    const expectedTargetTop = selected.row.bounds[1];
    const priorHeadingBottom = suggestionHeadingBottom(state.nodes);
    if (context.isAborted()) break;
    let reservationKey: string | null = null;
    if (skipAdded) {
      try {
        reservationKey = reserveFriendName(friendName, selected.identityText);
      } catch {
        context.onLog("Add Friends stopped: the farm-wide Skip Added list could not be updated; no more friend requests will be sent.");
        logAction(context, `${added} friends added; stopped because the Skip Added list could not be updated`);
        return false;
      }
      if (reservationKey === null) {
        if (!await dismissSuggestion(
          state,
          selected,
          "found on the farm-wide list or already reserved",
        )) break;
        continue;
      }
    }
    if (onlyUsersContainingMatch) {
      const identity = onlyUsersContainingMatch.identity
        .replace(/[\r\n\t]+/g, " ")
        .slice(0, 120);
      context.onLog(
        `Add Friends: Users Containing matched “${onlyUsersContainingMatch.term}” ` +
        `in “${identity}” for ${friendName}.`,
      );
    }
    context.onLog(`Add Friends: action for ${friendName} is Add.`);
    if (!await tapNode(context, currentCandidate, `tap Add for ${friendName} under Find Friends`, 0, true)) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      markAttempted(friendKey);
      break;
    }
    // A successful input dispatch is cycle-processed immediately. If the
    // following live check proves it opened a chat instead of adding, the
    // current-session recovery path can explicitly unmark it below.
    cycleState?.processedFriendKeys.add(friendKey);

    const afterTap = await dump(context.serial);
    const cooldownAfterTap = await handleFriendRequestLimit(context, "Add Friends", afterTap.nodes);
    if (cooldownAfterTap) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      logAction(context, `${added} of ${requested} friends added; paused by Snapchat's friend-request limit`);
      return cooldownAfterTap;
    }
    if (hasSnapchatChatComposer(afterTap.nodes)) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      const recoveries = (recoveryAttempts.get(friendKey) ?? 0) + 1;
      recoveryAttempts.set(friendKey, recoveries);
      context.onLog(`Add Friends: tapping the live Add control opened a chat for ${friendName}; leaving it and retrying the friend row (${recoveries}/3).`);
      if (!await openFriendList()) {
        context.onLog("Add Friends: could not recover from the chat; ending this tool.");
        break;
      }
      const recoveredState = await dump(context.serial);
      const revealedNodes = await revealAddFriendsSuggestions(
        context,
        recoveredState.nodes,
        screenWidth,
        screenHeight,
      );
      if (revealedNodes.length === 0) {
        positioningBlocked = true;
        context.onLog(
          "Add Friends stopped after chat recovery: the first Find friends contact could not be safely positioned before retrying.",
        );
        break;
      }
      pendingState = { ...recoveredState, nodes: revealedNodes };
      if (recoveries >= 3) {
        markAttempted(friendKey);
        setNextFriend(expectedNextName);
        context.onLog(`Add Friends: skipping ${friendName} after three interrupted attempts and continuing with other available friends.`);
      } else {
        cycleState?.processedFriendKeys.delete(friendKey);
        setNextFriend(friendName);
      }
      continue;
    }
    markAttempted(friendKey);
    recoveryAttempts.delete(friendKey);
    added++;
    if (cycleState) cycleState.addedCount++;
    dailyAddFriendsState(context, true);
    context.onMetric?.("snapchat_add_friends");
    let savedToSlotHistory = false;
    try {
      if (reservationKey !== null) {
        savedToSlotHistory = finishFriendReservation(reservationKey, friendName, context.slotId);
      } else {
        savedToSlotHistory = recordAddedFriendName(friendName, context.slotId);
      }
    } catch {
      context.onLog(
        `Add Friends: ${friendName} was added, but its farm-wide history or this slot's Added export could not be saved.`,
      );
    }
    if (savedToSlotHistory) {
      context.onLog(`Add Friends: added ${friendName}; saved to the farm-wide list and this slot's Added export.`);
    } else {
      context.onLog(
        `Add Friends: added ${friendName}; saved to the farm-wide list, but this slot has no usable ID for the Added export.`,
      );
    }
    await context.sleep(3000, "exact");
    if (context.isAborted()) break;
    if (added >= requested) {
      context.onLog(
        `Add Friends: reached the requested Add total (${added}/${requested}); ` +
        `no further contact positioning or action is needed.`,
      );
      await context.onAddFriendsStepComplete?.({ action: "add", friendName });
      break;
    }
    const afterAdd = await dump(context.serial);
    const advanced = await scrollAddFriendsListOneSlot(
        context,
        afterAdd.nodes,
        screenWidth,
        screenHeight,
        friendName,
        "adding",
        undefined,
        expectedNextName,
        expectedTargetTop,
        priorHeadingBottom,
      );
    if (!advanced) {
      context.onLog("Add Friends: could not confirm the next contact after Add; stopping this tool before another row can be selected.");
      await context.onAddFriendsStepComplete?.({ action: "add", friendName });
      break;
    }
    // Consume this Add's delay here, before examining another contact. Deferring
    // it until the next Add lets intervening dismissals inherit the pending wait.
    if (added < requested && !context.isAborted()) {
      await waitBetweenActions(
        context,
        context.tools.addFriends.delayMinSeconds,
        context.tools.addFriends.delayMaxSeconds,
        "Add Friends",
      );
    }
    await context.onAddFriendsStepComplete?.({ action: "add", friendName });
  }
  context.onLog(`Add Friends: processed ${added}/${requested} live friend-row Add tap(s).`);
  if (cycleState) {
    context.onLog(
      `Add Friends: split-cycle total is ${cycleState.addedCount}/${cycleState.totalTarget}; ` +
      `${cycleState.processedFriendKeys.size} contact(s) are already processed in this execution.`,
    );
  }
  const result = added === requested
    ? `${added} ${added === 1 ? "friend" : "friends"} added`
    : `${added} ${added === 1 ? "friend" : "friends"} added; ${
      noMoreAvailable
        ? "no more available"
        : resumeBlocked
          ? "stopped because the exact next contact could not be verified"
        : positioningBlocked
          ? "stopped because the next contact could not be positioned safely"
          : context.isAborted()
            ? "cycle stopped"
            : `stopped before the target of ${requested}`
    }`;
  logAction(context, result);
  return true;
}
