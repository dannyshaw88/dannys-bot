import type { SnapchatContext, UiNode, UiState } from "../context";
import { tapNode } from "../runtime";

export type SnapchatNotificationPopupTapResult =
  | "not-present"
  | "tapped"
  | "button-missing"
  | "aborted";

function normalizeLabel(value: string): string {
  return value.trim()
    .replace(/[‘’]/g, "'")
    .replace(/[-–—]/g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function denyLabelPriority(value: string): number {
  const normalized = normalizeLabel(value);
  if (/^(?:don't allow|dont allow)(?: all)?(?: notifications?)?$/.test(normalized)) return 0;
  if (/^deny all(?: notifications?)?$/.test(normalized)) return 1;
  if (/^deny(?: notifications?)?$/.test(normalized)) return 2;
  if (/^dismiss(?: notifications?)?$/.test(normalized)) return 3;
  return Number.POSITIVE_INFINITY;
}

function isAllowLabel(value: string): boolean {
  return /^(?:allow|allow all|allow all notifications|allow notifications)$/
    .test(normalizeLabel(value));
}

function isSnapchatNotificationPermissionDialog(state: UiState): boolean {
  const visibleNodes = state.nodes.filter(node => node.visibleToUser !== false);
  const visibleText = visibleNodes.map(node => `${node.text} ${node.desc}`).join(" ");
  const systemDialogNodes = visibleNodes.filter(node =>
    /(?:permissioncontroller|com\.android\.systemui|com\.miui\.securitycenter|com\.lbe\.security\.miui)/i
      .test(node.packageName),
  );
  const exactTitlePattern =
    /["“”]?\s*snapchat\s*["“”]?\s+is\s+requesting\s+permission\s+to\s+send\s+you\s+notifications?/i;
  const exactSystemTitle = systemDialogNodes.some(node =>
    exactTitlePattern.test(`${node.text} ${node.desc}`),
  );
  const exactVisibleTitle = visibleNodes.some(node =>
    exactTitlePattern.test(`${node.text} ${node.desc}`),
  );
  const hasDenyAction = visibleNodes.some(node =>
    [node.text, node.desc].some(label => Number.isFinite(denyLabelPriority(label))),
  );
  const hasAllowAction = visibleNodes.some(node =>
    [node.text, node.desc].some(isAllowLabel),
  );
  const hasSnapchatRequestCopy =
    /snapchat/i.test(visibleText) &&
    /notifications?/i.test(visibleText) &&
    /requesting permission|permission.{0,80}notifications?|notifications?.{0,80}permission|allow.{0,40}notifications?|send.{0,40}notifications?/i
      .test(visibleText);
  const hasAndroidExplanation =
    /notifications?\s+may\s+include\s+alerts[, ]+sounds[, ]+and\s+badge\s+updates/i.test(visibleText) &&
    /controlled in your device settings/i.test(visibleText);
  const hasAllowAllPrompt =
    /allow all notifications/i.test(visibleText) &&
    (/snapchat/i.test(visibleText) || systemDialogNodes.length > 0);

  // Prefer known Android dialog packages when the prompt title is visible.
  // Some OEM trees report the foreground Snapchat package instead, so accept
  // that exact title only once both live permission choices are present.
  return exactSystemTitle ||
    (exactVisibleTitle && hasDenyAction && hasAllowAction) ||
    (hasSnapchatRequestCopy && hasDenyAction && hasAllowAction) ||
    (hasAndroidExplanation && hasDenyAction && hasAllowAction) ||
    (hasAllowAllPrompt && hasDenyAction && hasAllowAction);
}

function findDenyButton(nodes: UiNode[]): UiNode | undefined {
  const visibleNodes = nodes.filter(node => node.visibleToUser !== false);
  const matchingLabels = visibleNodes.filter(node =>
    [node.text, node.desc].some(label => Number.isFinite(denyLabelPriority(label))),
  );
  const priority = (node: UiNode) =>
    Math.min(denyLabelPriority(node.text), denyLabelPriority(node.desc));
  const area = (node: UiNode) =>
    Math.max(0, node.bounds[2] - node.bounds[0]) *
    Math.max(0, node.bounds[3] - node.bounds[1]);
  matchingLabels.sort((a, b) =>
    priority(a) - priority(b) ||
    Number(b.clickable) - Number(a.clickable) ||
    area(b) - area(a),
  );
  const labelNode = matchingLabels[0];
  if (!labelNode || labelNode.clickable) return labelNode;

  const [left, top, right, bottom] = labelNode.bounds;
  const x = Math.round((left + right) / 2);
  const y = Math.round((top + bottom) / 2);
  return visibleNodes
    .filter(node =>
      node.clickable &&
      x >= node.bounds[0] && x <= node.bounds[2] &&
      y >= node.bounds[1] && y <= node.bounds[3],
    )
    .sort((a, b) => area(a) - area(b))[0] ?? labelNode;
}

/** Handles only Snapchat's Android notification permission prompt. */
export async function tapSnapchatNotificationPermissionIfPresent(
  context: SnapchatContext,
  state: UiState,
): Promise<SnapchatNotificationPopupTapResult> {
  if (context.isAborted()) return "aborted";
  if (!isSnapchatNotificationPermissionDialog(state)) return "not-present";

  const denyButton = findDenyButton(state.nodes);
  if (!denyButton) return "button-missing";
  const buttonLabel = [denyButton.text, denyButton.desc].map(value => value.trim()).find(Boolean) ?? "Deny";
  context.onLog(
    `Snapchat startup: notification permission dialog found; tapping its "${buttonLabel}" denial button before account and banner checks.`,
  );
  if (!await tapNode(context, denyButton, "deny Snapchat notification permission", 0, true)) {
    return "aborted";
  }
  context.onLog(`Snapchat startup: tapped "${buttonLabel}"; continuing.`);
  return "tapped";
}
