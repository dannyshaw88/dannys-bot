import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import {
  center,
  dump,
  logAction,
  randomCount,
  shortResourceId,
  tapNode,
  waitForSnapchatPageSettle,
} from "../runtime";
import { attachSnapLink } from "../navigation/attachSnapLink";
import { addSnapCaption } from "../navigation/addSnapCaption";
import { findVideoStoryAudienceControl } from "../navigation/findVideoStoryAudienceControl";
import { dailyUploadVideoState } from "./uploadVideoDailyLimit";

export type UploadVideoResult = "not-started" | "completed" | "failed";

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

function isVideoCameraReady(state: UiState): boolean {
  return state.nodes.some(node =>
    node.resourceId.split("/").pop() === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  ) && state.nodes.some(node =>
    node.resourceId.split("/").pop() === "ngs_memories_icon" ||
    node.desc.trim().toLowerCase() === "memories",
  );
}

async function openVideoCamera(context: SnapchatContext): Promise<UiState | null> {
  let state = await dump(context.serial);
  if (isVideoCameraReady(state)) {
    context.onLog("Upload a Video: Camera shutter and Memories icon are already visible; opening Memories directly.");
    return state;
  }
  const cameraTab = state.nodes.find(node =>
    node.clickable && node.resourceId.split("/").pop() === "ngs_camera_icon_container",
  );
  if (!cameraTab) {
    context.onLog("Upload a Video stopped: Snapchat's Camera tab was not exposed on the current screen.");
    return null;
  }
  const point = center(cameraTab);
  context.onLog(`Upload a Video: Camera controls are not visible; tapping the Camera tab at (${point.x},${point.y}).`);
  if (!await tapNode(context, cameraTab, "open Camera before Upload a Video", 0, true, "Snapchat Camera")) return null;
  for (let attempt = 0; attempt < 10; attempt++) {
    state = await dump(context.serial);
    if (isVideoCameraReady(state)) return state;
    if (attempt < 9) await context.sleep(500, "exact");
  }
  context.onLog("Upload a Video stopped: Snapchat's Camera screen did not expose its shutter after navigation.");
  return null;
}

async function openVideoMemories(context: SnapchatContext, nodes: UiNode[]): Promise<boolean> {
  const shutter = nodes.find(node =>
    node.resourceId.split("/").pop() === "camera_capture_button" &&
    node.desc.trim().toLowerCase() === "camera capture",
  );
  if (!shutter) {
    context.onLog("Upload a Video: Camera shutter was not exposed; no other navigation control was tapped.");
    return false;
  }
  const shutterCenter = center(shutter);
  const memoriesIcon = nodes.find(node => {
    const label = node.desc.trim().toLowerCase();
    const matchesMemories = node.resourceId.split("/").pop() === "ngs_memories_icon" || label === "memories";
    const boundsValid = node.bounds[2] > node.bounds[0] && node.bounds[3] > node.bounds[1];
    const point = center(node);
    return matchesMemories && boundsValid && node.bounds[2] < shutter.bounds[0] &&
      point.y >= shutter.bounds[1] && point.y <= shutter.bounds[3];
  });
  if (!memoriesIcon) {
    context.onLog("Upload a Video: the live Memories icon left of the Camera shutter was not found; no other navigation control was tapped.");
    return false;
  }
  const target = center(memoriesIcon);
  context.onLog(
    `Upload a Video: tapping Memories at (${target.x},${target.y}), left of the Camera shutter at (${shutterCenter.x},${shutterCenter.y}).`,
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

function isVideoAddToStoryNotice(state: UiState): boolean {
  return state.nodes.some(node => {
    if (node.visibleToUser === false) return false;
    const text = `${node.text} ${node.desc}`.trim().replace(/\s+/g, " ").toLowerCase();
    return text === "add to your story?" ||
      (node.resourceId.split("/").pop() === "alert_dialog_title" && text.includes("add to your story"));
  });
}

function findVideoAddToStoryOkay(nodes: UiNode[]): UiNode | undefined {
  const byId = nodes.find(node =>
    node.visibleToUser !== false &&
    node.clickable && node.resourceId.split("/").pop() === "add_to_story_dialog_confirm_view",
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

async function dismissVideoAddToStoryNotice(
  context: SnapchatContext,
  initialState: UiState,
): Promise<"not-present" | "dismissed" | "failed" | "aborted"> {
  const deadline = Date.now() + 1_800;
  let state = initialState;
  let noticeSeen = false;
  let missingOkayLogged = false;
  let tapAttempts = 0;
  while (!context.isAborted() && Date.now() < deadline) {
    if (isVideoAddToStoryNotice(state)) {
      noticeSeen = true;
      const okay = findVideoAddToStoryOkay(state.nodes);
      if (!okay) {
        if (!missingOkayLogged) {
          context.onLog("Upload a Video: Add To Your Story confirmation is visible, but its Okay control is not available yet.");
          missingOkayLogged = true;
        }
      } else {
        const point = center(okay);
        context.onLog(`Upload a Video: Add To Your Story confirmation found; tapping Okay at (${point.x},${point.y}).`);
        try {
          if (!await tapNode(context, okay, "confirm Add To Your Story notice", 0, true)) return "aborted";
        } catch (error) {
          context.onLog(`Upload a Video: could not tap Okay on Add To Your Story confirmation (${error instanceof Error ? error.message : String(error)}).`);
          return "failed";
        }
        tapAttempts++;
        await context.sleep(350, "exact");
        if (context.isAborted()) return "aborted";
        state = await dump(context.serial);
        if (!isVideoAddToStoryNotice(state)) {
          context.onLog("Upload a Video: Add To Your Story confirmation cleared; continuing.");
          return "dismissed";
        }
        if (tapAttempts >= 2) {
          context.onLog("Upload a Video stopped: Add To Your Story confirmation remained after tapping Okay twice.");
          return "failed";
        }
        context.onLog("Upload a Video: confirmation remained visible; retrying its Okay control once.");
        continue;
      }
    }
    await context.sleep(250, "exact");
    if (context.isAborted()) return "aborted";
    state = await dump(context.serial);
  }
  if (context.isAborted()) return "aborted";
  if (noticeSeen) {
    context.onLog("Upload a Video stopped: Add To Your Story confirmation appeared without an actionable Okay control.");
    return "failed";
  }
  return "not-present";
}

async function confirmVideoPublicStoryShare(
  context: SnapchatContext,
  state: UiState,
): Promise<"not-present" | "shared" | "failed" | "aborted"> {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  const visibleNodes = state.nodes.filter(node => node.visibleToUser !== false);
  const dialogVisible = visibleNodes.some(node =>
    [node.text, node.desc].some(value => normalize(value).replace(/[?!.]+$/, "") === "share to public story"),
  );
  if (!dialogVisible) return "not-present";

  const share = findLabeledControl(visibleNodes, "share");
  const cancel = findLabeledControl(visibleNodes, "cancel");
  if (!share || !cancel) {
    context.onLog("Upload a Video stopped: Share to Public Story is open, but its Share and Cancel controls were not both available.");
    return "failed";
  }

  const point = center(share);
  context.onLog(`Upload a Video: Share to Public Story confirmation is open; tapping its Share button at (${point.x},${point.y}).`);
  try {
    if (!await tapNode(context, share, "confirm Share to Public Story", 0, true, "Public Story share confirmation")) {
      return context.isAborted() ? "aborted" : "failed";
    }
  } catch (error) {
    context.onLog(`Upload a Video stopped: could not tap Share on the Public Story confirmation (${error instanceof Error ? error.message : String(error)}).`);
    return "failed";
  }
  context.onLog("Upload a Video: confirmed Share to Public Story.");
  return "shared";
}

async function uploadOneVideo(context: SnapchatContext, fileName: string): Promise<UploadVideoResult> {
  const settings = context.tools.uploadVideo;
  const localFilePath = context.path.join(settings.directoryPath, fileName);
  let devicePath = "";
  try {
    context.onLog(`Upload a Video: staging "${fileName}" in the phone gallery.`);
    // Supplying diagnostics also enables pushFileToDevice's best-effort
    // MediaStore verification/repair when Android accepts the scan broadcast
    // but does not index the video. This is not a gate: Snapchat's live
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
        context.onLog(`Upload a Video media staging: ${stage}${summary ? ` ${summary}` : ""}`);
      },
    );
    context.onLog(`Upload a Video: phone gallery copy staged; media scan requested (${devicePath}).`);
    await context.sleep(1000, "exact");

    let state = await openVideoCamera(context);
    if (!state || !await openVideoMemories(context, state.nodes)) return "failed";

    state = await dump(context.serial);
    const cameraRollTab = findLabeledControl(state.nodes, "camera roll");
    if (!cameraRollTab || !await tapNode(context, cameraRollTab, "open the Camera Roll tab", 0, false, "Snapchat Camera Roll")) {
      context.onLog("Upload a Video stopped: the Camera Roll tab was not available in Memories.");
      return "failed";
    }

    state = await dump(context.serial);
    const screen = state.nodes[0];
    if (!screen) {
      context.onLog("Upload a Video stopped: the Camera Roll screen had no usable bounds.");
      return "failed";
    }
    const [screenLeft, screenTop, screenRight, screenBottom] = screen.bounds;
    const firstVideoX = Math.round(screenLeft + (screenRight - screenLeft) * 0.17);
    const firstVideoY = Math.round(screenTop + (screenBottom - screenTop) * 0.46);
    context.onLog(`Upload a Video: selecting the staged video at (${firstVideoX},${firstVideoY}).`);
    await android.tap(
      context.serial,
      firstVideoX,
      firstVideoY,
      "bot",
      "Snapchat: select the top-left Camera Roll video",
      "automation",
      { exact: true },
    );
    await waitForSnapchatPageSettle(context, "video Snap editor");

    if (settings.addLink || settings.caption.trim()) {
      let editorReady = false;
      for (let attempt = 0; attempt < 12; attempt++) {
        state = await dump(context.serial);
        if (findLabeledControl(state.nodes, "send to")) {
          editorReady = true;
          break;
        }
        if (attempt < 11) await context.sleep(500, "exact");
      }
      if (!editorReady) {
        context.onLog("Upload a Video stopped: Snapchat did not finish opening the video Snap editor after selecting the video.");
        return "failed";
      }
      let linkWasJustAttached = false;
      if (settings.addLink) {
        if (!await attachSnapLink(context, settings.linkUrl, settings.linkCardDragPixels)) return "failed";
        linkWasJustAttached = true;
      }
      if (!await addSnapCaption(context, settings.caption, linkWasJustAttached)) return "failed";
    }

    const linkOrCaptionWasAdded = settings.addLink || Boolean(settings.caption.trim());
    let sendToButton: UiNode | undefined;
    if (!linkOrCaptionWasAdded) {
      state = await dump(context.serial);
      sendToButton = findLabeledControl(state.nodes, "send to");
      for (let attempt = 0; !sendToButton && attempt < 3; attempt++) {
        if (attempt > 0) await context.sleep(350, "exact");
        state = await dump(context.serial);
        sendToButton = findLabeledControl(state.nodes, "send to");
      }
    }
    if (sendToButton) {
      if (!await tapNode(context, sendToButton, "open Send To from the video Snap editor", 0, false, "Snapchat Send To page")) return "failed";
    } else {
      const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
      const sendToX = Math.round(screenWidth * 0.92);
      const sendToY = Math.round(screenHeight * 0.9);
      context.onLog(
        linkOrCaptionWasAdded
          ? `Upload a Video: link/caption entry completed; skipping slow accessibility scans and tapping Send To at (${sendToX},${sendToY}) on ${screenWidth}×${screenHeight}.`
          : `Upload a Video: Send To is visible but not exposed in the accessibility tree; tapping its bottom-right button at (${sendToX},${sendToY}) on ${screenWidth}×${screenHeight}.`,
      );
      await android.tap(
        context.serial,
        sendToX,
        sendToY,
        "bot",
        "Snapchat: open Send To from the video Snap editor",
        "automation",
        { exact: true },
      );
      await waitForSnapchatPageSettle(context, "Snapchat Send To page");
    }

    let publicStory: UiNode | undefined;
    let friendsStory: UiNode | undefined;
    for (let attempt = 0; !publicStory && attempt < 10; attempt++) {
      state = await dump(context.serial);
      publicStory = findVideoStoryAudienceControl(state.nodes, "public");
      if (!publicStory) {
        friendsStory = findVideoStoryAudienceControl(state.nodes, "friends") ?? friendsStory;
        if (friendsStory && attempt >= 1) break;
      }
      if (!publicStory && attempt < 9) await context.sleep(500, "exact");
    }
    const selectedAudience = publicStory ? "My Story - Public" : "My Story - Friends Only";
    const audienceControl = publicStory ?? friendsStory;
    if (!audienceControl) {
      const observedRows = state.nodes
        .filter(node => node.visibleToUser !== false && /^select_recipients_stories_[01]$/.test(shortResourceId(node)))
        .map(node => `${shortResourceId(node)} [${node.bounds.join(",")}]`)
        .join(" | ") || "none";
      context.onLog(
        `Upload a Video stopped: neither Public nor Friends Only audience row was available. ` +
        `Live story row IDs: ${observedRows}.`,
      );
      return "failed";
    }
    const selectedRow = shortResourceId(audienceControl) || "text-matched row";
    if (publicStory) {
      context.onLog(`Upload a Video: found the Public audience row (${selectedRow}); selecting it first.`);
    } else {
      context.onLog(`Upload a Video: no Public row found; using Friends Only row (${selectedRow}).`);
    }
    if (!await tapNode(context, audienceControl, `select ${selectedAudience}`, 0, false, "Snapchat story audience selection")) return "failed";

    state = await dump(context.serial);
    const addToStoryResult = await dismissVideoAddToStoryNotice(context, state);
    if (addToStoryResult === "failed" || addToStoryResult === "aborted") return "failed";
    state = await dump(context.serial);
    let publicStoryShared = false;
    let publicShareResult = await confirmVideoPublicStoryShare(context, state);
    if (publicShareResult === "failed" || publicShareResult === "aborted") return "failed";
    publicStoryShared = publicShareResult === "shared";

    if (!publicStoryShared) {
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
          context.onLog("Upload a Video stopped: Introducing Your Public Story is visible, but its live OK button was not available.");
          return "failed";
        }
        const okayPoint = center(okay);
        context.onLog(`Upload a Video: Introducing Your Public Story is visible; tapping its live OK button at (${okayPoint.x},${okayPoint.y}).`);
        if (!await tapNode(context, okay, "dismiss Introducing Your Public Story", 0, true, "Public Story introduction")) {
          return "failed";
        }
        state = await dump(context.serial);
        publicShareResult = await confirmVideoPublicStoryShare(context, state);
        if (publicShareResult === "failed" || publicShareResult === "aborted") return "failed";
        publicStoryShared = publicShareResult === "shared";
      }
    }

    if (!publicStoryShared) {
      const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
      const sendX = Math.round(screenWidth * 0.92);
      const sendY = Math.round(screenHeight * 0.9);
      context.onLog(`Upload a Video: tapping Send at (${sendX},${sendY}) on ${screenWidth}×${screenHeight}.`);
      await android.tap(
        context.serial,
        sendX,
        sendY,
        "bot",
        `Snapchat: send video to ${selectedAudience} with the bottom-right chevron`,
        "automation",
        { exact: true },
      );
      await waitForSnapchatPageSettle(context, "video Snap sent confirmation");
    }
    context.onLog(
      publicStoryShared
        ? `Upload a Video: shared "${fileName}" to ${selectedAudience}.`
        : `Upload a Video: sent "${fileName}" to ${selectedAudience}.`,
    );
    const dailyState = dailyUploadVideoState(context, true);
    if (settings.maxUploadsEnabled) {
      context.onLog(`Upload a Video: daily uploads now ${dailyState.count}/${dailyState.limit ?? "unlimited"} for ${dailyState.date}.`);
    }
    context.onMetric?.("snapchat_uploads");
    context.onLog("Upload a Video: letting Send settle, then pressing Android Back three times with pauses between presses.");
    for (let press = 1; press <= 3; press++) {
      try {
        await android.keyevent(context.serial, 4);
        context.onLog(`Upload a Video: Android Back press ${press}/3 sent.`);
      } catch (error) {
        context.onLog(`Upload a Video: Android Back press ${press}/3 failed: ${error instanceof Error ? error.message : "unknown error"}.`);
      }
      await context.sleep(press < 3 ? 2_500 : 2_000, "exact");
    }
    return "completed";
  } catch (error) {
    context.onLog(`Upload a Video stopped: ${error instanceof Error ? error.message : "video staging or navigation failed"}.`);
    return "failed";
  } finally {
    if (devicePath) {
      try {
        await android.removeDeviceFileStrict(context.serial, devicePath);
        context.onLog("Upload a Video: removed the staged phone copy; the PC source remains.");
      } catch (error) {
        context.onLog(`Upload a Video: could not remove the staged phone video: ${error instanceof Error ? error.message : "unknown error"}.`);
      }
    }
  }
}

export async function runUploadVideo(context: SnapchatContext): Promise<UploadVideoResult> {
  const settings = context.tools.uploadVideo;
  if (!settings.enabled || !settings.directoryPath.trim()) return "not-started";
  if (settings.addLink && !settings.linkUrl.trim()) {
    context.onLog("Upload a Video skipped: Add a link is enabled but the link field is empty.");
    return "not-started";
  }

  const dailyLimitReached = () => {
    if (!settings.maxUploadsEnabled) return false;
    const day = dailyUploadVideoState(context);
    context.onLog(`Upload a Video: Max Uploads/Day ${day.count}/${day.limit} for ${day.date}.`);
    if (day.limit === null || day.count < day.limit) return false;
    logAction(context, `Upload a Video stopped at the daily maximum (${day.count}/${day.limit}); resumes next day.`);
    return true;
  };
  if (dailyLimitReached()) return "not-started";

  const requestedAmount = randomCount(settings.min, settings.max);
  if (requestedAmount < 1) {
    context.onLog("Upload a Video skipped: the selected amount is zero.");
    return "not-started";
  }

  logAction(context, `Upload ${requestedAmount} video${requestedAmount === 1 ? "" : "s"}`);
  const usedFileNames: string[] = [];
  let completed = 0;
  for (let index = 0; index < requestedAmount; index++) {
    if (context.isAborted()) {
      logAction(context, `${completed} of ${requestedAmount} videos uploaded; cycle stopped`);
      return completed > 0 ? "completed" : "not-started";
    }
    if (dailyLimitReached()) {
      context.onLog(`Upload a Video: completed ${completed} of ${requestedAmount}; the daily maximum was reached.`);
      return completed > 0 ? "completed" : "not-started";
    }
    const fileName = await context.pickLocalFolderVideo(context.serial, {
      folderPath: settings.directoryPath,
      random: settings.selectAtRandom,
      excludeFileNames: usedFileNames,
      onLog: context.onLog,
    });
    if (!fileName) {
      if (completed === 0) {
        logAction(context, "0 videos uploaded; no unused videos were available");
        return "not-started";
      }
      context.onLog(`Upload a Video: completed ${completed} of ${requestedAmount}; no more unused videos were available.`);
      logAction(context, `${completed} video${completed === 1 ? "" : "s"} uploaded; no more unused videos available`);
      return "completed";
    }
    usedFileNames.push(fileName);
    context.onLog(`Upload a Video: starting video ${index + 1} of ${requestedAmount}.`);
    logAction(context, `Uploading video ${index + 1} of ${requestedAmount}`);
    const result = await uploadOneVideo(context, fileName);
    if (result !== "completed") {
      logAction(context, `${completed} of ${requestedAmount} videos uploaded; video ${index + 1} did not complete`);
      return result;
    }
    completed++;
    logAction(context, `Video ${completed} of ${requestedAmount} uploaded`);
  }
  logAction(context, `${completed} video${completed === 1 ? "" : "s"} uploaded`);
  return "completed";
}
