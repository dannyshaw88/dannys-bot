export type GoogleChromePageStructure = {
  capturedAt: string;
  url: string;
  title: string;
  readyState: string;
  viewport: { width: number; height: number };
  totalMatches: number;
  capturedNodes: number;
  truncated: boolean;
  nodes: Array<{
    index: number;
    tag: string;
    role?: string;
    id?: string;
    className?: string;
    label?: string;
    title?: string;
    text?: string;
    href?: string;
    type?: string;
    bounds: { x: number; y: number; width: number; height: number };
    ancestors: Array<{ tag: string; role?: string; id?: string; className?: string }>;
  }>;
};

/**
 * Runs in the active browser page. Captures visible semantic/interactive nodes
 * with a short ancestor path; intentionally excludes scripts and form values.
 */
export function inspectGoogleChromePageStructure(): GoogleChromePageStructure {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  if (!doc || !win) {
    return {
      capturedAt: new Date().toISOString(),
      url: "",
      title: "",
      readyState: "unavailable",
      viewport: { width: 0, height: 0 },
      totalMatches: 0,
      capturedNodes: 0,
      truncated: false,
      nodes: [],
    };
  }

  const selector = [
    "main", "[role='main']", "nav", "header", "footer", "section", "article",
    "[role='region']", "[role='list']", "[role='listitem']", "[role='dialog']",
    "h1", "h2", "h3", "h4", "h5", "h6", "[role='heading']",
    "a[href]", "button", "[role='button']", "input", "textarea", "select",
    "[role='tab']", "[role='menuitem']", "[role='checkbox']", "[role='radio']",
  ].join(",");
  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  const visible = (element: any) => {
    const rect = element?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
      rect.left >= (win.innerWidth || 0) || rect.top >= (win.innerHeight || 0)) return false;
    const style = getStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity ?? 1) !== 0;
  };
  const classNameOf = (element: any) => {
    const raw = typeof element.className === "string" ? element.className : "";
    return raw.split(/\s+/).filter(Boolean).slice(0, 8).join(" ").slice(0, 240);
  };
  const describeAncestor = (element: any) => ({
    tag: String(element.tagName || "").toLowerCase(),
    ...(element.getAttribute("role") ? { role: String(element.getAttribute("role")).slice(0, 80) } : {}),
    ...(element.id ? { id: String(element.id).slice(0, 100) } : {}),
    ...(classNameOf(element) ? { className: classNameOf(element) } : {}),
  });
  const all = Array.from(doc.querySelectorAll(selector)) as any[];
  const matching = all.filter(element =>
    !element.closest?.("[data-aura-inspector-root]") && visible(element),
  );
  const limit = 1000;
  const nodes = matching.slice(0, limit).map((element, index) => {
    const rect = element.getBoundingClientRect();
    const tag = String(element.tagName || "").toLowerCase();
    const isFormControl = tag === "input" || tag === "textarea" || tag === "select";
    const text = isFormControl
      ? ""
      : String(element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
    const rawHref = element.getAttribute("href");
    let href: string | undefined;
    if (rawHref) {
      try {
        const parsed = new URL(rawHref, doc.location.href);
        if (/^https?:$/.test(parsed.protocol)) href = `${parsed.origin}${parsed.pathname}`.slice(0, 500);
      } catch {}
    }
    const ancestors: Array<{ tag: string; role?: string; id?: string; className?: string }> = [];
    for (let parent = element.parentElement, depth = 0; parent && depth < 5; parent = parent.parentElement, depth++) {
      ancestors.push(describeAncestor(parent));
    }
    const type = tag === "input"
      ? String(element.getAttribute("type") || "text").slice(0, 40)
      : undefined;
    return {
      index,
      tag,
      ...(element.getAttribute("role") ? { role: String(element.getAttribute("role")).slice(0, 80) } : {}),
      ...(element.id ? { id: String(element.id).slice(0, 100) } : {}),
      ...(classNameOf(element) ? { className: classNameOf(element) } : {}),
      ...(element.getAttribute("aria-label")
        ? { label: String(element.getAttribute("aria-label")).slice(0, 160) }
        : {}),
      ...(element.getAttribute("title") ? { title: String(element.getAttribute("title")).slice(0, 160) } : {}),
      ...(text ? { text: text.slice(0, 180) } : {}),
      ...(href ? { href } : {}),
      ...(type ? { type } : {}),
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      ancestors,
    };
  });

  let url = "";
  try {
    const parsed = new URL(doc.location.href);
    url = `${parsed.origin}${parsed.pathname}`;
  } catch {}

  return {
    capturedAt: new Date().toISOString(),
    url,
    title: String(doc.title || "").slice(0, 300),
    readyState: String(doc.readyState || ""),
    viewport: {
      width: Math.round(win.innerWidth || doc.documentElement?.clientWidth || 0),
      height: Math.round(win.innerHeight || doc.documentElement?.clientHeight || 0),
    },
    totalMatches: matching.length,
    capturedNodes: nodes.length,
    truncated: matching.length > limit,
    nodes,
  };
}
