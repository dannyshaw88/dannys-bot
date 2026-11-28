/** Wait for actual collected rows, not an early page shell or skeleton links. */
export async function waitForGoogleChromeDmFollowers<T>(
  collect: () => Promise<T[]>,
  stopped: () => boolean,
  timeoutMs = 30_000,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 500)),
  stableSamplesRequired = 2,
): Promise<T[]> {
  const deadline = Date.now() + timeoutMs;
  let previousSignature = "";
  let stableSamples = 0;
  let latestRows: T[] = [];
  while (!stopped()) {
    const rows = await collect();
    latestRows = rows;
    if (rows.length) {
      const signature = JSON.stringify(rows);
      if (signature === previousSignature) stableSamples++;
      else stableSamples = 0;
      previousSignature = signature;
      if (stableSamples >= stableSamplesRequired) return rows;
    } else {
      previousSignature = "";
      stableSamples = 0;
    }
    if (Date.now() >= deadline) {
      throw new Error(rows.length
        ? "The Followers rows did not finish rendering. No messages were sent."
        : "The Followers page opened, but no readable user rows became available. No messages were sent.");
    }
    await pause();
  }
  return latestRows;
}

/** Scroll the Followers list and report whether any relevant scroll surface moved. */
export function scrollGoogleChromeDmFollowers(): {
  scrolled: boolean;
  atBottom: boolean;
  top: number;
  maxTop: number;
  target: string;
} {
  const root = (globalThis as any).document?.scrollingElement;
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  if (!doc || !win) return { scrolled: false, atBottom: true, top: 0, maxTop: 0, target: "missing-document" };

  const main = doc.querySelector("main,[role='main']");
  const contentRoot = main ?? doc.body ?? doc.documentElement;
  const headings = contentRoot
    ? Array.from(contentRoot.querySelectorAll("h1,h2,h3,h4,[role='heading'],span")) as any[]
    : [];
  const heading = headings.reverse().find(element =>
    /^followers$/i.test((element.innerText || element.textContent || "").trim()),
  );
  const targets: Array<{ element: any; page: boolean; label: string }> = [];
  const seen = new Set<any>();
  const isScrollable = (element: any) => {
    const style = (globalThis as any).getComputedStyle(element);
    return element.scrollHeight > element.clientHeight + 4 && /auto|scroll|overlay/.test(style.overflowY);
  };
  const addTarget = (element: any, label: string) => {
    if (!element || seen.has(element) || !isScrollable(element)) return;
    targets.push({ element, page: false, label });
    seen.add(element);
  };

  let container = heading?.parentElement;
  for (let depth = 0; container && container !== doc.body && depth < 12; depth++, container = container.parentElement) {
    addTarget(container, "followers-panel");
  }

  // Facebook sometimes renders the Followers list without a heading, or places
  // the heading outside the actual scrolling pane. In that layout, find the
  // smallest scrollable ancestor shared by multiple visible profile links.
  const profileLinks = contentRoot
    ? (Array.from(contentRoot.querySelectorAll("a[href]")) as any[]).filter(anchor => {
      const href = String(anchor.href || anchor.getAttribute("href") || "");
      const profileLink = /facebook\.com\/(?:profile\.php\?id=\d+|people\/[^/]+\/\d+)/i.test(href);
      const rect = anchor.getBoundingClientRect?.();
      const style = (globalThis as any).getComputedStyle(anchor);
      return profileLink && rect && rect.width > 0 && rect.height > 0 &&
        style.visibility !== "hidden" && style.display !== "none";
    })
    : [];
  const sharedAncestors = new Map<any, number>();
  for (const anchor of profileLinks) {
    let ancestor = anchor.parentElement;
    for (let depth = 0; ancestor && ancestor !== contentRoot && depth < 10; depth++, ancestor = ancestor.parentElement) {
      sharedAncestors.set(ancestor, (sharedAncestors.get(ancestor) ?? 0) + 1);
    }
  }
  const profileListPanes = [...sharedAncestors.entries()]
    .filter(([element, count]) => count >= 2 && isScrollable(element))
    .sort((a, b) => {
      const areaA = a[0].clientHeight * a[0].clientWidth;
      const areaB = b[0].clientHeight * b[0].clientWidth;
      return areaA - areaB;
    });
  for (const [element] of profileListPanes) addTarget(element, "profile-list");

  // The configured URL is the Followers list, so use its largest scrollable
  // content pane even when Facebook omits both the heading and profile links
  // from the first virtualized viewport.
  const contentPanes = contentRoot
    ? (Array.from(contentRoot.querySelectorAll("*")) as any[])
      .filter(isScrollable)
      .sort((a, b) => (b.clientHeight * b.clientWidth) - (a.clientHeight * a.clientWidth))
    : [];
  for (const element of contentPanes) addTarget(element, "main-content");

  const pageRoot = root ?? doc.documentElement;
  const pageHeight = Math.max(pageRoot?.scrollHeight ?? 0, doc.documentElement?.scrollHeight ?? 0, doc.body?.scrollHeight ?? 0);
  const pageViewport = Math.max(1, win.innerHeight ?? pageRoot?.clientHeight ?? 1);
  if (pageRoot && pageHeight > pageViewport + 4 && !seen.has(pageRoot)) {
    targets.push({ element: pageRoot, page: true, label: "page" });
  }

  const metrics = (target: { element: any; page: boolean; label: string }) => {
    const top = target.page ? (win.scrollY ?? target.element.scrollTop ?? 0) : target.element.scrollTop;
    const viewport = target.page ? pageViewport : target.element.clientHeight;
    const height = target.page
      ? Math.max(target.element.scrollHeight ?? 0, doc.documentElement?.scrollHeight ?? 0, doc.body?.scrollHeight ?? 0)
      : target.element.scrollHeight;
    return { top, maxTop: Math.max(0, height - viewport), viewport, height, target: target.label };
  };

  for (const target of targets) {
    const before = metrics(target);
    if (before.maxTop <= before.top + 4) continue;
    const nextTop = Math.min(before.maxTop, before.top + Math.max(300, Math.floor(before.viewport * 0.75)));
    if (target.page && typeof win.scrollTo === "function") {
      win.scrollTo(0, nextTop);
    } else {
      target.element.scrollTop = nextTop;
    }
    const after = metrics(target);
    if (after.top > before.top + 1) {
      return { scrolled: true, atBottom: false, top: after.top, maxTop: after.maxTop, target: after.target };
    }
  }

  const last = targets.length ? metrics(targets[targets.length - 1]) : { top: 0, maxTop: 0, target: "none" };
  return { scrolled: false, atBottom: true, top: last.top, maxTop: last.maxTop, target: last.target };
}
