import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import {
  center,
  dump,
  logAction,
  shortResourceId,
  tapNode,
  waitForSnapchatPageSettle,
} from "../runtime";
import { applySnapImageCrop } from "../navigation/applySnapImageCrop";
import { dailyUploadSnapState } from "./uploadSnapDailyLimit";
import { attachImageSnapLink } from "../navigation/attachImageSnapLink";
import { addImageSnapCaption } from "../navigation/addImageSnapCaption";

export type UploadSnapResult = "not-started" | "completed" | "failed";

function findLabeledControl(nodes: UiNode[], label: string): UiNode | undefined {
  const normalize = (value: string) =>
    value.trim().toLowerCase().replace(/[·•–—-]/g, " ").replace(/\s+/g, " ");
  const normalizedLabel = normalize(label);
  const labelNode = nodes.find(node =>
    normalize(node.text) === normalizedLabel ||
    normalize(node.desc) === normalizedLabel,
  );
  if (!labelNode || labelNode.clickable) return labelNode;

  const point = center(labelNode);
  return nodes
    .filter(node => {
      const [left, top, right, bottom] = node.bounds;
      return node.clickable &&
        point.x >= left &&
        point.x <= right &&
        point.y >= top &&
        point.y <= bottom;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0] ?? labelNode;
}

function hasSnapSaveChangesPrompt(nodes: UiNode[]): boolean {
  return nodes.some(node =>
    node.visibleToUser !== false &&
    [node.text, node.desc].some(value => /^save changes\??$/i.test(value.trim())),
  );
}

export function findSnapDiscardChangesControl(nodes: UiNode[]): UiNode | undefined {
  const visibleNodes = nodes.filter(node => node.visibleToUser !== false);
  if (!hasSnapSaveChangesPrompt(visibleNodes)) return undefined;
  return findLabeledControl(visibleNodes, "discard changes");
}

async function dismissSnapDiscardChanges(
  context: SnapchatContext,
  state: UiState,
): Promise<"not-present" | "dismissed" | "blocked"> {
  const visibleNodes = state.nodes.filter(node => node.visibleToUser !== false);
  if (!hasSnapSaveChangesPrompt(visibleNodes)) return "not-present";

  const discard = findSnapDiscardChangesControl(visibleNodes);
  if (!discard) {
    context.onLog("Upload a Snap stopped: Save changes is open, but its live Discard changes control was not available.");
    return "blocked";
  }

  const point = center(discard);
  context.onLog(`Upload a Snap: Save changes appeared after Send; tapping its live Discard changes control at (${point.x},${point.y}).`);
  if (!await tapNode(context, discard, "discard changes after sending the Snap", 0, true, "Snap Save changes dialog")) {
    return "blocked";
  }
  await context.sleep(500, "exact");
  const after = await dump(context.serial);
  if (hasSnapSaveChangesPrompt(after.nodes.filter(node => node.visibleToUser !== false))) {
    context.onLog("Upload a Snap stopped: Save changes remained visible after the Discard changes tap.");
    return "blocked";
  }
  context.onLog("Upload a Snap: Discard changes cleared the Save changes dialog.");
  return "dismissed";
}

function isSnapCameraReady(state: UiState): boolean {
  return state.nodes.some(node =>
    shortResourceId(node) === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  ) && state.nodes.some(node =>
    shortResourceId(node) === "ngs_memories_icon" ||
    node.desc.trim().toLowerCase() === "memories",
  );
}

async function openSnapCamera(context: SnapchatContext): Promise<UiState | null> {
  let state = await dump(context.serial);
  if (isSnapCameraReady(state)) {
    context.onLog("Upload a Snap: Camera shutter and Memories icon are already visible; opening Memories directly.");
    return state;
  }
  const cameraTab = state.nodes.find(node =>
    node.clickable && shortResourceId(node) === "ngs_camera_icon_container",
  );
  if (!cameraTab) {
    context.onLog("Upload a Snap stopped: Snapchat's Camera tab was not exposed on the current screen.");
    return null;
  }
  const point = center(cameraTab);
  context.onLog(`Upload a Snap: Camera controls are not visible; tapping the Camera tab at (${point.x},${point.y}).`);
  if (!await tapNode(context, cameraTab, "open Camera before Upload a Snap", 0, true, "Snapchat Camera")) return null;
  for (let attempt = 0; attempt < 10; attempt++) {
    state = await dump(context.serial);
    if (isSnapCameraReady(state)) return state;
    if (attempt < 9) await context.sleep(500, "exact");
  }
  context.onLog("Upload a Snap stopped: Snapchat's Camera screen did not expose its shutter after navigation.");
  return null;
}

async function openSnapMemories(context: SnapchatContext, nodes: UiNode[]): Promise<boolean> {
  const shutter = nodes.find(node =>
    shortResourceId(node) === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  );
  if (!shutter) {
    context.onLog("Upload a Snap: Camera shutter was not exposed; no other navigation control was tapped.");
    return false;
  }
  const shutterCenter = center(shutter);
  const memoriesIcon = nodes.find(node => {
    const label = node.desc.trim().toLowerCase();
    const matchesMemories = shortResourceId(node) === "ngs_memories_icon" || label === "memories";
    const boundsValid = node.bounds[2] > node.bounds[0] && node.bounds[3] > node.bounds[1];
    const isLeftOfShutter = node.bounds[2] < shutter.bounds[0];
    const point = center(node);
    return matchesMemories && boundsValid && isLeftOfShutter &&
      point.y >= shutter.bounds[1] && point.y <= shutter.bounds[3];
  });
  if (!memoriesIcon) {
    context.onLog("Upload a Snap: the live Memories icon left of the Camera shutter was not found; no other navigation control was tapped.");
    return false;
  }
  const target = center(memoriesIcon);
  context.onLog(
    `Upload a Snap: tapping Memories at (${target.x},${target.y}), left of the Camera shutter at (${shutterCenter.x},${shutterCenter.y}).`,
  );
  return tapNode(
    context,
    memoriesIcon,
    "open Memories from its icon left of the Camera shutter",
    0,
    true,
    "Snapchat Memories",
  );
}

function isSnapAddToStoryNotice(state: UiState): boolean {
  return state.nodes.some(node => {
    if (node.visibleToUser === false) return false;
    const text = `${node.text} ${node.desc}`.trim().replace(/\s+/g, " ").toLowerCase();
    return text === "add to your story?" ||
      (shortResourceId(node) === "alert_dialog_title" && text.includes("add to your story"));
  });
}

function findSnapAddToStoryOkay(nodes: UiNode[]): UiNode | undefined {
  const byId = nodes.find(node =>
    node.visibleToUser !== false &&
    node.clickable && shortResourceId(node) === "add_to_story_dialog_confirm_view",
  );
  if (byId) return byId;
  const label = nodes.find(node =>
    node.visibleToUser !== false &&
    [node.text, node.desc].some(value => /^(?:okay|ok)$/i.test(value.trim())),
  );
  if (!label || label.clickable) return label;
  const point = center(label);
  return nodes
    .filter(node => {
      if (node.visibleToUser === false) return false;
      const [left, top, right, bottom] = node.bounds;
      return node.clickable && point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0];
}

async function dismissSnapAddToStoryNotice(
  context: SnapchatContext,
  initialState: UiState,
): Promise<"not-present" | "dismissed" | "failed" | "aborted"> {
  const deadline = Date.now() + 1_800;
  let state = initialState;
  let noticeSeen = false;
  let missingOkayLogged = false;
  let tapAttempts = 0;
  while (!context.isAborted() && Date.now() < deadline) {
    if (isSnapAddToStoryNotice(state)) {
      noticeSeen = true;
      const okay = findSnapAddToStoryOkay(state.nodes);
      if (!okay) {
        if (!missingOkayLogged) {
          context.onLog("Upload a Snap: Add To Your Story confirmation is visible, but its Okay control is not available yet.");
          missingOkayLogged = true;
        }
      } else {
        const point = center(okay);
        context.onLog(`Upload a Snap: Add To Your Story confirmation found; tapping Okay at (${point.x},${point.y}).`);
        try {
          if (!await tapNode(context, okay, "confirm Add To Your Story notice", 0, true)) return "aborted";
        } catch (error) {
          context.onLog(`Upload a Snap: could not tap Okay on Add To Your Story confirmation (${error instanceof Error ? error.message : String(error)}).`);
          return "failed";
        }
        tapAttempts++;
        await context.sleep(350, "exact");
        if (context.isAborted()) return "aborted";
        state = await dump(context.serial);
        if (!isSnapAddToStoryNotice(state)) {
          context.onLog("Upload a Snap: Add To Your Story confirmation cleared; continuing.");
          return "dismissed";
        }
        if (tapAttempts >= 2) {
          context.onLog("Upload a Snap stopped: Add To Your Story confirmation remained after tapping Okay twice.");
          return "failed";
        }
        context.onLog("Upload a Snap: confirmation remained visible; retrying its Okay control once.");
        continue;
      }
    }
    await context.sleep(250, "exact");
    if (context.isAborted()) return "aborted";
    state = await dump(context.serial);
  }
  if (context.isAborted()) return "aborted";
  if (noticeSeen) {
    context.onLog("Upload a Snap stopped: Add To Your Story confirmation appeared without an actionable Okay control.");
    return "failed";
  }
  return "not-present";
}

async function confirmSnapPublicStoryShare(
  context: SnapchatContext,
  state: UiState,
): Promise<"not-present" | "confirmed" | "failed" | "aborted"> {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const visibleNodes = state.nodes.filter(node => node.visibleToUser !== false);
  const dialogVisible = visibleNodes.some(node =>
    [node.text, node.desc].some(value => normalize(value).replace(/[?!.]+$/, "") === "share to public story"),
  );
  if (!dialogVisible) return "not-present";

  const share = findLabeledControl(visibleNodes, "share");
  const cancel = findLabeledControl(visibleNodes, "cancel");
  if (!share || !cancel) {
    context.onLog("Upload a Snap stopped: Share to Public Story is open, but its Share and Cancel controls were not both available.");
    return "failed";
  }

  const point = center(share);
  context.onLog(`Upload a Snap: Share to Public Story confirmation is open; tapping its Share button at (${point.x},${point.y}).`);
  try {
    if (!await tapNode(context, share, "confirm Share to Public Story", 0, true, "Public Story share confirmation")) {
      return context.isAborted() ? "aborted" : "failed";
    }
  } catch (error) {
    context.onLog(`Upload a Snap stopped: could not tap Share on the Public Story confirmation (${error instanceof Error ? error.message : String(error)}).`);
    return "failed";
  }
  context.onLog("Upload a Snap: Share to Public Story confirmation cleared; continuing to the final Send chevron.");
  return "confirmed";
}

const MEDIA_GRID_LABEL_EXCLUSION =
  /^(?:camera roll|memories|snapchat|albums?|for you|my eyes only|stories|flashes|explore|all|select|done|back|close|search|cancel|okay|ok|new snap|camera|edit|share|send to)$/i;

type MediaGridTile = {
  node: UiNode;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
};

/** Square-ish, thumbnail-sized tiles below the top bar — the raw material of Snapchat's Camera Roll grid. */
function mediaGridTiles(nodes: UiNode[], screenWidth: number, screenHeight: number): MediaGridTile[] {
  const screenArea = screenWidth * screenHeight;
  return nodes.flatMap(node => {
    const [left, top, right, bottom] = node.bounds;
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return [];
    if (MEDIA_GRID_LABEL_EXCLUSION.test(`${node.text} ${node.desc}`.trim())) return [];
    if (top < screenHeight * 0.12) return [];
    const area = width * height;
    if (area < screenArea * 0.015 || area > screenArea * 0.4) return [];
    const ratio = width / height;
    if (ratio < 0.6 || ratio > 1.7) return [];
    return [{
      node,
      width,
      height,
      centerX: Math.round((left + right) / 2),
      centerY: Math.round((top + bottom) / 2),
    }];
  });
}

/**
 * The top-left Camera Roll thumbnail, proven from live bounds: at least three
 * similarly-sized tiles sharing a row. Returns nothing when no grid signature
 * exists, so the caller never taps a guessed coordinate.
 */
function findFirstCameraRollItem(
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
): { node: UiNode; size: number } | undefined {
  const tiles = mediaGridTiles(nodes, screenWidth, screenHeight)
    .sort((a, b) => a.centerY - b.centerY || a.centerX - b.centerX);
  if (tiles.length < 3) return undefined;

  const rows: MediaGridTile[][] = [];
  for (const tile of tiles) {
    const row = rows.find(group => {
      const reference = group[0];
      const tolerance = Math.min(reference.height, tile.height) * 0.5;
      return Math.abs(reference.centerY - tile.centerY) <= tolerance;
    });
    if (row) row.push(tile);
    else rows.push([tile]);
  }

  for (const row of rows) {
    if (row.length < 3) continue;
    row.sort((a, b) => a.centerX - b.centerX);
    const areas = row.map(tile => tile.width * tile.height);
    const smallest = Math.min(...areas);
    const largest = Math.max(...areas);
    if (largest > smallest * 2.5) continue;
    return { node: row[0].node, size: row.length };
  }
  return undefined;
}

/** Compact inventory of the Memories screen, so a failed grid read proves what Snapchat exposed. */
function describeMemoriesScreen(state: UiState, limit = 12): string {
  const described = state.nodes
    .filter(node => node.bounds[3] > node.bounds[1] && (
      node.clickable ||
      /image|thumb|media|grid|photo|video|memory|memories/i.test(`${node.className} ${node.resourceId} ${node.desc}`)
    ))
    .sort((a, b) => a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0])
    .slice(0, limit)
    .map(node => {
      const label = `${node.text} ${node.desc}`.trim().replace(/\s+/g, " ").slice(0, 24);
      const id = shortResourceId(node) || node.className.split(".").pop() || "no-id";
      return `${id}${node.clickable ? "*" : ""}[${node.bounds.join(",")}]${label ? ` "${label}"` : ""}`;
    });
  return described.length ? described.join(" | ") : "none";
}

export async function runUploadSnap(context: SnapchatContext): Promise<UploadSnapResult> {
  const settings = context.tools.uploadSnap;
  if (!settings.enabled || !settings.directoryPath.trim()) return "not-started";
  if (settings.addLink && !settings.linkUrl.trim()) {
    context.onLog("Upload a Snap skipped: Add a link is enabled but the link field is empty.");
    return "not-started";
  }
  if (settings.maxUploadsEnabled) {
    const day = dailyUploadSnapState(context);
    context.onLog(`Upload a Snap: Max Uploads/Day ${day.count}/${day.limit} for ${day.date}.`);
    if (day.limit !== null && day.count >= day.limit) {
      logAction(context, `Upload a Snap skipped: daily maximum reached (${day.count}/${day.limit}); resumes next day.`);
      return "not-started";
    }
  }

  logAction(context, "Upload 1 Snap");
  const fileName = await context.pickLocalFolderImage(context.serial, {
    folderPath: settings.directoryPath,
    random: settings.selectAtRandom,
    noRepeat: false,
    slotIdx: context.slotIdx,
    onLog: message => context.onLog(message.replace(/^Make a Post:/, "Upload a Snap:")),
  });
  if (!fileName) {
    logAction(context, "0 Snaps sent; no image was available");
    return "not-started";
  }

  const localFilePath = context.path.join(settings.directoryPath, fileName);
  let devicePath = "";
  let snapSent = false;
  try {
    context.onLog(`Upload a Snap: pushing "${fileName}" to the phone gallery before opening Snapchat Memories.`);
    // Supplying diagnostics also enables pushFileToDevice's best-effort
    // MediaStore verification/repair when Android accepts the scan broadcast
    // but does not index the image. This is not a gate: Snapchat's live
    // Camera Roll remains the final check, and failure still stops safely.
    devicePath = await android.pushFileToDevice(
      context.serial,
      localFilePath,
      fileName,
      true,
      true,
      false,
      (stage, details = {}) => {
        const summary = Object.entries(details)
          .filter(([key]) => key !== "serial")
          .map(([key, value]) => {
            const text = typeof value === "string"
              ? value.replace(/\s+/g, " ").slice(0, 240)
              : JSON.stringify(value);
            return `${key}=${text}`;
          })
          .join(" ");
        context.onLog(`Upload a Snap media staging: ${stage}${summary ? ` ${summary}` : ""}`);
      },
    );
    context.onLog(`Upload a Snap: phone gallery copy staged; media scan requested (${devicePath}).`);
    await context.sleep(1000, "exact");

    let state = await openSnapCamera(context);
    if (!state || !await openSnapMemories(context, state.nodes)) {
      return "failed";
    }

    state = await dump(context.serial);
    const cameraRollTab = findLabeledControl(state.nodes, "camera roll");
    if (!cameraRollTab || !await tapNode(context, cameraRollTab, "open the Camera Roll tab", 0, false, "Snapchat Camera Roll")) {
      context.onLog("Upload a Snap stopped: the Camera Roll tab was not available in Memories.");
      return "failed";
    }

    state = await dump(context.serial);
    const { w: cameraRollWidth, h: cameraRollHeight } = await android.getScreenSizeAsync(context.serial);
    const firstImage = findFirstCameraRollItem(state.nodes, cameraRollWidth, cameraRollHeight);
    if (!firstImage) {
      context.onLog(
        `Upload a Snap stopped: no live Camera Roll thumbnail grid was exposed on ${cameraRollWidth}×${cameraRollHeight}; no tap was made. Screen=${describeMemoriesScreen(state)}.`,
      );
      return "failed";
    }
    const firstImagePoint = center(firstImage.node);
    context.onLog(
      `Upload a Snap: tapping the top-left Camera Roll image at (${firstImagePoint.x},${firstImagePoint.y}) from ${firstImage.size} aligned thumbnail(s) in its row; bounds=[${firstImage.node.bounds.join(",")}].`,
    );
    if (!await tapNode(context, firstImage.node, "select the top-left Camera Roll image", 0, true, "Snap editor")) {
      return "failed";
    }
    if (!await applySnapImageCrop(context)) return "failed";
    await waitForSnapchatPageSettle(context, "Upload a Snap editor after cropping");
    state = await dump(context.serial);

    const linkOrCaptionWasAdded = settings.addLink || Boolean(settings.caption.trim());
    if (linkOrCaptionWasAdded) {
      if (!findLabeledControl(state.nodes, "send to")) {
        context.onLog("Upload a Snap stopped: Snapchat did not finish opening the image Snap editor after cropping.");
        return "failed";
      }

      let linkWasJustAttached = false;
      if (settings.addLink) {
        if (!await attachImageSnapLink(context, settings.linkUrl)) return "failed";
        linkWasJustAttached = true;
      }
      if (settings.caption.trim() &&
          !await addImageSnapCaption(context, settings.caption, linkWasJustAttached)) {
        return "failed";
      }
    }

    state = await dump(context.serial);
    let sendToButton = findLabeledControl(state.nodes, "send to");
    if (!linkOrCaptionWasAdded) {
      for (let attempt = 0; !sendToButton && attempt < 10; attempt++) {
        if (attempt > 0) await context.sleep(500, "exact");
        state = await dump(context.serial);
        sendToButton = findLabeledControl(state.nodes, "send to");
      }
    }
    if (sendToButton) {
      if (!await tapNode(context, sendToButton, "open Send To from the Snap editor", 0, false, "Snapchat Send To page")) return "failed";
    } else {
      const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
      const sendToX = Math.round(screenWidth * 0.92);
      const sendToY = Math.round(screenHeight * 0.9);
      context.onLog(
        linkOrCaptionWasAdded
          ? `Upload a Snap: link/caption entry completed; tapping Send To at (${sendToX},${sendToY}) on ${screenWidth}×${screenHeight}.`
          : `Upload a Snap: Send To is visible but not exposed in the accessibility tree; tapping its bottom-right button at (${sendToX},${sendToY}) on ${screenWidth}×${screenHeight}.`,
      );
      await android.tap(
        context.serial,
        sendToX,
        sendToY,
        "bot",
        "Snapchat: open Send To from the image Snap editor",
        "automation",
        { exact: true },
      );
      await waitForSnapchatPageSettle(context, "Snapchat Send To page");
    }

    let publicStory: UiNode | undefined;
    let friendsStory: UiNode | undefined;
    for (let attempt = 0; !publicStory && attempt < 10; attempt++) {
      state = await dump(context.serial);
      publicStory = findLabeledControl(state.nodes, "my story public");
      if (!publicStory) {
        friendsStory = findLabeledControl(state.nodes, "my story friends only") ?? friendsStory;
        if (friendsStory && attempt >= 1) break;
      }
      if (!publicStory && attempt < 9) await context.sleep(500, "exact");
    }
    const selectedAudience = publicStory ? "My Story - Public" : "My Story - Friends Only";
    const audienceControl = publicStory ?? friendsStory;
    if (!audienceControl) {
      context.onLog("Upload a Snap stopped: neither My Story - Public nor My Story - Friends Only was available.");
      return "failed";
    }
    if (!publicStory) context.onLog("Upload a Snap: My Story - Public is unavailable; using My Story - Friends Only.");
    if (!await tapNode(context, audienceControl, `select ${selectedAudience}`, 0, false, "Snapchat story audience selection")) return "failed";

    state = await dump(context.serial);
    const addToStoryResult = await dismissSnapAddToStoryNotice(context, state);
    if (addToStoryResult === "failed" || addToStoryResult === "aborted") return "failed";
    state = await dump(context.serial);
    let publicShareResult = await confirmSnapPublicStoryShare(context, state);
    if (publicShareResult === "failed" || publicShareResult === "aborted") return "failed";
    if (publicShareResult === "confirmed") state = await dump(context.serial);

    const publicStoryNoticeVisible = Boolean(publicStory) && state.nodes.some(node =>
      node.visibleToUser !== false && (
        node.text.trim().toLowerCase() === "introducing your public story" ||
        node.desc.trim().toLowerCase() === "introducing your public story"
      ),
    );
    if (publicStoryNoticeVisible) {
      const visibleNodes = state.nodes.filter(node => node.visibleToUser !== false);
      const okay = findLabeledControl(visibleNodes, "ok") ?? findLabeledControl(visibleNodes, "okay");
      if (!okay) {
        context.onLog("Upload a Snap stopped: Introducing Your Public Story is visible, but its live OK button was not available.");
        return "failed";
      }
      const okayPoint = center(okay);
      context.onLog(`Upload a Snap: Introducing Your Public Story is visible; tapping its live OK button at (${okayPoint.x},${okayPoint.y}).`);
      if (!await tapNode(context, okay, "dismiss Introducing Your Public Story", 0, true, "Public Story introduction")) {
        return "failed";
      }
      context.onLog("Upload a Snap: tapped Okay on the Public Story notice.");
      state = await dump(context.serial);
      publicShareResult = await confirmSnapPublicStoryShare(context, state);
      if (publicShareResult === "failed" || publicShareResult === "aborted") return "failed";
      if (publicShareResult === "confirmed") state = await dump(context.serial);
    }

    context.onLog(
      publicStory
        ? "Upload a Snap: audience prompts are cleared; tapping the final Send chevron to publish."
        : "Upload a Snap: audience prompts are cleared; tapping the final Send chevron for Friends Only.",
    );
    const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
    const sendX = Math.round(screenWidth * 0.92);
    const sendY = Math.round(screenHeight * 0.9);
    context.onLog(`Upload a Snap: tapping the final Send chevron at (${sendX},${sendY}) on ${screenWidth}×${screenHeight}.`);
    await android.tap(
      context.serial,
      sendX,
      sendY,
      "bot",
      `Snapchat: send ${selectedAudience} with the bottom-right chevron`,
      "automation",
      { exact: true },
    );
    await waitForSnapchatPageSettle(context, "Snap sent confirmation");
    let postSendState = await dump(context.serial);
    let discardResult = await dismissSnapDiscardChanges(context, postSendState);
    context.onLog(
      `Upload a Snap: final Send chevron completed for "${fileName}" to ${selectedAudience}.`,
    );
    const dailyState = dailyUploadSnapState(context, true);
    if (settings.maxUploadsEnabled) {
      context.onLog(`Upload a Snap: daily uploads now ${dailyState.count}/${dailyState.limit ?? "unlimited"} for ${dailyState.date}.`);
    }
    context.onMetric?.("snapchat_uploads");
    snapSent = true;
    context.onLog("Upload a Snap: allowing Send to settle; checking for Discard changes while returning from the editor.");
    for (let press = 1; press <= 3 && discardResult === "not-present"; press++) {
      try {
        await android.keyevent(context.serial, 4);
        context.onLog(`Upload a Snap: Android Back press ${press}/3 sent.`);
      } catch (error) {
        context.onLog(`Upload a Snap: Android Back press ${press}/3 failed: ${error instanceof Error ? error.message : "unknown error"}.`);
      }
      if (press < 3) {
        await context.sleep(2_500, "exact");
      } else {
        await context.sleep(2_000, "exact");
      }
      postSendState = await dump(context.serial);
      discardResult = await dismissSnapDiscardChanges(context, postSendState);
    }
    return "completed";
  } catch (error) {
    context.onLog(`Upload a Snap stopped: ${error instanceof Error ? error.message : "image staging or navigation failed"}.`);
    return "failed";
  } finally {
    logAction(context, snapSent
      ? "1 Snap sent"
      : "0 Snaps sent; the upload did not complete");
    if (devicePath) {
      try {
        await android.removeDeviceFileStrict(context.serial, devicePath);
        context.onLog("Upload a Snap: deleted the staged image from the phone; the local PC source was kept.");
      } catch (error) {
        context.onLog(`Upload a Snap: failed to delete the staged phone image: ${error instanceof Error ? error.message : "unknown error"}.`);
      }
    }
  }
}
