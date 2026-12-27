export type MassSnapLinkCard = {
  x: number;
  y: number;
  bounds: [number, number, number, number];
};

type Bounds = [number, number, number, number];
type LinkTreeNode = { className: string; packageName: string; bounds?: Bounds; children: LinkTreeNode[] };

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
    const parent = [...stack].reverse().find(entry => entry.node)?.node;
    const packageName = attribute(raw, "package") || parent?.packageName || "";
    const node = className ? { className, packageName, bounds, children: [] as LinkTreeNode[] } : null;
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

function area(bounds: Bounds): number {
  return Math.max(0, bounds[2] - bounds[0]) * Math.max(0, bounds[3] - bounds[1]);
}

function verticalOverlapRatio(a: Bounds, b: Bounds): number {
  const overlap = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const shorter = Math.min(a[3] - a[1], b[3] - b[1]);
  return shorter > 0 ? overlap / shorter : 0;
}

/**
 * Find Snapchat's existing image-plus-content link-card row.
 * Keep the original LinearLayout/two-child signature so nearby controls such
 * as the music pill cannot be mistaken for a card. Size checks are proportional
 * and deliberately allow a smaller rendering on lower-resolution phones.
 */
export function findMassSnapLinkCardCenter(xml: string): MassSnapLinkCard | null {
  const roots = parseLinkTree(xml);
  const allNodes = roots.flatMap(walk);
  const candidates: Array<{ bounds: Bounds; imageBounds: Bounds }> = [];

  for (const candidate of allNodes) {
    const bounds = candidate.bounds;
    if (
      candidate.packageName !== "com.snapchat.android" ||
      !/LinearLayout/i.test(candidate.className) ||
      !bounds ||
      candidate.children.length !== 2
    ) continue;

    const imageBranches = candidate.children.filter(containsImage);
    const contentBranches = candidate.children.filter(child => !containsImage(child));
    if (imageBranches.length !== 1 || contentBranches.length !== 1 || !imageBranches[0].bounds || !contentBranches[0].bounds) continue;

    const width = bounds[2] - bounds[0];
    const height = bounds[3] - bounds[1];
    const imageBounds = imageBranches[0].bounds;
    const contentBounds = contentBranches[0].bounds;
    if (width <= 0 || height <= 0 || width < height * 1.5) continue;

    const imageWidth = imageBounds[2] - imageBounds[0];
    const contentWidth = contentBounds[2] - contentBounds[0];
    const gap = Math.max(0, Math.max(imageBounds[0], contentBounds[0]) - Math.min(imageBounds[2], contentBounds[2]));
    const overlap = verticalOverlapRatio(imageBounds, contentBounds);
    if (imageWidth < width * 0.06 ||
        contentWidth < width * 0.18 ||
        gap > width * 0.15 ||
        overlap < 0.6) continue;

    candidates.push({ bounds, imageBounds });
  }

  if (!candidates.length) return null;

  // Nested copies of the same card are one target. Separate thumbnails remain
  // ambiguous, so never choose one just because it is smaller.
  const imageKeys = new Set(candidates.map(candidate => candidate.imageBounds.join(",")));
  if (imageKeys.size !== 1) return null;

  const smallest = candidates.sort((a, b) => area(a.bounds) - area(b.bounds))[0];
  return {
    x: Math.round((smallest.bounds[0] + smallest.bounds[2]) / 2),
    y: Math.round((smallest.bounds[1] + smallest.bounds[3]) / 2),
    bounds: smallest.bounds,
  };
}
