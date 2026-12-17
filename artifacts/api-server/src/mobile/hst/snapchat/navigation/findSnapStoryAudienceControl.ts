import type { UiNode } from "../context";

export type SnapStoryAudience = "public" | "friends";

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[·•–—-]/g, " ")
    .replace(/\s+/g, " ");
}

function matchesAudienceLabel(node: UiNode, audience: SnapStoryAudience): boolean {
  if (node.visibleToUser === false) return false;
  const label = normalize(`${node.text} ${node.desc}`);
  if (!/\bmy story\b/.test(label)) return false;
  return audience === "public"
    ? /\bpublic\b/.test(label)
    : /\bfriends only\b/.test(label);
}

function storyAudienceResourceId(audience: SnapStoryAudience): string {
  // Snapchat exposes these rows without text in the UI tree. On the supplied
  // Send To dump, row 0 is Friends Only and row 1 is Public.
  return audience === "public"
    ? "select_recipients_stories_1"
    : "select_recipients_stories_0";
}

export function findSnapStoryAudienceControl(
  nodes: UiNode[],
  audience: SnapStoryAudience,
): UiNode | undefined {
  const resourceId = storyAudienceResourceId(audience);
  const resourceMatch = nodes
    .filter(node =>
      node.visibleToUser !== false &&
      node.resourceId.split("/").pop() === resourceId &&
      node.bounds[2] > node.bounds[0] &&
      node.bounds[3] > node.bounds[1],
    )
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0];
  if (resourceMatch) return resourceMatch;

  const labels = nodes
    .filter(node => matchesAudienceLabel(node, audience))
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    );
  const labelNode = labels[0];
  if (!labelNode || labelNode.clickable) return labelNode;

  const [left, top, right, bottom] = labelNode.bounds;
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  return nodes
    .filter(node => {
      if (!node.clickable || node.visibleToUser === false) return false;
      const [nodeLeft, nodeTop, nodeRight, nodeBottom] = node.bounds;
      return centerX >= nodeLeft &&
        centerX <= nodeRight &&
        centerY >= nodeTop &&
        centerY <= nodeBottom;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    )[0] ?? labelNode;
}
