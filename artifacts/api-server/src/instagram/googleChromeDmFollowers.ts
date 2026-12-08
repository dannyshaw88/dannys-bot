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
  const hasPendingPhotos = (rows: T[]) => rows.some(row =>
    !!row && typeof row === "object" && (row as any).photoPending === true,
  );
  while (!stopped()) {
    const rows = await collect();
    latestRows = rows;
    if (rows.length) {
      const signature = JSON.stringify(rows);
      if (signature === previousSignature) stableSamples++;
      else stableSamples = 0;
      previousSignature = signature;
      if (stableSamples >= stableSamplesRequired && !hasPendingPhotos(rows)) return rows;
    } else {
      previousSignature = "";
      stableSamples = 0;
    }
    if (Date.now() >= deadline) {
      // Keep readable profile rows when a Facebook avatar never finishes loading.
      // The caller can log and fail the photo requirement per user instead of
      // aborting the entire scan before any names are available.
      if (rows.length && hasPendingPhotos(rows)) return rows;
      throw new Error(rows.length
        ? "The Followers rows did not finish rendering. No messages were sent."
        : "The Followers page opened, but no readable user rows became available. No messages were sent.");
    }
    await pause();
  }
  return latestRows;
}

/** Distinguish a temporarily stalled lazy-loaded list from a stable list end. */
export async function waitForGoogleChromeDmFollowersEnd(
  probe: () => Promise<{ scrolled: boolean; signature: string }>,
  stopped: () => boolean,
  stableSamplesRequired = 4,
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 12_000)),
): Promise<{ exhausted: boolean; scrolled: boolean; probes: number }> {
  let previousSignature = "";
  let stableSamples = 0;
  let probes = 0;
  while (!stopped()) {
    const state = await probe();
    probes++;
    if (state.scrolled) return { exhausted: false, scrolled: true, probes };
    if (state.signature === previousSignature) stableSamples++;
    else stableSamples = 1;
    previousSignature = state.signature;
    if (stableSamples >= stableSamplesRequired) {
      return { exhausted: true, scrolled: false, probes };
    }
    await pause();
  }
  return { exhausted: false, scrolled: false, probes };
}

/**
 * Runs in the browser via Puppeteer. Records where the Followers list is scrolled
 * to — the surface holding the offset, the offset itself, and the profile link at
 * the top of the viewport. Closing a chat panel, and any Followers reload, can put
 * the list back at the top; without this the run would scroll the whole list again
 * before it reached the next user.
 */
export function captureGoogleChromeDmFollowersScroll(): {
  top: number;
  maxTop: number;
  target: string;
  anchor: string | null;
  anchorOffset: number;
} {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  const missing = { top: 0, maxTop: 0, target: "missing-document", anchor: null, anchorOffset: 0 };
  if (!doc || !win) return missing;
  const main = typeof doc.querySelector === "function" ? doc.querySelector("main,[role='main']") : null;
  const contentRoot = main ?? doc.body ?? doc.documentElement;
  const anchors = contentRoot && typeof contentRoot.querySelectorAll === "function"
    ? (Array.from(contentRoot.querySelectorAll("a[href]")) as any[]).filter(anchor => {
      const href = String(anchor.href || anchor.getAttribute?.("href") || "");
      const rect = anchor.getBoundingClientRect?.();
      return /facebook\.com\/(?:profile\.php\?id=\d+|people\/[^/]+\/\d+|groups\/\d+\/user\/\d+)/i.test(href) && rect && rect.top >= -4;
    })
    : [];
  const anchorElement = anchors
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0] ?? null;
  const anchor = anchorElement ? String(anchorElement.href || anchorElement.getAttribute?.("href")) : null;
  const anchorOffset = anchorElement ? Math.round(anchorElement.getBoundingClientRect().top) : 0;
  // The scroll helper moves the nested profile list when one is scrolled, and the
  // page shell otherwise, so record whichever surface currently holds the offset.
  const scrolledPane = contentRoot && typeof contentRoot.querySelectorAll === "function"
    ? (Array.from(contentRoot.querySelectorAll("*")) as any[])
      .filter(pane => typeof pane?.scrollTop === "number" && pane.scrollHeight > pane.clientHeight + 4)
      .filter(pane => pane.scrollTop > 4)
      .sort((a, b) => (a.clientHeight * a.clientWidth) - (b.clientHeight * b.clientWidth))[0] ?? null
    : null;
  if (scrolledPane) {
    return {
      top: Math.round(scrolledPane.scrollTop),
      maxTop: Math.max(0, Math.round(scrolledPane.scrollHeight - scrolledPane.clientHeight)),
      target: "profile-list",
      anchor,
      anchorOffset,
    };
  }
  const pageRoot = doc.scrollingElement ?? doc.documentElement;
  const pageHeight = Math.max(
    pageRoot?.scrollHeight ?? 0,
    doc.documentElement?.scrollHeight ?? 0,
    doc.body?.scrollHeight ?? 0,
  );
  return {
    top: Math.round(win.scrollY ?? pageRoot?.scrollTop ?? 0),
    maxTop: Math.max(0, Math.round(pageHeight - (win.innerHeight ?? pageRoot?.clientHeight ?? 0))),
    target: "page",
    anchor,
    anchorOffset,
  };
}

/**
 * Runs in the browser via Puppeteer. Puts the Followers list back where it was
 * when the run left for a profile. The top visible profile link is used as the
 * reference when it is rendered, and the recorded offset otherwise, so the list
 * resumes at the same row instead of being scrolled from the top again.
 */
export function restoreGoogleChromeDmFollowersScroll(position: {
  top: number;
  maxTop: number;
  target: string;
  anchor: string | null;
  anchorOffset: number;
}): { restored: boolean; top: number; target: string; anchorFound: boolean; delta: number } {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  if (!doc || !win || !position) {
    return { restored: false, top: 0, target: "missing-document", anchorFound: false, delta: 0 };
  }
  const main = typeof doc.querySelector === "function" ? doc.querySelector("main,[role='main']") : null;
  const contentRoot = main ?? doc.body ?? doc.documentElement;
  const pageRoot = doc.scrollingElement ?? doc.documentElement;
  const nested = contentRoot && typeof contentRoot.querySelectorAll === "function"
    ? (Array.from(contentRoot.querySelectorAll("*")) as any[])
      .filter(pane => typeof pane?.scrollTop === "number" && pane.scrollHeight > pane.clientHeight + 4)
      .sort((a, b) => (a.clientHeight * a.clientWidth) - (b.clientHeight * b.clientWidth))[0] ?? null
    : null;
  const usePage = position.target === "page" || !nested;
  const currentTop = () => Math.round(usePage
    ? (win.scrollY ?? pageRoot?.scrollTop ?? 0)
    : nested.scrollTop);
  const setTop = (top: number) => {
    const maxTop = usePage
      ? Math.max(0, Math.max(
        pageRoot?.scrollHeight ?? 0, doc.documentElement?.scrollHeight ?? 0, doc.body?.scrollHeight ?? 0,
      ) - (win.innerHeight ?? 0))
      : Math.max(0, nested.scrollHeight - nested.clientHeight);
    const next = Math.max(0, Math.min(maxTop, Math.round(top)));
    if (usePage && typeof win.scrollTo === "function") win.scrollTo(0, next);
    else if (usePage) pageRoot.scrollTop = next;
    else nested.scrollTop = next;
    return next;
  };
  const savedAnchor = position.anchor ?? null;
  const savedId = savedAnchor
    ? /[?&]id=(\d+)/.exec(savedAnchor)?.[1] ??
      /\/people\/[^/]+\/(\d+)/.exec(savedAnchor)?.[1] ??
      /\/groups\/\d+\/user\/(\d+)/.exec(savedAnchor)?.[1] ??
      null
    : null;
  const anchorElement = savedAnchor && typeof contentRoot?.querySelectorAll === "function"
    ? (Array.from(contentRoot.querySelectorAll("a[href]")) as any[]).find(anchor => {
      const href = String(anchor.href || anchor.getAttribute?.("href") || "");
      if (href === savedAnchor) return true;
      return !!savedId && href.includes(`id=${savedId}`);
    }) ?? null
    : null;
  if (anchorElement) {
    const delta = Math.round(anchorElement.getBoundingClientRect().top - position.anchorOffset);
    if (Math.abs(delta) >= 8) setTop(currentTop() + delta);
    const drift = Math.round(anchorElement.getBoundingClientRect().top - position.anchorOffset);
    return {
      restored: Math.abs(drift) < 40,
      top: currentTop(),
      target: usePage ? "page" : "profile-list",
      anchorFound: true,
      delta,
    };
  }
  const before = currentTop();
  const after = setTop(position.top);
  return {
    restored: Math.abs(after - position.top) <= Math.max(40, Math.round(Math.abs(position.top) * 0.1)),
    top: after,
    target: usePage ? "page" : "profile-list",
    anchorFound: false,
    delta: after - before,
  };
}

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
