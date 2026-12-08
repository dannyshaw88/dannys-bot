export type GoogleChromeDmGroupMember = {
  url: string;
  name: string;
  photoUrl?: string;
  photoPending?: boolean;
};

export type GoogleChromeDmGroupMembersSnapshot = {
  url: string;
  headingFound: boolean;
  headingVisible: boolean;
  sectionFound: boolean;
  matchingMembers: number;
  matchingLinks: number;
  members: GoogleChromeDmGroupMember[];
};

/**
 * Runs inside the live Chrome page. Facebook's group-member rows use links like
 * /groups/<groupId>/user/<memberId>; only rows under the exact "New to the group"
 * heading are eligible.
 */
export function inspectGoogleChromeDmGroupMembersPage(): GoogleChromeDmGroupMembersSnapshot {
  const doc = (globalThis as any).document;
  if (!doc) return {
    url: "",
    headingFound: false,
    headingVisible: false,
    sectionFound: false,
    matchingMembers: 0,
    matchingLinks: 0,
    members: [],
  };
  const win = (globalThis as any).window;

  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  const isVisible = (element: any) => {
    if (!element?.getBoundingClientRect) return false;
    const rect = element.getBoundingClientRect();
    const viewportWidth = Number(win?.innerWidth || doc.documentElement?.clientWidth || 0);
    const viewportHeight = Number(win?.innerHeight || doc.documentElement?.clientHeight || 0);
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
      (viewportWidth > 0 && rect.left >= viewportWidth) ||
      (viewportHeight > 0 && rect.top >= viewportHeight)) return false;
    const style = getStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity ?? 1) !== 0;
  };
  const textOf = (element: any) => String(element?.innerText || element?.textContent || "")
    .replace(/\s+/g, " ")
    .trim();
  const headings = Array.from(doc.querySelectorAll("h1,h2,h3,h4,h5,h6,[role='heading']")) as any[];
  const heading = headings.find(element =>
    textOf(element).toLocaleLowerCase() === "new to the group",
  );
  if (!heading) {
    return {
      url: String(doc.location?.href ?? ""),
      headingFound: false,
      headingVisible: false,
      sectionFound: false,
      matchingMembers: 0,
      matchingLinks: 0,
      members: [],
    };
  }

  const groupMemberDetails = (value: string) => {
    try {
      const url = new URL(value, doc.location.href);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
      const match = url.pathname.match(/^\/groups\/(\d+)\/user\/(\d+)\/?$/i);
      if (!match) return null;
      return {
        memberId: match[2],
        // Keep Facebook's native group-member route. Rebuilding it as
        // profile.php?id=... can redirect to a different profile on some
        // group-member pages, which makes the Send DMs identity check fail.
        url: `https://www.facebook.com/groups/${match[1]}/user/${match[2]}/`,
      };
    } catch {
      return null;
    }
  };
  const groupMemberId = (value: string) => groupMemberDetails(value)?.memberId ?? null;

  let section: any = null;
  let memberLinks: any[] = [];
  for (let current: any = heading.parentElement, depth = 0; current && depth < 14; current = current.parentElement, depth++) {
    const links = (Array.from(current.querySelectorAll("a[href]")) as any[])
      .filter(anchor => groupMemberId(String(anchor.href || anchor.getAttribute("href") || "")));
    if (links.length) {
      section = current;
      memberLinks = links;
      break;
    }
  }
  if (!section) {
    return {
      url: String(doc.location?.href ?? ""),
      headingFound: true,
      headingVisible: isVisible(heading),
      sectionFound: false,
      matchingMembers: 0,
      matchingLinks: 0,
      members: [],
    };
  }

  const genericLabels = /^(?:profile|profile picture|follow|add friend|message|see all|facebook)$/i;
  const statusLabels = /^(?:joined\b|works at\b|lives in\b|people follow this\b|follow\b|add friend\b)/i;
  const byId = new Map<string, GoogleChromeDmGroupMember>();
  const matchingMemberIds = new Set<string>();
  for (const anchor of memberLinks) {
    const profile = groupMemberDetails(String(anchor.href || anchor.getAttribute("href") || ""));
    if (!profile) continue;
    const { memberId: id } = profile;
    matchingMemberIds.add(id);
    const row = anchor.closest("[role='listitem']") ?? anchor.parentElement ?? anchor;
    if (!isVisible(anchor) && !isVisible(row)) continue;

    const rawName = String(
      anchor.getAttribute("aria-label") ||
      anchor.innerText ||
      anchor.textContent ||
      "",
    ).replace(/\s+/g, " ").trim();
    const name = rawName
      .replace(/^(?:profile picture of|profile picture for)\s+/i, "")
      .replace(/\s+(?:'s)?\s*profile$/i, "")
      .trim();
    if (!name || name.length > 100 || genericLabels.test(name) || statusLabels.test(name)) continue;

    let photoUrl: string | undefined;
    let photoPending = false;
    // Facebook renders these group avatars as SVG <image xlink:href="...">
    // rather than HTML <img> elements. Treat a live SVG image reference as the
    // profile photo; ordinary <img> elements still need to have loaded.
    for (const image of Array.from(row.querySelectorAll("img,image")) as any[]) {
      if (!isVisible(image)) continue;
      const svgImage = image.tagName?.toLowerCase() === "image";
      if (!svgImage && !image.complete) photoPending = true;
      if (!svgImage && (!image.complete || image.naturalWidth <= 0)) continue;
      const source = image.currentSrc ||
        image.getAttribute("src") ||
        image.getAttribute("href") ||
        image.getAttribute("xlink:href") ||
        image.href?.baseVal;
      if (!source || /(?:default|placeholder|silhouette)/i.test(image.getAttribute("alt") || "")) continue;
      try {
        const parsed = new URL(source, doc.location.href);
        if (/^https?:$/.test(parsed.protocol)) {
          photoUrl = parsed.href;
          break;
        }
      } catch {}
    }

    const existing = byId.get(id);
    if (!existing || existing.name.length < name.length || (!existing.photoUrl && photoUrl)) {
      byId.set(id, {
        url: profile.url,
        name,
        ...(photoUrl ? { photoUrl } : {}),
        ...(photoPending ? { photoPending: true } : {}),
      });
    }
  }

  return {
    url: String(doc.location?.href ?? ""),
    headingFound: true,
    headingVisible: isVisible(heading),
    sectionFound: true,
    matchingMembers: matchingMemberIds.size,
    matchingLinks: memberLinks.length,
    members: [...byId.values()],
  };
}

/** Runs inside the live Chrome page to advance toward the group's lazy-loaded sections. */
export function scrollGoogleChromeDmGroupMembersPage(): {
  scrolled: boolean;
  target: string;
  top: number;
  maxTop: number;
} {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  if (!doc || !win) return { scrolled: false, target: "missing-document", top: 0, maxTop: 0 };

  const viewport = Math.max(1, Number(win.innerHeight || doc.documentElement?.clientHeight || 700));
  const root = doc.scrollingElement ?? doc.documentElement;
  const pageTop = Math.max(0, Number(win.scrollY ?? root?.scrollTop ?? 0));
  const pageMax = Math.max(0, Number(root?.scrollHeight ?? 0) - Number(root?.clientHeight ?? viewport));
  if (pageTop < pageMax - 3) {
    const next = Math.min(pageMax, pageTop + Math.max(1, Math.floor(viewport * 0.78)));
    if (typeof win.scrollTo === "function") win.scrollTo(0, next);
    else root.scrollTop = next;
    return {
      scrolled: Math.abs(next - pageTop) > 2,
      target: "page",
      top: Math.round(next),
      maxTop: Math.round(pageMax),
    };
  }

  const containers = (Array.from(doc.querySelectorAll("*")) as any[])
    .filter(element => {
      const rect = element.getBoundingClientRect?.();
      if (!rect || !rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0) return false;
      const style = (globalThis as any).getComputedStyle(element);
      return /(auto|scroll|overlay)/.test(String(style.overflowY || "")) &&
        element.scrollHeight > element.clientHeight + 4 &&
        element.scrollTop < element.scrollHeight - element.clientHeight - 3;
    })
    .sort((a, b) =>
      (Number(b.scrollHeight) - Number(b.clientHeight)) -
      (Number(a.scrollHeight) - Number(a.clientHeight)),
    );
  const container = containers[0];
  if (!container) return { scrolled: false, target: "page", top: Math.round(pageTop), maxTop: Math.round(pageMax) };
  const before = Number(container.scrollTop);
  container.scrollTop = Math.min(
    container.scrollHeight - container.clientHeight,
    before + Math.max(1, Math.floor(container.clientHeight * 0.78)),
  );
  return {
    scrolled: Math.abs(Number(container.scrollTop) - before) > 2,
    target: "nested-list",
    top: Math.round(Number(container.scrollTop)),
    maxTop: Math.round(container.scrollHeight - container.clientHeight),
  };
}
