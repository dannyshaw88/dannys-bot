const GENERIC_RESOURCE_IDS = new Set([
  "0_resource_name_obfuscated",
  "base_open_view",
  "content",
]);
const SYSTEM_RESOURCE_ID =
  /^(?:status_bar(?:_.*)?|phone_status_bar_.*|clock(?:_.*)?|leftside|system_icon_area|system_icons|moreicon|signal_cluster(?:_.*)?|mobile_(?:signal_group.*|combo|type)|carrier|no_sims(?:_.*)?|wifi_(?:combo|inout|signal)|vpn|battery(?:_.*)?|scrim_(?:behind|in_front))$/i;

function attribute(attributes: string, name: string): string {
  return attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? "";
}

/**
 * Counts nodes that can actually identify or operate an app screen.
 * Empty app roots and Android status-bar nodes do not make a hierarchy useful.
 */
export function countUsefulAccessibilityNodes(xml: string): number {
  let count = 0;
  for (const match of xml.matchAll(/<([A-Za-z_][\w.:-]*)\b([^>]*)>/g)) {
    if (match[1]?.toLowerCase() === "hierarchy") continue;
    const attributes = match[2] ?? "";
    const packageName = attribute(attributes, "package");
    if (/^(?:android|com\.android\.systemui|com\.miui\.)/i.test(packageName)) continue;

    const text = attribute(attributes, "text").trim();
    const description = attribute(attributes, "content-desc").trim();
    const resourceId = (attribute(attributes, "resource-id").split("/").pop() ?? "").trim();
    // Some Android builds attach status-bar nodes to the foreground app's
    // package in the merged hierarchy. Their IDs must not make an otherwise
    // empty app tree look useful and suppress the UiAutomator2 fallback.
    if (SYSTEM_RESOURCE_ID.test(resourceId)) continue;
    if (text || description || (resourceId && !GENERIC_RESOURCE_IDS.has(resourceId.toLowerCase()))) {
      count++;
    }
  }
  return count;
}
