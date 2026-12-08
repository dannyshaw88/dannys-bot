export type GoogleChromeDmSearchProfile = {
  url: string;
  name: string;
  photoUrl?: string;
  photoPending?: boolean;
};

/**
 * Reads post authors from Facebook Search results. The author's name can be
 * shown below a group name or directly as the post heading; Facebook's
 * "Actions for this post by ..." label identifies the matching author link.
 */
export function inspectGoogleChromeDmSearchPage(): GoogleChromeDmSearchProfile[] {
  const doc = (globalThis as any).document;
  if (!doc) return [];
  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  const main = doc.querySelector("main,[role='main']") ?? doc.body;
  if (!main) return [];

  const visible = (element: any) => {
    const rect = element?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0) return false;
    const viewportWidth = Number(doc.documentElement?.clientWidth || (globalThis as any).innerWidth || 0);
    const viewportHeight = Number(doc.documentElement?.clientHeight || (globalThis as any).innerHeight || 0);
    if ((viewportWidth && rect.left >= viewportWidth) || (viewportHeight && rect.top >= viewportHeight)) return false;
    const style = getStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity ?? 1) !== 0;
  };
  const profile = (value: string) => {
    try {
      const url = new URL(value, doc.location.href);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
      const path = url.pathname.replace(/\/+$/, "");
      if (path.toLowerCase() === "/profile.php") {
        const id = url.searchParams.get("id");
        if (id && /^\d+$/.test(id)) return { id, url: `${url.origin}/profile.php?id=${encodeURIComponent(id)}` };
      }
      const people = path.match(/^\/people\/[^/]+\/(\d+)$/i);
      if (people) return { id: people[1], url: `${url.origin}/profile.php?id=${encodeURIComponent(people[1])}` };
      const groupUser = path.match(/^\/groups\/\d+\/user\/(\d+)$/i);
      if (groupUser) return { id: groupUser[1], url: `${url.origin}/profile.php?id=${encodeURIComponent(groupUser[1])}` };
      return null;
    } catch {
      return null;
    }
  };
  const cleanName = (value: string) => String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:profile picture of|profile picture for)\s+/i, "")
    .replace(/\s+(?:'s)?\s*profile$/i, "")
    .replace(/\s*[·•]\s*follow$/i, "")
    .trim();
  const normalizeName = (value: string) => cleanName(value).toLocaleLowerCase();
  const generic = /^(?:facebook|profile|profile picture|follow|message|view profile|see more)$/i;
  const byId = new Map<string, GoogleChromeDmSearchProfile>();
  const postActions = Array.from(main.querySelectorAll("[aria-label]")) as any[];

  for (const action of postActions) {
    if (!visible(action)) continue;
    const label = String(action.getAttribute("aria-label") || "").trim();
    const match = label.match(/^actions for this post by\s+(.+)$/i);
    if (!match) continue;
    const authorName = cleanName(match[1]);
    const normalizedAuthor = normalizeName(authorName);
    if (!normalizedAuthor || generic.test(authorName)) continue;

    let card: any = null;
    let authorLinks: any[] = [];
    // The nearest ancestor containing a profile link with the exact visible
    // author name is the post header/card. This excludes commenters and reactors.
    for (let current: any = action.parentElement, depth = 0; current && current !== main && depth < 20;
      current = current.parentElement, depth++) {
      const matchingLinks = (Array.from(current.querySelectorAll("a[href]")) as any[])
        .filter(anchor => {
          if (!visible(anchor)) return false;
          const person = profile(String(anchor.href || anchor.getAttribute("href") || ""));
          if (!person) return false;
          const name = cleanName(
            anchor.innerText || anchor.textContent || anchor.getAttribute("aria-label") || "",
          );
          return normalizeName(name) === normalizedAuthor;
        });
      if (matchingLinks.length) {
        card = current;
        authorLinks = matchingLinks;
        break;
      }
    }
    if (!card) continue;

    const firstLink = authorLinks[0];
    const person = profile(String(firstLink.href || firstLink.getAttribute("href") || ""));
    if (!person) continue;
    const identityLinks = (Array.from(card.querySelectorAll("a[href]")) as any[]).filter(anchor => {
      if (!visible(anchor)) return false;
      return profile(String(anchor.href || anchor.getAttribute("href") || ""))?.id === person.id;
    });
    const existing = byId.get(person.id);
    let photoUrl = existing?.photoUrl;
    let photoPending = existing?.photoPending ?? false;
    for (const anchor of identityLinks) {
      for (const image of Array.from(anchor.querySelectorAll("img,image")) as any[]) {
        if (!visible(image)) continue;
        const svgImage = image.tagName?.toLowerCase() === "image";
        if (!svgImage && !image.complete) photoPending = true;
        if (!svgImage && (!image.complete || image.naturalWidth <= 0)) continue;
        const source = image.currentSrc || image.getAttribute("src") ||
          image.getAttribute("href") || image.getAttribute("xlink:href") || image.href?.baseVal;
        if (!source || /(?:default|placeholder|silhouette)/i.test(image.getAttribute("alt") || "")) continue;
        try {
          const parsed = new URL(source, doc.location.href);
          if (/^https?:$/.test(parsed.protocol)) photoUrl = parsed.href;
        } catch {}
      }
    }
    byId.set(person.id, {
      url: person.url,
      name: existing?.name.length > authorName.length ? existing.name : authorName,
      ...(photoUrl ? { photoUrl } : {}),
      ...(photoPending ? { photoPending: true } : {}),
    });
  }

  return [...byId.values()];
}
