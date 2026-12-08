import type { SnapchatContext, SnapchatRunnableToolKey } from "./context";
import { timeStartupPhase } from "../../../diagnostics/startupTiming";
import { closeAddFriendsPanel } from "./navigation/closeAddFriendsPanel";
import { ensureSnapchatAccount } from "./navigation/ensureSnapchatAccount";
import { dismissSnapchatStartupPopup } from "./navigation/dismissNotificationPermission";
import { returnToCameraBeforeNextTool } from "./navigation/returnToCamera";
import { runAcceptFriends } from "./tools/acceptFriends";
import { runAddFriends } from "./tools/addFriends";
import { runReplyUnreadChats } from "./tools/replyUnreadChats";
import { runUploadSnap, type UploadSnapResult } from "./tools/uploadSnap";
import { runUploadVideo, type UploadVideoResult } from "./tools/uploadVideo";
import { runViewSnaps } from "./tools/viewSnaps";
import { runViewSpotlights } from "./tools/viewSpotlights";
import { withSnapchatContext } from "./runtime";

type SnapchatToolEntry = {
  key: SnapchatRunnableToolKey;
  name: string;
  settings: {
    enabled: boolean;
    activatePctMin: number;
    activatePctMax: number;
    directoryPath?: string;
  };
  run: () => Promise<void | UploadSnapResult | UploadVideoResult | boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked">;
};

function formatFriendCooldownTime(timestamp: number): string {
  const date = new Date(timestamp);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}-${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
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

  const accountConfirmed = await timeStartupPhase(context.serial, "snapchat-account-verification", () => ensureSnapchatAccount(context, startupPopupResult === "tapped"));
  context.onLog(`Snapchat account verification result: ${accountConfirmed ? "confirmed" : "not-confirmed"}; target=@${context.targetUsername?.trim() || "missing"}.`);
  if (!accountConfirmed) {
    context.onLog("Snapchat tool dispatcher skipped because the configured slot account was not confirmed.");
    return;
  }

  const toolList: SnapchatToolEntry[] = [
    { key: "uploadSnap", name: "Upload a Snap", settings: context.tools.uploadSnap, run: () => runUploadSnap(context) },
    { key: "uploadVideo", name: "Upload a Video", settings: context.tools.uploadVideo, run: () => runUploadVideo(context) },
    { key: "addFriends", name: "Add Friends", settings: context.tools.addFriends, run: () => runAddFriends(context) },
    { key: "acceptFriends", name: "Accept Friends", settings: context.tools.acceptFriends, run: () => runAcceptFriends(context) },
    { key: "replyUnreadChats", name: "Reply to Unread Chats", settings: context.tools.replyUnreadChats, run: () => runReplyUnreadChats(context) },
    { key: "viewStories", name: "View Spotlights", settings: context.tools.viewStories, run: () => runViewSpotlights(context) },
    { key: "viewSnaps", name: "View Snaps", settings: context.tools.viewSnaps, run: () => runViewSnaps(context) },
  ];

  let friendRequestCooldownTriggered = false;
  const getFriendRequestCooldownUntil = async () =>
    await context.getFriendRequestCooldownUntil?.().catch(() => null) ?? null;
  const initialFriendCooldownUntil = await getFriendRequestCooldownUntil();
  if (initialFriendCooldownUntil) {
    context.onLog(
      `Snapchat: Add Friends and Accept Friends are paused by the 3-hour cooldown until ${formatFriendCooldownTime(initialFriendCooldownUntil)}.`,
    );
  }

  const orderedTools = toolList.filter(tool => {
    if (!tool.settings.enabled) {
      context.onLog(`Snapchat: ${tool.name} skipped because its saved setting is disabled.`);
      return false;
    }
    if (
      initialFriendCooldownUntil &&
      (tool.name === "Add Friends" || tool.name === "Accept Friends")
    ) return false;
    if (
      (tool.name === "Upload a Snap" || tool.name === "Upload a Video") &&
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

  if (context.tools.shuffleToolOrder) {
    for (let index = orderedTools.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [orderedTools[index], orderedTools[swapIndex]] = [orderedTools[swapIndex], orderedTools[index]];
    }
    context.onLog(`Snapchat tool order shuffled: ${orderedTools.length ? orderedTools.map(tool => tool.name).join(" → ") : "(no tools activated)"}`);
  }

  for (let index = 0; index < orderedTools.length; index++) {
    const tool = orderedTools[index];
    if (context.isAborted()) return;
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
    if (tool.name === "Add Friends" || tool.name === "Accept Friends") {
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
    let result: void | UploadSnapResult | UploadVideoResult | boolean | "friend-request-cooldown" | "friend-request-cooldown-blocked" = undefined;
    let failureReason: string | null = null;
    try {
      result = await tool.run();
    } catch (error) {
      failureReason = error instanceof Error ? error.message : String(error);
    }
    if (result === "friend-request-cooldown") {
      friendRequestCooldownTriggered = true;
    }
    if (result === "friend-request-cooldown-blocked") {
      context.onLog("Snapchat tools stopped because the friend-request limit dialog could not be safely cleared.");
      return;
    }
    if (result === "failed") {
      failureReason ??= "the tool reported a failure; see its preceding log entry for details";
    }
    if (failureReason) {
      context.onLog(`Snapchat: ${tool.name} failed (${failureReason}).`);
      if (context.isAborted()) return;
      await restoreCameraOrContinue(context, tool.name, index < orderedTools.length - 1);
      continue;
    }
    if (
      (tool.name === "Add Friends" || tool.name === "Accept Friends") &&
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
        await restoreCameraOrContinue(context, tool.name, index < orderedTools.length - 1);
        continue;
      }
    }
    if (
      tool.name === "Reply to Unread Chats" &&
      index < orderedTools.length - 1 &&
      !context.isAborted()
    ) {
      await restoreCameraOrContinue(context, tool.name, true);
    }
    if (
      index < orderedTools.length - 1 &&
      (tool.name === "View Spotlights" || tool.name === "View Snaps")
    ) {
      if (context.isAborted()) return;
      await restoreCameraOrContinue(context, tool.name, true);
    }
  }
}
