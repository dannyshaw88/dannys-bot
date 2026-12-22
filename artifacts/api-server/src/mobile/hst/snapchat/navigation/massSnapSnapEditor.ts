import * as android from "../../../androidManager";
import type { ScreenPixels } from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, shortResourceId, tapNode, waitForSnapchatPageSettle } from "../runtime";
import { decodeXmlText } from "../xmlText";

function normalized(value: string): string {
  return value.trim().toLowerCase().replace(/[·•–—-]/g, " ").replace(/\s+/g, " ");
}

function findLabel(nodes: UiNode[], labels: string[]): UiNode | undefined {
  const wanted = new Set(labels.map(normalized));
  const node = nodes.find(candidate =>
    wanted.has(normalized(candidate.text)) || wanted.has(normalized(candidate.desc)),
  );
  if (!node || node.clickable) return node;
  const point = center(node);
  return nodes
    .filter(candidate =>
      candidate.clickable &&
      point.x >= candidate.bounds[0] && point.x <= candidate.bounds[2] &&
      point.y >= candidate.bounds[1] && point.y <= candidate.bounds[3],
    )
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0] ?? node;
}

async function waitForLabel(
  context: SnapchatContext,
  labels: string[],
  attempts = 10,
): Promise<{ state: UiState; node: UiNode } | null> {
  let state = await dump(context.serial);
  for (let attempt = 0; attempt < attempts && !context.isAborted(); attempt++) {
    const node = findLabel(state.nodes, labels);
    if (node) return { state, node };
    if (attempt + 1 < attempts) {
      await context.sleep(500, "exact");
      state = await dump(context.serial);
    }
  }
  return null;
}

function cropShapeScore(
  screen: ScreenPixels,
  point: { x: number; y: number },
): number {
  const template = [
    "....#...............",
    "....#...............",
    "....#...............",
    "#####...#####.......",
    "#####...#######.....",
    "....#.........#.....",
    "....#.........#.....",
    "....#.........#.....",
    "....#.........#.....",
    "....#.........#.....",
    "....#.........#.....",
    "....#...............",
    "....#...............",
    "....#...............",
    "....##############..",
    "..............#.....",
    "..............#.....",
    "..............#.....",
    "..............#.....",
    "..............#.....",
  ];
  const foreground: Array<{ x: number; y: number }> = [];
  template.forEach((row, y) => [...row].forEach((value, x) => value === "#" && foreground.push({ x, y })));
  const readLuma = (x: number, y: number) => {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= screen.width || py >= screen.height) return null;
    const offset = (py * screen.width + px) * screen.channels;
    const red = screen.pixels[offset] ?? 0;
    const green = screen.pixels[offset + 1] ?? red;
    const blue = screen.pixels[offset + 2] ?? red;
    return (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  };
  let best = -Infinity;
  for (const scale of [1, 1.4, 1.8, 2.2, 2.6, 3, 3.4, 3.8, 4.2]) {
    const left = point.x - (template[0].length * scale) / 2;
    const top = point.y - (template.length * scale) / 2;
    let foregroundTotal = 0;
    let edgeTotal = 0;
    let count = 0;
    for (const pixel of foreground) {
      const x = left + (pixel.x + 0.5) * scale;
      const y = top + (pixel.y + 0.5) * scale;
      const value = readLuma(x, y);
      if (value === null) continue;
      foregroundTotal += value;
      count++;
      for (const [dx, dy] of [[-2, 0], [2, 0], [0, -2], [0, 2]]) {
        const surrounding = readLuma(x + dx * scale, y + dy * scale);
        if (surrounding !== null) edgeTotal += value - surrounding;
      }
    }
    if (count) best = Math.max(best, foregroundTotal / count * 0.35 + edgeTotal / (count * 4) * 0.65);
  }
  return best;
}

async function cropSnapImage(context: SnapchatContext): Promise<boolean> {
  const screen = android.getScreenSize(context.serial);
  let state = await dump(context.serial);
  let crop = state.nodes.find(node => /crop/i.test(`${node.text} ${node.desc} ${node.resourceId}`));
  if (!crop) {
    const more = state.nodes.find(node =>
      shortResourceId(node) === "more" ||
      /^(?:more tools|show more tools)$/i.test((node.text || node.desc).trim()),
    );
    if (!more) {
      context.onLog("Mass Snap stopped: the image editor did not expose its live More control.");
      return false;
    }
    if (!await tapNode(context, more, "expand Mass Snap image-editor tools", 600, true)) return false;
    state = await dump(context.serial);
    for (let attempt = 0; attempt < 4 && !context.isAborted(); attempt++) {
      crop = state.nodes.find(node => /crop/i.test(`${node.text} ${node.desc} ${node.resourceId}`));
      if (crop) break;
      if (attempt < 3) {
        await context.sleep(300, "exact");
        state = await dump(context.serial);
      }
    }
  }
  if (!crop) {
    const pixels = await android.captureScreenPixels(context.serial);
    if (pixels) {
      const candidates = state.nodes.filter(node => {
        const width = node.bounds[2] - node.bounds[0];
        const height = node.bounds[3] - node.bounds[1];
        const point = center(node);
        return /(?:View|Image)/i.test(node.className) &&
          width >= 28 && height >= 28 &&
          width <= screen.w * 0.22 && height <= screen.h * 0.12 &&
          point.x >= screen.w * 0.78 &&
          point.y >= screen.h * 0.08 && point.y <= screen.h * 0.86;
      });
      const scored = candidates.map(node => ({ node, score: cropShapeScore(pixels, center(node)) }))
        .sort((a, b) => b.score - a.score);
      if (scored[0] && scored[0].score >= 0.18 &&
          (scored[0].score - (scored[1]?.score ?? Number.NEGATIVE_INFINITY)) >= 0.015) {
        crop = scored[0].node;
      }
    }
  }
  if (!crop) {
    context.onLog("Mass Snap stopped: the live Crop control was not identified; no editor tap was guessed.");
    return false;
  }
  if (!await tapNode(context, crop, "open Mass Snap Crop editor", 600, true)) return false;
  const zoom = await waitForLabel(context, ["Zoom"]);
  if (!zoom || !await tapNode(context, zoom.node, "zoom Mass Snap image to fill", 600, true)) return false;
  const finish = await waitForLabel(context, ["Finish", "Done"]);
  if (!finish || !await tapNode(context, finish.node, "confirm Mass Snap image crop", 700, true)) return false;
  return true;
}

type BlueButtonMatch = { point: { x: number; y: number }; bounds: [number, number, number, number] };

function scanAttachButton(image: ScreenPixels): { match?: BlueButtonMatch; count: number } {
  const { width, height, channels, pixels } = image;
  if (width <= 0 || height <= 0 || channels < 3 || pixels.length < width * height * channels) return { count: 0 };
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
      if (blue >= 120 && green >= 90 && blue - red >= 45 && green - red >= 30 && blue >= green * 0.92) {
        mask[(y - top) * scanWidth + (x - left)] = 1;
      }
    }
  }
  const matches: BlueButtonMatch[] = [];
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
      const x = index % scanWidth;
      const y = Math.floor(index / scanWidth);
      area++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextX >= scanWidth || nextY < 0 || nextY >= scanHeight) continue;
          const next = nextY * scanWidth + nextX;
          if (!mask[next] || visited[next]) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    const boxWidth = maxX - minX + 1;
    const boxHeight = maxY - minY + 1;
    const centerX = left + (minX + maxX) / 2;
    const centerY = top + (minY + maxY) / 2;
    if (
      area >= Math.max(400, Math.round(width * height * 0.0004)) &&
      boxWidth >= width * 0.22 && boxWidth <= width * 0.7 &&
      boxHeight >= height * 0.025 && boxHeight <= height * 0.09 &&
      boxWidth / boxHeight >= 2.4 &&
      centerX >= width * 0.34 && centerX <= width * 0.66 &&
      centerY >= height * 0.8 && centerY <= height * 0.96
    ) {
      const bounds: [number, number, number, number] = [left + minX, top + minY, left + maxX + 1, top + maxY + 1];
      matches.push({
        point: { x: Math.round((bounds[0] + bounds[2]) / 2), y: Math.round((bounds[1] + bounds[3]) / 2) },
        bounds,
      });
    }
  }
  return matches.length === 1 ? { match: matches[0], count: 1 } : { count: matches.length };
}

type LinkTreeNode = { className: string; bounds?: [number, number, number, number]; children: LinkTreeNode[] };

function parseLinkTree(xml: string): LinkTreeNode[] {
  const roots: LinkTreeNode[] = [];
  const stack: Array<{ tag: string; node: LinkTreeNode | null }> = [];
  const tags = /<\s*(\/?)\s*([A-Za-z_][\w.:-]*)\b([^<>]*?)>/g;
  const attr = (source: string, name: string) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = source.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
    return decodeXmlText(match?.[1] ?? match?.[2] ?? "");
  };
  let match: RegExpExecArray | null;
  while ((match = tags.exec(xml)) !== null) {
    const [, closing, tag, raw] = match;
    if (closing) {
      for (let index = stack.length - 1; index >= 0; index--) {
        const entry = stack.pop();
        if (entry?.tag === tag) break;
      }
      continue;
    }
    const className = attr(raw, "class") || (tag === "node" ? "" : tag);
    const values = attr(raw, "bounds").match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    const bounds = values?.length === 4 && values.every(Number.isFinite)
      ? values.map(Math.round) as [number, number, number, number]
      : undefined;
    const node = className ? { className, bounds, children: [] as LinkTreeNode[] } : null;
    const parent = [...stack].reverse().find(entry => entry.node)?.node;
    if (node) {
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    if (!raw.trimEnd().endsWith("/")) stack.push({ tag, node });
  }
  return roots;
}

function containsLinkImage(node: LinkTreeNode): boolean {
  return /ImageView|ImageButton/i.test(node.className) || node.children.some(containsLinkImage);
}

function findLinkCardCenter(xml: string): { x: number; y: number; bounds: [number, number, number, number] } | null {
  const candidates: Array<[number, number, number, number]> = [];
  const visit = (node: LinkTreeNode) => {
    const bounds = node.bounds;
    if (/LinearLayout/i.test(node.className) && bounds && node.children.length === 2) {
      const images = node.children.filter(containsLinkImage);
      const content = node.children.filter(child => !containsLinkImage(child));
      const width = bounds[2] - bounds[0];
      const height = bounds[3] - bounds[1];
      if (images.length === 1 && content.length === 1 && width > height * 2 && images[0].bounds && content[0].bounds) {
        const image = images[0].bounds;
        const text = content[0].bounds;
        const overlap = Math.max(0, Math.min(image[3], text[3]) - Math.max(image[1], text[1]));
        const shortest = Math.min(image[3] - image[1], text[3] - text[1]);
        const adjacent = Math.min(image[2], text[2]) >= Math.max(image[0], text[0]) - width * 0.08;
        if (image[2] - image[0] > width * 0.08 &&
            text[2] - text[0] > width * 0.4 &&
            shortest > 0 && overlap / shortest >= 0.7 && adjacent) candidates.push(bounds);
      }
    }
    node.children.forEach(visit);
  };
  parseLinkTree(xml).forEach(visit);
  const unique = [...new Map(candidates.map(bounds => [bounds.join(","), bounds])).values()];
  if (unique.length !== 1) return null;
  const bounds = unique[0];
  return { x: Math.round((bounds[0] + bounds[2]) / 2), y: Math.round((bounds[1] + bounds[3]) / 2), bounds };
}

async function attachMassSnapLink(context: SnapchatContext, rawUrl: string, dragSetting: number | null): Promise<boolean> {
  const url = rawUrl.trim();
  if (!url) {
    context.onLog("Mass Snap stopped: Add a link is enabled but its URL is empty.");
    return false;
  }
  let state = await dump(context.serial);
  if (!findLabel(state.nodes, ["Send To"])) {
    context.onLog("Mass Snap stopped: the image editor was not confirmed before opening its link control.");
    return false;
  }
  try {
    await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatUploadSnapClickPaperclip",
      message => context.onLog(`Mass Snap: ${message}`),
      "Snapchat: tap the Mass Snap calibrated Paperclip control",
    );
  } catch (error) {
    context.onLog(`Mass Snap stopped: the Paperclip calibration was unavailable (${error instanceof Error ? error.message : String(error)}).`);
    return false;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap link editor");
  state = await dump(context.serial);
  const hasClipboardPrompt = (nodes: UiNode[]) =>
    nodes.some(node => /show links i['’]ve recently copied\?/i.test(`${node.text} ${node.desc}`)) &&
    nodes.some(node => /requires clipboard access for snapchat/i.test(`${node.text} ${node.desc}`));
  if (hasClipboardPrompt(state.nodes)) {
    const notNow = findLabel(state.nodes, ["Not now"]);
    if (!notNow || !await tapNode(context, notNow, "dismiss Snapchat clipboard prompt for Mass Snap", 350, true)) {
      context.onLog("Mass Snap stopped: Snapchat's clipboard prompt could not be safely dismissed.");
      return false;
    }
    state = await dump(context.serial);
    if (hasClipboardPrompt(state.nodes)) {
      context.onLog("Mass Snap stopped: Snapchat's clipboard prompt remained after dismissal.");
      return false;
    }
  }
  let urlField = state.nodes.find(node => node.resourceId.split("/").pop() === "attachment-editor-text-field") ??
    state.nodes.filter(node => /edittext/i.test(node.className) || (/url|link/i.test(node.resourceId) && (node.focusable || node.clickable)))
      .sort((a, b) =>
        (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]) -
        (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]),
      )[0];
  if (!urlField) {
    context.onLog("Mass Snap stopped: Snapchat's live link URL field was not exposed.");
    return false;
  }
  if (!urlField.focused && !await tapNode(context, urlField, "focus Mass Snap URL field", 200, true)) return false;
  const typed = await android.typeViaSavedCalibrationMap(
    context.serial,
    url,
    context.effectiveTypingProfile(context.serial),
    message => context.onLog(`Mass Snap: ${message}`),
    { debugLabel: "Snapchat Mass Snap link", disableHumanErrors: true, compactLogs: true, onProgress: context.onProgress, batchTaps: true },
  );
  if (!typed.available || !typed.ok || typed.fatal || typed.missing.length) {
    context.onLog("Mass Snap stopped: the link URL could not be completely typed with the saved keyboard calibration.");
    return false;
  }
  if (!await android.tapCalibratedKeyboardKey(context.serial, "search", message => context.onLog(`Mass Snap: ${message}`))) {
    context.onLog("Mass Snap stopped: the keyboard Search action was not available.");
    return false;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap link preview");
  state = await dump(context.serial);
  const screenshot = await android.captureScreenPixels(context.serial);
  if (!screenshot) {
    context.onLog("Mass Snap stopped: the link preview screenshot was unavailable; no Attach tap was sent.");
    return false;
  }
  const scan = scanAttachButton(screenshot);
  if (!scan.match) {
    context.onLog(`Mass Snap stopped: Attach to Snap was not uniquely confirmed in the live screenshot (${scan.count} candidates).`);
    return false;
  }
  await android.tap(
    context.serial,
    scan.match.point.x,
    scan.match.point.y,
    "bot",
    "Snapchat: attach the Mass Snap link preview",
    "automation",
    { exact: true },
  );
  await waitForSnapchatPageSettle(context, "Mass Snap editor after link attachment");
  state = await dump(context.serial);
  const card = findLinkCardCenter(state.xml);
  if (!card) {
    context.onLog("Mass Snap stopped: no unique live link-card container was found; no drag was sent.");
    return false;
  }
  const distance = Number.isInteger(dragSetting) && dragSetting !== null && dragSetting >= 1 && dragSetting <= 9999
    ? dragSetting
    : 500;
  await android.swipe(context.serial, card.x, card.y, card.x, card.y + distance, 300, false);
  await waitForSnapchatPageSettle(context, "Mass Snap editor after link-card drag");
  state = await dump(context.serial);
  const moved = findLinkCardCenter(state.xml);
  if (!moved || Math.abs((moved.y - card.y) - distance) > 20) {
    context.onLog("Mass Snap stopped: the configured link-card drag was not verified; Send To was not opened.");
    return false;
  }
  return true;
}

async function addMassSnapCaption(context: SnapchatContext, rawCaption: string, linkAttached: boolean): Promise<boolean> {
  const caption = rawCaption.trim().replace(/\{([^{}]+)\}|\[([^[\]]+)\]/g, (match, curly, square) => {
    const content = curly ?? square ?? "";
    if (!content.includes("|")) return match;
    const choices = content.split("|");
    return choices[Math.floor(Math.random() * choices.length)] ?? "";
  }).trim();
  if (!caption) return true;
  const state = await dump(context.serial);
  const sendToVisible = Boolean(findLabel(state.nodes, ["Send To"]));
  if (!sendToVisible && !linkAttached) {
    context.onLog("Mass Snap stopped: the Snap editor was not visible before adding its caption.");
    return false;
  }
  if (!linkAttached && await android.isKeyboardShown(context.serial).catch(() => false)) {
    await android.keyevent(context.serial, 4);
    await context.sleep(350, "exact");
    if (!findLabel((await dump(context.serial)).nodes, ["Send To"])) {
      context.onLog("Mass Snap stopped: the existing keyboard could not be dismissed safely.");
      return false;
    }
  }
  try {
    await android.tapCalibratedNavigationControl(
      context.serial,
      "snapchatUploadSnapClickText",
      message => context.onLog(`Mass Snap: ${message}`),
      "Snapchat: tap the Mass Snap calibrated Text control",
    );
  } catch (error) {
    context.onLog(`Mass Snap stopped: the Text calibration was unavailable (${error instanceof Error ? error.message : String(error)}).`);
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
    context.onLog("Mass Snap stopped: the caption keyboard did not open.");
    return false;
  }
  const typed = await android.typeViaSavedCalibrationMap(
    context.serial,
    caption,
    context.effectiveTypingProfile(context.serial),
    message => context.onLog(`Mass Snap: ${message}`),
    { debugLabel: "Snapchat Mass Snap caption", disableHumanErrors: true, compactLogs: true, onProgress: context.onProgress, batchTaps: true },
  );
  if (!typed.available || !typed.ok || typed.fatal || typed.missing.length) {
    context.onLog("Mass Snap stopped: the caption could not be completely typed.");
    return false;
  }
  if (!await android.tapCalibratedKeyboardKey(context.serial, "enter", message => context.onLog(`Mass Snap: ${message}`))) {
    context.onLog("Mass Snap stopped: the keyboard Enter/tick action was unavailable.");
    return false;
  }
  await context.sleep(500, "exact");
  return true;
}

export async function prepareMassSnapEditor(
  context: SnapchatContext,
  options: { addLink: boolean; linkUrl: string; linkCardDragPixels: number | null; caption: string },
): Promise<boolean> {
  if (options.addLink && !await attachMassSnapLink(context, options.linkUrl, options.linkCardDragPixels)) return false;
  if (options.caption.trim() && !await addMassSnapCaption(context, options.caption, options.addLink)) return false;
  return true;
}

export { cropSnapImage as applyMassSnapCrop };
