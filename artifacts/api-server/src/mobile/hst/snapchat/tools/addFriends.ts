import fs from "node:fs";
import path from "node:path";
import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { hasSnapchatChatComposer, openAddFriendsForSuggestions } from "../navigation/openAddFriends";
import { openAllContacts } from "../navigation/openAllContacts";
import { handleFriendRequestLimit } from "../navigation/handleFriendRequestCooldown";
import {
  alignAddFriendsContactToTop,
  scrollAddFriendsListOneSlot,
  findFriendsRows,
  findFriendListHeading,
  contactNameInRow,
  revealAddFriendsSuggestions,
} from "../navigation/scrollAddFriendsListOneSlot";
import { sqlite } from "../../../../storage";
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

function appendAddedFriendName(displayName: string, source: AddedFriendRecord["source"]): boolean {
  const cleanDisplayName = displayName.trim();
  if (!normalizeFriendDisplayName(cleanDisplayName)) return false;
  migrateLegacyDatabaseHistory();
  const record: AddedFriendRecord = {
    displayName: cleanDisplayName,
    source,
    addedAt: new Date().toISOString(),
  };
  appendHistoryRecord(record);
  return true;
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

function finishFriendReservation(reservationKey: string, displayName: string): void {
  appendAddedFriendName(displayName, "Add Friends");
  pendingNameReservations.delete(reservationKey);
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

function recordAddedFriendName(displayName: string): void {
  appendAddedFriendName(displayName, "Add Friends");
}

export async function runAddFriends(context: SnapchatContext): Promise<boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked"> {
  let enteredAllContacts = false;
  let allContactsAddTarget: { x: number; width: number; rightInset: number } | null = null;
  const openFriendList = async () => {
    if (!await openAddFriendsForSuggestions(context)) return false;
    if (!context.tools.addFriends.fromAllContacts) return true;
    const findFriendsState = await dump(context.serial);
    const findFriendsRowsNow = findFriendsRows(findFriendsState.nodes);
    const liveAdd = findFriendsState.nodes
      .filter(node =>
        /^add$/i.test((node.text || node.desc).trim()) &&
        node.bounds[2] > node.bounds[0] &&
        node.bounds[3] > node.bounds[1] &&
        findFriendsRowsNow.some(row =>
          center(node).y >= row.bounds[1] && center(node).y <= row.bounds[3],
        ),
      )
      .sort((a, b) => a.bounds[1] - b.bounds[1])[0];
    const liveAddRow = liveAdd && findFriendsRowsNow.find(row =>
      center(liveAdd).y >= row.bounds[1] && center(liveAdd).y <= row.bounds[3],
    );
    if (!liveAdd || !liveAddRow) {
      context.onLog(
        "Add Friends: All Contacts needs the live Add-button position from Find Friends, but no Add control was exposed; no guessed tap will be sent.",
      );
      return false;
    }
    allContactsAddTarget = {
      x: center(liveAdd).x,
      width: liveAdd.bounds[2] - liveAdd.bounds[0],
      rightInset: liveAddRow.bounds[2] - liveAdd.bounds[2],
    };
    context.onLog(
      `Add Friends: measured the Find Friends Add-button width=${allContactsAddTarget.width}px and right inset=${allContactsAddTarget.rightInset}px before opening All Contacts.`,
    );
    return openAllContacts(context, () => { enteredAllContacts = true; });
  };
  try {
    return await runAddFriendsFromList(context, openFriendList, () => allContactsAddTarget);
  } finally {
    if (enteredAllContacts) {
      try {
        await android.keyevent(context.serial, 4);
        await context.sleep(200, "exact");
        context.onLog("Add Friends: sent the extra Android Back to leave All Contacts and return to the original friend list.");
      } catch (error) {
        context.onLog(`Add Friends: extra Android Back failed while leaving All Contacts (${error instanceof Error ? error.message : String(error)}).`);
      }
    }
  }
}

async function runAddFriendsFromList(
  context: SnapchatContext,
  openFriendList: () => Promise<boolean>,
  getAllContactsAddTarget: () => { x: number; width: number; rightInset: number } | null,
): Promise<boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked"> {
  const requested = randomCount(context.tools.addFriends.min, context.tools.addFriends.max);
  if (!context.tools.addFriends.enabled || requested === 0) return false;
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
  if (dailyLimitReached()) return false;
  logAction(context, `Add ${requested} friends`);
  if (!await openFriendList()) {
    logAction(context, "0 friends added; could not open the friend list");
    return false;
  }
  const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
  let added = 0;
  let noMoreAvailable = false;
  let needsSuggestionSectionReveal = true;
  const attemptedFriends = new Set<string>();
  const recoveryAttempts = new Map<string, number>();
  let verifiedNextAllContactsTarget: { friendKey: string; friendName: string } | null = null;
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
  const isAllContactsList = (nodes: UiNode[]): boolean =>
    !nodes.some(node => [node.text, node.desc].some(value => /^find\s+friends$/i.test(value.trim()))) &&
    nodes.some(node => [node.text, node.desc].some(value =>
      /^(?:all\s+contacts|friends\s+on\s+snapchat)$/i.test(value.trim()),
    ));
  const isUnexpectedProfileActionSheet = (nodes: UiNode[]): boolean => {
    const labels = nodes.flatMap(node => [node.text, node.desc]).map(value => value.trim().toLowerCase());
    return labels.some(value => value === "block") &&
      labels.some(value => value === "report") &&
      labels.some(value => value.startsWith("send profile to"));
  };
  const findAddCandidates = (nodes: UiNode[]) => {
    const suggestionRows = findFriendsRows(nodes);
    const allContacts = isAllContactsList(nodes);
    const addButtons = nodes.filter(node =>
      [node.text, node.desc].some(value =>
        allContacts
          ? /^(?:add_button|add button)$/i.test(value.trim())
          : /^add$/i.test(value.trim()),
      ) &&
      node.bounds[2] > node.bounds[0] && node.bounds[3] > node.bounds[1] &&
      (allContacts || node.bounds[3] <= screenHeight * 0.85),
    );
    const candidates = addButtons.flatMap(candidate => {
      const candidateY = center(candidate).y;
      const row = suggestionRows.find(node =>
        candidateY >= node.bounds[1] && candidateY <= node.bounds[3],
      );
      if (!row) return [];
      if (allContacts && center(row).y > screenHeight * 0.85) return [];
      const friendName = contactNameInRow(nodes, row);
      const friendKey = normalizeFriendDisplayName(friendName);
      const identityNodes = nodes.filter(node =>
        node.bounds[0] >= row.bounds[0] &&
        node.bounds[1] >= row.bounds[1] &&
        node.bounds[2] <= row.bounds[2] &&
        node.bounds[3] <= row.bounds[3] &&
        (allContacts
          ? !/^(?:avatar|add_button|add button|in my contacts|added)$/i.test((node.text || node.desc).trim())
          : (
            shortResourceId(node) === "result-title" ||
            /(?:^|[_-])(?:username|user-name|display-name|display_name)(?:$|[_-])/i.test(shortResourceId(node))
          )),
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
  const nodesWithAllContactsActionZones = (nodes: UiNode[]): UiNode[] => {
    const addTarget = getAllContactsAddTarget();
    if (!isAllContactsList(nodes) || !addTarget) return nodes;
    const halfWidth = Math.max(1, Math.round(addTarget.width / 2));
    const screenLeft = Math.max(0, addTarget.x - halfWidth);
    // All Contacts can place its visible Add control farther right than the
    // Find Friends control used to learn X. Reserve the entire right-side row
    // from that X onward so a vertical scroll cannot cross an unlabelled Add.
    const blockers = findFriendsRows(nodes).flatMap(row => {
      const blockerLeft = Math.max(screenLeft, row.bounds[0]);
      const blockerRight = Math.min(screenWidth, row.bounds[2]);
      if (blockerRight <= blockerLeft) return [];
      return [{
        text: "",
        desc: "",
        resourceId: "all-contacts-add-action-zone",
        className: "android.view.View",
        packageName: "com.snapchat.android",
        clickable: false,
        focusable: false,
        focused: false,
        selected: false,
        bounds: [blockerLeft, row.bounds[1], blockerRight, row.bounds[3]] as [number, number, number, number],
      }];
    });
    return [...nodes, ...blockers];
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
  const positionFriendForAction = async (
    state: UiState,
    selectedFriend: { friendName: string; friendKey: string },
  ): Promise<{
    state: UiState;
    selected: { friendName: string; friendKey: string; row: UiNode; candidate: UiNode; identityText: string[] };
  } | null> => {
    if (isAllContactsList(state.nodes)) {
      const refreshedSelected = findAddCandidates(state.nodes).candidates.find(candidate =>
        candidate.friendKey === selectedFriend.friendKey,
      );
      return refreshedSelected ? { state, selected: refreshedSelected } : null;
    }
    if (!await alignAddFriendsContactToTop(
      context,
      state.nodes,
      screenWidth,
      screenHeight,
      selectedFriend.friendName,
    )) return null;
    const refreshedState = await dump(context.serial);
    const refreshedSelected = findAddCandidates(refreshedState.nodes).candidates.find(candidate =>
      candidate.friendKey === selectedFriend.friendKey,
    );
    return refreshedSelected ? { state: refreshedState, selected: refreshedSelected } : null;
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
    attemptedFriends.add(selectedFriend.friendKey);
    const positioned = await positionFriendForAction(state, selectedFriend);
    if (!positioned) {
      context.onLog(
        `Add Friends: could not bring ${selectedFriend.friendName} to the first contact position before dismissing it; ` +
        `skipping it without an Add tap${requireDismissControl ? " because it is already on the farm-wide list" : ""}; continuing.`,
      );
      // The contact was already marked attempted above. If a known farm-wide
      // contact cannot be safely positioned for Hide, skip that row rather
      // than ending the entire Add Friends tool; every later contact still
      // goes through the same live-row positioning check before any Add tap.
      return true;
    }
    state = positioned.state;
    selectedFriend = positioned.selected;
    const allContactsRoute = isAllContactsList(state.nodes);
    const { friendName, row } = selectedFriend;
    const previousTopY = row.bounds[1];
    const expectedNextName = nextContactNameAfter(state.nodes, friendName);
    const priorHeadingBottom = suggestionHeadingBottom(state.nodes);
    const rowBounds = row.bounds;
    const addButtonCenterY = center(selectedFriend.candidate).y;
    const addButtonHeight = selectedFriend.candidate.bounds[3] - selectedFriend.candidate.bounds[1];
    const sameRowTolerance = Math.max(8, Math.round(addButtonHeight * 0.25));
    const dismiss = state.nodes.find(node =>
      !isAllContactsList(state.nodes) &&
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
        context.onLog(
          `Add Friends stopped: ${friendName} is on the farm-wide list, but its live Hide control was not exposed; ` +
          `the contact was not added or scrolled past.`,
        );
        return false;
      }
      context.onLog(allContactsRoute
        ? `Add Friends: action for ${friendName} is Skip on All Contacts; no Hide/Dismiss action is used. ` +
          `It matched ${matchDescription}.`
        : `Add Friends: action for ${friendName} is Skip because its row Hide control was not exposed; ` +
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
      // All Contacts skips do not dismiss rows; they must advance by swiping
      // the live list past the skipped contact before selecting another row.
      const advanced = await scrollAddFriendsListOneSlot(
        context,
        nodesWithAllContactsActionZones(liveState.nodes),
        screenWidth,
        screenHeight,
        friendName,
        `skipping a suggestion matched by ${matchDescription}`,
        undefined,
        expectedNextName,
        previousTopY,
        priorHeadingBottom,
        allContactsRoute,
      );
      if (!advanced && !allContactsRoute) {
        context.onLog("Add Friends: could not confirm the next contact after Skip; stopping this tool before another row can be selected.");
        await context.onAddFriendsStepComplete?.({ action: "skip", friendName });
        return false;
      }
      if (!advanced && allContactsRoute && !context.isAborted()) {
        context.onLog(
          `Add Friends stopped: the All Contacts swipe after skipping ${friendName} could not verify ` +
          `the exact next contact's position; no other row will be tapped.`,
        );
        await context.onAddFriendsStepComplete?.({ action: "skip", friendName });
        return false;
      }
      if (allContactsRoute && expectedNextName) {
        verifiedNextAllContactsTarget = {
          friendKey: normalizeFriendDisplayName(expectedNextName),
          friendName: expectedNextName,
        };
      }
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
      context.onLog(
        `Add Friends stopped: the live Hide control could not be tapped safely` +
        `${error instanceof Error ? ` (${error.message})` : ""}.`,
      );
      return false;
    }
    await context.sleep(3000, "exact");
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
      context.onLog(
        `Add Friends: could not align the first remaining contact after dismissing ${friendName}; ` +
        `stopping this tool before another row can be selected.`,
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
    let state = await dump(context.serial);
    const cooldownResult = await handleFriendRequestLimit(context, "Add Friends", state.nodes);
    if (cooldownResult) {
      logAction(context, `${added} of ${requested} friends added; paused by Snapchat's friend-request limit`);
      return cooldownResult;
    }
    // Reveal the section only on entry. After a processed contact, the exact
    // next-row measurement owns the scroll; re-anchoring to a prior pending row
    // and a moved section heading can scroll past the next candidates.
    if (needsSuggestionSectionReveal) {
      if (!isAllContactsList(state.nodes)) {
        state = { ...state, nodes: await revealAddFriendsSuggestions(
          context, state.nodes, screenWidth, screenHeight,
        ) };
      }
      needsSuggestionSectionReveal = false;
    }
    let { addButtons, candidates } = findAddCandidates(state.nodes);
    let selected = verifiedNextAllContactsTarget
      ? candidates.find(({ friendKey }) =>
        friendKey === verifiedNextAllContactsTarget!.friendKey &&
        !attemptedFriends.has(friendKey),
      )
      : candidates.find(({ friendKey }) => !attemptedFriends.has(friendKey));
    if (verifiedNextAllContactsTarget && !selected) {
      noMoreAvailable = true;
      context.onLog(
        `Add Friends stopped: the verified next All Contacts user ${verifiedNextAllContactsTarget.friendName} ` +
        `does not match any fresh live Add row; no different contact will be tapped.`,
      );
      break;
    }
    if (verifiedNextAllContactsTarget && selected) {
      context.onLog(
        `Add Friends: the post-swipe Add target is the verified next contact ` +
        `${verifiedNextAllContactsTarget.friendName}; selecting that live row by name.`,
      );
    }
    const candidate = selected?.candidate;
    if (!selected || !candidate) {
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
        !isAllContactsList(state.nodes),
      )) break;
      continue;
    }
    const { friendName, friendKey } = selected;
    const positioned = await positionFriendForAction(state, selected);
    if (!positioned) {
      attemptedFriends.add(friendKey);
      if (verifiedNextAllContactsTarget) {
        noMoreAvailable = true;
        context.onLog(
          `Add Friends stopped: could not refresh the exact verified next contact ${verifiedNextAllContactsTarget.friendName}; ` +
          `no other All Contacts row will be tapped.`,
        );
        break;
      }
      context.onLog(
        `Add Friends: could not bring ${friendName} to the first contact position; ` +
        `skipping this row without sending an Add tap.`,
      );
      continue;
    }
    state = positioned.state;
    selected = positioned.selected;
    if (
      verifiedNextAllContactsTarget &&
      selected.friendKey !== verifiedNextAllContactsTarget.friendKey
    ) {
      noMoreAvailable = true;
      context.onLog(
        `Add Friends stopped: the live row refreshed as ${selected.friendName}, not the verified next contact ` +
        `${verifiedNextAllContactsTarget.friendName}; no Add tap was sent.`,
      );
      break;
    }
    if (verifiedNextAllContactsTarget) verifiedNextAllContactsTarget = null;
    const currentCandidate = selected.candidate;
    const expectedNextName = nextContactNameAfter(state.nodes, selected.friendName);
    const expectedTargetTop = selected.row.bounds[1];
    const priorHeadingBottom = suggestionHeadingBottom(state.nodes);
    const addTargetInAllContacts = isAllContactsList(state.nodes);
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
          !isAllContactsList(state.nodes),
        )) break;
        continue;
      }
    }
    context.onLog(`Add Friends: action for ${friendName} is Add.`);
    if (isAllContactsList(state.nodes)) {
      const addTarget = getAllContactsAddTarget();
      if (!addTarget) {
        if (reservationKey !== null) releaseFriendReservation(reservationKey);
        context.onLog(`Add Friends stopped: the live Add X position was not captured before opening All Contacts; no guessed tap was sent.`);
        break;
      }
      // All Contacts exposes a misleading add_button node whose bounds can sit
      // over the avatar/name side of the card. Keep its live row identity, but
      // place the tap in the right-side action column using the button width and
      // row inset measured from Find Friends. The row itself supplies the live Y.
      const tapX = Math.round(
        selected.row.bounds[2] - addTarget.rightInset - addTarget.width / 2,
      );
      const tapY = center(selected.row).y;
      const coordinateRoot = state.nodes
        .filter(node => node.bounds[0] === 0 && node.bounds[1] === 0)
        .sort((a, b) =>
          (b.bounds[2] * b.bounds[3]) - (a.bounds[2] * a.bounds[3]),
        )[0];
      if (
        tapX < selected.row.bounds[0] ||
        tapX > selected.row.bounds[2] ||
        tapX <= center(selected.row).x ||
        tapY < selected.row.bounds[1] ||
        tapY > selected.row.bounds[3] ||
        tapY > screenHeight * 0.85
      ) {
        if (reservationKey !== null) releaseFriendReservation(reservationKey);
        attemptedFriends.add(friendKey);
        context.onLog(
          `Add Friends: refusing the All Contacts Add tap for ${friendName}; measured right-side X=${tapX} and live row-center Y=${tapY} are outside its action area.`,
        );
        continue;
      }
      if (!coordinateRoot || coordinateRoot.bounds[2] <= 0 || coordinateRoot.bounds[3] <= 0) {
        if (reservationKey !== null) releaseFriendReservation(reservationKey);
        attemptedFriends.add(friendKey);
        context.onLog(
          `Add Friends: refusing the All Contacts Add tap for ${friendName}; the live UI-tree coordinate space could not be matched to the phone display.`,
        );
        continue;
      }
      const scaleX = screenWidth / coordinateRoot.bounds[2];
      const scaleY = screenHeight / coordinateRoot.bounds[3];
      const deviceTapX = Math.round(tapX * scaleX);
      const deviceTapY = Math.round(tapY * scaleY);
      if (
        deviceTapX < 0 ||
        deviceTapX >= screenWidth ||
        deviceTapY < 0 ||
        deviceTapY >= screenHeight
      ) {
        if (reservationKey !== null) releaseFriendReservation(reservationKey);
        attemptedFriends.add(friendKey);
        context.onLog(
          `Add Friends: refusing the All Contacts Add tap for ${friendName}; scaled point (${deviceTapX},${deviceTapY}) is outside the ${screenWidth}x${screenHeight} phone display.`,
        );
        continue;
      }
      context.onLog(
        `Add Friends: tapping All Contacts Add for ${friendName} at UI point (${tapX},${tapY}), scaled to phone point (${deviceTapX},${deviceTapY}) from live ${coordinateRoot.bounds[2]}x${coordinateRoot.bounds[3]} tree bounds and ${screenWidth}x${screenHeight} display.`,
      );
      await android.tap(
        context.serial,
        deviceTapX,
        deviceTapY,
        "manual",
        `Snapchat: All Contacts Add for ${friendName} at live row position`,
        "automation",
        { exact: true },
      );
    } else if (!await tapNode(context, currentCandidate, `tap Add for ${friendName} under Find Friends`, 0, true)) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      break;
    }

    const afterTap = await dump(context.serial);
    const cooldownAfterTap = await handleFriendRequestLimit(context, "Add Friends", afterTap.nodes);
    if (cooldownAfterTap) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      logAction(context, `${added} of ${requested} friends added; paused by Snapchat's friend-request limit`);
      return cooldownAfterTap;
    }
    if (addTargetInAllContacts && isUnexpectedProfileActionSheet(afterTap.nodes)) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      attemptedFriends.add(friendKey);
      const doneButton = afterTap.nodes.find(node =>
        [node.text, node.desc].some(value => /^done$/i.test(value.trim())) &&
        node.bounds[2] > node.bounds[0] &&
        node.bounds[3] > node.bounds[1],
      );
      if (doneButton) {
        context.onLog(`Add Friends: an unexpected profile sheet opened for ${friendName}; closing it through its live Done control once and stopping without retrying.`);
        await tapNode(context, doneButton, `close unexpected profile sheet after All Contacts Add for ${friendName}`, 0, true);
        await context.sleep(350, "exact");
        const recovered = await dump(context.serial);
        context.onLog(isAllContactsList(recovered.nodes)
          ? `Add Friends: All Contacts list restored after closing the unexpected profile sheet; ${friendName} was not counted.`
          : `Add Friends: could not confirm the All Contacts list after closing the unexpected profile sheet; ${friendName} was not counted.`);
      } else {
        context.onLog(`Add Friends stopped: an unexpected profile sheet opened for ${friendName}, with no live Done control exposed; no retry or further Add tap will be sent.`);
      }
      break;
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
      needsSuggestionSectionReveal = true;
      if (recoveries >= 3) {
        attemptedFriends.add(friendKey);
        context.onLog(`Add Friends: skipping ${friendName} after three interrupted attempts and continuing with other available friends.`);
      }
      continue;
    }
    if (
      addTargetInAllContacts &&
      !isAllContactsList(afterTap.nodes)
    ) {
      if (reservationKey !== null) releaseFriendReservation(reservationKey);
      attemptedFriends.add(friendKey);
      context.onLog(
        `Add Friends stopped: the All Contacts page could not be confirmed after tapping ${friendName}; no success was counted and no further Add tap will be sent.`,
      );
      break;
    }
    if (addTargetInAllContacts &&
        findAddCandidates(afterTap.nodes).candidates.some(candidate => candidate.friendKey === friendKey)) {
      context.onLog(
        `Add Friends: ${friendName}'s row still shows Add after the dispatched tap; ` +
        `counting this single action without retrying or assuming the row disappeared.`,
      );
    }
    attemptedFriends.add(friendKey);
    recoveryAttempts.delete(friendKey);
    added++;
    dailyAddFriendsState(context, true);
    context.onMetric?.("snapchat_add_friends");
    try {
      if (reservationKey !== null) {
        finishFriendReservation(reservationKey, friendName);
      } else {
        recordAddedFriendName(friendName);
      }
    } catch {
      context.onLog(`Add Friends: ${friendName} was added, but could not be saved to the farm-wide name list.`);
    }
    context.onLog(`Add Friends: added ${friendName}; saved the display name to the farm-wide list.`);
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
        nodesWithAllContactsActionZones(afterAdd.nodes),
        screenWidth,
        screenHeight,
        friendName,
        "adding",
        undefined,
        expectedNextName,
        expectedTargetTop,
        priorHeadingBottom,
        addTargetInAllContacts,
      );
    if (!advanced && !addTargetInAllContacts) {
      context.onLog("Add Friends: could not confirm the next contact after Add; stopping this tool before another row can be selected.");
      await context.onAddFriendsStepComplete?.({ action: "add", friendName });
      break;
    }
    if (!advanced && addTargetInAllContacts && !context.isAborted()) {
      context.onLog(
        `Add Friends stopped: the All Contacts swipe after adding ${friendName} could not verify ` +
        `the exact next contact's position; no other row will be tapped.`,
      );
      await context.onAddFriendsStepComplete?.({ action: "add", friendName });
      break;
    }
    if (addTargetInAllContacts && expectedNextName) {
      verifiedNextAllContactsTarget = {
        friendKey: normalizeFriendDisplayName(expectedNextName),
        friendName: expectedNextName,
      };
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
  const result = added === requested
    ? `${added} ${added === 1 ? "friend" : "friends"} added`
    : `${added} ${added === 1 ? "friend" : "friends"} added; ${
      noMoreAvailable ? "no more available" : context.isAborted() ? "cycle stopped" : `stopped before the target of ${requested}`
    }`;
  logAction(context, result);
  return true;
}
