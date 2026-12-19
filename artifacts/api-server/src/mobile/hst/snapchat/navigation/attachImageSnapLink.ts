import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode } from "../context";
import { center, dump, tapNode, waitForSnapchatPageSettle } from "../runtime";

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/[·•–—-]/g, " ").replace(/\s+/g, " ");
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

type AttachedLinkTarget = {
  point: { x: number; y: number };
  bounds: [number, number, number, number];
  host: string;
};

function normalizedHostname(value: string): string | null {
  try {
    const candidate = value.trim();
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

function findAttachedLinkTarget(nodes: UiNode[], rawUrl: string): AttachedLinkTarget | null {
  const host = normalizedHostname(rawUrl);
  if (!host) return null;

  const hostNodes = nodes.filter(node =>
    node.visibleToUser !== false &&
    /TextView/i.test(node.className) &&
    [node.text, node.desc].some(value => normalizedHostname(value) === host),
  );
  if (hostNodes.length !== 1) return null;
  const hostNode = hostNodes[0];
  const [hostLeft, hostTop, hostRight, hostBottom] = hostNode.bounds;

  const titleNodes = nodes.filter(node => {
    if (node.visibleToUser === false || !/TextView/i.test(node.className)) return false;
    if (!/^tap to add me on\b/i.test(node.text.trim())) return false;
    const [left, top, right, bottom] = node.bounds;
    const horizontalOverlap = Math.min(right, hostRight) - Math.max(left, hostLeft);
    const verticalGap = hostTop - bottom;
    return horizontalOverlap > 0 &&
      top <= hostTop &&
      verticalGap >= 0 &&
      verticalGap <= Math.max(12, hostBottom - hostTop);
  });
  if (titleNodes.length !== 1) return null;

  const titleNode = titleNodes[0];
  const contentBounds: [number, number, number, number] = [
    Math.min(titleNode.bounds[0], hostLeft),
    Math.min(titleNode.bounds[1], hostTop),
    Math.max(titleNode.bounds[2], hostRight),
    Math.max(titleNode.bounds[3], hostBottom),
  ];
  const contentHeight = contentBounds[3] - contentBounds[1];
  const maxContainerHeight = contentHeight + Math.max(24, Math.round(contentHeight * 0.25));
  const containers = nodes.filter(node => {
    if (node.visibleToUser === false || !/(FrameLayout|ViewGroup|LinearLayout|RelativeLayout)/i.test(node.className)) {
      return false;
    }
    const [left, top, right, bottom] = node.bounds;
    return left <= contentBounds[0] &&
      top <= contentBounds[1] &&
      right >= contentBounds[2] &&
      bottom >= contentBounds[3] &&
      bottom - top <= maxContainerHeight;
  });
  const bounds = containers.sort((left, right) =>
    ((right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1])) -
    ((left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1])),
  )[0]?.bounds ?? contentBounds;
  return {
    point: {
      x: Math.round((bounds[0] + bounds[2]) / 2),
      y: Math.round((bounds[1] + bounds[3]) / 2),
    },
    bounds,
    host,
  };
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

type AttachButtonScan = {
  match?: {
    point: { x: number; y: number };
    bounds: [number, number, number, number];
  };
  candidateCount: number;
  largestBlueArea: number;
};

function findAttachToSnapButton(
  image: { width: number; height: number; channels: number; pixels: Buffer },
): AttachButtonScan | null {
  const { width, height, channels, pixels } = image;
  if (width <= 0 || height <= 0 || channels < 3 || pixels.length < width * height * channels) return null;

  const left = Math.floor(width * 0.15);
  const right = Math.ceil(width * 0.85);
  const top = Math.floor(height * 0.75);
  const bottom = Math.ceil(height * 0.98);
  const scanWidth = right - left;
  const scanHeight = bottom - top;
  const mask = new Uint8Array(scanWidth * scanHeight);
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);

  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const pixel = (y * width + x) * channels;
      const red = pixels[pixel];
      const green = pixels[pixel + 1];
      const blue = pixels[pixel + 2];
      if (
        blue >= 120 &&
        green >= 90 &&
        blue - red >= 45 &&
        green - red >= 30 &&
        blue >= green * 0.92
      ) {
        mask[(y - top) * scanWidth + (x - left)] = 1;
      }
    }
  }

  const candidates: AttachButtonScan["match"][] = [];
  let largestBlueArea = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let area = 0;
    let minX = scanWidth;
    let maxX = -1;
    let minY = scanHeight;
    let maxY = -1;

    while (head < tail) {
      const index = queue[head++];
      const localX = index % scanWidth;
      const localY = Math.floor(index / scanWidth);
      area++;
      minX = Math.min(minX, localX);
      maxX = Math.max(maxX, localX);
      minY = Math.min(minY, localY);
      maxY = Math.max(maxY, localY);

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nextX = localX + dx;
          const nextY = localY + dy;
          if (nextX < 0 || nextX >= scanWidth || nextY < 0 || nextY >= scanHeight) continue;
          const next = nextY * scanWidth + nextX;
          if (!mask[next] || visited[next]) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }

    largestBlueArea = Math.max(largestBlueArea, area);
    const boxWidth = maxX - minX + 1;
    const boxHeight = maxY - minY + 1;
    const centerX = left + (minX + maxX) / 2;
    const centerY = top + (minY + maxY) / 2;
    const qualifies =
      area >= Math.max(400, Math.round(width * height * 0.0004)) &&
      boxWidth >= width * 0.22 &&
      boxWidth <= width * 0.7 &&
      boxHeight >= height * 0.025 &&
      boxHeight <= height * 0.09 &&
      boxWidth / boxHeight >= 2.4 &&
      centerX >= width * 0.34 &&
      centerX <= width * 0.66 &&
      centerY >= height * 0.8 &&
      centerY <= height * 0.96;
    if (qualifies) {
      const bounds: [number, number, number, number] = [
        left + minX,
        top + minY,
        left + maxX + 1,
        top + maxY + 1,
      ];
      candidates.push({
        point: {
          x: Math.round((bounds[0] + bounds[2]) / 2),
          y: Math.round((bounds[1] + bounds[3]) / 2),
        },
        bounds,
      });
    }
  }

  return {
    ...(candidates.length === 1 ? { match: candidates[0] } : {}),
    candidateCount: candidates.length,
    largestBlueArea,
  };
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

  context.onLog("Upload a Snap: the editor More chevron was already tapped before Crop; tapping this device's Upload a Snap Paperclip calibration directly.");
  try {
    const point = await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatUploadSnapClickPaperclip",
      message => context.onLog(`Upload a Snap: ${message}`),
      "Snapchat: tap the Upload a Snap calibrated Paperclip control in the image editor",
    );
    context.onLog(`Upload a Snap: calibrated Paperclip tap sent at (${point.x},${point.y}).`);
  } catch (error) {
    context.onLog(
      `Upload a Snap stopped: its Paperclip tap is not calibrated for this device${error instanceof Error ? ` (${error.message})` : ""}.`,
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

  context.onLog("Upload a Snap: pressing the keyboard Search action to load the link preview.");
  if (!await android.tapCalibratedKeyboardKey(
    context.serial,
    "search",
    message => context.onLog(`Upload a Snap: ${message}`),
  )) {
    context.onLog("Upload a Snap stopped: the keyboard Search action could not be tapped.");
    return false;
  }

  await waitForSnapchatPageSettle(context, "Upload a Snap link preview");
  state = await dump(context.serial);
  const screenRoot = state.nodes[0];
  if (!screenRoot) {
    context.onLog("Upload a Snap stopped: the link-preview hierarchy did not provide screen bounds for Attach to Snap.");
    return false;
  }
  const [screenLeft, screenTop, screenRight, screenBottom] = screenRoot.bounds;
  const screenWidth = screenRight - screenLeft;
  const screenHeight = screenBottom - screenTop;
  if (screenWidth <= 0 || screenHeight <= 0) {
    context.onLog("Upload a Snap stopped: the link-preview hierarchy provided invalid screen bounds for Attach to Snap.");
    return false;
  }
  const screenshot = await android.captureScreenPixels(context.serial);
  if (!screenshot) {
    context.onLog("Upload a Snap stopped: the post-Search screenshot was unavailable, so Attach to Snap could not be visually confirmed.");
    return false;
  }
  const scan = findAttachToSnapButton(screenshot);
  if (!scan) {
    context.onLog(
      `Upload a Snap stopped: Attach to Snap screenshot scan could not read the captured pixels ` +
      `(${screenshot.width}×${screenshot.height}, ${screenshot.channels} channels); no tap sent.`,
    );
    return false;
  }
  if (!scan.match) {
    context.onLog(
      `Upload a Snap stopped: Attach to Snap was not visually confirmed after Search; no tap sent. ` +
      `Screenshot=${screenshot.width}×${screenshot.height}, UI bounds=${screenWidth}×${screenHeight}, ` +
      `qualifying blue button matches=${scan.candidateCount}, largest blue region=${scan.largestBlueArea} pixels.`,
    );
    return false;
  }
  const attachX = scan.match.point.x;
  const attachY = scan.match.point.y;
  context.onLog(
    `Upload a Snap: screenshot confirmed the blue Attach to Snap button at [${scan.match.bounds.join(",")}]; ` +
    `tapping its screenshot-coordinate center (${attachX},${attachY}) from ${screenshot.width}×${screenshot.height}; ` +
    `UI root bounds=[${screenRoot.bounds.join(",")}].`,
  );
  await android.tap(
    context.serial,
    attachX,
    attachY,
    "bot",
    "Snapchat: attach the loaded link preview to the image Snap",
    "automation",
    { exact: true },
  );
  await waitForSnapchatPageSettle(context, "Upload a Snap editor after link attachment");
  state = await dump(context.serial);
  const attachedLink = findAttachedLinkTarget(state.nodes, url);
  if (!attachedLink) {
    context.onLog(
      "Upload a Snap stopped: Snapchat's attached link label and URL host did not identify one unique live sticker; no drag sent.",
    );
    return false;
  }
  const { x: startX, y: startY } = attachedLink.point;
  const endY = startY + 75;
  context.onLog(
    `Upload a Snap: Snapchat's live link sticker for ${attachedLink.host} is at ` +
    `[${attachedLink.bounds.join(",")}]; dragging from its center (${startX},${startY}) ` +
    `to (${startX},${endY}), 75px down.`,
  );
  await android.swipe(
    context.serial,
    startX,
    startY,
    startX,
    endY,
    300,
    false,
  );
  await waitForSnapchatPageSettle(context, "Upload a Snap editor after link sticker drag");
  state = await dump(context.serial);
  const movedLink = findAttachedLinkTarget(state.nodes, url);
  if (!movedLink) {
    context.onLog("Upload a Snap stopped: the attached link sticker was not found after the drag; Send To was not opened.");
    return false;
  }
  const movedBy = movedLink.point.y - startY;
  if (Math.abs(movedBy - 75) > 20) {
    context.onLog(
      `Upload a Snap stopped: the link sticker moved ${movedBy}px vertically; ` +
      `the requested 75px downward move was not confirmed, so Send To was not opened.`,
    );
    return false;
  }
  context.onLog(`Upload a Snap: verified the attached link sticker moved down ${movedBy}px.`);
  return true;
}
