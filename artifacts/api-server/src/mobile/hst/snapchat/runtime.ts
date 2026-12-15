import { AsyncLocalStorage } from "node:async_hooks";
import * as android from "../../androidManager";
import type { SnapchatContext, UiNode, UiState } from "./context";
import { dismissIncomingCallIfPresent } from "./navigation/dismissIncomingCall";
import { decodeXmlText } from "./xmlText";

export const BANNER_RECHECK_MS = 120;
export const SNAPCHAT_PAGE_SETTLE_MIN_MS = 5_000;
export const SNAPCHAT_PAGE_SETTLE_MAX_MS = 7_500;

export function randomSnapchatPageSettleMs(): number {
  return SNAPCHAT_PAGE_SETTLE_MIN_MS +
    Math.floor(Math.random() * (SNAPCHAT_PAGE_SETTLE_MAX_MS - SNAPCHAT_PAGE_SETTLE_MIN_MS + 1));
}

export async function waitForSnapchatPageSettle(
  context: SnapchatContext,
  pageName: string,
): Promise<number> {
  const delayMs = randomSnapchatPageSettleMs();
  context.onLog(`Snapchat page settle: waiting ${delayMs}ms for ${pageName}.`);
  await context.sleep(delayMs, "exact");
  return delayMs;
}

const snapchatContextStorage = new AsyncLocalStorage<SnapchatContext>();

export function withSnapchatContext<T>(
  context: SnapchatContext,
  operation: () => Promise<T>,
): Promise<T> {
  return snapchatContextStorage.run(context, operation);
}

export const shortResourceId = (node: UiNode) => node.resourceId.split("/").pop() ?? node.resourceId;

export function describeXmlShape(xml: string): string {
  const tags = new Map<string, number>();
  for (const match of xml.matchAll(/<([A-Za-z_][\w.:-]*)\b/g)) {
    const tag = match[1];
    if (tag.toLowerCase() === "hierarchy") continue;
    tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  const attributes = new Set<string>();
  for (const match of xml.matchAll(/(?:^|\s)([A-Za-z_:][\w:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g)) {
    attributes.add(match[1]);
  }
  const commonTags = [...tags.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([tag, count]) => `${tag}:${count}`)
    .join(",");
  const hasSnapchatPackage = /\bpackage\s*=\s*["']com\.snapchat\.android["']/i.test(xml);
  return [
    `xmlChars=${xml.length}`,
    `complete=${xml.includes("</hierarchy>")}`,
    `tags=${commonTags || "none"}`,
    `attributes=${[...attributes].sort().join(",") || "none"}`,
    `boundsAttrs=${(xml.match(/\bbounds\s*=/g) ?? []).length}`,
    `packageAttrs=${(xml.match(/\bpackage\s*=/g) ?? []).length}`,
    `hasSnapchatPackage=${hasSnapchatPackage}`,
    `escapedMarkup=${/&lt;|&gt;/.test(xml)}`,
  ].join("; ");
}

/** Throttles the "tree carried no Snapchat windows" warning so a bad read does not spam the log. */
let lastAppLessTreeWarningAt = 0;

/**
 * True when the tree lists packages but none of them is Snapchat, which means the
 * dump only captured system windows instead of the app it was asked about.
 */
export function treeLacksSnapchat(state: UiState): boolean {
  const packaged = state.nodes.filter(node => node.packageName.trim());
  return packaged.length >= 2 && !packaged.some(node => /snapchat/i.test(node.packageName));
}
export const nodeLabel = (node: UiNode) => `${node.text} ${node.desc}`.trim();
export function logAction(context: SnapchatContext, message: string): void {
  context.onLog(`[ACTION] ${message}`);
}

export const center = (node: UiNode) => ({
  x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
  y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
});

export function parseNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  // Shell uiautomator emits <node ...>, while the UiAutomator2 driver can
  // serialize the same accessibility elements with their class as the tag
  // name (for example <android.widget.FrameLayout ...>). Read both forms.
  const nodeRegex = /<([A-Za-z_][\w.:-]*)\b([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = nodeRegex.exec(xml)) !== null) {
    const [tagName, attrs] = [match[1], match[2]];
    if (tagName.toLowerCase() === "hierarchy") continue;
    const get = (key: string) => {
      const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const value = attrs.match(
        new RegExp(`(?:^|\\s)${escapedKey}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`),
      );
      return decodeXmlText(value?.[1] ?? value?.[2] ?? "");
    };
    const bounds = get("bounds").match(/-?\d+(?:\.\d+)?/g)?.map(Number);
    if (!bounds || bounds.length < 4 || bounds.slice(0, 4).some(value => !Number.isFinite(value))) continue;
    const visibleToUserAttribute = get("visible-to-user");
    nodes.push({
      text: get("text"),
      desc: get("content-desc"),
      resourceId: get("resource-id"),
      className: get("class") || (tagName.toLowerCase() === "node" ? "" : tagName),
      packageName: get("package"),
      clickable: get("clickable") === "true",
      focusable: get("focusable") === "true",
      focused: get("focused") === "true",
      selected: get("selected") === "true",
      visibleToUser: visibleToUserAttribute ? visibleToUserAttribute === "true" : undefined,
      scrollable: get("scrollable") === "true",
      bounds: [
        Math.round(bounds[0]),
        Math.round(bounds[1]),
        Math.round(bounds[2]),
        Math.round(bounds[3]),
      ],
    });
  }
  return nodes;
}

export async function dump(serial: string): Promise<UiState> {
  const readFreshState = async (): Promise<UiState> => {
    const xml = await android.dumpUi(serial).catch(() => "");
    return { xml, nodes: parseNodes(xml) };
  };
  let state = await readFreshState();
  // UiAutomator sometimes hands back a tree with only the system windows (status
  // bar plus an empty content root) while the app is still on screen. Re-read a
  // couple of times before any caller treats such a tree as the real screen.
  for (let attempt = 0; attempt < 2 && treeLacksSnapchat(state); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    state = await readFreshState();
  }
  const context = snapchatContextStorage.getStore();
  if (
    context &&
    context.serial === serial &&
    treeLacksSnapchat(state) &&
    Date.now() - lastAppLessTreeWarningAt > 10_000
  ) {
    lastAppLessTreeWarningAt = Date.now();
    context.onLog(
      `Snapchat screen read listed no Snapchat windows (${state.nodes.length} node(s), e.g. ${state.nodes.slice(0, 3).map(node => shortResourceId(node) || node.className).join(", ")}); only system surfaces came back.`,
    );
  }
  if (!context || context.serial !== serial || context.isAborted()) return state;
  return dismissIncomingCallIfPresent(context, state, readFreshState);
}

export async function tapNode(
  context: SnapchatContext,
  node: UiNode,
  reason: string,
  settleMs = 700,
  exact = false,
  pageToSettle?: string,
): Promise<boolean> {
  if (context.isAborted()) return false;
  const { x, y } = center(node);
  await android.tap(
    context.serial,
    x,
    y,
    "bot",
    `Snapchat: ${reason}`,
    "automation",
    exact ? { exact: true } : undefined,
  );
  if (pageToSettle) {
    await waitForSnapchatPageSettle(context, pageToSettle);
  } else if (settleMs > 0) {
    await context.sleep(settleMs);
  }
  return !context.isAborted();
}

export function exactClickable(nodes: UiNode[], labels: string[]): UiNode | undefined {
  const wanted = new Set(labels.map(value => value.toLowerCase()));
  return nodes.find(node =>
    node.clickable &&
    [node.text, node.desc].some(value => wanted.has(value.trim().toLowerCase())),
  );
}

export function findOccludingBanner(nodes: UiNode[], target: UiNode, screenWidth: number, screenHeight: number) {
  const point = center(target);
  const targetArea = (target.bounds[2] - target.bounds[0]) * (target.bounds[3] - target.bounds[1]);
  const screenArea = screenWidth * screenHeight;
  return nodes.find(node => {
    if (node === target) return false;
    const [left, top, right, bottom] = node.bounds;
    const area = (right - left) * (bottom - top);
    const hasOverlaySignal = node.clickable || Boolean(node.text.trim() || node.desc.trim()) ||
      /banner|toast|snackbar|notification/i.test(node.resourceId);
    if (!hasOverlaySignal) return false;
    const coversTapPoint = point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
    return coversTapPoint && area > targetArea * 2.5 && area < screenArea * 0.5;
  });
}

export async function tapExact(
  context: SnapchatContext,
  labels: string[],
  reason: string,
  pageToSettle?: string,
): Promise<boolean> {
  const { nodes } = await dump(context.serial);
  const node = exactClickable(nodes, labels);
  return node ? tapNode(context, node, reason, 0, false, pageToSettle) : false;
}

export function randomCount(min: number, max: number): number {
  const low = Math.max(0, Math.trunc(Math.min(min, max)));
  const high = Math.max(low, Math.trunc(Math.max(min, max)));
  return low + Math.floor(Math.random() * (high - low + 1));
}

export function randomSeconds(min: number, max: number): number {
  const low = Math.max(1, Math.min(60, Math.min(min, max)));
  const high = Math.max(low, Math.min(60, Math.max(min, max)));
  return low + Math.floor(Math.random() * (high - low + 1));
}

export function randomActionDelaySeconds(min: number, max: number): number {
  const low = Math.max(1, Math.trunc(Math.min(min, max)));
  const high = Math.max(low, Math.trunc(Math.max(min, max)));
  return low + Math.floor(Math.random() * (high - low + 1));
}

export async function waitBetweenActions(
  context: SnapchatContext,
  minSeconds: number,
  maxSeconds: number,
  toolName: string,
): Promise<void> {
  let remainingMs = randomActionDelaySeconds(minSeconds, maxSeconds) * 1000;
  context.onLog(`${toolName}: waiting ${remainingMs / 1000}s between actions.`);
  const maxTimeoutMs = 2_147_000_000;
  while (remainingMs > 0 && !context.isAborted()) {
    const chunkMs = Math.min(remainingMs, maxTimeoutMs);
    await context.sleep(chunkMs, "exact");
    remainingMs -= chunkMs;
  }
}

export function randomPercent(min: number, max: number): number {
  const low = Math.max(0, Math.min(100, Math.min(min, max)));
  const high = Math.max(low, Math.min(100, Math.max(min, max)));
  return low + Math.floor(Math.random() * (high - low + 1));
}
