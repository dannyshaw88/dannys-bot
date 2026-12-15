import type { SnapchatContext, UiNode } from "../context";
import * as android from "../../../androidManager";
import { dump, shortResourceId } from "../runtime";
import { isStoriesListSurface, openStoriesList } from "./openStoriesList";

export type DiscoverTileTarget = {
  node: UiNode;
  identity: string;
};

export type DiscoverScrollBounds = [number, number, number, number];

function isLargeDiscoverTile(node: UiNode, screenWidth: number, screenHeight: number): boolean {
  if (node.visibleToUser === false ||
      shortResourceId(node) !== "df_large_story" ||
      screenWidth <= 0 ||
      screenHeight <= 0) return false;
  const [left, top, right, bottom] = node.bounds;
  const width = right - left;
  const height = bottom - top;
  return width > 0 && height > width;
}

export function isDiscoverStoriesSurface(
  nodes: UiNode[],
  screenWidth = 0,
  screenHeight = 0,
): boolean {
  if (hasDiscoverViewerEvidence(nodes, screenWidth, screenHeight, "")) return false;
  if (isStoriesListSurface(nodes)) return true;
  const storiesTab = nodes.find(node =>
    node.visibleToUser !== false &&
    node.clickable &&
    shortResourceId(node) === "ngs_community_icon_container" &&
    [node.text, node.desc].some(value => value.trim().toLowerCase() === "stories"),
  );
  const hasLargeTile = nodes.some(node => isLargeDiscoverTile(node, screenWidth, screenHeight));
  if (!hasLargeTile) return false;
  // On some Snapchat builds the tab/header nodes disappear from the tree after a
  // scroll. The Snapchat-specific large tile plus its live, tall scroll container
  // is stronger evidence than requiring a nav label that has scrolled away.
  const contentBottom = storiesTab?.bounds[1] ?? Math.round(screenHeight * 0.9);
  const hasTallPageList = nodes.some(node =>
    node.visibleToUser !== false &&
    node.scrollable === true &&
    node.bounds[2] > node.bounds[0] &&
    node.bounds[3] - node.bounds[1] > node.bounds[2] - node.bounds[0] &&
    node.bounds[1] < contentBottom &&
    node.bounds[3] <= contentBottom,
  );
  return hasTallPageList;
}

function fullyInside(inner: UiNode, outer: UiNode): boolean {
  return inner.bounds[0] >= outer.bounds[0] &&
    inner.bounds[1] >= outer.bounds[1] &&
    inner.bounds[2] <= outer.bounds[2] &&
    inner.bounds[3] <= outer.bounds[3];
}

function usefulTileText(value: string): string | undefined {
  const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (normalized.length < 2 ||
      /^for you\b/i.test(normalized) ||
      /^(?:discover|friends|see all|view all|more|subscribe|subscribed|following|back|close|search|stories|chat|like|unlike)$/i.test(normalized) ||
      /\b(?:add friend|accept friend|follow|friend request|chat|message)\b/i.test(normalized) ||
      /^\d+(?:[.,]\d+)?(?:[km])?$/i.test(normalized)) return undefined;
  return normalized;
}

export function discoverTileIdentity(nodes: UiNode[], tile: UiNode): string {
  const labels = nodes
    .filter(node =>
      node !== tile &&
      node.visibleToUser !== false &&
      fullyInside(node, tile),
    )
    .flatMap(node => [node.text, node.desc])
    .map(usefulTileText)
    .filter((value): value is string => Boolean(value));
  return [...new Set(labels)].sort((left, right) => left.localeCompare(right)).join(" | ");
}

export function findDiscoverTiles(
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
  visited: ReadonlySet<string> = new Set(),
): DiscoverTileTarget[] {
  if (!isDiscoverStoriesSurface(nodes, screenWidth, screenHeight)) return [];
  return nodes.flatMap(node => {
    if (!isLargeDiscoverTile(node, screenWidth, screenHeight)) return [];
    if (!findDiscoverScrollBounds(nodes, node, screenWidth, screenHeight)) return [];
    const centerX = (node.bounds[0] + node.bounds[2]) / 2;
    const centerY = (node.bounds[1] + node.bounds[3]) / 2;
    if (centerX < 0 || centerX >= screenWidth || centerY < 0 || centerY >= screenHeight) return [];
    const identity = discoverTileIdentity(nodes, node);
    if (!identity || visited.has(identity)) return [];
    return [{ node, identity }];
  });
}

export function findDiscoverScrollBounds(
  nodes: UiNode[],
  tile: UiNode,
  screenWidth: number,
  screenHeight: number,
): DiscoverScrollBounds | undefined {
  const containers = nodes
    .filter(node =>
      node.visibleToUser !== false &&
      node.scrollable === true &&
      fullyInside(tile, node),
    )
    .sort((left, right) =>
      (left.bounds[2] - left.bounds[0]) * (left.bounds[3] - left.bounds[1]) -
      (right.bounds[2] - right.bounds[0]) * (right.bounds[3] - right.bounds[1]),
    );
  const container = containers.find(node =>
    node.bounds[2] > node.bounds[0] &&
    node.bounds[3] > node.bounds[1] &&
    node.bounds[0] >= 0 &&
    node.bounds[1] >= 0 &&
    node.bounds[2] <= screenWidth &&
    node.bounds[3] <= screenHeight,
  );
  return container?.bounds;
}

export function discoverPagePositionSignature(
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
): string {
  return findDiscoverTiles(nodes, screenWidth, screenHeight)
    .map(({ node, identity }) => `${identity}@${node.bounds.join(",")}`)
    .sort()
    .join("||");
}

/** Classes Android uses for the surface that actually paints Snapchat's media. */
const isMediaClass = (className: string) =>
  /(?:ImageView|TextureView|SurfaceView|VideoView|WebView)$/i.test(className);

/**
 * Snapchat paints Discover/Story media inside plain Views whose resource-id is the
 * only clue (base_image_layer_container, base_video_layer_container, ...). The large
 * Discover tiles on the Stories page use df_large_story and are never viewer evidence.
 */
const isMediaLayerId = (shortId: string) =>
  shortId !== "df_large_story" &&
  /base_.*layer|layer_container|media|story|discover|opera|viewer|snap_view/i.test(shortId);

function hasDiscoverViewerEvidence(
  nodes: UiNode[],
  screenWidth: number,
  screenHeight: number,
  xml: string,
): boolean {
  if (screenWidth <= 0 || screenHeight <= 0) return false;
  // A tile thumbnail can expose Snapchat's same layer resource ids as the viewer.
  // Require a near-full-screen layer so an individual grid card cannot masquerade
  // as the opened media surface.
  const minimumMediaArea = screenWidth * screenHeight * 0.4;
  const largeVisible = (node: UiNode) =>
    node.visibleToUser !== false &&
    (node.bounds[2] - node.bounds[0]) * (node.bounds[3] - node.bounds[1]) >= minimumMediaArea;
  const resourceLayer = nodes.some(node =>
    largeVisible(node) &&
    isMediaLayerId(shortResourceId(node)),
  );
  if (resourceLayer) return true;
  const viewerRoot = /opera_viewer/i.test(xml) &&
    nodes.some(node => shortResourceId(node) === "chrome_title");
  if (viewerRoot) return true;
  // Story grid thumbnails can themselves be large ImageViews. Only use generic
  // media classes as viewer evidence when no live Discover grid remains in the tree.
  const hasDiscoverGrid = nodes.some(node => shortResourceId(node) === "df_large_story");
  return !hasDiscoverGrid && nodes.some(node =>
    largeVisible(node) && isMediaClass(node.className),
  );
}

export function isDiscoverContentSurface(
  nodes: UiNode[],
  screenWidth = 0,
  screenHeight = 0,
  xml = "",
): boolean {
  if (screenWidth <= 0 || screenHeight <= 0) return false;
  if (isDiscoverStoriesSurface(nodes, screenWidth, screenHeight)) return false;
  // Snapchat's story/snap viewer root carries its title chrome even when the media
  // layer itself exposes no media class or recognisable id.
  return hasDiscoverViewerEvidence(nodes, screenWidth, screenHeight, xml);
}

export async function openDiscover(context: SnapchatContext): Promise<boolean> {
  if (!await openStoriesList(context, "Stories / Discover list page")) return false;
  const state = await dump(context.serial);
  const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
  if (!isDiscoverStoriesSurface(state.nodes, screenWidth, screenHeight)) {
    context.onLog("View Discover stopped: the Stories page and its Discover tile list were not confirmed.");
    return false;
  }
  return true;
}
