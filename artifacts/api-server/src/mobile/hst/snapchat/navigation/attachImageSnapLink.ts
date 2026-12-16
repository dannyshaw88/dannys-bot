import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode } from "../context";
import { center, dump, shortResourceId, tapNode, waitForSnapchatPageSettle } from "../runtime";

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/[·•–—-]/g, " ").replace(/\s+/g, " ");
}

function findEditorMoreChevron(nodes: UiNode[]): UiNode | undefined {
  const root = nodes[0];
  if (!root) return undefined;
  const [rootLeft, rootTop, rootRight, rootBottom] = root.bounds;
  const screenWidth = rootRight - rootLeft;
  const screenHeight = rootBottom - rootTop;
  if (screenWidth <= 0 || screenHeight <= 0) return undefined;

  const isRightToolbarNode = (node: UiNode) => {
    const [left, top, right, bottom] = node.bounds;
    const point = center(node);
    return point.x >= rootLeft + screenWidth * 0.68 &&
      point.y >= rootTop + screenHeight * 0.06 &&
      point.y <= rootTop + screenHeight * 0.86 &&
      right - left <= screenWidth * 0.2 &&
      bottom - top <= screenHeight * 0.12;
  };
  const labels = new Set(["more", "more tools", "show more tools", "expand tools"]);
  const labelNode = nodes.find(node =>
    isRightToolbarNode(node) &&
    (shortResourceId(node) === "more" ||
      labels.has(normalize(node.text)) ||
      labels.has(normalize(node.desc))),
  );
  if (!labelNode || labelNode.clickable) return labelNode;

  const point = center(labelNode);
  return nodes
    .filter(node => {
      const [left, top, right, bottom] = node.bounds;
      return node.clickable &&
        isRightToolbarNode(node) &&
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

function paperclipIsExposed(nodes: UiNode[]): boolean {
  return nodes.some(node =>
    /paper.?clip|attach link/i.test(`${node.text} ${node.desc} ${node.resourceId}`),
  );
}

function findLabeledControl(nodes: UiNode[], labels: string[]): UiNode | undefined {
  const normalizedLabels = new Set(labels.map(normalize));
  const labelNode = nodes.find(node =>
    normalizedLabels.has(normalize(node.text)) ||
    normalizedLabels.has(normalize(node.desc)),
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

function findUrlField(nodes: UiNode[]): UiNode | undefined {
  return nodes.find(node =>
    node.resourceId.split("/").pop() === "attachment-editor-text-field",
  ) ?? nodes
    .filter(node =>
      /edittext/i.test(node.className) ||
      (/url|link/i.test(node.resourceId) && (node.focusable || node.clickable)),
    )
    .sort((a, b) =>
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]) -
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]),
    )[0];
}

function hasClipboardAccessPrompt(nodes: UiNode[]): boolean {
  const hasTitle = nodes.some(node =>
    /show links i['’]ve recently copied\?/i.test(`${node.text} ${node.desc}`),
  );
  const hasExplanation = nodes.some(node =>
    /requires clipboard access for snapchat/i.test(`${node.text} ${node.desc}`),
  );
  return hasTitle && hasExplanation;
}

export async function attachImageSnapLink(context: SnapchatContext, rawUrl: string): Promise<boolean> {
  const url = rawUrl.trim();
  if (!url) {
    context.onLog("Upload a Snap stopped: Add a link is enabled but its link field is empty.");
    return false;
  }

  let state = await dump(context.serial);
  if (!findLabeledControl(state.nodes, ["send to"])) {
    context.onLog("Upload a Snap stopped: the image Snap editor was not visible before opening the Paperclip.");
    return false;
  }

  if (!paperclipIsExposed(state.nodes)) {
    const moreChevron = findEditorMoreChevron(state.nodes);
    if (!moreChevron) {
      context.onLog("Upload a Snap stopped: Snapchat's right-side More control was not exposed before opening the Paperclip.");
      return false;
    }
    const morePoint = center(moreChevron);
    context.onLog(`Upload a Snap: tapping the live More chevron at (${morePoint.x},${morePoint.y}) to expose the Paperclip.`);
    if (!await tapNode(context, moreChevron, "expand the image Snap editor toolbar with its More chevron", 2_500, true)) return false;
  } else {
    context.onLog("Upload a Snap: the live tree already exposes the Paperclip, so the toolbar is not toggled again.");
  }

  context.onLog("Upload a Snap: tapping this device's calibrated Click Paperclip point.");
  try {
    const point = await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatClickPaperclip",
      message => context.onLog(`Upload a Snap: ${message}`),
      "Snapchat: tap the calibrated Paperclip control in the image editor",
    );
    context.onLog(`Upload a Snap: calibrated Paperclip tap sent at (${point.x},${point.y}).`);
  } catch (error) {
    context.onLog(
      `Upload a Snap stopped: Click Paperclip is not calibrated for this device${error instanceof Error ? ` (${error.message})` : ""}.`,
    );
    return false;
  }
  await waitForSnapchatPageSettle(context, "Upload a Snap link editor");
  state = await dump(context.serial);

  let clipboardPromptDismissed = false;
  const dismissClipboardPrompt = async (): Promise<boolean> => {
    if (!hasClipboardAccessPrompt(state.nodes)) return true;
    const notNowButton = findLabeledControl(state.nodes, ["not now"]);
    if (!notNowButton) {
      context.onLog("Upload a Snap stopped: Snapchat's clipboard prompt appeared without a visible Not now button.");
      return false;
    }
    if (clipboardPromptDismissed) {
      context.onLog("Upload a Snap stopped: Snapchat's clipboard prompt reappeared after dismissal.");
      return false;
    }
    context.onLog("Upload a Snap: dismissing Snapchat's clipboard prompt with Not now.");
    if (!await tapNode(context, notNowButton, "dismiss Snapchat's clipboard prompt with Not now", 350, true)) return false;
    clipboardPromptDismissed = true;
    state = await dump(context.serial);
    return true;
  };

  if (!await dismissClipboardPrompt()) return false;
  let urlField = findUrlField(state.nodes);
  if (!urlField) {
    context.onLog("Upload a Snap stopped: the Snapchat Link screen did not expose a URL text field.");
    return false;
  }

  if (!urlField.focused) {
    if (!await tapNode(context, urlField, "focus the Snapchat link text field", 200)) return false;
    state = await dump(context.serial);
    if (!await dismissClipboardPrompt()) return false;
    urlField = findUrlField(state.nodes) ?? urlField;
  }

  let typed;
  context.onLog("Upload a Snap: typing the configured URL with this device's saved keyboard calibration.");
  try {
    typed = await android.typeViaSavedCalibrationMap(
      context.serial,
      url,
      context.effectiveTypingProfile(context.serial),
      message => context.onLog(`Upload a Snap: ${message}`),
      {
        debugLabel: "Snapchat image Snap link",
        disableHumanErrors: true,
        compactLogs: true,
        onProgress: context.onProgress,
        batchTaps: true,
      },
    );
  } catch (error) {
    context.onLog(`Upload a Snap stopped: calibrated link typing failed${error instanceof Error ? ` (${error.message})` : ""}.`);
    return false;
  }
  if (!typed.available || !typed.ok || typed.fatal || typed.missing.length > 0) {
    const detail = typed.missing.length ? `; missing calibrated key(s): ${[...new Set(typed.missing)].join(", ")}` : "";
    context.onLog(`Upload a Snap stopped: the link could not be fully typed with this device's key calibration${detail}.`);
    return false;
  }
  context.onLog("Upload a Snap: link text entered using the device's saved keyboard calibration.");

  context.onLog("Upload a Snap: pressing the saved Enter/Search calibration to load the link preview.");
  if (!await android.tapCalibratedKeyboardKey(
    context.serial,
    "enter",
    message => context.onLog(`Upload a Snap: ${message}`),
    { directSavedCalibration: true },
  )) {
    context.onLog("Upload a Snap stopped: the calibrated keyboard Enter/Search key could not be tapped.");
    return false;
  }

  await waitForSnapchatPageSettle(context, "Upload a Snap link preview");
  context.onLog("Upload a Snap: tapping this device's calibrated Attach to Snap point on the link preview.");
  try {
    const point = await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatUploadSnapAttachLink",
      message => context.onLog(`Upload a Snap: ${message}`),
      "Snapchat: attach the link preview to the image Snap",
    );
    context.onLog(`Upload a Snap: calibrated Attach to Snap tap sent at (${point.x},${point.y}).`);
  } catch (error) {
    context.onLog(
      `Upload a Snap stopped: Upload a Snap Attach Link is not calibrated for this device${error instanceof Error ? ` (${error.message})` : ""}.`,
    );
    return false;
  }
  await waitForSnapchatPageSettle(context, "Upload a Snap editor after link attachment");
  return true;
}
