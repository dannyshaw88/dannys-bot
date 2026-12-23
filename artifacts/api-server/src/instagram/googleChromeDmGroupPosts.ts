export type GoogleChromeDmGroupPostRecipient = {
  url: string;
  name: string;
};

export function isGoogleChromeGroupPostsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /(^|\.)facebook\.com$/i.test(url.hostname) &&
      /^\/groups\/\d+(?:\/(?:permalink|posts)\/\d+)?\/?$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function isGoogleChromeGroupPostsSourcePage(
  configuredUrl: string,
  currentUrl: string,
  selectedPostUrl?: string,
): boolean {
  try {
    const configured = new URL(configuredUrl);
    const current = new URL(currentUrl);
    if (!/(^|\.)facebook\.com$/i.test(configured.hostname) ||
        !/(^|\.)facebook\.com$/i.test(current.hostname)) return false;
    const groupRoute = /^\/groups\/(\d+)(?:\/(?:permalink|posts)\/(\d+))?\/?$/i;
    const configuredMatch = configured.pathname.match(groupRoute);
    const currentMatch = current.pathname.match(groupRoute);
    if (!configuredMatch || !currentMatch || configuredMatch[1] !== currentMatch[1]) return false;
    if (!currentMatch[2]) return true;
    if (configuredMatch[2]) return configuredMatch[2] === currentMatch[2];
    if (!selectedPostUrl) return false;
    const selected = new URL(selectedPostUrl);
    const selectedMatch = selected.pathname.match(groupRoute);
    return Boolean(selectedMatch &&
      selectedMatch[1] === currentMatch[1] &&
      selectedMatch[2] === currentMatch[2]);
  } catch {
    return false;
  }
}

type GroupPostsAction =
  | "inspect-post"
  | "open-likers"
  | "select-all-likers"
  | "collect-likers"
  | "scroll-likers"
  | "close-likers"
  | "open-comments"
  | "scroll-homepage-feed"
  | "inspect-comments-ready"
  | "collect-comments"
  | "expand-replies"
  | "load-more-comments"
  | "scroll-comments";

type GroupPostsPageResult = {
  pageUrl: string;
  postFound: boolean;
  author?: GoogleChromeDmGroupPostRecipient;
  candidates: GoogleChromeDmGroupPostRecipient[];
  clicked?: boolean;
  label?: string;
  allTabFound?: boolean;
  allTabSelected?: boolean;
  dialogFound?: boolean;
  scrolled?: boolean;
  top?: number;
  maxTop?: number;
  readyState?: string;
  commentCount?: number;
  replyCount?: number;
  postUrl?: string;
};

/**
 * This function is serialized into the live Facebook page by Puppeteer.
 * Keep every helper inside it so it never depends on the server module scope.
 */
export function inspectGoogleChromeDmGroupPostsPage(action: GroupPostsAction): GroupPostsPageResult {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  const pageUrl = String(doc?.location?.href ?? "");
  const empty = (postFound = false): GroupPostsPageResult => ({
    pageUrl,
    postFound,
    candidates: [],
  });
  if (!doc || !win) return empty();

  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  const visible = (element: any) => {
    if (!element?.getBoundingClientRect) return false;
    const rect = element.getBoundingClientRect();
    const width = Number(win.innerWidth || doc.documentElement?.clientWidth || 0);
    const height = Number(win.innerHeight || doc.documentElement?.clientHeight || 0);
    if (!rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
      (width > 0 && rect.left >= width) || (height > 0 && rect.top >= height)) return false;
    const style = getStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" &&
      Number(style.opacity ?? 1) !== 0;
  };
  const textOf = (element: any) => String(
    element?.getAttribute?.("aria-label") ||
    element?.getAttribute?.("title") ||
    element?.innerText ||
    element?.textContent ||
    "",
  ).replace(/\s+/g, " ").trim();
  const normalizedName = (value: string) => value.normalize("NFKD")
    .replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const target = (() => {
    try {
      const url = new URL(pageUrl);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
      const groupMatch = url.pathname.match(/^\/groups\/(\d+)(?:\/(?:permalink|posts)\/(\d+))?\/?$/i);
      return groupMatch ? { groupId: groupMatch[1], postId: groupMatch[2] ?? null } : null;
    } catch {
      return null;
    }
  })();
  if (!target) return empty();

  const profileFromUrl = (value: string): GoogleChromeDmGroupPostRecipient | null => {
    try {
      const url = new URL(value, pageUrl);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
      const path = url.pathname.replace(/\/+$/, "");
      let canonicalUrl = "";
      if (path.toLowerCase() === "/profile.php") {
        const id = url.searchParams.get("id");
        if (!id || !/^\d+$/.test(id)) return null;
        canonicalUrl = `https://www.facebook.com/profile.php?id=${encodeURIComponent(id)}`;
      } else {
        const group = path.match(/^\/groups\/(\d+)\/user\/(\d+)$/i);
        const people = path.match(/^\/people\/([^/]+)\/(\d+)$/i);
        if (group) canonicalUrl = `https://www.facebook.com/groups/${group[1]}/user/${group[2]}/`;
        else if (people) canonicalUrl = `https://www.facebook.com/people/${people[1]}/${people[2]}/`;
        else return null;
      }
      return { url: canonicalUrl, name: "" };
    } catch {
      return null;
    }
  };
  const candidateFromAnchor = (anchor: any): GoogleChromeDmGroupPostRecipient | null => {
    const candidate = profileFromUrl(String(anchor?.href || anchor?.getAttribute?.("href") || ""));
    if (!candidate) return null;
    const rawName = String(
      anchor?.innerText ||
      anchor?.textContent ||
      anchor?.getAttribute?.("aria-label") ||
      "",
    ).replace(/\s+/g, " ").trim();
    const name = rawName
      .replace(/^(?:profile picture of|profile picture for)\s+/i, "")
      .replace(/\s+(?:'s)?\s*profile$/i, "")
      .replace(/\s*[·|]\s*follow$/i, "")
      .trim();
    if (!name || name.length > 100 || /^(?:profile|facebook|follow|message|add friend)$/i.test(name)) return null;
    return { ...candidate, name };
  };
  const allElements = (root: any, selector: string) =>
    Array.from(root?.querySelectorAll?.(selector) ?? []) as any[];
  const buttonsIn = (root: any) =>
    allElements(root, "button,[role='button'],[role='tab']");
  const labelOf = (element: any) => textOf(element);
  const visibleTextOf = (element: any) => String(
    element?.innerText || element?.textContent || "",
  ).replace(/\s+/g, " ").trim();
  const isAllReactionsTab = (element: any) => {
    if (element?.getAttribute?.("role") !== "tab") return false;
    const accessibleLabel = labelOf(element);
    return /^all$/i.test(visibleTextOf(element)) ||
      /^show\s+(?:[\d,.]+\s+)?people who reacted with all$/i.test(accessibleLabel);
  };
  const isCommentButton = (element: any) =>
    /^comment on .+['’]s post(?:,\s*[\d,.]+\s+comments?)?$/i.test(labelOf(element)) ||
    /^comment on .+ post(?:,\s*[\d,.]+\s+comments?)?$/i.test(labelOf(element)) ||
    /^comment(?:\s+[\d,.]+)?$/i.test(labelOf(element));
  const isPostReactionButton = (element: any) =>
    /^react with .+ to .+['’]s post$/i.test(labelOf(element));
  const isReactionPeopleButton = (element: any) =>
    /^(?:like|love|care|haha|wow|sad|angry):?\s*[\d,.]+\s+(?:person|people)$/i.test(labelOf(element));
  const isExpandRepliesButton = (element: any) => {
    const visibleLabel = visibleTextOf(element);
    return /^view\s+\d[\d,.]*\s+repl(?:y|ies)$/i.test(visibleLabel) &&
      /^view\s+\d[\d,.]*\s+repl(?:y|ies)$/i.test(labelOf(element));
  };

  const roots = allElements(doc, "[role='dialog'],[role='article'],article,main,[role='main']");
  const rootHasPostLink = (root: any) => allElements(root, "a[href]").some(anchor => {
    try {
      const url = new URL(String(anchor.href || anchor.getAttribute("href") || ""), pageUrl);
      if (target.postId) {
        return url.pathname.match(
          new RegExp(`^/groups/${target.groupId}/(?:permalink|posts)/${target.postId}/?$`, "i"),
        );
      }
      return url.pathname.match(
        new RegExp(`^/groups/${target.groupId}/(?:permalink|posts)/\\d+/?$`, "i"),
      );
    } catch {
      return false;
    }
  });
  const rootHasPostControls = (root: any) => {
    const buttons = buttonsIn(root).filter(visible);
    const hasStrictPostControls = buttons.some(isCommentButton) &&
      (buttons.some(isPostReactionButton) || buttons.some(isReactionPeopleButton));
    if (hasStrictPostControls) return true;
    if (target.postId) return false;
    const hasProfileLink = allElements(root, "a[href]").some(anchor => !!candidateFromAnchor(anchor));
    const hasGenericReaction = buttons.some(button =>
      /^(?:like|love|care|haha|wow|sad|angry)$/i.test(labelOf(button)),
    );
    return hasProfileLink && hasGenericReaction && buttons.some(isCommentButton);
  };
  const findHomepagePostContainer = (mainRoot: any) => {
    const actionButtons = buttonsIn(mainRoot).filter(button =>
      visible(button) && /^actions for this post by\s+.+$/i.test(labelOf(button)),
    );
    for (const actionButton of actionButtons) {
      const actionName = labelOf(actionButton).replace(/^actions for this post by\s+/i, "").trim();
      let author: GoogleChromeDmGroupPostRecipient | undefined;
      let ancestor = actionButton.parentElement;
      while (ancestor) {
        const authorLink = allElements(ancestor, "a[href]").map(candidateFromAnchor).find(candidate =>
          candidate && normalizedName(candidate.name) === normalizedName(actionName),
        );
        const hasAuthorLink = Boolean(authorLink);
        if (authorLink) author = authorLink;
        const hasMedia = allElements(ancestor, "img,video").some(element => {
          const rect = element.getBoundingClientRect?.();
          return Boolean(rect && rect.width > 0 && rect.height > 0);
        });
        if (hasAuthorLink && hasMedia) {
          return { card: ancestor, actionButton, actionName, author };
        }
        const hasAuthorComment = buttonsIn(ancestor).some(button => {
          const match = labelOf(button).match(
            /^comment on (.+?)(?:['’]s post| post)(?:,\s*[\d,.]+\s+comments?)?$/i,
          );
          return match && normalizedName(match[1]) === normalizedName(actionName);
        });
        if (hasAuthorLink && hasAuthorComment) {
          return { card: ancestor, actionButton, actionName, author };
        }
        if (ancestor === mainRoot) break;
        ancestor = ancestor.parentElement;
      }
    }
    return null;
  };
  const postRoot = (() => {
    const matches = roots.filter(root => visible(root) && rootHasPostControls(root));
    const exact = matches.filter(root => rootHasPostLink(root));
    const pool = exact.length ? exact : matches;
    const dialogs = pool.filter(root => root.getAttribute?.("role") === "dialog");
    const articles = pool.filter(root =>
      root.getAttribute?.("role") === "article" || String(root.tagName || "").toLowerCase() === "article",
    );
    if (dialogs[0]) return dialogs[0];
    if (articles[0]) return articles[0];
    const mainRoot = pool.find(root =>
      root.getAttribute?.("role") === "main" || root.tagName?.toLowerCase() === "main",
    );
    if (mainRoot && !target.postId) {
      const post = findHomepagePostContainer(mainRoot);
      return post?.card && buttonsIn(post.card).some(isCommentButton) ? post.card : null;
    }
    const homepageMainRoot = !target.postId && roots.find(root =>
      root.getAttribute?.("role") === "main" || root.tagName?.toLowerCase() === "main",
    );
    if (homepageMainRoot) {
      const post = findHomepagePostContainer(homepageMainRoot);
      return post?.card && buttonsIn(post.card).some(isCommentButton) ? post.card : null;
    }
    return mainRoot ?? null;
  })();
  if (!postRoot && action === "scroll-homepage-feed") {
    const mainRoot = roots.find(root =>
      root.getAttribute?.("role") === "main" || root.tagName?.toLowerCase() === "main",
    );
    if (!mainRoot) return empty(false);
    const post = findHomepagePostContainer(mainRoot);
    const actionButton = post?.actionButton ?? buttonsIn(mainRoot).find(button =>
      visible(button) && /^actions for this post by\s+.+$/i.test(labelOf(button)),
    );
    const actionName = post?.actionName ??
      (actionButton ? labelOf(actionButton).replace(/^actions for this post by\s+/i, "").trim() : "");
    const author = post?.author ?? allElements(mainRoot, "a[href]").map(candidateFromAnchor).find(candidate =>
      candidate && normalizedName(candidate.name) === normalizedName(actionName),
    );
    if (!author || (!post?.card && !actionButton)) return empty(false);
    const scrollElement = doc.scrollingElement || doc.documentElement || doc.body;
    const viewportHeight = Number(win.innerHeight || doc.documentElement?.clientHeight || 0);
    const before = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
    const maxTop = Math.max(0, Number(scrollElement?.scrollHeight || 0) - Number(scrollElement?.clientHeight || viewportHeight));
    const beforeRect = post?.card?.getBoundingClientRect?.();
    const existingPostControl = post?.card && buttonsIn(post.card).find(button =>
      isCommentButton(button) || isReactionPeopleButton(button),
    );
    const scrollTarget = existingPostControl ?? post?.card;
    if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
      try {
        scrollTarget.scrollIntoView({ block: existingPostControl ? "center" : "end", inline: "nearest", behavior: "instant" });
      } catch {}
    }
    let after = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
    const afterRect = post?.card?.getBoundingClientRect?.();
    let scrolled = after > before + 2 ||
      Boolean(beforeRect && afterRect && Math.abs(Number(afterRect.bottom) - Number(beforeRect.bottom)) > 2);
    if (!scrolled) {
      const step = Math.max(1, Math.floor(viewportHeight * 0.6));
      const next = Math.min(maxTop, before + step);
      if (next > before + 2 && scrollElement) {
        scrollElement.scrollTop = next;
        try {
          scrollElement.dispatchEvent(new Event("scroll", { bubbles: true }));
        } catch {}
      }
      after = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
      if (after <= before + 2) {
        try { win.scrollBy(0, step); } catch {}
        after = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
      }
      scrolled = after > before + 2;
    }
    return {
      pageUrl,
      postFound: false,
      candidates: [author],
      scrolled,
      top: Math.round(after),
      maxTop: Math.round(maxTop),
      label: actionName,
    };
  }
  if (!postRoot) {
    const result = empty(false);
    result.dialogFound = false;
    return result;
  }

  const postButtons = () => buttonsIn(postRoot).filter(visible);
  const postAuthor = (): GoogleChromeDmGroupPostRecipient | undefined => {
    const titleName = allElements(postRoot, "h1,h2,h3")
      .map(textOf)
      .find(value => /^.{1,100}['’]s post$/i.test(value))
      ?.replace(/['’]s post$/i, "")
      .trim();
    const actionNames = postButtons().flatMap(button => {
      const label = labelOf(button);
      const match = label.match(/^actions for this post by\s+(.+)$/i) ??
        label.match(/^(?:react with .+ to|comment on)\s+(.+?)(?:['’]s post| post)(?:,\s*[\d,.]+\s+comments?)?$/i);
      return match ? [match[1].trim()] : [];
    });
    const expectedName = titleName || actionNames[0] || "";
    const anchors = allElements(postRoot, "a[href]");
    const candidates = anchors.map(candidateFromAnchor).filter(
      (candidate): candidate is GoogleChromeDmGroupPostRecipient => Boolean(candidate),
    );
    const exact = expectedName
      ? candidates.find(candidate => normalizedName(candidate.name) === normalizedName(expectedName))
      : undefined;
    const fallback = candidates.length === 1 ? candidates[0] : undefined;
    return exact ?? fallback;
  };
  const postUrl = (): string | undefined => {
    const postPath = new RegExp(`^/groups/${target.groupId}/(?:permalink|posts)/(\\d+)/?$`, "i");
    for (const anchor of allElements(postRoot, "a[href]")) {
      try {
        const url = new URL(String(anchor.href || anchor.getAttribute("href") || ""), pageUrl);
        const match = url.pathname.match(postPath);
        if (match && (!target.postId || target.postId === match[1])) {
          return `https://www.facebook.com/groups/${target.groupId}/permalink/${match[1]}/`;
        }
      } catch {}
    }
    return undefined;
  };
  const collectFrom = (root: any): GoogleChromeDmGroupPostRecipient[] => {
    const byId = new Map<string, GoogleChromeDmGroupPostRecipient>();
    for (const anchor of allElements(root, "a[href]")) {
      if (!visible(anchor)) continue;
      const candidate = candidateFromAnchor(anchor);
      if (!candidate) continue;
      const profile = profileFromUrl(candidate.url);
      if (!profile) continue;
      const key = profile.url.toLocaleLowerCase();
      const previous = byId.get(key);
      if (!previous || previous.name.length < candidate.name.length) byId.set(key, candidate);
    }
    return [...byId.values()];
  };
  const findEngagementDialog = () => {
    const dialogs = allElements(doc, "[role='dialog']").filter(visible);
    return dialogs.find(dialog => {
      if (dialog === postRoot) return false;
      const controls = buttonsIn(dialog).filter(visible);
      const hasAll = controls.some(isAllReactionsTab);
      const hasClose = controls.some(control => /^close$/i.test(labelOf(control)));
      const hasPeople = allElements(dialog, "a[href]").some(anchor => !!candidateFromAnchor(anchor));
      return hasAll && hasClose && hasPeople;
    }) ?? null;
  };
  const findButton = (root: any, matcher: (element: any) => boolean) =>
    buttonsIn(root).find(element => visible(element) && matcher(element)) ?? null;
  const click = (element: any, label: string) => {
    if (!element || typeof element.click !== "function") return { clicked: false, label };
    element.click();
    return { clicked: true, label };
  };
  const scrollWithin = (root: any) => {
    const elements = [root, ...allElements(root, "*")].filter(element => {
      if (!visible(element)) return false;
      return Number(element.scrollHeight) > Number(element.clientHeight) + 3;
    });
    elements.sort((a, b) =>
      (Number(b.scrollHeight) - Number(b.clientHeight)) -
      (Number(a.scrollHeight) - Number(a.clientHeight)),
    );
    const element = elements[0];
    if (!element) return { scrolled: false, top: 0, maxTop: 0 };
    const before = Number(element.scrollTop || 0);
    const maxTop = Math.max(0, Number(element.scrollHeight) - Number(element.clientHeight));
    const step = Math.max(1, Math.floor(Number(element.clientHeight) * 0.72));
    const next = Math.min(maxTop, before + step);
    if (next <= before + 2) return { scrolled: false, top: Math.round(before), maxTop: Math.round(maxTop) };
    element.scrollTop = next;
    try {
      element.dispatchEvent(new Event("scroll", { bubbles: true }));
    } catch {}
    return { scrolled: Number(element.scrollTop) > before + 2, top: Math.round(Number(element.scrollTop)), maxTop: Math.round(maxTop) };
  };

  if (action === "inspect-post") {
    return {
      pageUrl,
      postFound: true,
      author: postAuthor(),
      postUrl: postUrl(),
      candidates: [],
      dialogFound: postRoot.getAttribute?.("role") === "dialog",
    };
  }
  if (action === "open-likers") {
    const reactionButton = buttonsIn(postRoot).find(isReactionPeopleButton);
    if (reactionButton && !visible(reactionButton) && typeof reactionButton.scrollIntoView === "function") {
      reactionButton.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      return { pageUrl, postFound: true, candidates: [], scrolled: true, label: labelOf(reactionButton) };
    }
    return { pageUrl, postFound: true, candidates: [], ...click(reactionButton, labelOf(reactionButton)) };
  }
  if (action === "select-all-likers") {
    const dialog = findEngagementDialog();
    if (!dialog) return { pageUrl, postFound: true, candidates: [], allTabFound: false, dialogFound: false };
    const allTab = findButton(dialog, isAllReactionsTab);
    if (!allTab) return { pageUrl, postFound: true, candidates: [], allTabFound: false, dialogFound: true };
    const selected = allTab.getAttribute?.("aria-selected") === "true" ||
      allTab.getAttribute?.("aria-pressed") === "true" ||
      allTab.getAttribute?.("data-selected") === "true";
    if (selected) {
      return { pageUrl, postFound: true, candidates: [], allTabFound: true, allTabSelected: true, dialogFound: true };
    }
    return {
      pageUrl,
      postFound: true,
      candidates: [],
      allTabFound: true,
      allTabSelected: false,
      dialogFound: true,
      ...click(allTab, "All"),
    };
  }
  if (action === "collect-likers") {
    const dialog = findEngagementDialog();
    return {
      pageUrl,
      postFound: true,
      candidates: dialog ? collectFrom(dialog) : [],
      dialogFound: Boolean(dialog),
    };
  }
  if (action === "scroll-likers") {
    const dialog = findEngagementDialog();
    const movement = dialog ? scrollWithin(dialog) : { scrolled: false, top: 0, maxTop: 0 };
    return { pageUrl, postFound: true, candidates: [], dialogFound: Boolean(dialog), ...movement };
  }
  if (action === "close-likers") {
    const dialog = findEngagementDialog();
    const closeButton = dialog && findButton(dialog, control => /^close$/i.test(labelOf(control)));
    return { pageUrl, postFound: true, candidates: [], dialogFound: Boolean(dialog), ...click(closeButton, "Close") };
  }
  if (action === "open-comments") {
    const commentButton = buttonsIn(postRoot).find(isCommentButton);
    if (commentButton && !visible(commentButton) && typeof commentButton.scrollIntoView === "function") {
      commentButton.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      return { pageUrl, postFound: true, candidates: [], scrolled: true, label: labelOf(commentButton) };
    }
    return { pageUrl, postFound: true, candidates: [], ...click(commentButton, labelOf(commentButton)) };
  }
  if (action === "inspect-comments-ready") {
    const commentButton = findButton(postRoot, isCommentButton);
    const commentLabel = commentButton ? labelOf(commentButton) : "";
    const countMatch = commentLabel.match(/,\s*([\d,.]+)\s+comments?\s*$/i);
    const replyCount = postButtons().filter(control =>
      /^view\s+\d[\d,.]*\s+repl(?:y|ies)$/i.test(labelOf(control)),
    ).length;
    return {
      pageUrl,
      postFound: true,
      candidates: collectFrom(postRoot),
      readyState: String(doc.readyState || ""),
      commentCount: countMatch ? Number(countMatch[1].replace(/[,.]/g, "")) : -1,
      replyCount,
    };
  }
  if (action === "collect-comments") {
    return { pageUrl, postFound: true, candidates: collectFrom(postRoot), dialogFound: true };
  }
  if (action === "expand-replies") {
    const replyButton = findButton(postRoot, control =>
      isExpandRepliesButton(control) &&
      control.getAttribute?.("data-aura-group-post-expanded") !== "true",
    );
    if (replyButton) replyButton.setAttribute("data-aura-group-post-expanded", "true");
    return { pageUrl, postFound: true, candidates: [], ...click(replyButton, labelOf(replyButton)) };
  }
  if (action === "load-more-comments") {
    const moreButton = findButton(postRoot, control =>
      /^(?:view|see)\s+(?:more|previous|older)\s+comments(?:\s+\d+)?$/i.test(labelOf(control)) &&
      control.getAttribute?.("data-aura-group-post-load-snapshot") !==
        `${labelOf(control)}|${allElements(postRoot, "a[href]").length}`,
    );
    if (moreButton) {
      moreButton.setAttribute(
        "data-aura-group-post-load-snapshot",
        `${labelOf(moreButton)}|${allElements(postRoot, "a[href]").length}`,
      );
    }
    return { pageUrl, postFound: true, candidates: [], ...click(moreButton, labelOf(moreButton)) };
  }
  const movement = scrollWithin(postRoot);
  return { pageUrl, postFound: true, candidates: [], ...movement };
}

function groupPostProfileKey(value: string): string {
  try {
    const url = new URL(value);
    if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return "";
    if (url.pathname.replace(/\/+$/, "").toLowerCase() === "/profile.php") {
      const id = url.searchParams.get("id");
      return id && /^\d+$/.test(id) ? `id:${id}` : "";
    }
    const people = url.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/i);
    const groupMember = url.pathname.match(/^\/groups\/\d+\/user\/(\d+)\/?$/i);
    return people ? `id:${people[1]}` : groupMember ? `id:${groupMember[1]}` : "";
  } catch {
    return "";
  }
}

export async function collectGoogleChromeDmGroupPostRecipients(
  page: { evaluate: (fn: typeof inspectGoogleChromeDmGroupPostsPage, action: GroupPostsAction) => Promise<GroupPostsPageResult> },
  options: {
    isStopped?: () => boolean;
    onLog?: (message: string) => void;
  } = {},
): Promise<{ recipients: GoogleChromeDmGroupPostRecipient[]; stopped: boolean; sourcePostUrl?: string }> {
  const recipients: GoogleChromeDmGroupPostRecipient[] = [];
  const byKey = new Set<string>();
  const append = (items: GoogleChromeDmGroupPostRecipient[]) => {
    for (const item of items) {
      const key = groupPostProfileKey(item.url);
      const name = String(item.name || "").replace(/\s+/g, " ").trim();
      if (!key || !name || byKey.has(key)) continue;
      byKey.add(key);
      recipients.push({ url: item.url, name });
    }
  };
  const evaluate = (action: GroupPostsAction) => page.evaluate(inspectGoogleChromeDmGroupPostsPage, action);
  const waitBriefly = () => new Promise(resolve => setTimeout(resolve, 450));
  const stopped = () => options.isStopped?.() === true;
  const log = (message: string) => options.onLog?.(message);
  const waitForCommentsReady = async () => {
    const deadline = Date.now() + 20_000;
    let latest: GroupPostsPageResult | undefined;
    while (!stopped() && Date.now() < deadline) {
      latest = await evaluate("inspect-comments-ready");
      const hasCommenters = latest.candidates.length > 1 || (latest.replyCount ?? 0) > 0;
      const hasComments = (latest.commentCount ?? -1) <= 0 || hasCommenters;
      if (latest.postFound && latest.readyState === "complete" && hasComments) return latest;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (stopped()) return latest;
    throw new Error(
      `Facebook did not finish loading the Group Posts comments before the 20-second limit` +
      `${latest?.pageUrl ? ` (${latest.pageUrl})` : ""}; no partial recipient list will be messaged.`,
    );
  };
  let inspect = await evaluate("inspect-post");
  for (let scrollPass = 0; !inspect.postFound && !stopped() && scrollPass < 8; scrollPass++) {
    const movement = await evaluate("scroll-homepage-feed");
    if (!movement.scrolled) break;
    log(
      `Group Posts: scrolled the group feed to expose ${movement.label || "post controls"} ` +
      `(pass ${scrollPass + 1}, position ${movement.top}/${movement.maxTop}).`,
    );
    await waitBriefly();
    inspect = await evaluate("inspect-post");
  }
  if (!inspect.postFound) {
    throw new Error("The configured Group Posts URL did not expose its Facebook group post and action controls.");
  }
  if (!inspect.author) {
    throw new Error("The post author could not be matched to a Facebook profile link; Group Posts stopped before collecting or messaging anyone.");
  }
  const sourcePostUrl = inspect.postUrl;
  append([inspect.author]);
  log(`Group Posts: queued post author ${inspect.author.name} first.`);
  if (stopped()) return { recipients, stopped: true, sourcePostUrl };

  let openLikers = await evaluate("open-likers");
  if (openLikers.scrolled) {
    log(`Group Posts: scrolled to the post's ${openLikers.label || "reactions"} control.`);
    await waitBriefly();
    openLikers = await evaluate("open-likers");
  }
  if (openLikers.clicked) {
    await waitBriefly();
    const allTab = await evaluate("select-all-likers");
    if (!allTab.dialogFound || !allTab.allTabFound) {
      throw new Error("Facebook opened no readable reactions list with an All tab; Group Posts stopped before messaging.");
    }
    if (!allTab.allTabSelected) await waitBriefly();
    let scrolls = 0;
    while (!stopped() && scrolls < 1000) {
      const current = await evaluate("collect-likers");
      if (!current.dialogFound) {
        throw new Error("The Facebook reactions list closed before its users could be read.");
      }
      append(current.candidates);
      const movement = await evaluate("scroll-likers");
      if (!movement.scrolled) break;
      scrolls++;
      await waitBriefly();
    }
    if (scrolls >= 1000) {
      throw new Error("The reactions list did not reach its end after 1,000 measured scrolls; no partial Group Posts list will be messaged.");
    }
    const close = await evaluate("close-likers");
    if (!close.clicked) {
      throw new Error("The reactions list did not expose its live Close control; Group Posts stopped before opening comments.");
    }
    await waitBriefly();
  }
  log(`Group Posts: collected post author and ${recipients.length - 1} unique reaction user(s).`);
  if (stopped()) return { recipients, stopped: true, sourcePostUrl };

  let comments = await evaluate("open-comments");
  if (comments.scrolled) {
    log(`Group Posts: scrolled to the post's ${comments.label || "Comment"} control.`);
    await waitBriefly();
    comments = await evaluate("open-comments");
  }
  if (!comments.clicked) {
    throw new Error("The Facebook group post did not expose its live Comment control; Group Posts stopped before scanning comments.");
  }
  await waitBriefly();
  const commentsReady = await waitForCommentsReady();
  if (stopped()) return { recipients, stopped: true, sourcePostUrl };
  log(
    `Group Posts: comments view ready at ${commentsReady?.pageUrl || "the current post"}; ` +
    `${commentsReady?.candidates.length ?? 0} visible profile(s), ${commentsReady?.replyCount ?? 0} reply group(s) found.`,
  );
  let commentActions = 0;
  while (!stopped() && commentActions < 5000) {
    const current = await evaluate("collect-comments");
    append(current.candidates);
    const reply = await evaluate("expand-replies");
    if (reply.clicked) {
      commentActions++;
      log(`Group Posts: expanded ${reply.label || "a reply group"} on the post.`);
      await waitBriefly();
      continue;
    }
    const more = await evaluate("load-more-comments");
    if (more.clicked) {
      commentActions++;
      await waitBriefly();
      continue;
    }
    const movement = await evaluate("scroll-comments");
    if (movement.scrolled) {
      commentActions++;
      await waitBriefly();
      continue;
    }
    break;
  }
  if (commentActions >= 5000) {
    throw new Error("The comments and replies list did not reach its end after 5,000 measured actions; no partial Group Posts list will be messaged.");
  }
  const finalComments = await evaluate("collect-comments");
  append(finalComments.candidates);
  log(`Group Posts: collected ${recipients.length} unique recipient(s), including loaded commenters and reply authors.`);
  return { recipients, stopped: stopped(), sourcePostUrl };
}
