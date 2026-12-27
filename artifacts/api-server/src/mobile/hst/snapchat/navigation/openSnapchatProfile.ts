import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, describeXmlShape, dump, shortResourceId, tapNode } from "../runtime";
import {
  avatarCandidates,
  describeTopLeftNodes,
  hasSnapchatProfileTabSignature,
  profileUsernameReading,
  screenSignature,
} from "./accountTreeReading";
import { tapSnapchatStartupPopupIfPresent } from "./dismissNotificationPermission";
import { redmi4ProfileUsernameReading } from "./redmi4ProfileUsername";

export function isSnapchatCameraSurface(state: UiState): boolean {
  return state.nodes.some(node => [
    "camera_page",
    "camera_capture_button",
    "lenses_camera_carousel_list",
  ].includes(shortResourceId(node)));
}

export function isSnapchatProfileSurface(state: UiState): boolean {
  return state.nodes.some(node => [
    "profile-username",
    "profile_identity_section",
    "profile_scroll_view",
  ].includes(shortResourceId(node))) || hasSnapchatProfileTabSignature(state);
}

export function overlappingAvatarBanner(
  nodes: UiNode[],
  target: UiNode,
  screenWidth: number,
  screenHeight: number,
): UiNode | undefined {
  const point = center(target);
  const targetArea = (target.bounds[2] - target.bounds[0]) * (target.bounds[3] - target.bounds[1]);
  const treeLeft = Math.min(...nodes.map(node => node.bounds[0]));
  const treeTop = Math.min(...nodes.map(node => node.bounds[1]));
  const treeRight = Math.max(...nodes.map(node => node.bounds[2]));
  const treeBottom = Math.max(...nodes.map(node => node.bounds[3]));
  const treeWidth = Math.max(1, treeRight - treeLeft);
  const treeHeight = Math.max(1, treeBottom - treeTop);
  return nodes.find(node => {
    if (node === target) return false;
    const [left, top, right, bottom] = node.bounds;
    const width = right - left;
    const height = bottom - top;
    const area = width * height;
    const fullyInsideAvatar = left >= target.bounds[0] && top >= target.bounds[1] &&
      right <= target.bounds[2] && bottom <= target.bounds[3];
    if (fullyInsideAvatar || area <= targetArea * 0.3) return false;
    // Android exposes an unlabeled, clickable root for Snapchat's whole window
    // on some devices. Its bounds can look like an overlay when `wm size` and
    // accessibility coordinates use different resolutions; it is not a banner.
    const wholeScreenSurface = left <= treeLeft + treeWidth * 0.02 &&
      top <= treeTop + treeHeight * 0.02 &&
      right >= treeLeft + treeWidth * 0.9 &&
      bottom >= treeTop + treeHeight * 0.8;
    if (wholeScreenSurface) return false;
    const coversTap = point.x >= left && point.x <= right &&
      point.y >= top && point.y <= bottom;
    const hasLabel = Boolean(node.text.trim() || node.desc.trim());
    const hasBannerIdentity = /banner|toast|snackbar|notification|heads.?up/i.test(
      `${node.resourceId} ${node.text} ${node.desc}`,
    );
    const bannerGeometry = width >= Math.max(screenWidth * 0.45, treeWidth * 0.55) &&
      height <= treeHeight * 0.3 &&
      top <= treeTop + treeHeight * 0.35 &&
      area > targetArea * 2.5;
    const clickableBanner = node.clickable && bannerGeometry;
    return coversTap && (hasBannerIdentity || hasLabel || clickableBanner);
  });
}

async function handleStartupPopupBeforeBanner(
  context: SnapchatContext,
  initialState: UiState,
): Promise<{ state: UiState; tapped: boolean } | null> {
  let state = initialState;
  const deadline = Date.now() + 2_500;
  let waitingForDenyButtonLogged = false;

  while (!context.isAborted()) {
    const result = await tapSnapchatStartupPopupIfPresent(context, state);
    if (result === "aborted") return null;
    if (result === "not-present") return { state, tapped: false };
    if (result === "tapped") {
      // Refresh the surface for the next normal navigation step; this is not a
      // separate prompt-dismissal confirmation.
      await context.sleep(300, "exact");
      return { state: await dump(context.serial), tapped: true };
    }

    if (!waitingForDenyButtonLogged) {
      context.onLog(
        "Snapchat account check: notification prompt is visible; waiting briefly for its Deny/Dismiss/Don't allow button before the banner check.",
      );
      waitingForDenyButtonLogged = true;
    }
    if (Date.now() >= deadline) return null;
    await context.sleep(300, "exact");
    if (context.isAborted()) return null;
    state = await dump(context.serial);
  }

  return null;
}

export async function openSnapchatProfile(
  context: SnapchatContext,
  initialState?: UiState,
  expectedUsername?: string,
): Promise<UiState | null> {
  let state = initialState ?? await dump(context.serial);
  let startupPopupResult = await handleStartupPopupBeforeBanner(context, state);
  if (!startupPopupResult) return null;
  state = startupPopupResult.state;
  if (isSnapchatProfileSurface(state)) return state;
  if (!isSnapchatCameraSurface(state)) {
    context.onLog("Snapchat account check: Camera screen was not confirmed; not tapping the top-left control.");
    return null;
  }

  const screen = android.getScreenSize(context.serial);
  // The Camera state supplied by the caller can predate an incoming chat banner.
  // Refresh it immediately before deciding whether to tap the avatar.
  context.onLog("Snapchat account check: refreshing Camera and checking the avatar for an overlapping banner.");
  state = await dump(context.serial);
  if (!startupPopupResult.tapped) {
    startupPopupResult = await handleStartupPopupBeforeBanner(context, state);
    if (!startupPopupResult) return null;
    state = startupPopupResult.state;
  }
  if (isSnapchatProfileSurface(state)) return state;
  if (!isSnapchatCameraSurface(state)) {
    const currentAvatar = avatarCandidates(state, screen.w, screen.h)[0];
    const currentTreeIsSnapchat = state.nodes.some(node =>
      node.packageName.trim() === "com.snapchat.android",
    );
    if (!currentTreeIsSnapchat || !currentAvatar) {
      context.onLog(
        `Snapchat account check: fresh tree omitted Camera markers and did not expose a live Snapchat avatar; ${screenSignature(state)}; parser-shape=${describeXmlShape(state.xml)}.`,
      );
      return null;
    }
    context.onLog(
      "Snapchat account check: fresh tree omitted Camera markers, but still exposes Snapchat and its live avatar control; checking that current control for a banner.",
    );
  }

  let target = avatarCandidates(state, screen.w, screen.h)[0];
  if (!target) {
    context.onLog(
      `Snapchat account check: no top-left avatar control was exposed by this device's tree; top-left nodes=${describeTopLeftNodes(state, screen.w, screen.h)}.`,
    );
    return null;
  }
  context.onLog(`Snapchat account check: top-left avatar target resolved from ${target.why} at [${target.node.bounds.join(",")}].`);
  let banner = overlappingAvatarBanner(state.nodes, target.node, screen.w, screen.h);
  if (banner) {
    context.onLog(
      `Snapchat account check: blocking the avatar tap; overlapping banner "${banner.text || banner.desc || banner.resourceId}" at ${banner.bounds.join(",")}.`,
    );
    context.onLog("Snapchat account check: waiting until all overlapping banners clear; checking every 900ms.");
    let lastBannerSignature = `${banner.resourceId}|${banner.text}|${banner.desc}|${banner.bounds.join(",")}`;
    while (!context.isAborted()) {
      await context.sleep(900, "exact");
      if (context.isAborted()) return null;
      state = await dump(context.serial);
      if (isSnapchatProfileSurface(state)) return state;
      if (!isSnapchatCameraSurface(state)) {
        context.onLog("Snapchat account check: Camera screen changed while waiting for the banner to clear.");
        return null;
      }
      target = avatarCandidates(state, screen.w, screen.h)[0];
      if (!target) {
        context.onLog("Snapchat account check: the avatar target disappeared while a banner was present.");
        return null;
      }
      banner = overlappingAvatarBanner(state.nodes, target.node, screen.w, screen.h);
      if (!banner) break;
      const bannerSignature = `${banner.resourceId}|${banner.text}|${banner.desc}|${banner.bounds.join(",")}`;
      if (bannerSignature !== lastBannerSignature) {
        context.onLog(
          `Snapchat account check: another overlapping banner is still covering the avatar ` +
          `("${banner.text || banner.desc || banner.resourceId}" at ${banner.bounds.join(",")}); continuing to wait.`,
        );
        lastBannerSignature = bannerSignature;
      }
    }
    if (context.isAborted()) return null;
    context.onLog("Snapchat account check: fresh Camera tree confirms the banner cleared before tapping.");
  } else {
    context.onLog("Snapchat account check: fresh Camera tree confirms no banner overlaps the avatar.");
  }

  if (context.isAborted()) return null;
  const tapPoint = center(target.node);
  context.onLog(`Snapchat account check: tapping the top-left avatar control from ${target.why} at (${tapPoint.x}, ${tapPoint.y}).`);
  if (!await tapNode(
    context,
    target.node,
    "open Snapchat profile for account verification",
    0,
    true,
    "Snapchat profile before username verification",
  )) return null;

  const profileDeadline = Date.now() + 10_000;
  while (!context.isAborted() && Date.now() < profileDeadline) {
    state = await dump(context.serial);
    if (isSnapchatProfileSurface(state)) return state;
    if (!isSnapchatCameraSurface(state)) {
      const reading = profileUsernameReading(state, expectedUsername);
      if (reading) {
        context.onLog(
          `Snapchat account check: profile markers are missing on this device, but a handle was read from ${reading.source}; continuing with the non-destructive identity check.`,
        );
        return state;
      }
    }
    await context.sleep(500, "exact");
  }

  // The phone's own tree never named this screen, so try the picture comparison
  // as the backup — once, not repeatedly. It also only runs when the tap really
  // left the Camera screen, so a Camera shot can never be saved as the profile
  // reference. If the picture does not match either, the caller aborts.
  const leftCamera = !isSnapchatCameraSurface(state);
  if (leftCamera && !context.isAborted() && expectedUsername &&
      await redmi4ProfileUsernameReading(context, state, expectedUsername)) {
    return state;
  }

  // Distinguish "the tap never reached the avatar" from "the profile opened but
  // this build names its nodes differently" so the next run's log is conclusive.
  context.onLog(
    leftCamera
      ? `Snapchat account check: the tap left the Camera screen but no profile surface was recognised; ${screenSignature(state)}; ${profileTextSignature(state)}.`
      : `Snapchat account check: the tap did not move Snapchat off the Camera screen; top-left nodes=${describeTopLeftNodes(state, screen.w, screen.h)}.`,
  );
  return null;
}

function profileTextSignature(state: UiState): string {
  const labels = state.nodes
    .map(node => ({
      id: node.resourceId.split("/").pop() || "no-id",
      value: `${node.text} ${node.desc}`.trim(),
    }))
    .filter(item => item.value)
    .slice(0, 8)
    .map(item => `${item.id}="${item.value.slice(0, 48)}"`);
  return `visible text=${labels.join(" | ") || "none"}`;
}
