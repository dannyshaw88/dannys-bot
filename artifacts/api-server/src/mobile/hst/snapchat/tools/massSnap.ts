import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { prepareMassSnapEditor } from "../navigation/massSnapSnapEditor";
import {
  MASS_SNAP_MAX_RECIPIENTS,
  selectMassSnapRecipients,
  type MassSnapRecipientsResult,
} from "../navigation/massSnapRecipients";
import { dailyMassSnapState } from "./massSnapDailyLimit";
import {
  center,
  dump,
  logAction,
  randomCount,
  shortResourceId,
  tapNode,
  waitForSnapchatPageSettle,
} from "../runtime";

export type MassSnapResult = "not-started" | "completed" | "failed";

const normalize = (value: string) =>
  value.trim().toLowerCase().replace(/[·•–—-]/g, " ").replace(/\s+/g, " ");

function findLabeledControl(nodes: UiNode[], label: string): UiNode | undefined {
  const wanted = normalize(label);
  const labelNode = nodes.find(node =>
    normalize(node.text) === wanted || normalize(node.desc) === wanted,
  );
  if (!labelNode || labelNode.clickable) return labelNode;
  const point = center(labelNode);
  return nodes
    .filter(node =>
      node.clickable &&
      point.x >= node.bounds[0] && point.x <= node.bounds[2] &&
      point.y >= node.bounds[1] && point.y <= node.bounds[3],
    )
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0] ?? labelNode;
}

function isCameraReady(state: UiState): boolean {
  return state.nodes.some(node =>
    shortResourceId(node) === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  );
}

function isLocationDenyLabel(value: string): boolean {
  const normalized = value.trim().replace(/[‘’]/g, "'").replace(/\s+/g, " ").toLowerCase();
  return normalized === "don't allow" || normalized === "dont allow";
}

function hasLocationPermissionPrompt(state: UiState): boolean {
  const visibleNodes = state.nodes.filter(node => node.visibleToUser !== false);
  const visibleText = visibleNodes.map(node => `${node.text} ${node.desc}`).join(" ");
  const hasLocationRequest = /snapchat\s+wants\s+to\s+use\s+your\s+location/i.test(visibleText);
  const hasDenyButton = visibleNodes.some(node =>
    [node.text, node.desc].some(isLocationDenyLabel),
  );
  return hasLocationRequest && hasDenyButton;
}

function findLocationDenyButton(nodes: UiNode[]): UiNode | undefined {
  const visibleNodes = nodes.filter(node => node.visibleToUser !== false);
  const labelNode = visibleNodes.find(node => [node.text, node.desc].some(isLocationDenyLabel));
  if (!labelNode || labelNode.clickable) return labelNode;
  const point = center(labelNode);
  return visibleNodes
    .filter(node =>
      node.clickable &&
      point.x >= node.bounds[0] && point.x <= node.bounds[2] &&
      point.y >= node.bounds[1] && point.y <= node.bounds[3],
    )
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0] ?? labelNode;
}

async function dismissLocationPermissionIfPresent(
  context: SnapchatContext,
  state: UiState,
): Promise<UiState | null> {
  if (!hasLocationPermissionPrompt(state)) return state;
  const denyButton = findLocationDenyButton(state.nodes);
  if (!denyButton) {
    context.onLog("Mass Snap stopped: Snapchat's location prompt was visible without its live Don't Allow control.");
    return null;
  }
  context.onLog("Mass Snap: Snapchat's location prompt was visible; tapping its live Don't Allow control.");
  if (!await tapNode(context, denyButton, "deny Snapchat location permission for Mass Snap", 250, true)) {
    return null;
  }
  const freshState = await dump(context.serial);
  if (hasLocationPermissionPrompt(freshState)) {
    context.onLog("Mass Snap stopped: Snapchat's location prompt remained after the single Don't Allow tap.");
    return null;
  }
  context.onLog("Mass Snap: the location prompt cleared after Don't Allow.");
  return freshState;
}

async function openCamera(context: SnapchatContext): Promise<UiState | null> {
  let state: UiState | null = await dump(context.serial);
  state = await dismissLocationPermissionIfPresent(context, state);
  if (!state) return null;
  if (isCameraReady(state)) return state;
  const cameraTab = state.nodes.find(node =>
    node.clickable && shortResourceId(node) === "ngs_camera_icon_container",
  );
  if (!cameraTab || !await tapNode(context, cameraTab, "open Camera for Mass Snap", 0, true, "Snapchat Camera")) {
    context.onLog("Mass Snap stopped: Snapchat's live Camera tab was not available.");
    return null;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap Camera");
  for (let read = 0; read < 10 && !context.isAborted(); read++) {
    state = await dump(context.serial);
    state = await dismissLocationPermissionIfPresent(context, state);
    if (!state) return null;
    if (isCameraReady(state)) return state;
    if (read < 9) await context.sleep(500, "exact");
  }
  context.onLog("Mass Snap stopped: Camera did not expose its live shutter.");
  return null;
}

async function captureMassSnapPhoto(context: SnapchatContext): Promise<boolean> {
  const state = await openCamera(context);
  if (!state) return false;
  const shutter = state.nodes.find(node =>
    shortResourceId(node) === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  );
  if (!shutter) {
    context.onLog("Mass Snap stopped: the live Camera shutter was not exposed.");
    return false;
  }
  if (!await tapNode(context, shutter, "take a Mass Snap photo with Snapchat Camera", 0, true, "Snapchat photo editor")) {
    return false;
  }
  const capturedAt = Date.now();
  context.onLog("Mass Snap: took a photo using Snapchat's live Camera.");
  const editorState = await dump(context.serial);
  if (!await dismissLocationPermissionIfPresent(context, editorState)) return false;
  const remainingCaptureWait = Math.max(0, 5_000 - (Date.now() - capturedAt));
  if (remainingCaptureWait > 0) await context.sleep(remainingCaptureWait, "exact");
  if (context.isAborted()) return false;
  context.onLog("Mass Snap: waited 5 seconds after capture before using the enabled editor control.");
  return true;
}

async function openSendTo(context: SnapchatContext, options: {
  addLink: boolean;
  linkUrl: string;
  linkCardDragPixels: number | null;
  caption: string;
}): Promise<boolean> {
  let state = await dump(context.serial);
  if (!findLabeledControl(state.nodes, "Send To")) {
    context.onLog("Mass Snap stopped: the image editor did not expose its live Send To control.");
    return false;
  }
  if (!await prepareMassSnapEditor(context, options)) return false;
  state = await dump(context.serial);
  const sendTo = findLabeledControl(state.nodes, "Send To");
  if (!sendTo) {
    context.onLog("Mass Snap stopped: the live Send To control was missing after editing the Snap.");
    return false;
  }
  if (!await tapNode(context, sendTo, "open Send To for Mass Snap", 0, true, "Snapchat Send To list")) {
    return false;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap Send To");
  return true;
}

async function sendMassSnapToRecipients(context: SnapchatContext): Promise<MassSnapRecipientsResult> {
  return selectMassSnapRecipients(context);
}

async function returnFromSentMassSnap(context: SnapchatContext, terminalLabelReached: boolean): Promise<void> {
  if (!terminalLabelReached) {
    context.onLog("Mass Snap: recipient boundary was not confirmed; using one Android Back press and not sending more.");
    try {
      await android.keyevent(context.serial, 4);
      context.onLog("Mass Snap: Android Back press 1/1 sent.");
    } catch (error) {
      context.onLog(`Mass Snap: Android Back press failed (${error instanceof Error ? error.message : "unknown error"}).`);
    }
    await context.sleep(2_500, "exact");
    return;
  }
  context.onLog("Mass Snap: allowing Send to settle, then pressing Android Back three times with a pause.");
  for (let press = 1; press <= 3; press++) {
    try {
      await android.keyevent(context.serial, 4);
      context.onLog(`Mass Snap: Android Back press ${press}/3 sent.`);
    } catch (error) {
      context.onLog(`Mass Snap: Android Back press ${press}/3 failed (${error instanceof Error ? error.message : "unknown error"}).`);
    }
    if (press < 3) await context.sleep(2_500, "exact");
    else await context.sleep(2_000, "exact");
  }
}

export async function runMassSnap(context: SnapchatContext): Promise<MassSnapResult> {
  const settings = context.tools.massSnap;
  if (!settings.enabled) return "not-started";
  if (settings.addLink && !settings.linkUrl.trim()) {
    context.onLog("Mass Snap skipped: Add a link is enabled but its URL is empty.");
    return "not-started";
  }

  const planned = randomCount(settings.min, settings.max);
  let requested = planned;
  if (settings.maxMassSnapsEnabled) {
    const day = dailyMassSnapState(context);
    context.onLog(`Mass Snap: Max Mass Snaps/Day ${day.count}/${day.limit} for ${day.date}.`);
    if (day.limit !== null && day.count >= day.limit) {
      logAction(context, `Mass Snap skipped: daily maximum reached (${day.count}/${day.limit}); resumes next day.`);
      return "not-started";
    }
    if (day.limit !== null) requested = Math.min(planned, day.limit - day.count);
    if (requested < planned) {
      context.onLog(
        `Mass Snap: reducing this run from ${planned} to ${requested} Snap(s) to stay within today's selected daily maximum.`,
      );
    }
  }
  let sent = 0;
  let failed = false;
  context.onLog(
    `Mass Snap: preparing ${requested} camera photo(s); 200 is the per-send batch size, not the total. Selection continues through the live list to (Me)/My AI, with the existing ${MASS_SNAP_MAX_RECIPIENTS}-recipient ceiling.`,
  );
  try {
    for (let index = 0; index < requested; index++) {
      if (context.isAborted()) return "failed";
      if (settings.maxMassSnapsEnabled) {
        const day = dailyMassSnapState(context);
        if (day.limit !== null && day.count >= day.limit) {
          context.onLog(`Mass Snap stopped at today's maximum (${day.count}/${day.limit}); no additional photo was captured.`);
          break;
        }
      }
      if (context.getToolEnabled) {
        let enabled: boolean | null = null;
        try { enabled = await context.getToolEnabled("massSnap"); } catch { enabled = null; }
        if (enabled !== true) {
          context.onLog(enabled === false
            ? "Mass Snap stopped because its setting was switched off during the run."
            : "Mass Snap stopped because its live setting could not be verified.");
          return sent ? "failed" : "not-started";
        }
      }
      let sentThisSnap = false;
      logAction(context, `Mass Snap ${index + 1}/${requested}`);
      try {
        if (!await captureMassSnapPhoto(context)) {
          failed = true;
          break;
        }
        if (!await openSendTo(context, {
          addLink: settings.addLink,
          linkUrl: settings.linkUrl,
          linkCardDragPixels: settings.linkCardDragPixels,
          caption: settings.caption,
        })) {
          failed = true;
          break;
        }
        const recipients = await sendMassSnapToRecipients(context);
        if (recipients.submittedAny) {
          sentThisSnap = true;
          sent++;
          const dailyState = dailyMassSnapState(context, true);
          if (settings.maxMassSnapsEnabled) {
            context.onLog(
              `Mass Snap: daily sends now ${dailyState.count}/${dailyState.limit ?? "unlimited"} for ${dailyState.date}.`,
            );
          }
          context.onMetric?.("snapchat_uploads");
          context.onMetric?.("snapchat_mass_snaps");
          context.onLog("Mass Snap: submitted the camera-captured photo to the confirmed recipient batch(es).");
        }
        if (!recipients.success) {
          if (recipients.submittedAny) {
            context.onLog("Mass Snap stopped after a partial recipient run; the submitted batch was counted.");
          }
          failed = true;
          break;
        }
        if (!recipients.submittedAny) {
          context.onLog("Mass Snap stopped: no recipient batch was submitted.");
          failed = true;
          break;
        }
        await waitForSnapchatPageSettle(context, "Mass Snap sent");
        await returnFromSentMassSnap(context, recipients.terminalLabelReached);
      } catch (error) {
        context.onLog(`Mass Snap stopped: ${error instanceof Error ? error.message : "camera capture or sending failed"}.`);
        failed = true;
      } finally {
        logAction(context, sentThisSnap
          ? `1 Mass Snap sent (${index + 1}/${requested})`
          : "0 Mass Snaps sent; this camera photo was not submitted");
      }
      if (failed || context.isAborted()) break;
    }
  } catch (error) {
    context.onLog(`Mass Snap stopped: ${error instanceof Error ? error.message : "the camera capture failed"}.`);
    failed = true;
  }
  context.onLog(`Mass Snap: ${sent}/${requested} Snap(s) submitted.`);
  return failed || sent !== requested ? "failed" : "completed";
}
