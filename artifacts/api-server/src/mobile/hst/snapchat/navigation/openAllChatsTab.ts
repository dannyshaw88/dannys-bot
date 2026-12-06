import type { UiNode } from "../context";
import { shortResourceId } from "../runtime";

export function findAllChatsTab(nodes: UiNode[], screenHeight: number): UiNode | undefined {
  const inTabRow = (node: UiNode) =>
    node.bounds[3] > node.bounds[1] &&
    node.bounds[1] <= screenHeight * 0.4;
  const resourceMatches = nodes.filter(node =>
    /(?:^|\/|:)list-picker-pill-all$/i.test(shortResourceId(node)) &&
    inTabRow(node),
  );
  if (resourceMatches.length === 1) return resourceMatches[0];
  if (resourceMatches.length > 1) return undefined;

  const unread = nodes.find(node =>
    /(?:^|\/|:)list-picker-pill-unread$/i.test(shortResourceId(node)) &&
    inTabRow(node),
  );
  if (!unread) return undefined;
  const labelMatches = nodes.filter(node =>
    [node.text, node.desc].some(value => /^all$/i.test(value.trim())) &&
    inTabRow(node) &&
    centerY(node) <= centerY(unread) &&
    Math.abs(centerY(node) - centerY(unread)) <= Math.max(
      node.bounds[3] - node.bounds[1],
      unread.bounds[3] - unread.bounds[1],
    ),
  );
  return labelMatches.length === 1 ? labelMatches[0] : undefined;
}

function centerY(node: UiNode): number {
  return Math.round((node.bounds[1] + node.bounds[3]) / 2);
}
