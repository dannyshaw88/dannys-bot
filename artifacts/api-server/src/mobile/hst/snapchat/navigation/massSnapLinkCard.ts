export type MassSnapLinkCard = {
  x: number;
  y: number;
  bounds: [number, number, number, number];
};

type Bounds = [number, number, number, number];
type LinkTreeNode = { className: string; bounds?: Bounds; children: LinkTreeNode[] };

function parseLinkTree(xml: string): LinkTreeNode[] {
  const roots: LinkTreeNode[] = [];
  const stack: Array<{ tag: string; node: LinkTreeNode | null }> = [];
  const tags = /<\s*(\/?)\s*([A-Za-z_][\w.:-]*)\b([^<>]*?)>/g;
  const attribute = (source: string, name: string) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = source.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
    return match?.[1] ?? match?.[2] ?? "";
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
    const className = attribute(raw, "class") || (tag === "node" ? "" : tag);
    const values = attribute(raw, "bounds").match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    const bounds = values?.length === 4 && values.every(Number.isFinite)
      ? values.map(Math.round) as Bounds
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

function walk(node: LinkTreeNode): LinkTreeNode[] {
  return [node, ...node.children.flatMap(walk)];
}

function containsImage(node: LinkTreeNode): boolean {
  return /ImageView|ImageButton/i.test(node.className) || node.children.some(containsImage);
}

function unionBounds(boundsList: Bounds[]): Bounds | undefined {
  if (!boundsList.length) return undefined;
  return [
    Math.min(...boundsList.map(bounds => bounds[0])),
    Math.min(...boundsList.map(bounds => bounds[1])),
    Math.max(...boundsList.map(bounds => bounds[2])),
    Math.max(...boundsList.map(bounds => bounds[3])),
  ];
}

function nodeBounds(node: LinkTreeNode): Bounds | undefined {
  return node.bounds ?? unionBounds(node.children.flatMap(walk).flatMap(child => child.bounds ? [child.bounds] : []));
}

function area(bounds: Bounds): number {
  return Math.max(0, bounds[2] - bounds[0]) * Math.max(0, bounds[3] - bounds[1]);
}

function overlapRatio(a: Bounds, b: Bounds): number {
  const overlap = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const shorter = Math.min(a[3] - a[1], b[3] - b[1]);
  return shorter > 0 ? overlap / shorter : 0;
}

function horizontalGap(a: Bounds, b: Bounds): number {
  return Math.max(0, Math.max(a[0], b[0]) - Math.min(a[2], b[2]));
}

function containsBounds(outer: Bounds, inner: Bounds, tolerance: number): boolean {
  return inner[0] >= outer[0] - tolerance &&
    inner[1] >= outer[1] - tolerance &&
    inner[2] <= outer[2] + tolerance &&
    inner[3] <= outer[3] + tolerance;
}

/**
 * Find the smallest live wrapper around Snapchat's attached link card.
 * Layout classes and child counts vary by device; identify the wrapper by its
 * image/content arrangement and compare its geometry relative to the live tree.
 */
export function findMassSnapLinkCardCenter(xml: string): MassSnapLinkCard | null {
  const roots = parseLinkTree(xml);
  const allNodes = roots.flatMap(walk);
  const screenBounds = allNodes
    .map(node => node.bounds)
    .filter((bounds): bounds is Bounds => Boolean(bounds))
    .sort((a, b) => area(b) - area(a))[0];
  if (!screenBounds) return null;

  const screenArea = area(screenBounds);
  if (screenArea <= 0) return null;
  const candidates: Array<{ bounds: Bounds; imageBounds: Bounds }> = [];

  for (const candidate of allNodes) {
    const bounds = candidate.bounds;
    if (!bounds || candidate.children.length < 2) continue;
    const width = bounds[2] - bounds[0];
    const height = bounds[3] - bounds[1];
    const candidateArea = area(bounds);
    if (width <= 0 || height <= 0 || width <= height || candidateArea >= screenArea * 0.8) continue;

    const imageBranches = candidate.children.filter(containsImage);
    if (!imageBranches.length) continue;
    const imageNodes = imageBranches
      .flatMap(walk)
      .filter(node => /ImageView|ImageButton/i.test(node.className) && node.bounds);
    if (!imageNodes.length) continue;
    const imageNode = imageNodes.sort((a, b) => area(b.bounds!) - area(a.bounds!))[0];
    const imageBounds = imageNode.bounds!;

    const imageBranchesSet = new Set(imageBranches);
    const contentBounds = candidate.children
      .filter(child => !imageBranchesSet.has(child))
      .map(nodeBounds)
      .filter((childBounds): childBounds is Bounds => Boolean(childBounds))
      .filter(childBounds =>
        overlapRatio(imageBounds, childBounds) >= 0.4 &&
        horizontalGap(imageBounds, childBounds) <= width * 0.22 &&
        childBounds[2] - childBounds[0] >= width * 0.08,
      );
    const content = unionBounds(contentBounds);
    if (!content) continue;

    const cardContent = unionBounds([imageBounds, content]);
    if (!cardContent) continue;
    const geometryTolerance = Math.max(width * 0.06, height * 0.06);
    if (!containsBounds(bounds, cardContent, geometryTolerance)) continue;
    if (horizontalGap(imageBounds, content) > width * 0.22) continue;
    if (overlapRatio(imageBounds, content) < 0.4) continue;
    if (content[2] - content[0] < width * 0.08) continue;

    candidates.push({ bounds, imageBounds });
  }

  if (!candidates.length) return null;

  // Nested wrappers around the same thumbnail represent one card. Separate
  // thumbnail regions indicate multiple possible cards, so fail closed.
  const imageKeys = new Set(candidates.map(candidate => candidate.imageBounds.join(",")));
  if (imageKeys.size !== 1) return null;

  const smallest = candidates.sort((a, b) => area(a.bounds) - area(b.bounds))[0];
  return {
    x: Math.round((smallest.bounds[0] + smallest.bounds[2]) / 2),
    y: Math.round((smallest.bounds[1] + smallest.bounds[3]) / 2),
    bounds: smallest.bounds,
  };
}
