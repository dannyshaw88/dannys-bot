const GENERIC_RESOURCE_IDS = new Set([
  "0_resource_name_obfuscated",
  "base_open_view",
  "content",
]);

function attribute(attributes: string, name: string): string {
  return attributes.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? "";
}

/**
 * Counts nodes that can actually identify or operate an app screen.
 * Empty app roots and Android status-bar nodes do not make a hierarchy useful.
 */
export function countUsefulAccessibilityNodes(xml: string): number {
  let count = 0;
  for (const match of xml.matchAll(/<node\b([^>]*)\/?>/g)) {
    const attributes = match[1] ?? "";
    const packageName = attribute(attributes, "package");
    if (/^(?:android|com\.android\.systemui|com\.miui\.)/i.test(packageName)) continue;

    const text = attribute(attributes, "text").trim();
    const description = attribute(attributes, "content-desc").trim();
    const resourceId = (attribute(attributes, "resource-id").split("/").pop() ?? "").trim();
    if (text || description || (resourceId && !GENERIC_RESOURCE_IDS.has(resourceId.toLowerCase()))) {
      count++;
    }
  }
  return count;
}
