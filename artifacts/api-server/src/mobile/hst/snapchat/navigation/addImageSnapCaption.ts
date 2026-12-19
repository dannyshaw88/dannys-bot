import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode } from "../context";
import { center, dump } from "../runtime";
import { resolveReplySpinSyntax } from "../tools/replyUnreadChatText";

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function findSendTo(nodes: UiNode[]): UiNode | undefined {
  const label = nodes.find(node =>
    normalize(node.text) === "send to" || normalize(node.desc) === "send to",
  );
  if (!label || label.clickable) return label;
  const point = center(label);
  return nodes
    .filter(node => {
      const [left, top, right, bottom] = node.bounds;
      return node.clickable &&
        point.x >= left && point.x <= right &&
        point.y >= top && point.y <= bottom;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0] ?? label;
}

export async function addImageSnapCaption(
  context: SnapchatContext,
  rawCaption: string,
  linkWasJustAttached = false,
): Promise<boolean> {
  const caption = resolveReplySpinSyntax(rawCaption.trim()).trim();
  if (!caption) {
    context.onLog("Upload a Snap: caption is blank; skipping the Snapchat Text tool.");
    return true;
  }

  let state = await dump(context.serial);
  const sendToVisible = Boolean(findSendTo(state.nodes));
  if (!sendToVisible && !linkWasJustAttached) {
    context.onLog("Upload a Snap stopped: the image Snap editor was not visible before adding its caption.");
    return false;
  }
  if (!sendToVisible && linkWasJustAttached) {
    context.onLog("Upload a Snap: Send To is not exposed after Attach to Snap; continuing from the confirmed link attachment to open Text.");
  }

  if (!linkWasJustAttached && await android.isKeyboardShown(context.serial).catch(() => false)) {
    await android.keyevent(context.serial, 4);
    await context.sleep(350, "exact");
    state = await dump(context.serial);
    if (!findSendTo(state.nodes)) {
      context.onLog("Upload a Snap stopped: could not dismiss the existing keyboard while returning to the image Snap editor.");
      return false;
    }
  }
  if (linkWasJustAttached) {
    context.onLog("Upload a Snap: link attachment was confirmed; opening the calibrated image-editor Text control directly.");
  }

  context.onLog("Upload a Snap: tapping this device's calibrated Upload a Snap Text point.");
  try {
    const point = await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatUploadSnapClickText",
      message => context.onLog(`Upload a Snap: ${message}`),
      "Snapchat: tap the calibrated Text control in the image editor",
    );
    context.onLog(`Upload a Snap: calibrated Text tap sent at (${point.x},${point.y}).`);
  } catch (error) {
    context.onLog(
      `Upload a Snap stopped: Upload a Snap Click Text is not calibrated for this device${error instanceof Error ? ` (${error.message})` : ""}.`,
    );
    return false;
  }
  await context.sleep(700, "exact");

  let keyboardVisible = false;
  for (let attempt = 0; attempt < 8; attempt++) {
    if (await android.isKeyboardShown(context.serial).catch(() => false)) {
      keyboardVisible = true;
      break;
    }
    if (attempt < 7) await context.sleep(300, "exact");
  }
  if (!keyboardVisible) {
    context.onLog("Upload a Snap stopped: Snapchat's caption keyboard did not open after tapping the calibrated Text control.");
    return false;
  }

  let typed;
  try {
    typed = await android.typeViaSavedCalibrationMap(
      context.serial,
      caption,
      context.effectiveTypingProfile(context.serial),
      message => context.onLog(`Upload a Snap: ${message}`),
      {
        debugLabel: "Snapchat image Snap caption",
        disableHumanErrors: true,
        compactLogs: true,
        onProgress: context.onProgress,
        batchTaps: true,
      },
    );
  } catch (error) {
    context.onLog(`Upload a Snap stopped: calibrated caption typing failed${error instanceof Error ? ` (${error.message})` : ""}.`);
    return false;
  }
  if (!typed.available || !typed.ok || typed.fatal || typed.missing.length > 0) {
    const detail = typed.missing.length ? `; missing calibrated key(s): ${[...new Set(typed.missing)].join(", ")}` : "";
    context.onLog(`Upload a Snap stopped: the caption could not be fully typed with this device's key calibration${detail}.`);
    return false;
  }
  context.onLog(`Upload a Snap: caption entered using the saved keyboard calibration (${caption.length} characters).`);

  context.onLog("Upload a Snap: committing the caption with the device's calibrated keyboard Enter/tick key.");
  if (!await android.tapCalibratedKeyboardKey(
    context.serial,
    "enter",
    message => context.onLog(`Upload a Snap: ${message}`),
  )) {
    context.onLog("Upload a Snap stopped: the calibrated keyboard Enter/tick key could not commit the caption.");
    return false;
  }
  await context.sleep(500, "exact");
  context.onLog("Upload a Snap: caption Enter/tick sent; proceeding to Send To.");
  return true;
}
