import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { applyMassSnapCrop, prepareMassSnapEditor } from "../navigation/massSnapSnapEditor";
import {
  MASS_SNAP_MAX_RECIPIENTS,
  type MassSnapRecipientsResult,
} from "../navigation/massSnapRecipients";
import { selectMassSnapRecipients } from "../navigation/massSnapRecipientSelection";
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
  ) && state.nodes.some(node =>
    shortResourceId(node) === "ngs_memories_icon" ||
    node.desc.trim().toLowerCase() === "memories",
  );
}

async function openCamera(context: SnapchatContext): Promise<UiState | null> {
  let state = await dump(context.serial);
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
    if (isCameraReady(state)) return state;
    if (read < 9) await context.sleep(500, "exact");
  }
  context.onLog("Mass Snap stopped: Camera did not expose its live shutter and Memories controls.");
  return null;
}

async function openMemories(context: SnapchatContext, state: UiState): Promise<boolean> {
  const shutter = state.nodes.find(node =>
    shortResourceId(node) === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  );
  if (!shutter) {
    context.onLog("Mass Snap stopped: the live Camera shutter was not exposed.");
    return false;
  }
  const memories = state.nodes.find(node => {
    const label = node.desc.trim().toLowerCase();
    const matches = shortResourceId(node) === "ngs_memories_icon" || label === "memories";
    return matches &&
      node.bounds[2] > node.bounds[0] &&
      node.bounds[3] > node.bounds[1] &&
      node.bounds[2] < shutter.bounds[0] &&
      center(node).y >= shutter.bounds[1] &&
      center(node).y <= shutter.bounds[3];
  });
  if (!memories) {
    context.onLog("Mass Snap stopped: the live Memories icon left of the shutter was not found.");
    return false;
  }
  if (!await tapNode(context, memories, "open Snapchat Memories for Mass Snap", 0, true, "Snapchat Memories")) {
    return false;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap Memories");
  return true;
}

const MEDIA_LABEL_EXCLUSION =
  /^(?:camera roll|memories|snapchat|albums?|for you|my eyes only|stories|flashes|explore|all|select|done|back|close|search|cancel|okay|ok|new snap|camera|edit|share|send to)$/i;

type MediaTile = { node: UiNode; x: number; y: number; width: number; height: number };

function findTopLeftMediaTile(nodes: UiNode[], screenWidth: number, screenHeight: number): MediaTile | undefined {
  const tiles = nodes.flatMap(node => {
    const width = node.bounds[2] - node.bounds[0];
    const height = node.bounds[3] - node.bounds[1];
    if (width <= 0 || height <= 0 || node.bounds[1] < screenHeight * 0.12) return [];
    if (MEDIA_LABEL_EXCLUSION.test(`${node.text} ${node.desc}`.trim())) return [];
    const area = width * height;
    const screenArea = screenWidth * screenHeight;
    if (area < screenArea * 0.015 || area > screenArea * 0.4) return [];
    const ratio = width / height;
    if (ratio < 0.6 || ratio > 1.7) return [];
    return [{ node, x: center(node).x, y: center(node).y, width, height }];
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: MediaTile[][] = [];
  for (const tile of tiles) {
    const row = rows.find(group =>
      Math.abs(group[0].y - tile.y) <= Math.min(group[0].height, tile.height) * 0.5,
    );
    if (row) row.push(tile);
    else rows.push([tile]);
  }
  for (const row of rows) {
    if (row.length < 3) continue;
    row.sort((a, b) => a.x - b.x);
    const areas = row.map(tile => tile.width * tile.height);
    if (Math.max(...areas) > Math.min(...areas) * 2.5) continue;
    return row[0];
  }
  return undefined;
}

async function selectImage(context: SnapchatContext): Promise<boolean> {
  let state = await dump(context.serial);
  const cameraRoll = findLabeledControl(state.nodes, "Camera Roll");
  if (!cameraRoll || !await tapNode(context, cameraRoll, "open Camera Roll for Mass Snap", 0, true, "Snapchat Camera Roll")) {
    context.onLog("Mass Snap stopped: the live Camera Roll tab was not available.");
    return false;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap Camera Roll");
  state = await dump(context.serial);
  const { w, h } = await android.getScreenSizeAsync(context.serial);
  const tile = findTopLeftMediaTile(state.nodes, w, h);
  if (!tile) {
    context.onLog(`Mass Snap stopped: no confirmed Camera Roll thumbnail grid was visible on ${w}×${h}.`);
    return false;
  }
  context.onLog(
    `Mass Snap: selecting the top-left live Camera Roll tile at (${tile.x},${tile.y}) ` +
    `from its aligned thumbnail row; bounds=[${tile.node.bounds.join(",")}].`,
  );
  if (!await tapNode(context, tile.node, "select the top-left Mass Snap Camera Roll image", 0, true, "Snapchat image editor")) {
    return false;
  }
  return applyMassSnapCrop(context);
}

async function openSendTo(context: SnapchatContext, options: {
  addLink: boolean;
  linkUrl: string;
  linkCardDragPixels: number | null;
  caption: string;
}): Promise<boolean> {
  await waitForSnapchatPageSettle(context, "Mass Snap image editor after crop");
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
  if (!settings.enabled || !settings.directoryPath.trim()) return "not-started";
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
    `Mass Snap: preparing ${requested} Snap(s); recipient selection sends up to 200 people per batch, continues through the live list, stops at (Me)/My AI, and caps at ${MASS_SNAP_MAX_RECIPIENTS}.`,
  );
  try {
    for (let index = 0; index < requested; index++) {
      if (context.isAborted()) return "failed";
      if (settings.maxMassSnapsEnabled) {
        const day = dailyMassSnapState(context);
        if (day.limit !== null && day.count >= day.limit) {
          context.onLog(`Mass Snap stopped at today's maximum (${day.count}/${day.limit}); no additional Snap was staged.`);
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
      const fileName = await context.pickLocalFolderImage(context.serial, {
        folderPath: settings.directoryPath,
        random: settings.selectAtRandom,
        noRepeat: false,
        slotIdx: context.slotIdx,
        onLog: message => context.onLog(message.replace(/^Make a Post:/, "Mass Snap:")),
      });
      if (!fileName) {
        context.onLog("Mass Snap stopped: no image was available in its selected folder.");
        failed = true;
        break;
      }
      const localFile = context.path.join(settings.directoryPath, fileName);
      let devicePath = "";
      let sentThisImage = false;
      logAction(context, `Mass Snap ${index + 1}/${requested}`);
      try {
        context.onLog(`Mass Snap: staging "${fileName}" in the phone gallery.`);
        devicePath = await android.pushFileToDevice(
          context.serial,
          localFile,
          fileName,
          true,
          true,
          false,
          (stage, details = {}) => {
            const summary = Object.entries(details)
              .filter(([key]) => key !== "serial")
              .map(([key, value]) => `${key}=${typeof value === "string" ? value.replace(/\s+/g, " ").slice(0, 200) : JSON.stringify(value)}`)
              .join(" ");
            context.onLog(`Mass Snap media staging: ${stage}${summary ? ` ${summary}` : ""}`);
          },
        );
        await context.sleep(1_000, "exact");
        const camera = await openCamera(context);
        if (!camera || !await openMemories(context, camera) || !await selectImage(context)) {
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
        if (!recipients.success || !recipients.terminalLabelReached) {
          if (recipients.submittedAny) {
            context.onLog(
              "Mass Snap stopped before the live (Me)/My AI label; submitted batches remain partial and do not consume the daily maximum.",
            );
          } else {
            context.onLog("Mass Snap stopped before the live (Me)/My AI label; no complete recipient run was submitted.");
          }
          failed = true;
          break;
        }
        if (!recipients.submittedAny) {
          context.onLog("Mass Snap stopped: no recipient batch was submitted.");
          failed = true;
          break;
        }
        sentThisImage = true;
        sent++;
        const dailyState = dailyMassSnapState(context, true);
        if (settings.maxMassSnapsEnabled) {
          context.onLog(
            `Mass Snap: completed the recipient list through (Me)/My AI; daily sends now ${dailyState.count}/${dailyState.limit ?? "unlimited"} for ${dailyState.date}.`,
          );
        }
        context.onMetric?.("snapchat_uploads");
        context.onMetric?.("snapchat_mass_snaps");
        context.onLog(`Mass Snap: completed "${fileName}" through the live (Me)/My AI label.`);
        await waitForSnapchatPageSettle(context, "Mass Snap sent");
        await returnFromSentMassSnap(context, true);
      } catch (error) {
        context.onLog(`Mass Snap stopped: ${error instanceof Error ? error.message : "image staging or sending failed"}.`);
        failed = true;
        break;
      } finally {
        logAction(context, sentThisImage
          ? `1 Mass Snap sent (${index + 1}/${requested})`
          : "0 Mass Snaps sent; this image was not submitted");
        if (devicePath) {
          try {
            await android.removeDeviceFileStrict(context.serial, devicePath);
            context.onLog("Mass Snap: deleted the staged phone image; the local PC file was kept.");
          } catch (error) {
            context.onLog(`Mass Snap: could not delete the staged phone image (${error instanceof Error ? error.message : "unknown error"}).`);
          }
        }
      }
      if (failed || context.isAborted()) break;
    }
  } catch (error) {
    context.onLog(`Mass Snap stopped: ${error instanceof Error ? error.message : "image selection failed"}.`);
    failed = true;
  }
  context.onLog(`Mass Snap: ${sent}/${requested} Snap(s) submitted.`);
  return failed || sent !== requested ? "failed" : "completed";
}
