import type { SnapchatContext, UiNode } from "../context";
import { dump, tapNode } from "../runtime";

export function findAllContactsControl(nodes: UiNode[]): UiNode | undefined {
  return nodes.find(node =>
    [node.text, node.desc].some(value => /^all\s+contacts\s*[›>»]?$/i.test(value.trim())) &&
    node.bounds[2] > node.bounds[0] && node.bounds[3] > node.bounds[1],
  );
}

export function allContactsPageVisible(nodes: UiNode[]): boolean {
  // The entry link lives beside Find Friends. It is not proof of navigation.
  return nodes.some(node =>
    [node.text, node.desc].some(value => /^all\s+contacts$/i.test(value.trim())),
  ) && !nodes.some(node =>
    [node.text, node.desc].some(value => /^find friends$/i.test(value.trim())),
  );
}

export async function openAllContacts(context: SnapchatContext, onEntered: () => void): Promise<boolean> {
  const state = await dump(context.serial);
  const control = findAllContactsControl(state.nodes);
  if (!control) {
    context.onLog("Add Friends: All Contacts control was not found; no friends will be added from the default list.");
    return false;
  }
  if (!await tapNode(context, control, "open All Contacts from its live text bounds", 0, true)) return false;
  // Remember the possible nested navigation even if its confirmation fails.
  onEntered();
  await context.sleep(700, "exact");
  const next = await dump(context.serial);
  if (!allContactsPageVisible(next.nodes)) {
    context.onLog("Add Friends: All Contacts page was not confirmed; no Add tap will be sent.");
    return false;
  }
  context.onLog("Add Friends: using the All Contacts list.");
  return true;
}
