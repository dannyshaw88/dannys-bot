export type GoogleChromeDmGroupPostRecipient = {
  url: string;
  name: string;
};

const FACEBOOK_GROUP_KEY = "[A-Za-z0-9][A-Za-z0-9._-]{0,99}";
const FACEBOOK_GROUP_POST_PATH = new RegExp(
  `^/groups/(${FACEBOOK_GROUP_KEY})(?:/(?:permalink|posts)/(\\d+))?/?$`,
  "i",
);

function normalizeGroupKey(value: string): string {
  return /^\d+$/.test(value) ? value : value.toLowerCase();
}

function parseGroupPostPath(pathname: string): { groupKey: string; postId: string | null } | null {
  const match = pathname.match(FACEBOOK_GROUP_POST_PATH);
  return match ? { groupKey: match[1], postId: match[2] ?? null } : null;
}

export function isGoogleChromeGroupPostsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return /(^|\.)facebook\.com$/i.test(url.hostname) &&
      parseGroupPostPath(url.pathname) !== null;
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
    const configuredMatch = parseGroupPostPath(configured.pathname);
    const currentMatch = parseGroupPostPath(current.pathname);
    if (!configuredMatch || !currentMatch) return false;
    const sameConfiguredGroup =
      normalizeGroupKey(configuredMatch.groupKey) === normalizeGroupKey(currentMatch.groupKey);
    const selected = selectedPostUrl ? new URL(selectedPostUrl) : null;
    if (selected && !/(^|\.)facebook\.com$/i.test(selected.hostname)) return false;
    const selectedMatch = selected ? parseGroupPostPath(selected.pathname) : null;
    const sameSelectedGroup = Boolean(selectedMatch &&
      normalizeGroupKey(selectedMatch.groupKey) === normalizeGroupKey(currentMatch.groupKey));
    if (!sameConfiguredGroup && !sameSelectedGroup) return false;
    if (!currentMatch.postId) return true;
    if (configuredMatch.postId) return configuredMatch.postId === currentMatch.postId;
    if (!selectedPostUrl) return false;
    return Boolean(sameSelectedGroup && selectedMatch?.postId === currentMatch.postId);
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
  | "collect-visible-commenters"
  | "inspect-comment-threads"
  | "inspect-comment-thread"
  | "scroll-comment-thread"
  | "collect-comments"
  | "expand-replies"
  | "load-more-comments"
  | "scroll-comments"
  | "finish-post";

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
  commentThreadCount?: number;
  commentThreads?: Array<{ key: string; identityKey: string; commenter: GoogleChromeDmGroupPostRecipient }>;
  commentThreadKey?: string;
  commentThreadIdentityKey?: string;
  threadFound?: boolean;
  commentParticipants?: GoogleChromeDmGroupPostRecipient[];
  commenter?: GoogleChromeDmGroupPostRecipient;
  replyAuthors?: GoogleChromeDmGroupPostRecipient[];
  replyProfileSnapshot?: string[];
  postDialogClosed?: boolean;
  postUrl?: string;
};

/**
 * This function is serialized into the live Facebook page by Puppeteer.
 * Keep every helper inside it so it never depends on the server module scope.
 */
export function inspectGoogleChromeDmGroupPostsPage(
  action: GroupPostsAction,
  commentIndex: number | string | { key: string; identityKey?: string; commenterUrl?: string } = -1,
  processedPostUrls: string[] = [],
  replyProfileSnapshot: string[] = [],
): GroupPostsPageResult {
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
    let ancestor = element;
    while (ancestor) {
      const style = getStyle(ancestor);
      if (style.display === "none" || style.visibility === "hidden" ||
          Number(style.opacity ?? 1) === 0) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  };
  const rendered = (element: any) => {
    const rect = element?.getBoundingClientRect?.();
    if (!rect?.width || !rect?.height) return false;
    let ancestor = element;
    while (ancestor) {
      const style = getStyle(ancestor);
      if (style.display === "none" || style.visibility === "hidden" ||
          Number(style.opacity ?? 1) === 0) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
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
      const groupMatch = url.pathname.match(
        /^\/groups\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})(?:\/(?:permalink|posts)\/(\d+))?\/?$/i,
      );
      return groupMatch ? { groupId: groupMatch[1], postId: groupMatch[2] ?? null } : null;
    } catch {
      return null;
    }
  })();
  if (!target) return empty();

  const reservedProfilePaths = new Set([
    "about", "ads", "business", "events", "friends", "gaming", "groups", "help",
    "login", "marketplace", "messages", "notifications", "pages", "permalink",
    "photo", "photos", "posts", "privacy", "profile.php", "reel", "reels",
    "search", "settings", "share", "story.php", "terms", "video", "videos", "watch",
  ]);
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
        const group = path.match(/^\/groups\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/user\/(\d+)$/i);
        const people = path.match(/^\/people\/([^/]+)\/(\d+)$/i);
        const vanity = path.match(/^\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/);
        if (group) canonicalUrl = `https://www.facebook.com/groups/${group[1]}/user/${group[2]}/`;
        else if (people) canonicalUrl = `https://www.facebook.com/people/${people[1]}/${people[2]}/`;
        else if (vanity && !reservedProfilePaths.has(vanity[1].toLowerCase())) {
          canonicalUrl = `https://www.facebook.com/${vanity[1]}/`;
        }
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
  const commentArticles = () => allElements(postRoot, "[role='article']").filter(article => {
    let ancestor = article.parentElement;
    while (ancestor && ancestor !== postRoot) {
      if (ancestor.getAttribute?.("role") === "article") return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
  const nearestCommentArticle = (element: any) => {
    let ancestor = element?.parentElement;
    while (ancestor && ancestor !== postRoot) {
      if (ancestor.getAttribute?.("role") === "article") return ancestor;
      ancestor = ancestor.parentElement;
    }
    return null;
  };
  const profileLinksInCommentArticle = (article: any, requireVisible = true) =>
    allElements(article, "a[href]").filter(anchor =>
      (!requireVisible || visible(anchor)) && nearestCommentArticle(anchor) === article,
    );
  const ownCommentText = (element: any, root = true): string => {
    if (!root && (element?.getAttribute?.("role") === "article" ||
        element?.getAttribute?.("role") === "button" ||
        String(element?.tagName || "").toLowerCase() === "button")) return "";
    const children = Array.from(element?.childNodes ?? []) as any[];
    if (!children.length) return String(element?.textContent || element?.innerText || "");
    return children.map(child => child.nodeType === 3
      ? String(child.textContent || "")
      : ownCommentText(child, false)).join(" ");
  };
  const commentThreadRecords = () => commentArticles().flatMap(article => {
    const commenter = profileLinksInCommentArticle(article, false)
      .map(candidateFromAnchor)
      .find((candidate): candidate is GoogleChromeDmGroupPostRecipient => Boolean(candidate));
    if (!commenter) return [];
    const stableId = ["data-commentid", "data-comment-id", "id", "data-ft"]
      .map(attribute => String(article.getAttribute?.(attribute) || "").trim())
      .find(Boolean);
    const ownText = ownCommentText(article).replace(/\s+/g, " ").trim().slice(0, 400);
    const normalizedText = ownText.toLocaleLowerCase();
    const key = `${commenter.url.toLowerCase()}|${stableId || normalizedText || "comment"}`;
    const identityKey = `${commenter.url.toLowerCase()}|${normalizedText || stableId || "comment"}`;
    return [{ key, identityKey, article, commenter }];
  });
  const findCommentThread = (indexOrKey: number | string | {
    key: string;
    identityKey?: string;
    commenterUrl?: string;
  }) => {
    const threads = commentThreadRecords();
    if (typeof indexOrKey === "object" && indexOrKey) {
      const exact = threads.find(thread => thread.key === indexOrKey.key);
      if (exact) return exact.article;
      const matches = threads.filter(thread =>
        Boolean(indexOrKey.identityKey) && thread.identityKey === indexOrKey.identityKey,
      );
      if (matches.length === 1) return matches[0].article;
      const sameAuthor = threads.filter(thread =>
        Boolean(indexOrKey.commenterUrl) &&
        thread.commenter.url.toLowerCase() === indexOrKey.commenterUrl?.toLowerCase(),
      );
      return sameAuthor.length === 1 ? sameAuthor[0].article : undefined;
    }
    return typeof indexOrKey === "string"
      ? threads.find(thread => thread.key === indexOrKey)?.article
      : threads[indexOrKey]?.article;
  };
  const replyExpansionForThread = (thread: any) => {
    let container = thread;
    const threads = commentArticles();
    while (container && container !== postRoot) {
      const containedThreads = threads.filter(candidate =>
        candidate === container || container.contains?.(candidate),
      );
      if (containedThreads.length === 1 && containedThreads[0] === thread) {
        const control = findButton(container, candidate => {
          const owner = nearestCommentArticle(candidate);
          return (owner === thread || owner === null) &&
            isExpandRepliesButton(candidate) &&
            candidate.getAttribute?.("data-aura-group-post-expanded") !== "true";
        });
        if (control) return control;
      }
      container = container.parentElement;
    }
    return null;
  };

  const escapedGroupId = target.groupId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const postPath = new RegExp(`^/groups/${escapedGroupId}/(?:permalink|posts)/(\\d+)/?$`, "i");
  const postPathKey = (value?: string) => {
    try { return new URL(value || pageUrl, pageUrl).pathname.replace(/\/+$/, ""); }
    catch { return ""; }
  };
  const isCompletedPostRoot = (root: any) =>
    processedPostPaths.has(postPathKey(postUrlForRoot(root)));
  const processedPostPaths = new Set(processedPostUrls.map(value => {
    return postPathKey(value);
  }).filter(Boolean));
  const postUrlForRoot = (root: any): string | undefined => {
    for (const anchor of allElements(root, "a[href]")) {
      try {
        const url = new URL(String(anchor.href || anchor.getAttribute("href") || ""), pageUrl);
        const match = url.pathname.match(postPath);
        if (match && (!target.postId || target.postId === match[1])) {
          return `https://www.facebook.com/groups/${target.groupId}/permalink/${match[1]}/`;
        }
      } catch {}
    }
    if (target.postId) {
      return `https://www.facebook.com/groups/${target.groupId}/permalink/${target.postId}/`;
    }
    return undefined;
  };
  const roots = allElements(doc, "[role='dialog'],[role='article'],article,main,[role='main']");
  const rootHasPostLink = (root: any) => allElements(root, "a[href]").some(anchor => {
    try {
      const url = new URL(String(anchor.href || anchor.getAttribute("href") || ""), pageUrl);
      const match = url.pathname.match(postPath);
      return Boolean(match && (!target.postId || target.postId === match[1]));
    } catch {
      return false;
    }
  });
  const rootHasPostControls = (root: any) => {
    const buttons = buttonsIn(root).filter(visible);
    if (buttons.some(isCommentButton)) return true;
    if (target.postId) return false;
    const hasProfileLink = allElements(root, "a[href]").some(anchor => !!candidateFromAnchor(anchor));
    return hasProfileLink && buttons.some(isCommentButton);
  };
  const findHomepagePostContainer = (mainRoot: any) => {
    const actionButtons = buttonsIn(mainRoot).filter(button =>
      visible(button) &&
      !button.closest?.("[data-aura-group-post-processed='true']") &&
      /^actions for this post by\s+.+$/i.test(labelOf(button)),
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
        if (hasAuthorLink && hasMedia && !isCompletedPostRoot(ancestor)) {
          return { card: ancestor, actionButton, actionName, author };
        }
        const hasAuthorComment = buttonsIn(ancestor).some(button => {
          const match = labelOf(button).match(
            /^comment on (.+?)(?:['’]s post| post)(?:,\s*[\d,.]+\s+comments?)?$/i,
          );
          return match && normalizedName(match[1]) === normalizedName(actionName);
        });
        if (hasAuthorLink && hasAuthorComment && !isCompletedPostRoot(ancestor)) {
          return { card: ancestor, actionButton, actionName, author };
        }
        if (ancestor === mainRoot) break;
        ancestor = ancestor.parentElement;
      }
    }
    return null;
  };
  const findCommentIconPostContainer = (mainRoot: any) => {
    const commentButtons = buttonsIn(mainRoot).filter(button =>
      visible(button) && isCommentButton(button),
    );
    for (const commentButton of commentButtons) {
      let ancestor = commentButton.parentElement;
      while (ancestor && ancestor !== mainRoot) {
        const postIds = new Set<string>();
        for (const anchor of allElements(ancestor, "a[href]")) {
          try {
            const url = new URL(String(anchor.href || anchor.getAttribute("href") || ""), pageUrl);
            const match = url.pathname.match(postPath);
            if (match && (!target.postId || target.postId === match[1])) postIds.add(match[1]);
          } catch {}
        }
        if (postIds.size === 1) {
          const postId = [...postIds][0];
          if (!processedPostPaths.has(`/groups/${target.groupId}/permalink/${postId}`)) {
            return { card: ancestor, actionButton: commentButton, actionName: "", author: undefined };
          }
        }
        ancestor = ancestor.parentElement;
      }
    }
    return null;
  };
  const findNextCommentablePost = (mainRoot: any) => {
    const labeled = findHomepagePostContainer(mainRoot);
    if (labeled?.card && buttonsIn(labeled.card).some(isCommentButton)) return labeled;
    return findCommentIconPostContainer(mainRoot);
  };
  const postRoot = (() => {
    if (target.postId) {
      const postDialog = roots.find(root =>
        visible(root) &&
        root.getAttribute?.("role") === "dialog" &&
        buttonsIn(root).some(button => visible(button) && /^close$/i.test(labelOf(button))) &&
        (buttonsIn(root).some(button => visible(button) && isCommentButton(button)) ||
          allElements(root, "[role='article']").length > 0),
      );
      if (postDialog) return postDialog;
    }
    const matches = roots.filter(root =>
      visible(root) &&
      root.getAttribute?.("data-aura-group-post-processed") !== "true" &&
      !processedPostPaths.has(postPathKey(postUrlForRoot(root))) &&
      rootHasPostControls(root),
    );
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
      return findNextCommentablePost(mainRoot)?.card ?? null;
    }
    const homepageMainRoot = !target.postId && roots.find(root =>
      root.getAttribute?.("role") === "main" || root.tagName?.toLowerCase() === "main",
    );
    if (homepageMainRoot) {
      return findNextCommentablePost(homepageMainRoot)?.card ?? null;
    }
    return mainRoot ?? null;
  })();
  if (!postRoot && action === "scroll-homepage-feed") {
    const mainRoot = roots.find(root =>
      root.getAttribute?.("role") === "main" || root.tagName?.toLowerCase() === "main",
    );
    if (!mainRoot) return empty(false);
    const post = findHomepagePostContainer(mainRoot) ?? findCommentIconPostContainer(mainRoot);
    const actionButton = post?.actionButton ?? buttonsIn(mainRoot).find(button =>
      visible(button) &&
      !button.closest?.("[data-aura-group-post-processed='true']") &&
      /^actions for this post by\s+.+$/i.test(labelOf(button)),
    );
    const actionName = post?.actionName ??
      (actionButton ? labelOf(actionButton).replace(/^actions for this post by\s+/i, "").trim() : "");
    const author = post?.author ?? allElements(mainRoot, "a[href]").map(candidateFromAnchor).find(candidate =>
      candidate && normalizedName(candidate.name) === normalizedName(actionName),
    );
    if (!post?.card && !actionButton) {
      const scrollElement = doc.scrollingElement || doc.documentElement || doc.body;
      const before = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
      const height = Number(scrollElement?.clientHeight || win.innerHeight || 0);
      const maximum = Math.max(0, Number(scrollElement?.scrollHeight || 0) - height);
      const next = Math.min(maximum, before + Math.max(1, Math.floor(height * 0.25)));
      if (scrollElement && next > before + 2) {
        scrollElement.scrollTop = next;
        try { scrollElement.dispatchEvent(new Event("scroll", { bubbles: true })); } catch {}
      }
      const after = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
      return {
        pageUrl,
        postFound: false,
        candidates: [],
        scrolled: after > before + 2,
        top: Math.round(after),
        maxTop: Math.round(maximum),
        label: "next group post",
      };
    }
    const scrollElement = doc.scrollingElement || doc.documentElement || doc.body;
    const viewportHeight = Number(win.innerHeight || doc.documentElement?.clientHeight || 0);
    const before = Number(scrollElement?.scrollTop ?? win.scrollY ?? 0);
    const maxTop = Math.max(0, Number(scrollElement?.scrollHeight || 0) - Number(scrollElement?.clientHeight || viewportHeight));
    const beforeRect = post?.card?.getBoundingClientRect?.();
    const existingPostControl = post?.card && buttonsIn(post.card).find(button =>
      isCommentButton(button),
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
      const step = Math.max(1, Math.floor(viewportHeight * 0.25));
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
      candidates: author ? [author] : [],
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
    return postUrlForRoot(postRoot);
  };
  const collectVisibleCommentParticipants = (): GoogleChromeDmGroupPostRecipient[] => {
    const byId = new Map<string, GoogleChromeDmGroupPostRecipient>();
    for (const article of allElements(postRoot, "[role='article']")) {
      for (const anchor of profileLinksInCommentArticle(article, true)) {
        const candidate = candidateFromAnchor(anchor);
        if (!candidate) continue;
        const key = candidate.url.toLocaleLowerCase();
        if (key && !byId.has(key)) byId.set(key, candidate);
      }
    }
    return [...byId.values()];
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
    const step = Math.max(1, Math.floor(Number(element.clientHeight) * 0.25));
    const next = Math.min(maxTop, before + step);
    if (next <= before + 2) return { scrolled: false, top: Math.round(before), maxTop: Math.round(maxTop) };
    element.scrollTop = next;
    try {
      element.dispatchEvent(new Event("scroll", { bubbles: true }));
    } catch {}
    return { scrolled: Number(element.scrollTop) > before + 2, top: Math.round(Number(element.scrollTop)), maxTop: Math.round(maxTop) };
  };
  const scrollCommentView = () => {
    const articles = allElements(postRoot, "[role='article']").filter(article =>
      profileLinksInCommentArticle(article, false).some(anchor => !!candidateFromAnchor(anchor)),
    );
    const rendered = (element: any) => {
      const rect = element?.getBoundingClientRect?.();
      if (!rect?.width || !rect?.height) return false;
      const style = getStyle(element);
      return style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity ?? 1) !== 0;
    };
    const viewportHeight = Number(win.innerHeight || doc.documentElement?.clientHeight || 0);
    const nextOffscreenArticle = articles.find(article => {
      if (!rendered(article)) return false;
      const rect = article.getBoundingClientRect();
      return rect.top >= viewportHeight || rect.bottom > viewportHeight + 2;
    });
    if (nextOffscreenArticle && typeof nextOffscreenArticle.scrollIntoView === "function") {
      const before = nextOffscreenArticle.getBoundingClientRect();
      nextOffscreenArticle.scrollIntoView({
        block: "end",
        inline: "nearest",
        behavior: "instant",
      });
      const after = nextOffscreenArticle.getBoundingClientRect();
      if (Math.abs(Number(after.top) - Number(before.top)) > 2 ||
          Math.abs(Number(after.bottom) - Number(before.bottom)) > 2) {
        return { scrolled: true, top: Math.round(Number(after.top)), maxTop: viewportHeight };
      }
    }

    const lastVisibleArticle = [...articles].reverse().find(visible) ?? articles[0];
    let ancestor = lastVisibleArticle?.parentElement;
    while (ancestor) {
      const before = Number(ancestor.scrollTop || 0);
      const maxTop = Math.max(0, Number(ancestor.scrollHeight) - Number(ancestor.clientHeight));
      if (maxTop > 2 && before < maxTop - 2) {
        const next = Math.min(maxTop, before + Math.max(1, Math.floor(Number(ancestor.clientHeight) * 0.25)));
        ancestor.scrollTop = next;
        try {
          ancestor.dispatchEvent(new Event("scroll", { bubbles: true }));
        } catch {}
        if (Number(ancestor.scrollTop) > before + 2) {
          return { scrolled: true, top: Math.round(Number(ancestor.scrollTop)), maxTop: Math.round(maxTop) };
        }
      }
      if (ancestor === postRoot) break;
      ancestor = ancestor.parentElement;
    }
    return scrollWithin(postRoot);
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
    if (target.postId && postRoot.getAttribute?.("role") === "dialog") {
      return { pageUrl, postFound: true, candidates: [], clicked: true, label: "comments already open" };
    }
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
  if (action === "inspect-comment-threads") {
    const threads = commentThreadRecords();
    return {
      pageUrl,
      postFound: true,
      candidates: [],
      commentThreadCount: threads.length,
      commentThreads: threads.map(({ key, identityKey, commenter }) => ({ key, identityKey, commenter })),
    };
  }
  if (action === "collect-visible-commenters") {
    return {
      pageUrl,
      postFound: true,
      candidates: collectVisibleCommentParticipants(),
      commentParticipants: collectVisibleCommentParticipants(),
    };
  }
  if (action === "scroll-comments") {
    return { pageUrl, postFound: true, candidates: [], ...scrollCommentView() };
  }
  if (action === "inspect-comment-thread") {
    const thread = findCommentThread(commentIndex);
    if (!thread) return { pageUrl, postFound: true, candidates: [], replyAuthors: [], threadFound: false };
    const commenter = profileLinksInCommentArticle(thread)
      .map(candidateFromAnchor)
      .find((candidate): candidate is GoogleChromeDmGroupPostRecipient => Boolean(candidate));
    const priorProfiles = new Set(replyProfileSnapshot.map(url => url.toLowerCase()));
    const replyArticles = allElements(thread, "[role='article']");
    const structuredReplyAuthors = replyArticles.flatMap(article =>
      rendered(article) ? profileLinksInCommentArticle(article, false)
        .map(candidateFromAnchor)
        .filter((candidate): candidate is GoogleChromeDmGroupPostRecipient => Boolean(candidate)) : [],
    );
    const newlyExposedAuthors = allElements(thread, "a[href]")
      .filter(anchor => rendered(anchor))
      .map(candidateFromAnchor)
      .filter((candidate): candidate is GoogleChromeDmGroupPostRecipient =>
        Boolean(candidate) &&
        !priorProfiles.has(candidate.url.toLowerCase()) &&
        candidate.url.toLowerCase() !== commenter?.url.toLowerCase(),
      );
    const replyAuthorsByUrl = new Map<string, GoogleChromeDmGroupPostRecipient>();
    for (const candidate of [...structuredReplyAuthors, ...newlyExposedAuthors]) {
      const key = candidate.url.toLowerCase();
      if (!replyAuthorsByUrl.has(key)) replyAuthorsByUrl.set(key, candidate);
    }
    const replyAuthors = [...replyAuthorsByUrl.values()];
    return {
      pageUrl,
      postFound: true,
      candidates: [],
      commentThreadKey: commentThreadRecords().find(record => record.article === thread)?.key,
      commentThreadIdentityKey: commentThreadRecords().find(record => record.article === thread)?.identityKey,
      commenter,
      replyAuthors,
      threadFound: true,
    };
  }
  if (action === "scroll-comment-thread") {
    const thread = findCommentThread(commentIndex);
    if (!thread || typeof thread.scrollIntoView !== "function") {
      return { pageUrl, postFound: true, candidates: [], scrolled: false };
    }
    const before = thread.getBoundingClientRect();
    thread.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const after = thread.getBoundingClientRect();
    return {
      pageUrl,
      postFound: true,
      candidates: [],
      scrolled: Math.abs(Number(after.top) - Number(before.top)) > 2 ||
        Math.abs(Number(after.bottom) - Number(before.bottom)) > 2,
    };
  }
  if (action === "collect-comments") {
    return { pageUrl, postFound: true, candidates: collectFrom(postRoot), dialogFound: true };
  }
  if (action === "expand-replies") {
    const thread = findCommentThread(commentIndex);
    const replyButton = thread ? replyExpansionForThread(thread) : null;
    if (replyButton && !visible(replyButton) && typeof replyButton.scrollIntoView === "function") {
      replyButton.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      return { pageUrl, postFound: true, candidates: [], scrolled: true, label: labelOf(replyButton) };
    }
    if (replyButton && thread) {
      const existingProfiles = allElements(thread, "a[href]")
        .filter(anchor => rendered(anchor))
        .map(candidateFromAnchor)
        .filter((candidate): candidate is GoogleChromeDmGroupPostRecipient => Boolean(candidate))
        .map(candidate => candidate.url.toLowerCase());
      replyButton.setAttribute("data-aura-group-post-expanded", "true");
      return {
        pageUrl,
        postFound: true,
        candidates: [],
        replyProfileSnapshot: [...new Set(existingProfiles)],
        ...click(replyButton, labelOf(replyButton)),
      };
    }
    return { pageUrl, postFound: true, candidates: [], ...click(replyButton, labelOf(replyButton)) };
  }
  if (action === "load-more-comments") {
    const moreButton = findButton(postRoot, control =>
      /^(?:view|see)\s+(?:more|previous|older)\s+(?:comments|answers)(?:\s+\d+)?$/i.test(labelOf(control)) &&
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
  if (action === "finish-post") {
    const selectedPostUrl = postUrl();
    const marker = postRoot.getAttribute?.("role") === "article" ||
      String(postRoot.tagName || "").toLowerCase() === "article"
      ? postRoot
      : findHomepagePostContainer(postRoot)?.card ?? postRoot;
    marker.setAttribute?.("data-aura-group-post-processed", "true");
    if (selectedPostUrl) {
      for (const anchor of allElements(doc, "a[href]")) {
        if (postRoot.contains?.(anchor)) continue;
        try {
          const url = new URL(String(anchor.href || anchor.getAttribute?.("href") || ""), pageUrl);
          const selected = new URL(selectedPostUrl);
          if (url.pathname !== selected.pathname) continue;
          let ancestor = anchor.parentElement;
          while (ancestor && ancestor !== postRoot) {
            if (ancestor.getAttribute?.("role") === "article" ||
                String(ancestor.tagName || "").toLowerCase() === "article") {
              ancestor.setAttribute?.("data-aura-group-post-processed", "true");
              break;
            }
            ancestor = ancestor.parentElement;
          }
        } catch {}
      }
    }
    const closeDialog = postRoot.getAttribute?.("role") === "dialog"
      ? postRoot
      : allElements(doc, "[role='dialog']").find(dialog =>
        visible(dialog) &&
        buttonsIn(dialog).some(control => visible(control) && /^close$/i.test(labelOf(control))) &&
        allElements(dialog, "[role='article']").length > 0,
      );
    const closeButton = closeDialog
      ? findButton(closeDialog, control => /^close$/i.test(labelOf(control)))
      : null;
    const closed = closeButton ? click(closeButton, labelOf(closeButton)).clicked : false;
    return {
      pageUrl,
      postFound: true,
      candidates: [],
      postUrl: selectedPostUrl,
      postDialogClosed: closed,
    };
  }
  const movement = scrollWithin(postRoot);
  return { pageUrl, postFound: true, candidates: [], ...movement };
}

function groupPostProfileKey(value: string): string {
  try {
    const url = new URL(value);
    if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return "";
    const reservedProfilePaths = new Set([
      "about", "ads", "business", "events", "friends", "gaming", "groups", "help",
      "login", "marketplace", "messages", "notifications", "pages", "permalink",
      "photo", "photos", "posts", "privacy", "profile.php", "reel", "reels",
      "search", "settings", "share", "story.php", "terms", "video", "videos", "watch",
    ]);
    if (url.pathname.replace(/\/+$/, "").toLowerCase() === "/profile.php") {
      const id = url.searchParams.get("id");
      return id && /^\d+$/.test(id) ? `id:${id}` : "";
    }
    const people = url.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/i);
    const groupMember = url.pathname.match(/^\/groups\/\d+\/user\/(\d+)\/?$/i);
    if (people) return `id:${people[1]}`;
    if (groupMember) return `id:${groupMember[1]}`;
    const vanity = url.pathname.match(/^\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/?$/);
    return vanity && !reservedProfilePaths.has(vanity[1].toLowerCase())
      ? `username:${vanity[1].toLowerCase()}`
      : "";
  } catch {
    return "";
  }
}

export type GoogleChromeDmGroupPostBatch = {
  recipients: GoogleChromeDmGroupPostRecipient[];
  sourcePostUrl?: string;
  done?: boolean;
  stopped?: boolean;
};

export async function* streamGoogleChromeDmGroupPostRecipients(
  page: {
    evaluate: (
      fn: typeof inspectGoogleChromeDmGroupPostsPage,
      action: GroupPostsAction,
      commentIndex?: number | string | { key: string; identityKey?: string; commenterUrl?: string },
      processedPostUrls?: string[],
      replyProfileSnapshot?: string[],
    ) => Promise<GroupPostsPageResult>;
  },
  options: {
    isStopped?: () => boolean;
    onLog?: (message: string) => void;
    allowNoPost?: boolean;
    sourceUrl?: string;
  } = {},
): AsyncGenerator<GoogleChromeDmGroupPostBatch> {
  const byKey = new Set<string>();
  const completedPostUrls = new Set<string>();
  const append = (items: GoogleChromeDmGroupPostRecipient[]) => {
    const added: GoogleChromeDmGroupPostRecipient[] = [];
    for (const item of items) {
      const key = groupPostProfileKey(item.url);
      const name = String(item.name || "").replace(/\s+/g, " ").trim();
      if (!key || !name || byKey.has(key)) continue;
      byKey.add(key);
      added.push({ url: item.url, name });
    }
    return added;
  };
  const evaluate = (action: GroupPostsAction, commentIndex?: number | string | {
    key: string;
    identityKey?: string;
    commenterUrl?: string;
  }, replyProfileSnapshot?: string[]) =>
    page.evaluate(
      inspectGoogleChromeDmGroupPostsPage,
      action,
      commentIndex,
      [...completedPostUrls],
      replyProfileSnapshot,
    );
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
      `${latest?.pageUrl ? ` (${latest.pageUrl})` : ""}; last state=${JSON.stringify(latest ?? null)}; ` +
      `no partial recipient list will be messaged.`,
    );
  };
  const configuredPostOnly = (() => {
    try { return /\/(?:permalink|posts)\/\d+\/?$/i.test(new URL(options.sourceUrl || "").pathname); }
    catch { return false; }
  })();
  let postsCompleted = 0;
  const finishCurrentPost = async (sourcePostUrl?: string, commentsPageUrl = "") => {
    const finished = await evaluate("finish-post");
    if (!configuredPostOnly && sourcePostUrl &&
        !finished.postDialogClosed &&
        /\/(?:permalink|posts)\/\d+\/?$/i.test(commentsPageUrl)) {
      throw new Error(`The comments view for ${sourcePostUrl} did not expose a live Close control; Group Posts cannot safely continue to the next post.`);
    }
    if (sourcePostUrl) completedPostUrls.add(new URL(sourcePostUrl).pathname);
    postsCompleted++;
    log(`Group Posts: finished ${sourcePostUrl || "the current post"} and its available comments and replies.`);
    return finished;
  };
  while (!stopped()) {
    let inspect = await evaluate("inspect-post");
    let scrollPass = 0;
    for (; !inspect.postFound && !stopped() && scrollPass < 5000; scrollPass++) {
      const movement = await evaluate("scroll-homepage-feed");
      if (!movement.scrolled) break;
      log(
        `Group Posts: scrolled the group feed to expose ${movement.label || "post controls"} ` +
        `(pass ${scrollPass + 1}, position ${movement.top}/${movement.maxTop}).`,
      );
      await waitBriefly();
      inspect = await evaluate("inspect-post");
    }
    if (!inspect.postFound && scrollPass >= 5000) {
      throw new Error("The Group Posts feed did not expose another post after 5,000 measured scrolls; no incomplete scan was treated as complete.");
    }
    if (!inspect.postFound) {
      if (postsCompleted > 0 || options.allowNoPost) {
        yield { recipients: [], done: true, stopped: stopped() };
        return;
      }
      throw new Error("The configured Group Posts URL did not expose its Facebook group post and action controls.");
    }
    let sourcePostUrl = inspect.postUrl;

    let comments = await evaluate("open-comments");
    if (comments.scrolled) {
      log(`Group Posts: scrolled to the post's ${comments.label || "Comment"} control.`);
      await waitBriefly();
      comments = await evaluate("open-comments");
    }
    if (!comments.clicked) {
      log(`Group Posts: no live Comment control was available on ${sourcePostUrl || "the current post"}; continuing to its next post.`);
      await finishCurrentPost(sourcePostUrl);
      if (configuredPostOnly) {
        yield { recipients: [], sourcePostUrl, done: true, stopped: stopped() };
        return;
      }
      continue;
    }
    await waitBriefly();
    const commentsReady = await waitForCommentsReady();
    if (stopped()) {
      yield { recipients: [], sourcePostUrl, stopped: true, done: true };
      return;
    }
    log(
      `Group Posts: comments view ready at ${commentsReady?.pageUrl || "the current post"}; ` +
      `${commentsReady?.candidates.length ?? 0} visible profile(s), ${commentsReady?.replyCount ?? 0} reply group(s) found.`,
    );
    if (!sourcePostUrl) {
      try {
        const current = new URL(commentsReady?.pageUrl || "");
        const match = current.pathname.match(
          /^\/groups\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\/(?:permalink|posts)\/(\d+)\/?$/i,
        );
        if (match) sourcePostUrl = `https://www.facebook.com/groups/${match[1]}/permalink/${match[2]}/`;
      } catch {}
    }
    let scrolls = 0;
    const processedThreadKeys = new Set<string>();
    while (!stopped() && scrolls < 5000) {
      const threadState = await evaluate("inspect-comment-threads");
      const nextThread = threadState.commentThreads?.find(thread => !processedThreadKeys.has(thread.key));
      if (nextThread) {
        const threadKey = nextThread.key;
        const threadRef = {
          key: threadKey,
          identityKey: nextThread.identityKey,
          commenterUrl: nextThread.commenter.url,
        };
        const threadPosition = await evaluate("scroll-comment-thread", threadRef);
        if (threadPosition.scrolled) await waitBriefly();

        const thread = await evaluate("inspect-comment-thread", threadRef);
        if (!thread.commenter) {
          processedThreadKeys.add(threadKey);
          log(
            `Group Posts: a visible comment changed before it could be read on ${sourcePostUrl || "the current post"}; ` +
            `rescanning the remaining comments.`,
          );
          continue;
        }
        processedThreadKeys.add(threadKey);
        if (thread.commentThreadKey) processedThreadKeys.add(thread.commentThreadKey);
        const freshCommenter = append(thread.commenter ? [thread.commenter] : []);
        if (freshCommenter.length) {
          log(
            `Group Posts: messaging comment author ${freshCommenter[0].name} ` +
            `from ${sourcePostUrl || "the current post"}.`,
          );
          yield { recipients: freshCommenter, sourcePostUrl };
        }
        if (stopped()) break;

        let expansion = await evaluate("expand-replies", threadRef);
        if (expansion.scrolled) {
          await waitBriefly();
          expansion = await evaluate("expand-replies", threadRef);
        }
        if (expansion.clicked) {
          log(
            `Group Posts: expanded ${expansion.label || "this comment's replies"} ` +
            `under ${thread.commenter?.name || "the current comment"}.`,
          );
          await waitBriefly();
        }

        const expandedThread = await evaluate(
          "inspect-comment-thread",
          threadRef,
          expansion.replyProfileSnapshot,
        );
        if (!expandedThread.commenter) {
          log(
            `Group Posts: the selected comment was replaced while exposing replies on ${sourcePostUrl || "the current post"}; ` +
            `continuing with the next live comment instead of stopping the post.`,
          );
          continue;
        }
        if (expandedThread.commentThreadKey) processedThreadKeys.add(expandedThread.commentThreadKey);
        const freshReplyAuthors = append(expandedThread.replyAuthors ?? []);
        if (freshReplyAuthors.length) {
          log(
            `Group Posts: messaging ${freshReplyAuthors.length} reply author(s) ` +
            `under ${thread.commenter?.name || "the current comment"}.`,
          );
          yield { recipients: freshReplyAuthors, sourcePostUrl };
        } else if (expansion.clicked) {
          log(
            `Group Posts: expanded ${expansion.label || "this comment's replies"} under ` +
            `${thread.commenter?.name || "the current comment"}, but Facebook exposed no new reply profile links.`,
          );
        }
        continue;
      }
      if (stopped()) break;

      const movement = await evaluate("scroll-comments");
      if (!movement.scrolled) break;
      scrolls++;
      log(
        `Group Posts: scrolled the open comment view to expose more comments ` +
        `(pass ${scrolls}, position ${movement.top}/${movement.maxTop}).`,
      );
      await waitBriefly();
    }
    if (scrolls >= 5000) {
      throw new Error("The open comments view did not reach its end after 5,000 measured scrolls; no partial post scan was treated as complete.");
    }
    await finishCurrentPost(sourcePostUrl, commentsReady?.pageUrl || "");
    if (configuredPostOnly) {
      yield { recipients: [], sourcePostUrl, done: true, stopped: stopped() };
      return;
    }
  }
  yield { recipients: [], done: true, stopped: true };
}

export async function collectGoogleChromeDmGroupPostRecipients(
  page: {
    evaluate: (
      fn: typeof inspectGoogleChromeDmGroupPostsPage,
      action: GroupPostsAction,
      commentIndex?: number | string | { key: string; identityKey?: string; commenterUrl?: string },
    ) => Promise<GroupPostsPageResult>;
  },
  options: {
    isStopped?: () => boolean;
    onLog?: (message: string) => void;
    allowNoPost?: boolean;
    sourceUrl?: string;
  } = {},
): Promise<{ recipients: GoogleChromeDmGroupPostRecipient[]; stopped: boolean; sourcePostUrl?: string }> {
  const recipients: GoogleChromeDmGroupPostRecipient[] = [];
  let sourcePostUrl: string | undefined;
  let stopped = false;
  for await (const batch of streamGoogleChromeDmGroupPostRecipients(page, options)) {
    recipients.push(...batch.recipients);
    sourcePostUrl = batch.sourcePostUrl ?? sourcePostUrl;
    stopped ||= batch.stopped === true;
  }
  return { recipients, stopped, sourcePostUrl };
}
