import * as android from "../../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, tapNode, waitForSnapchatPageSettle } from "../runtime";
import { scanMassSnapAttachButton } from "./massSnapAttachButton";
import { findMassSnapLinkCardCenter } from "./massSnapLinkCard";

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
      "snapchatClickPaperclip",
      message => context.onLog(`Mass Snap: ${message}`),
      "Snapchat: tap the video-calibrated Paperclip position for Mass Snap",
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
  const searchActionTapped = await android.tapCalibratedKeyboardKey(
    context.serial,
    "search",
    message => context.onLog(`Mass Snap: ${message}`),
  );
  let usingEnterAction = false;
  if (!searchActionTapped) {
    context.onLog("Mass Snap: no Search key was available; using the saved Enter calibration and skipping Attach to Snap.");
    if (!await android.tapCalibratedKeyboardKey(
      context.serial,
      "enter",
      message => context.onLog(`Mass Snap: ${message}`),
      { directSavedCalibration: true },
    )) {
      context.onLog("Mass Snap stopped: the saved keyboard Enter calibration was unavailable or unsafe.");
      return false;
    }
    usingEnterAction = true;
  }
  await waitForSnapchatPageSettle(context, "Mass Snap link preview");
  state = await dump(context.serial);
  const attachedByKeyboardAction =
    Boolean(findLabel(state.nodes, ["Remove attachment"])) ||
    Boolean(findLabel(state.nodes, ["Send To"]) && findMassSnapLinkCardCenter(state.xml));
  if (usingEnterAction) {
    context.onLog("Mass Snap: Enter action selected; skipping the Attach to Snap tap.");
  } else if (attachedByKeyboardAction) {
    context.onLog("Mass Snap: keyboard action already attached the URL; skipping the Attach to Snap tap.");
  } else {
    const screenshot = await android.captureScreenPixels(context.serial);
    if (!screenshot) {
      context.onLog("Mass Snap stopped: the link preview screenshot was unavailable; no Attach tap was sent.");
      return false;
    }
    const scan = scanMassSnapAttachButton(screenshot);
    if (!scan.match) {
      context.onLog(`Mass Snap stopped: Attach to Snap was not uniquely confirmed in the live screenshot (${scan.count} candidates).`);
      return false;
    }
    context.onLog(
      `Mass Snap: screenshot confirmed the ${scan.match.color} Attach to Snap button ` +
      `at [${scan.match.bounds.join(",")}]; tapping its live center.`,
    );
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
  }
  const card = findMassSnapLinkCardCenter(state.xml);
  if (!card) {
    context.onLog("Mass Snap stopped: no unique live link-card container was found; no drag was sent.");
    return false;
  }
  context.onLog(`Mass Snap: found the smallest live link-card wrapper [${card.bounds.join(",")}]; dragging from its center.`);
  const distance = Number.isInteger(dragSetting) && dragSetting !== null && dragSetting >= 1 && dragSetting <= 9999
    ? dragSetting
    : 500;
  await android.swipe(context.serial, card.x, card.y, card.x, card.y + distance, 300, false);
  await waitForSnapchatPageSettle(context, "Mass Snap editor after link-card drag");
  state = await dump(context.serial);
  const moved = findMassSnapLinkCardCenter(state.xml);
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
