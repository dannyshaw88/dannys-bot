import type { SnapchatContext, UiNode, UiState } from "../context";
import { center, dump, tapNode } from "../runtime";

const normalizedLabel = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

export function isSnapPublicStoryIntroduction(state: UiState): boolean {
  return state.nodes.some(node =>
    node.visibleToUser !== false &&
    [node.text, node.desc].some(value =>
      normalizedLabel(value).includes("introducing your public story"),
    ),
  );
}

function findIntroductionOkay(nodes: UiNode[]): UiNode | undefined {
  const visibleNodes = nodes.filter(node => node.visibleToUser !== false);
  const label = visibleNodes.find(node =>
    [node.text, node.desc].some(value => /^(?:ok|okay)$/i.test(value.trim())),
  );
  if (!label || label.clickable) return label;

  const point = center(label);
  const containingButtons = visibleNodes
    .filter(node => {
      const [left, top, right, bottom] = node.bounds;
      return node.clickable &&
        point.x >= left && point.x <= right &&
        point.y >= top && point.y <= bottom;
    })
    .sort((a, b) =>
      (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
      (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
    );
  return containingButtons[0] ?? label;
}

export async function dismissSnapPublicStoryIntroduction(
  context: SnapchatContext,
  initialState: UiState,
): Promise<"not-present" | "dismissed" | "failed" | "aborted"> {
  let state = initialState;

  // The notice can arrive after Snapchat has already rendered the audience page.
  // Poll its live hierarchy briefly rather than relying on a single immediate read.
  for (let poll = 0; poll <= 12 && !context.isAborted(); poll++) {
    if (isSnapPublicStoryIntroduction(state)) {
      const okay = findIntroductionOkay(state.nodes);
      if (!okay) {
        context.onLog("Upload a Snap stopped: Introducing Your Public Story is visible, but its live OK button was not available.");
        return "failed";
      }

      const point = center(okay);
      context.onLog(`Upload a Snap: Introducing Your Public Story is visible; tapping its live OK button at (${point.x},${point.y}).`);
      if (!await tapNode(context, okay, "dismiss Introducing Your Public Story", 0, true, "Public Story introduction")) {
        return context.isAborted() ? "aborted" : "failed";
      }

      await context.sleep(300, "exact");
      if (context.isAborted()) return "aborted";
      const afterTap = await dump(context.serial);
      if (isSnapPublicStoryIntroduction(afterTap)) {
        context.onLog("Upload a Snap stopped: Introducing Your Public Story remained after tapping OK; no second tap was sent.");
        return "failed";
      }

      context.onLog("Upload a Snap: dismissed the Introducing Your Public Story notice.");
      return "dismissed";
    }

    if (poll === 12) break;
    await context.sleep(250, "exact");
    if (context.isAborted()) return "aborted";
    state = await dump(context.serial);
  }

  return context.isAborted() ? "aborted" : "not-present";
}
