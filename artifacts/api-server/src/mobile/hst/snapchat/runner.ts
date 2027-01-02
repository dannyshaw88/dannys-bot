import type { SnapchatAddFriendsCycleState, SnapchatContext } from "./context";
import { timeStartupPhase } from "../../../diagnostics/startupTiming";
import { closeAddFriendsPanel } from "./navigation/closeAddFriendsPanel";
import { ensureSnapchatAccount } from "./navigation/ensureSnapchatAccount";
import { dismissSnapchatStartupPopup } from "./navigation/dismissNotificationPermission";
import { returnToCameraBeforeNextTool } from "./navigation/returnToCamera";
import { runAddFriends } from "./tools/addFriends";
import { runReplyUnreadChats } from "./tools/replyUnreadChats";
import { runUploadSnap, type UploadSnapResult } from "./tools/uploadSnap";
import { runUploadVideo, type UploadVideoResult } from "./tools/uploadVideo";
import { runMassSnap, type MassSnapResult } from "./tools/massSnap";
import { runViewSnaps } from "./tools/viewSnaps";
import { runViewSpotlights } from "./tools/viewSpotlights";
import { runViewDiscover } from "./tools/viewDiscover";
import { dailyAddFriendsState } from "./tools/addFriendsDailyLimit";
import { logAction, randomCount, withSnapchatContext } from "./runtime";
import {
  getWeeklyScheduledDays,
  SNAPCHAT_WEEKDAYS,
  type SnapchatWeekday,
  type SnapchatWeeklyToolKey,
} from "./weeklySchedule";

type SnapchatToolEntry = {
  kind: "tool";
  key: SnapchatWeeklyToolKey;
  name: string;
  settings: {
    enabled: boolean;
    activatePctMin: number;
    activatePctMax: number;
    directoryPath?: string;
    daysOfWeek: number[];
    randomizeDays: boolean;
  };
  run: () => Promise<void | UploadSnapResult | UploadVideoResult | MassSnapResult | boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked">;
};

type SnapchatAccountCheckEntry = {
  kind: "account-check";
  name: "Verify Snapchat account";
  run: () => Promise<boolean>;
};

type SnapchatCycleEntry = SnapchatToolEntry | SnapchatAccountCheckEntry;

function formatFriendCooldownTime(timestamp: number): string {
  const date = new Date(timestamp);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}-${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
}

function randomPositivePartition(total: number, count: number): number[] {
  if (count <= 1) return [total];
  const cutCount = count - 1;
  const populationSize = total - 1;
  const selected = new Set<number>();
  for (let index = populationSize - cutCount; index < populationSize; index++) {
    const candidate = Math.floor(Math.random() * (index + 1));
    selected.add(selected.has(candidate) ? index : candidate);
  }
  const boundaries = [...selected].map(cut => cut + 1).sort((a, b) => a - b);
  const points = [0, ...boundaries, total];
  return points.slice(1).map((point, index) => point - points[index]);
}

function randomDistinctPositions(positions: number[], count: number): number[] {
  const shuffled = [...positions];
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
  }
  return shuffled.slice(0, count).sort((a, b) => a - b);
}

function splitAddFriendsSessions(
  entries: SnapchatCycleEntry[],
  context: SnapchatContext,
): { entries: SnapchatCycleEntry[]; cycleState?: SnapchatAddFriendsCycleState } {
  if (!context.tools.addFriends.splitAdds) return { entries };
  const addFriendsIndex = entries.findIndex(entry => entry.kind === "tool" && entry.key === "addFriends");
  if (addFriendsIndex < 0) return { entries };
  const totalTarget = randomCount(context.tools.addFriends.min, context.tools.addFriends.max);
  const addFriendsEntry = entries[addFriendsIndex];
  if (addFriendsEntry.kind !== "tool") return { entries };

  const remainingEntries = entries.filter((_, index) => index !== addFriendsIndex);
  const accountCheckIndex = remainingEntries.findIndex(entry => entry.kind === "account-check");
  const addFriendsWasBeforeAccountCheck = addFriendsIndex < accountCheckIndex;
  const sideStart = addFriendsWasBeforeAccountCheck ? 0 : accountCheckIndex + 1;
  const sideEnd = addFriendsWasBeforeAccountCheck ? accountCheckIndex : remainingEntries.length;
  const otherToolCount = remainingEntries
    .slice(sideStart, sideEnd)
    .filter(entry => entry.kind === "tool").length;
  const maxSessions = Math.min(totalTarget, Math.max(1, otherToolCount));
  const sessionCount = totalTarget > 0
    ? 1 + Math.floor(Math.random() * maxSessions)
    : 0;
  if (sessionCount === 0) {
    context.onLog("Snapchat Split Adds: the selected total is 0; no Add Friends sessions were scheduled.");
    return { entries: remainingEntries };
  }

  const quotas = randomPositivePartition(totalTarget, sessionCount);
  const availableGaps = Array.from(
    { length: sideEnd - sideStart + 1 },
    (_, index) => sideStart + index,
  );
  const sessionPositions = randomDistinctPositions(availableGaps, sessionCount);
  const cycleState: SnapchatAddFriendsCycleState = {
    totalTarget,
    addedCount: 0,
    processedFriendKeys: new Set<string>(),
  };
  let carryOver = 0;
  const sessionsByPosition = new Map<number, SnapchatToolEntry[]>();
  sessionPositions.forEach((position, index) => {
    const quota = quotas[index];
    const sessionName = `Add Friends session ${index + 1}/${sessionCount} (target ${quota})`;
    const session: SnapchatToolEntry = {
      ...addFriendsEntry,
      name: sessionName,
      run: async () => {
        const requested = Math.min(
          cycleState.totalTarget - cycleState.addedCount,
          quota + carryOver,
        );
        carryOver = 0;
        const before = cycleState.addedCount;
        try {
          return await runAddFriends(context, requested, cycleState);
        } finally {
          const actual = cycleState.addedCount - before;
          carryOver = Math.max(0, requested - actual);
          context.onLog(
            `Snapchat Split Adds: ${sessionName} requested ${requested}, added ${actual}; ` +
            `${cycleState.addedCount}/${cycleState.totalTarget} added this execution.`,
          );
        }
      },
    };
    const atPosition = sessionsByPosition.get(position) ?? [];
    atPosition.push(session);
    sessionsByPosition.set(position, atPosition);
  });

  const expandedEntries: SnapchatCycleEntry[] = [];
  for (let position = 0; position <= remainingEntries.length; position++) {
    expandedEntries.push(...(sessionsByPosition.get(position) ?? []));
    if (position < remainingEntries.length) expandedEntries.push(remainingEntries[position]);
  }
  context.onLog(
    `Snapchat Split Adds: ${totalTarget} total Add(s) divided into ${quotas.join(" + ")} across ` +
    `${sessionCount} session(s), positioned on the same side of account verification.`,
  );
  return { entries: expandedEntries, cycleState };
}

async function restoreCameraBeforeNextTool(
  context: SnapchatContext,
  toolName: string,
): Promise<boolean> {
  try {
    if (await returnToCameraBeforeNextTool(context)) return true;
  } catch (error) {
    context.onLog(
      `Snapchat: could not restore Camera after ${toolName} (${error instanceof Error ? error.message : String(error)}).`,
    );
    return false;
  }
  context.onLog(`Snapchat: Camera could not be restored after ${toolName}.`);
  return false;
}

async function restoreCameraOrContinue(
  context: SnapchatContext,
  toolName: string,
  hasNextTool: boolean,
): Promise<void> {
  if (!hasNextTool) return;
  if (await restoreCameraBeforeNextTool(context, toolName)) return;
  context.onLog(
    `Snapchat: continuing with scheduled tools after ${toolName}; each next tool must confirm its own live controls before acting.`,
  );
}

export async function runSnapchatTools(context: SnapchatContext): Promise<void> {
  return withSnapchatContext(context, () => runSnapchatToolsInContext(context));
}

async function runSnapchatToolsInContext(context: SnapchatContext): Promise<void> {
  const startupPopupResult = await timeStartupPhase(context.serial, "snapchat-startup-popup", () => dismissSnapchatStartupPopup(context));
  if (startupPopupResult === "aborted") {
    if (!context.isAborted()) context.onLog("Snapchat tool dispatcher skipped because startup popup handling was interrupted.");
    return;
  }
  if (startupPopupResult === "tapped") {
    context.onLog("Snapchat startup: waiting for Camera navigation to settle after dismissing the notification prompt.");
    await context.sleep(1_000, "exact");
    if (context.isAborted()) return;
  }

  const toolList: SnapchatToolEntry[] = [
    { kind: "tool", key: "uploadSnap", name: "Upload a Snap", settings: context.tools.uploadSnap, run: () => runUploadSnap(context) },
    { kind: "tool", key: "uploadVideo", name: "Upload a Video", settings: context.tools.uploadVideo, run: () => runUploadVideo(context) },
    { kind: "tool", key: "massSnap", name: "Mass Snap", settings: context.tools.massSnap, run: () => runMassSnap(context) },
    { kind: "tool", key: "addFriends", name: "Add Friends", settings: context.tools.addFriends, run: () => runAddFriends(context) },
    { kind: "tool", key: "replyUnreadChats", name: "Reply to Unread Chats", settings: context.tools.replyUnreadChats, run: () => runReplyUnreadChats(context) },
    { kind: "tool", key: "viewStories", name: "View Spotlights", settings: context.tools.viewStories, run: () => runViewSpotlights(context) },
    { kind: "tool", key: "viewDiscover", name: "View Discover", settings: context.tools.viewDiscover, run: () => runViewDiscover(context) },
    { kind: "tool", key: "viewSnaps", name: "View Snaps", settings: context.tools.viewSnaps, run: () => runViewSnaps(context) },
  ];

  const addFriendsDailyState = context.tools.addFriends.enabled &&
      context.tools.addFriends.maxFollowsEnabled
    ? dailyAddFriendsState(context)
    : null;
  const addFriendsDailyLimitReached = addFriendsDailyState !== null &&
    addFriendsDailyState.limit !== null &&
    addFriendsDailyState.count >= addFriendsDailyState.limit;
  if (addFriendsDailyLimitReached && addFriendsDailyState) {
    const message =
      `Add Friends skipped before launch: daily Max Follows reached ` +
      `(${addFriendsDailyState.count}/${addFriendsDailyState.limit}); resumes next day.`;
    context.onLog(`Snapchat: ${message}`);
    logAction(context, message);
  }

  let friendRequestCooldownTriggered = false;
  const getFriendRequestCooldownUntil = async () =>
    await context.getFriendRequestCooldownUntil?.().catch(() => null) ?? null;
  const initialFriendCooldownUntil = await getFriendRequestCooldownUntil();
  if (initialFriendCooldownUntil) {
    context.onLog(
      `Snapchat: Add Friends is paused by the 3-hour cooldown until ${formatFriendCooldownTime(initialFriendCooldownUntil)}.`,
    );
  }

  const orderedTools = toolList.filter(tool => {
    if (!tool.settings.enabled) {
      context.onLog(`Snapchat: ${tool.name} skipped because its saved setting is disabled.`);
      return false;
    }
    if (tool.key === "addFriends" && addFriendsDailyLimitReached) return false;
    if (
      initialFriendCooldownUntil &&
      tool.name === "Add Friends"
    ) return false;
    if (
      (tool.key === "uploadSnap" || tool.key === "uploadVideo") &&
      !tool.settings.directoryPath?.trim()
    ) return false;
    const min = Math.max(0, Math.min(100, Math.round(tool.settings.activatePctMin)));
    const max = Math.max(0, Math.min(100, Math.round(tool.settings.activatePctMax)));
    const low = Math.min(min, max);
    const high = Math.max(min, max);
    const chance = Math.round(low + Math.random() * (high - low));
    const activated = Math.random() * 100 < chance;
    context.onLog(`[Snapchat activation] ${tool.name}: ${activated ? "activated" : "skipped"} (${chance}%)`);
    return activated;
  });

  const accountCheck: SnapchatAccountCheckEntry = {
    kind: "account-check",
    name: "Verify Snapchat account",
    run: () =>
      timeStartupPhase(
        context.serial,
        "snapchat-account-verification",
        () => ensureSnapchatAccount(context, startupPopupResult === "tapped"),
      ),
  };
  let orderedEntries: SnapchatCycleEntry[] = [...orderedTools, accountCheck];
  if (context.tools.shuffleToolOrder) {
    for (let index = orderedEntries.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [orderedEntries[index], orderedEntries[swapIndex]] = [orderedEntries[swapIndex], orderedEntries[index]];
    }
  }
  const splitAdds = splitAddFriendsSessions(orderedEntries, context);
  orderedEntries = splitAdds.entries;
  const splitCycleState = splitAdds.cycleState;
  context.onLog(context.tools.shuffleToolOrder
    ? `Snapchat tool order shuffled: ${orderedEntries.map(entry => entry.name).join(" → ")}`
    : `Snapchat tool order: scheduled tools first, account verification last (${orderedEntries.map(entry => entry.name).join(" → ")}).`);
  const hasNextToolAfter = (index: number) =>
    orderedEntries.slice(index + 1).some(entry => entry.kind === "tool");
  let stopFurtherTools = false;

  for (let index = 0; index < orderedEntries.length; index++) {
    const entry = orderedEntries[index];
    if (context.isAborted()) return;
    if (entry.kind === "account-check") {
      const accountConfirmed = await entry.run();
      context.onLog(`Snapchat account verification result: ${accountConfirmed ? "confirmed" : "not-confirmed"}; target=@${context.targetUsername?.trim() || "missing"}.`);
      if (!accountConfirmed) {
        const remainingTools = orderedEntries
          .slice(index + 1)
          .filter((remaining): remaining is SnapchatToolEntry => remaining.kind === "tool")
          .map(remaining => remaining.name);
        context.onLog(remainingTools.length
          ? `Snapchat account check failed; remaining tools were not started: ${remainingTools.join(", ")}.`
          : "Snapchat account check failed after its scheduled position; no tools remained after it.");
        return;
      }
      continue;
    }

    if (stopFurtherTools) {
      context.onLog(`Snapchat: ${entry.name} skipped because an earlier tool stopped the remaining tools.`);
      continue;
    }

    const tool = entry;
    if (context.getToolEnabled) {
      let latestEnabled: boolean | null = null;
      try {
        latestEnabled = await context.getToolEnabled(tool.key);
      } catch {
        latestEnabled = null;
      }
      if (latestEnabled !== true) {
        context.onLog(latestEnabled === false
          ? `Snapchat: ${tool.name} skipped because its setting was switched off before dispatch.`
          : `Snapchat: ${tool.name} skipped because its current setting could not be verified.`);
        continue;
      }
    }
    const now = new Date();
    const slotIdentity = context.slotId?.trim() ||
      `${context.serial}:${context.slotIdx ?? "default-slot"}`;
    const scheduledDays = getWeeklyScheduledDays(
      tool.settings,
      tool.key,
      slotIdentity,
      now,
    );
    const today = now.getDay() as SnapchatWeekday;
    const scheduledNames = scheduledDays.map(day => SNAPCHAT_WEEKDAYS[day]);
    if (!scheduledDays.includes(today)) {
      context.onLog(
        `Snapchat: ${tool.name} skipped; ${SNAPCHAT_WEEKDAYS[today]} is not scheduled` +
        ` (selected days: ${scheduledNames.join(", ") || "none"}).`,
      );
      continue;
    }
    if (tool.key === "addFriends") {
      if (splitCycleState && splitCycleState.addedCount >= splitCycleState.totalTarget) {
        context.onLog(`Snapchat: ${tool.name} skipped because the Split Adds total was already reached.`);
        continue;
      }
      if (friendRequestCooldownTriggered) {
        context.onLog(`Snapchat: ${tool.name} skipped because the 3-hour friend-request cooldown was triggered this cycle.`);
        continue;
      }
      const activeUntil = await getFriendRequestCooldownUntil();
      if (activeUntil) {
        context.onLog(
          `Snapchat: ${tool.name} skipped; the friend-request cooldown remains active until ${formatFriendCooldownTime(activeUntil)}.`,
        );
        continue;
      }
    }
    let result: void | UploadSnapResult | UploadVideoResult | MassSnapResult | boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked" = undefined;
    let failureReason: string | null = null;
    try {
      context.onLog(`Snapchat: starting ${tool.name}.`);
      result = await tool.run();
    } catch (error) {
      failureReason = error instanceof Error ? error.message : String(error);
    }
    if (result === "friend-request-cooldown") {
      friendRequestCooldownTriggered = true;
    }
    if (result === "friend-request-cooldown-blocked") {
      context.onLog("Snapchat tools stopped because the friend-request limit dialog could not be safely cleared.");
      stopFurtherTools = true;
      continue;
    }
    if (result === "failed") {
      failureReason ??= "the tool reported a failure; see its preceding log entry for details";
    }
    if (failureReason) {
      context.onLog(`Snapchat: ${tool.name} failed (${failureReason}).`);
      if (context.isAborted()) return;
      await restoreCameraOrContinue(context, tool.name, hasNextToolAfter(index));
      continue;
    }
    if (
      tool.key === "addFriends" &&
      result === true &&
      !context.isAborted()
    ) {
      let panelClosed = false;
      try {
        panelClosed = await closeAddFriendsPanel(context);
      } catch (error) {
        context.onLog(`Snapchat: could not close the completed friend list (${error instanceof Error ? error.message : String(error)}).`);
      }
      if (!panelClosed) {
        context.onLog(`Snapchat: trying to restore Camera after ${tool.name} finished.`);
        await restoreCameraOrContinue(context, tool.name, hasNextToolAfter(index));
        continue;
      }
    }
    if (
      tool.name === "Reply to Unread Chats" &&
      hasNextToolAfter(index) &&
      !context.isAborted()
    ) {
      await restoreCameraOrContinue(context, tool.name, true);
    }
    if (
      hasNextToolAfter(index) &&
      (tool.name === "View Spotlights" || tool.name === "View Discover" || tool.name === "View Snaps")
    ) {
      if (context.isAborted()) return;
      await restoreCameraOrContinue(context, tool.name, true);
    }
  }
}
