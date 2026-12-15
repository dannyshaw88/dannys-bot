import type { SnapchatContext } from "../context";
import { dump, shortResourceId, tapNode } from "../runtime";
import { isSnapchatCameraSurface } from "./openSnapchatProfile";

function findCameraTab(state: Awaited<ReturnType<typeof dump>>) {
  return state.nodes.find(node =>
    node.clickable && shortResourceId(node) === "ngs_camera_icon_container",
  );
}

function findMemoriesBack(state: Awaited<ReturnType<typeof dump>>) {
  return state.nodes.find(node =>
    node.clickable &&
    shortResourceId(node) === "subscreen_top_left" &&
    node.desc.trim().toLowerCase() === "back arrow",
  );
}

async function waitForCameraOrTab(context: SnapchatContext, allowTab = true) {
  let state = await dump(context.serial);
  for (let attempt = 0; attempt < 10; attempt++) {
    if (isSnapchatCameraSurface(state) || (allowTab && findCameraTab(state))) return state;
    if (attempt < 9) {
      await context.sleep(300, "exact");
      state = await dump(context.serial);
    }
  }
  return state;
}

async function tapCameraTabAndConfirm(
  context: SnapchatContext,
  state: Awaited<ReturnType<typeof dump>>,
): Promise<boolean> {
  const cameraButton = findCameraTab(state);
  if (!cameraButton) return false;
  context.onLog("Snapchat: opening Camera from its live tab before the next tool.");
  if (!await tapNode(
    context,
    cameraButton,
    "return to Camera before the next tool",
    0,
    true,
    "Snapchat Camera before the next tool",
  )) return false;
  const after = await waitForCameraOrTab(context, false);
  if (isSnapchatCameraSurface(after)) return true;
  context.onLog("Snapchat: Camera tab was tapped, but its live camera controls did not appear.");
  return false;
}

export async function returnToCameraBeforeNextTool(context: SnapchatContext): Promise<boolean> {
  let state = await dump(context.serial);
  if (isSnapchatCameraSurface(state)) return true;

  if (findCameraTab(state)) return tapCameraTabAndConfirm(context, state);

  // Memories and its Camera Roll picker can hide Snapchat's Camera tab. The
  // live Memories Back arrow is the safe exit from that sub-screen.
  const memoriesBack = findMemoriesBack(state);
  if (memoriesBack) {
    context.onLog("Snapchat: leaving the current Memories screen with its live Back arrow before continuing.");
    if (!await tapNode(
      context,
      memoriesBack,
      "leave Memories before the next tool",
      0,
      true,
      "Snapchat Camera after leaving Memories",
    )) return false;
    state = await waitForCameraOrTab(context);
    if (isSnapchatCameraSurface(state)) return true;
    if (await tapCameraTabAndConfirm(context, state)) return true;
  }

  context.onLog("Snapchat: the live Camera surface could not be safely restored.");
  return false;
}
