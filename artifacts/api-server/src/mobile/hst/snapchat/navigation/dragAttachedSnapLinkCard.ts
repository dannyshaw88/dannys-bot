import * as android from "../../../androidManager";
import type { SnapchatContext } from "../context";
import { dump, waitForSnapchatPageSettle } from "../runtime";
import { decodeXmlText } from "../xmlText";

const DEFAULT_LINK_CARD_DRAG_DISTANCE_PX = 500;
const MAX_LINK_CARD_DRAG_DISTANCE_PX = 9999;
const LINK_CARD_DRAG_TOLERANCE_PX = 20;

type AttachedLinkContainer = {
  point: { x: number; y: number };
  bounds: [number, number, number, number];
};

type UiTreeNode = {
  className: string;
  bounds?: [number, number, number, number];
  children: UiTreeNode[];
};

function parseUiTree(xml: string): UiTreeNode[] {
  const roots: UiTreeNode[] = [];
  const stack: Array<{ tagName: string; node: UiTreeNode | null }> = [];
  const tagRegex = /<\s*(\/?)\s*([A-Za-z_][\w.:-]*)\b([^<>]*?)>/g;
  let match: RegExpExecArray | null;

  const attribute = (source: string, name: string): string => {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const value = source.match(new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
    return decodeXmlText(value?.[1] ?? value?.[2] ?? "");
  };

  while ((match = tagRegex.exec(xml)) !== null) {
    const [, closing, tagName, rawAttributes] = match;
    if (closing) {
      for (let index = stack.length - 1; index >= 0; index--) {
        const entry = stack.pop();
        if (entry?.tagName === tagName) break;
      }
      continue;
    }

    const className = attribute(rawAttributes, "class") || (tagName === "node" ? "" : tagName);
    const boundsValues = attribute(rawAttributes, "bounds").match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    const bounds = boundsValues?.length === 4 && boundsValues.every(Number.isFinite)
      ? boundsValues.map(Math.round) as [number, number, number, number]
      : undefined;
    const node = className ? { className, bounds, children: [] as UiTreeNode[] } : null;
    const parent = [...stack].reverse().find(entry => entry.node)?.node;
    if (node) {
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    if (!rawAttributes.trimEnd().endsWith("/")) stack.push({ tagName, node });
  }

  return roots;
}

function containsImage(node: UiTreeNode): boolean {
  return /ImageView|ImageButton/i.test(node.className) || node.children.some(containsImage);
}

function findAttachedLinkContainer(xml: string): AttachedLinkContainer | null {
  const candidates: Array<{ bounds: [number, number, number, number] }> = [];
  const visit = (node: UiTreeNode): void => {
    const bounds = node.bounds;
    if (/LinearLayout/i.test(node.className) && bounds && node.children.length === 2) {
      const imageChildren = node.children.filter(containsImage);
      const contentChildren = node.children.filter(child => !containsImage(child));
      const [left, top, right, bottom] = bounds;
      const width = right - left;
      const height = bottom - top;
      if (imageChildren.length === 1 && contentChildren.length === 1 && width > height * 2) {
        const imageBounds = imageChildren[0].bounds;
        const contentBounds = contentChildren[0].bounds;
        if (imageBounds && contentBounds) {
          const imageWidth = imageBounds[2] - imageBounds[0];
          const contentWidth = contentBounds[2] - contentBounds[0];
          const verticalOverlap = Math.max(
            0,
            Math.min(imageBounds[3], contentBounds[3]) - Math.max(imageBounds[1], contentBounds[1]),
          );
          const shorterChildHeight = Math.min(
            imageBounds[3] - imageBounds[1],
            contentBounds[3] - contentBounds[1],
          );
          const adjacentHorizontally =
            Math.min(imageBounds[2], contentBounds[2]) >= Math.max(imageBounds[0], contentBounds[0]) - width * 0.08;
          if (
            imageWidth > width * 0.08 &&
            contentWidth > width * 0.4 &&
            shorterChildHeight > 0 &&
            verticalOverlap / shorterChildHeight >= 0.7 &&
            adjacentHorizontally
          ) {
            candidates.push({ bounds });
          }
        }
      }
    }
    node.children.forEach(visit);
  };
  parseUiTree(xml).forEach(visit);

  const uniqueCandidates = new Map<string, { bounds: [number, number, number, number] }>();
  for (const candidate of candidates) {
    const key = candidate.bounds.join(",");
    if (!uniqueCandidates.has(key)) uniqueCandidates.set(key, candidate);
  }
  if (uniqueCandidates.size !== 1) return null;

  const { bounds } = [...uniqueCandidates.values()][0];
  return {
    point: {
      x: Math.round((bounds[0] + bounds[2]) / 2),
      y: Math.round((bounds[1] + bounds[3]) / 2),
    },
    bounds,
  };
}

export async function dragAttachedSnapLinkCard(
  context: SnapchatContext,
  toolName: "Upload a Snap" | "Upload a Video",
  configuredDistancePx?: number | null,
): Promise<boolean> {
  const dragDistancePx = typeof configuredDistancePx === "number" &&
    Number.isInteger(configuredDistancePx) &&
    configuredDistancePx >= 1 &&
    configuredDistancePx <= MAX_LINK_CARD_DRAG_DISTANCE_PX
    ? configuredDistancePx
    : DEFAULT_LINK_CARD_DRAG_DISTANCE_PX;
  await waitForSnapchatPageSettle(context, `${toolName} editor after link attachment`);
  let state = await dump(context.serial);
  const attachedLink = findAttachedLinkContainer(state.xml);
  if (!attachedLink) {
    context.onLog(`${toolName} stopped: the live Snapchat tree did not expose one unique link-card container; no drag sent.`);
    return false;
  }

  const { x: startX, y: startY } = attachedLink.point;
  const endY = startY + dragDistancePx;
  context.onLog(
    `${toolName}: found the live Snapchat link-card container [${attachedLink.bounds.join(",")}]; ` +
    `dragging from its center (${startX},${startY}) to (${startX},${endY}), ` +
    `${dragDistancePx}px down${configuredDistancePx == null ? " (default)" : ""}.`,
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

  await waitForSnapchatPageSettle(context, `${toolName} editor after link-card drag`);
  state = await dump(context.serial);
  const movedLink = findAttachedLinkContainer(state.xml);
  if (!movedLink) {
    context.onLog(`${toolName} stopped: the link-card container was not found after the drag; Send To was not opened.`);
    return false;
  }

  const movedBy = movedLink.point.y - startY;
  if (Math.abs(movedBy - dragDistancePx) > LINK_CARD_DRAG_TOLERANCE_PX) {
    context.onLog(
      `${toolName} stopped: the link sticker moved ${movedBy}px vertically; ` +
      `the requested ${dragDistancePx}px downward move was not confirmed, so Send To was not opened.`,
    );
    return false;
  }
  context.onLog(`${toolName}: verified the attached link sticker moved down ${movedBy}px.`);
  return true;
}
