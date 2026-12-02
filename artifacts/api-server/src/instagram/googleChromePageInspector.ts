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

/** Add the inspector controls to the live Chrome page, not the Aura Farming UI. */
export function installGoogleChromePageInspectorOverlay(bindingName: string): void {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  if (!doc?.documentElement || !win || doc.getElementById("aura-page-inspector-root")) return;

  const host = doc.createElement("div");
  host.id = "aura-page-inspector-root";
  host.setAttribute("data-aura-inspector-root", "true");
  const shadow = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .toggle { position: fixed; z-index: 2147483647; top: 12px; right: 12px; border: 1px solid #475569;
      border-radius: 7px; padding: 8px 12px; color: #fff; background: #172554; font: 600 13px/1.2 Arial,sans-serif;
      box-shadow: 0 2px 10px #0005; cursor: pointer; }
    .panel { position: fixed; z-index: 2147483647; top: 54px; right: 12px; width: min(560px, calc(100vw - 24px));
      height: min(78vh, 720px); min-height: 260px; display: flex; flex-direction: column; gap: 10px;
      border: 1px solid #94a3b8; border-radius: 10px; padding: 12px; color: #0f172a; background: #fff;
      box-shadow: 0 10px 32px #0006; font: 13px/1.4 Arial,sans-serif; }
    .panel[hidden] { display: none; }
    .header, .actions { display: flex; align-items: center; gap: 8px; }
    .header { justify-content: space-between; font-weight: 700; font-size: 14px; }
    .actions { flex-wrap: wrap; }
    button { border: 1px solid #cbd5e1; border-radius: 6px; padding: 7px 10px; color: #0f172a;
      background: #f8fafc; font: 600 12px Arial,sans-serif; cursor: pointer; }
    button:hover { background: #e2e8f0; }
    textarea { width: 100%; min-height: 0; flex: 1; resize: none; border: 1px solid #cbd5e1; border-radius: 6px;
      padding: 8px; color: #0f172a; background: #f8fafc; font: 11px/1.35 monospace; }
    .status { min-height: 18px; color: #475569; font-size: 11px; overflow-wrap: anywhere; }
    .close { font-size: 18px; line-height: 1; padding: 4px 8px; }
  `;
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "toggle";
  toggle.setAttribute("aria-label", "Inspect this browser page");
  toggle.textContent = "Inspect page";

  const panel = doc.createElement("section");
  panel.className = "panel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Live page inspector");
  const header = doc.createElement("div");
  header.className = "header";
  const title = doc.createElement("span");
  title.textContent = "Live page inspector";
  const close = doc.createElement("button");
  close.type = "button";
  close.className = "close";
  close.setAttribute("aria-label", "Close inspector");
  close.textContent = "×";
  header.append(title, close);

  const actions = doc.createElement("div");
  actions.className = "actions";
  const makeButton = (label: string) => {
    const button = doc.createElement("button");
    button.type = "button";
    button.textContent = label;
    return button;
  };
  const capture = makeButton("Capture page");
  const copy = makeButton("Copy JSON");
  const download = makeButton("Download JSON");
  actions.append(capture, copy, download);

  const output = doc.createElement("textarea");
  output.readOnly = true;
  output.setAttribute("aria-label", "Page structure JSON");
  output.placeholder = "Select Capture page to inspect visible elements.";
  const status = doc.createElement("div");
  status.className = "status";
  status.setAttribute("role", "status");
  panel.append(header, actions, output, status);
  shadow.append(style, toggle, panel);
  doc.documentElement.appendChild(host);

  const capturePage = async () => {
    status.textContent = "Capturing the current page…";
    try {
      const captureFunction = win[bindingName];
      if (typeof captureFunction !== "function") throw new Error("The browser inspector is not connected.");
      const structure = await captureFunction();
      output.value = JSON.stringify(structure, null, 2);
      status.textContent = `${structure.capturedNodes} visible nodes captured from ${structure.url || "the current page"}.`;
    } catch (error: any) {
      status.textContent = String(error?.message ?? error).slice(0, 240);
    }
  };

  toggle.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden && !output.value) void capturePage();
  });
  close.addEventListener("click", () => { panel.hidden = true; });
  capture.addEventListener("click", () => { void capturePage(); });
  copy.addEventListener("click", async () => {
    if (!output.value) return;
    try {
      await win.navigator.clipboard.writeText(output.value);
      status.textContent = "JSON copied to clipboard.";
    } catch {
      output.focus();
      output.select();
      const copied = !!doc.execCommand?.("copy");
      status.textContent = copied
        ? "JSON copied to clipboard."
        : "Clipboard access was blocked. Select the JSON and press Ctrl+C.";
    }
  });
  download.addEventListener("click", () => {
    if (!output.value) return;
    const blob = new win.Blob([output.value], { type: "application/json;charset=utf-8" });
    const url = win.URL.createObjectURL(blob);
    const anchor = doc.createElement("a");
    anchor.href = url;
    anchor.download = `google-chrome-page-structure-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    anchor.click();
    win.setTimeout(() => win.URL.revokeObjectURL(url), 0);
    status.textContent = "JSON download started.";
  });
}
