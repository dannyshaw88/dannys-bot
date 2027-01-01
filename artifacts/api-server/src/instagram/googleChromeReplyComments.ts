export type GoogleChromeReplyCommentSource = {
  type: "followers" | "likes" | "groupMembers" | "groupPosts" | "search";
  name: string;
  url: string;
  messages: string[];
  onlyAuthors?: boolean;
};

export type GoogleChromeRepliedAuthor = {
  name: string;
  profileUrl: string;
  photoUrl?: string;
};

type ReplyPageAction =
  | "find-target-post"
  | "click-target-post"
  | "inspect-comment-dialog"
  | "focus-post-comment-editor"
  | "inspect-post-comment-draft"
  | "submit-post-comment"
  | "inspect-post-comment-confirmation"
  | "click-comment-reply"
  | "expand-comment-replies"
  | "focus-reply-editor"
  | "inspect-reply-draft"
  | "submit-reply"
  | "inspect-reply-confirmation"
  | "close-comment-dialog"
  | "prepare-feed-wheel"
  | "measure-feed-wheel"
  | "prepare-dialog-wheel"
  | "measure-dialog-wheel";

type ReplyPageResult = {
  pageUrl: string;
  postFound?: boolean;
  postKey?: string;
  postUrl?: string;
  targetLabel?: string;
  clicked?: boolean;
  dialogFound?: boolean;
  closed?: boolean;
  commentRows?: Array<{
    commentKey: string;
    name: string;
    profileUrl: string;
    photoUrl?: string;
    selfAuthored?: boolean;
    hasMoreReplies?: boolean;
    threadExpanded?: boolean;
  }>;
  author?: GoogleChromeRepliedAuthor;
  composerFound?: boolean;
  draftMatches?: boolean;
  hasUnsentDraft?: boolean;
  submitLabel?: string;
  submitTarget?: { x: number; y: number };
  submitScrolled?: boolean;
  beforeReplyCount?: number;
  commentCount?: number | null;
  sent?: boolean;
  wheelTargetFound?: boolean;
  scrolled?: boolean;
  canScroll?: boolean;
  top?: number;
  maxTop?: number;
  x?: number;
  y?: number;
  deltaY?: number;
  beforeWindowTop?: number;
  authorScan?: {
    visibleCommentButtons: number;
    postLabeledCommentButtons: number;
    safelyMatchedAuthors: number;
  };
  diagnostic?: string;
};

/**
 * This function is serialized into the Facebook page by Puppeteer.
 * Keep its helpers self-contained; it cannot use module-scope bindings.
 */
export function inspectGoogleChromeReplyCommentsPage(
  action: ReplyPageAction,
  args: {
    sourceUrl?: string;
    postKey?: string;
    expectedText?: string;
    beforeReplyCount?: number;
    beforeCommentCount?: number | null;
    processedPostKeys?: string[];
    onlyAuthors?: boolean;
    commenterUrl?: string;
    commentKey?: string;
    top?: number;
    beforeWindowTop?: number;
  } = {},
): ReplyPageResult {
  const doc = (globalThis as any).document;
  const win = (globalThis as any).window;
  const actualUrl = String(doc?.location?.href ?? "");
  let pageUrl = actualUrl;
  try {
    if (!/(^|\.)facebook\.com$/i.test(new URL(actualUrl).hostname) && args.sourceUrl) {
      pageUrl = args.sourceUrl;
    }
  } catch {
    pageUrl = args.sourceUrl || actualUrl;
  }
  const empty: ReplyPageResult = { pageUrl };
  if (!doc || !win) return empty;

  const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
  const normalize = (value: unknown) => String(value ?? "")
    .replace(/\u200b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const normalizedName = (value: string) => normalize(value)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase();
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
    if (!element?.getBoundingClientRect) return false;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    let ancestor = element;
    while (ancestor) {
      const style = getStyle(ancestor);
      if (style.display === "none" || style.visibility === "hidden" ||
          Number(style.opacity ?? 1) === 0) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  };
  const textOf = (element: any) => normalize(
    element?.getAttribute?.("aria-label") ||
    element?.getAttribute?.("title") ||
    element?.getAttribute?.("data-tooltip-content") ||
    element?.innerText ||
    element?.textContent ||
    "",
  );
  const allElements = (root: any, selector: string) =>
    Array.from(root?.querySelectorAll?.(selector) ?? []) as any[];
  const buttonsIn = (root: any) =>
    allElements(root, "button,[role='button'],a[role='button']");
  const clickableFrom = (element: any) => {
    if (!element) return null;
    if (element.matches?.("button,[role='button'],a")) return element;
    return element.closest?.("button,[role='button'],a") ?? null;
  };
  const profileFromAnchor = (anchor: any): GoogleChromeRepliedAuthor | null => {
    try {
      const url = new URL(String(anchor?.href || anchor?.getAttribute?.("href") || ""), pageUrl);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
      const path = url.pathname.replace(/\/+$/, "");
      let profileUrl = "";
      if (path.toLowerCase() === "/profile.php") {
        const id = url.searchParams.get("id");
        if (id && /^\d+$/.test(id)) profileUrl = `https://www.facebook.com/profile.php?id=${id}`;
      } else {
        const groupUser = path.match(/^\/groups\/\d+\/user\/\d+$/i);
        const people = path.match(/^\/people\/[^/]+\/\d+$/i);
        const vanity = path.match(/^\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/);
        const reserved = new Set([
          "about", "ads", "business", "events", "friends", "groups", "help", "login",
          "marketplace", "messages", "notifications", "pages", "permalink", "photo",
          "photos", "posts", "privacy", "profile.php", "reel", "search", "settings",
          "share", "story.php", "terms", "video", "videos", "watch",
        ]);
        if (groupUser || people) profileUrl = `https://www.facebook.com${path}/`;
        else if (vanity && !reserved.has(vanity[1].toLowerCase())) {
          profileUrl = `https://www.facebook.com/${vanity[1]}/`;
        }
      }
      if (!profileUrl) return null;
      const name = normalize(anchor?.innerText || anchor?.textContent || anchor?.getAttribute?.("aria-label"))
        .replace(/^(?:profile picture of|profile picture for)\s+/i, "")
        .replace(/\s+(?:'s)?\s*profile$/i, "")
        .replace(/\s*[·|]\s*follow$/i, "");
      if (!name || name.length > 100 ||
          /^(?:profile|facebook|follow|reply|comment|share|like)$/i.test(name)) return null;
      return { name, profileUrl };
    } catch {
      return null;
    }
  };
  const canonicalPostUrl = (value: string) => {
    try {
      const url = new URL(value, pageUrl);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return "";
      const isPost = /\/(?:groups\/\d+\/(?:permalink|posts)\/[^/]+|permalink\/[^/]+|posts\/[^/]+|videos\/[^/]+|reel\/[^/]+|watch)\/?$/i.test(url.pathname) ||
        url.pathname.toLowerCase() === "/photo.php" ||
        url.searchParams.has("story_fbid") ||
        url.searchParams.has("fbid") ||
        (url.pathname.toLowerCase() === "/watch" && url.searchParams.has("v"));
      if (!isPost) return "";
      const identityParam = ["story_fbid", "fbid", "v"].find(key => url.searchParams.has(key));
      return identityParam
        ? `${url.pathname}?${identityParam}=${url.searchParams.get(identityParam)}`
        : url.pathname.replace(/\/+$/, "");
    } catch {
      return "";
    }
  };
  const postLinkKeys = (root: any) => [...new Set(
    allElements(root, "a[href]")
      .map(anchor => canonicalPostUrl(String(anchor.href || anchor.getAttribute("href") || "")))
      .filter(Boolean),
  )];
  const eligibleControl = (element: any) => {
    const label = textOf(element);
    return /^view more (?:comments|answers)$/i.test(label);
  };
  const authorPostCommentName = (element: any) =>
    textOf(element).match(
      /^comment on\s+(.+?)(?:['’]s post| post)(?:,\s*[\d,.]+\s+comments?)?$/i,
    )?.[1]?.trim() ?? "";
  const authorPostCommentControls = (root: any, expectedName = "") =>
    buttonsIn(root).filter(button => {
      if (!visible(button)) return false;
      const name = authorPostCommentName(button);
      return Boolean(name) &&
        (!expectedName || normalizedName(name) === normalizedName(expectedName));
    });
  const authorPostCommentCount = (control: any): number | null => {
    const match = textOf(control).match(/[,·]\s*(\d[\d,.]*)\s*([KMB])?\s+comments?\b/i);
    if (!match) return null;
    const value = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(value)) return null;
    const multiplier = match[2]?.toUpperCase() === "K" ? 1_000
      : match[2]?.toUpperCase() === "M" ? 1_000_000
      : match[2]?.toUpperCase() === "B" ? 1_000_000_000
      : 1;
    return Math.round(value * multiplier);
  };
  const stablePostText = (root: any) => {
    const read = (element: any, isRoot = false): string => {
      if (!isRoot && (
        element?.getAttribute?.("role") === "article" ||
        element?.getAttribute?.("role") === "button" ||
        element?.matches?.("button,[contenteditable='true'],textarea")
      )) return "";
      const children = Array.from(element?.childNodes ?? []) as any[];
      if (!children.length) return String(element?.textContent || "");
      return children.map(child => child.nodeType === 3
        ? String(child.textContent || "")
        : read(child, false)).join(" ");
    };
    return normalize(read(root, true)).slice(0, 400);
  };
  const expansionControls = (root: any) => {
    const controls = new Set<any>();
    for (const element of buttonsIn(root)) {
      if (!visible(element) || !eligibleControl(element)) continue;
      const control = clickableFrom(element);
      if (control) controls.add(control);
    }
    return [...controls];
  };
  const postKeyForRoot = (root: any) => {
    const linkKeys = postLinkKeys(root);
    if (linkKeys.length === 1) return linkKeys[0];
    const author = allElements(root, "a[href]")
      .map(profileFromAnchor)
      .find((candidate): candidate is GoogleChromeRepliedAuthor => Boolean(candidate));
    const content = normalize(root?.innerText || root?.textContent || "").slice(0, 240);
    if (!content) return "";
    return `text:${normalizedName(author?.name || "")}:${normalizedName(content)}`;
  };
  const postAuthorForRoot = (root: any): GoogleChromeRepliedAuthor | undefined => {
    const titleName = allElements(root, "h1,h2,h3")
      .map(textOf)
      .find(value => /^.{1,100}['’]s post$/i.test(value))
      ?.replace(/['’]s post$/i, "")
      .trim();
    const actionNames = buttonsIn(root).flatMap(button => {
      const label = textOf(button);
      const match = label.match(/^actions for this post by\s+(.+)$/i) ??
        label.match(/^(?:react with .+ to|comment on)\s+(.+?)(?:['’]s post| post)(?:,\s*[\d,.]+\s+comments?)?$/i);
      return match ? [match[1].trim()] : [];
    });
    const expectedName = titleName || actionNames[0] || "";
    const candidates = new Map<string, GoogleChromeRepliedAuthor>();
    for (const anchor of allElements(root, "a[href]")) {
      const author = profileFromAnchor(anchor);
      if (author) candidates.set(author.profileUrl.replace(/\/+$/, "").toLowerCase(), author);
    }
    const unique = [...candidates.values()];
    if (expectedName) {
      const matches = unique.filter(author =>
        normalizedName(author.name) === normalizedName(expectedName),
      );
      return matches.length === 1 ? matches[0] : undefined;
    }
    return unique.length === 1 ? unique[0] : undefined;
  };
  const onlyAuthorPostKeyForRoot = (root: any) => {
    const postLinks = postLinkKeys(root);
    if (postLinks.length === 1) return postLinks[0];
    if (postLinks.length > 1) return "";
    const author = postAuthorForRoot(root);
    const content = stablePostText(root);
    if (!author || !content) return "";
    return `author-post:${author.profileUrl.replace(/\/+$/, "").toLowerCase()}:${normalizedName(content)}`;
  };
  const findPostRoot = (control: any) => {
    const main = doc.querySelector?.("[role='main'],main") ?? doc.body;
    let node = control?.parentElement;
    let fallback: any = null;
    for (let depth = 0; node && depth < 18; depth++, node = node.parentElement) {
      const key = postKeyForRoot(node);
      const targetCount = expansionControls(node).length;
      const hasPostAnchor = postLinkKeys(node).length === 1;
      if (!fallback && (node.getAttribute?.("role") === "article" ||
          String(node.tagName || "").toLowerCase() === "article")) fallback = node;
      if (key && targetCount === 1 && (hasPostAnchor || fallback === node)) {
        return { root: node, key };
      }
      if (node === main || node === doc.body) break;
    }
    if (fallback && expansionControls(fallback).length === 1) {
      return { root: fallback, key: postKeyForRoot(fallback) };
    }
    return null;
  };
  const findAuthorPostRoot = (control: any) => {
    const expectedName = authorPostCommentName(control);
    if (!expectedName) return null;
    const main = doc.querySelector?.("[role='main'],main") ?? doc.body;
    let node = control?.parentElement;
    for (let depth = 0; node && depth < 18; depth++, node = node.parentElement) {
      const matchingControls = authorPostCommentControls(node, expectedName);
      if (matchingControls.length === 1 && matchingControls[0] === control) {
        const authors = new Map<string, GoogleChromeRepliedAuthor>();
        for (const anchor of allElements(node, "a[href]")) {
          const author = profileFromAnchor(anchor);
          if (author && normalizedName(author.name) === normalizedName(expectedName)) {
            authors.set(author.profileUrl.replace(/\/+$/, "").toLowerCase(), author);
          }
        }
        if (authors.size === 1) {
          const key = onlyAuthorPostKeyForRoot(node);
          if (key) return { root: node, key };
        }
      }
      if (node === main || node === doc.body) break;
    }
    return null;
  };
  const findTargets = (processed: string[], sourceUrl = "", onlyAuthors = false) => {
    const seenControls = new Set<any>();
    const seenPosts = new Set<string>();
    const results: Array<{
      control: any;
      root: any;
      key: string;
      label: string;
      url: string;
      author?: GoogleChromeRepliedAuthor;
    }> = [];
    for (const element of buttonsIn(doc)) {
      if (!visible(element) ||
          (onlyAuthors ? !authorPostCommentName(element) : !eligibleControl(element))) continue;
      const control = clickableFrom(element);
      if (!control || seenControls.has(control)) continue;
      seenControls.add(control);
      const found = onlyAuthors ? findAuthorPostRoot(control) : findPostRoot(control);
      const processedKey = found?.key ? `${sourceUrl}|${found.key}` : "";
      if (!found?.key ||
          (processed.includes(found.key) || processed.includes(processedKey)) ||
          seenPosts.has(found.key)) continue;
      seenPosts.add(found.key);
      const url = postLinkKeys(found.root)[0] || "";
      results.push({
        control,
        root: found.root,
        key: found.key,
        label: textOf(control),
        url,
        author: postAuthorForRoot(found.root),
      });
    }
    return results;
  };
  const findPostCommentSurface = (postKey: string, sourceUrl: string) => {
    const dialog = findCommentDialog();
    if (dialog) return dialog;
    const marked = allElements(doc, "[data-aura-reply-post-key]").filter(root =>
      root.getAttribute?.("data-aura-reply-post-key") === postKey && root.isConnected,
    );
    if (marked.length === 1) return marked[0];
    if (marked.length > 1) return null;
    const target = findTargets([], sourceUrl, true).find(item => item.key === postKey);
    if (!target) return null;
    target.root.setAttribute?.("data-aura-reply-post-key", target.key);
    return target.root;
  };
  const postCommentCountForKey = (postKey: string, sourceUrl: string): number | null => {
    const marked = allElements(doc, "[data-aura-reply-post-key]").filter(root =>
      root.getAttribute?.("data-aura-reply-post-key") === postKey && root.isConnected,
    );
    const root = marked.length === 1
      ? marked[0]
      : findTargets([], sourceUrl, true).find(item => item.key === postKey)?.root;
    if (!root) return null;
    const controls = authorPostCommentControls(root);
    return controls.length === 1 ? authorPostCommentCount(controls[0]) : null;
  };
  const isCloseControl = (element: any) => {
    if (!visible(element)) return false;
    const label = textOf(element);
    return /^close(?:\b|$)/i.test(label) &&
      !/chat|tab|window|other|collapse|expand|minimi[sz]e|maximi[sz]e/i.test(label);
  };
  const isExactReplyLabel = (element: any) =>
    /^reply(?:\s+to\s+comment)?$/i.test(textOf(element));
  const isExactReplyControl = (element: any) =>
    visible(element) && isExactReplyLabel(element);
  const isViewRepliesLabel = (element: any) =>
    /^view \d[\d,.]* repl(?:y|ies)$/i.test(textOf(element));
  const isViewRepliesControl = (element: any) =>
    visible(element) && isViewRepliesLabel(element);
  const findCommentDialog = () => {
    return allElements(doc, "[role='dialog']").filter(visible).find(dialog => {
      const hasClose = buttonsIn(dialog).some(isCloseControl);
      const title = allElements(dialog, "h1,h2,h3").map(textOf).find(value => /\bpost\b/i.test(value));
      return hasClose && Boolean(title);
    }) ?? null;
  };
  const rowsInDialog = (dialog: any, includeOffscreen = false) => {
    const rows: Array<{
      row: any;
      replyButton: any;
      author: GoogleChromeRepliedAuthor;
      commentKey: string;
      selfAuthored: boolean;
      hasMoreReplies?: boolean;
      threadExpanded?: boolean;
    }> = [];
    for (const replyButton of buttonsIn(dialog).filter(button =>
      includeOffscreen ? isExactReplyLabel(button) : isExactReplyControl(button),
    )) {
      let ancestor = replyButton.parentElement;
      let found: typeof rows[number] | null = null;
      for (let depth = 0; ancestor && ancestor !== dialog && depth < 12; depth++, ancestor = ancestor.parentElement) {
        const profiles = new Map<string, GoogleChromeRepliedAuthor>();
        for (const anchor of allElements(ancestor, "a[href]")) {
          if (!includeOffscreen && !visible(anchor)) continue;
          const author = profileFromAnchor(anchor);
          if (author) profiles.set(author.profileUrl.toLowerCase(), author);
        }
        const replyButtons = buttonsIn(ancestor).filter(button =>
          includeOffscreen ? isExactReplyLabel(button) : isExactReplyControl(button),
        );
        const markedTriggers = replyButtons.filter(button =>
          button.getAttribute?.("data-aura-reply-trigger") === "true",
        );
        const identityReplyButtons = markedTriggers.length === 1 ? markedTriggers : replyButtons;
        if (profiles.size !== 1 || identityReplyButtons.length !== 1 ||
            identityReplyButtons[0] !== replyButton) continue;
        const author = [...profiles.values()][0];
        const avatar = allElements(ancestor, "img").find(image => visible(image) && image.getAttribute?.("src"));
        const photoUrl = String(avatar?.getAttribute?.("src") || "");
        const rowText = normalize(ancestor.innerText || ancestor.textContent || "");
        const selfAttribution = `commented on by ${author.name}`.toLowerCase();
        const currentCommentKey = `${author.profileUrl.toLowerCase()}|${normalizedName(rowText).slice(0, 300)}`;
        const commentKey = String(
          ancestor.getAttribute?.("data-aura-reply-comment-key") || currentCommentKey,
        );
        found = {
          row: ancestor,
          replyButton,
          author: { ...author, ...(photoUrl ? { photoUrl } : {}) },
          commentKey,
          selfAuthored: rowText.toLowerCase().includes(selfAttribution),
          hasMoreReplies: buttonsIn(ancestor).some(button =>
            includeOffscreen ? isViewRepliesLabel(button) : isViewRepliesControl(button),
          ),
          threadExpanded: ancestor.getAttribute?.("data-aura-reply-thread-expanded") === "true",
        };
        break;
      }
      if (!found) continue;
      if (!rows.some(item => item.commentKey === found?.commentKey)) rows.push(found);
    }
    return rows;
  };
  const findRow = (dialog: any, commenterUrl?: string, commentKey?: string) => {
    const normalizedUrl = String(commenterUrl || "").replace(/\/+$/, "").toLowerCase();
    const rows = rowsInDialog(dialog, Boolean(commentKey)).filter(item =>
      !normalizedUrl || item.author.profileUrl.replace(/\/+$/, "").toLowerCase() === normalizedUrl,
    );
    const exact = rows.find(item => !commentKey || item.commentKey === commentKey);
    if (exact) return exact;
    const marked = rows.filter(item =>
      item.row.getAttribute?.("data-aura-reply-comment-key") === commentKey,
    );
    if (marked.length === 1) return marked[0];
    return rows.length === 1 ? rows[0] : null;
  };
  const editorSelector = "[contenteditable='true'][role='textbox'],textarea,[contenteditable='true']";
  const editorsIn = (root: any) => allElements(root, editorSelector).filter(visible);
  const editorText = (editor: any) => normalize(editor?.value ?? editor?.innerText ?? editor?.textContent);
  const editorIn = (row: any, dialog: any) => {
    const assigned = editorsIn(dialog).filter(editor =>
      editor.getAttribute?.("data-aura-reply-editor-for") === row.commentKey,
    );
    if (assigned.length === 1) return assigned[0];
    if (assigned.length > 1) return null;

    const existingInRow = editorsIn(row.row);
    if (existingInRow.length > 1) return null;
    const freshEditors = editorsIn(dialog).filter(editor =>
      editor.getAttribute?.("data-aura-reply-editor-before") !== "true",
    );
    const editor = existingInRow[0] ??
      (freshEditors.length === 1 ? freshEditors[0] : null);
    if (!editor || editor.getAttribute?.("data-aura-reply-editor-before") === "true") return null;
    editor.setAttribute?.("data-aura-reply-editor-for", row.commentKey);
    editor.setAttribute?.("data-aura-reply-editor-prefill", editorText(editor));
    return editor;
  };
  const postCommentEditorIn = (dialog: any, postKey: string) => {
    const editors = allElements(dialog, editorSelector).filter(rendered);
    const assigned = editors.filter(editor =>
      editor.getAttribute?.("data-aura-post-comment-editor-for") === postKey,
    );
    if (assigned.length === 1) return assigned[0];
    if (assigned.length > 1) return null;
    const commentRows = rowsInDialog(dialog, true);
    const candidates = editors.filter(editor => {
      if (commentRows.some(row => row.row.contains?.(editor))) return false;
      const label = [
        editor.getAttribute?.("aria-label"),
        editor.getAttribute?.("placeholder"),
        editor.getAttribute?.("data-placeholder"),
        editor.getAttribute?.("title"),
      ].filter(Boolean).join(" ");
      return /\bcomment\b/i.test(label) && !/\breply\b/i.test(label);
    });
    if (candidates.length !== 1) return null;
    const editor = candidates[0];
    editor.setAttribute?.("data-aura-post-comment-editor-for", postKey);
    editor.setAttribute?.("data-aura-post-comment-editor-prefill", editorText(editor));
    return editor;
  };
  const exactTextCount = (root: any, expected: string) => {
    const nodes = allElements(root, "div,span,p,li,button,[role='paragraph']");
    return nodes.filter(node => {
      if (!visible(node) || node.matches?.("[contenteditable='true'],textarea") ||
          node.closest?.("[contenteditable='true'],textarea")) return false;
      const text = normalize(node.innerText || node.textContent);
      if (!text.includes(expected)) return false;
      return !Array.from(node.children || []).some((child: any) =>
        normalize(child.innerText || child.textContent).includes(expected),
      );
    }).length;
  };
  const composerSubmitControl = (editor: any, dialog: any) => {
    const visibleControls = new Set<string>();
    const isBlue = (value: unknown) => {
      const match = String(value || "").match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (!match) return false;
      const [, red, green, blue] = match.map(Number);
      return blue >= 150 && blue > green * 1.25 && green > red * 1.5;
    };
    const styleIsBlue = (element: any) => {
      const nodes = [element, ...allElements(element, "svg,path,circle,polygon")];
      return nodes.some(node => {
        const style = getStyle(node);
        return isBlue(style.color) || isBlue(style.fill) || isBlue(style.stroke) ||
          isBlue(style.backgroundColor);
      });
    };
    const composerControls = (root: any) => [...new Set(allElements(
      root,
      "button,[role='button'],a[role='button'],[tabindex='0'],[aria-label],[title],[data-testid]",
    ).filter(visible))];
    let ancestor = editor?.parentElement;
    for (let depth = 0; ancestor && ancestor !== dialog && depth < 12; depth++, ancestor = ancestor.parentElement) {
      const localEditors = editorsIn(ancestor);
      if (localEditors.length !== 1 || localEditors[0] !== editor) continue;
      const controls = composerControls(ancestor);
      for (const button of controls) {
        const label = textOf(button);
        const testId = button.getAttribute?.("data-testid") || "";
        visibleControls.add(
          label || testId || `[unlabeled role=${button.getAttribute?.("role") || button.tagName}; blue=${styleIsBlue(button)}]`,
        );
      }
      const semanticControls = controls.filter(button => {
        const label = textOf(button).toLowerCase().replace(/[_-]+/g, " ");
        const testId = String(button.getAttribute?.("data-testid") || "").toLowerCase().replace(/[_-]+/g, " ");
        return /^(send|send comment|send reply|comment|post)$/.test(label) ||
          /^(send|send comment|send reply|comment|post)$/.test(testId);
      }).filter(button =>
          !button.disabled &&
          button.getAttribute?.("aria-disabled") !== "true" &&
          button.getAttribute?.("data-aura-reply-trigger") !== "true" &&
          !isExactReplyControl(button),
      );
      if (semanticControls.length === 1) {
        return { control: semanticControls[0], label: textOf(semanticControls[0]), visibleControls: [...visibleControls] };
      }
      if (semanticControls.length > 1) {
        return { control: null, label: "", visibleControls: [...visibleControls] };
      }

      const blueControls = controls.filter(button =>
        !button.disabled &&
        button.getAttribute?.("aria-disabled") !== "true" &&
        button.getAttribute?.("data-aura-reply-trigger") !== "true" &&
        !isExactReplyControl(button) &&
        !/(?:gif|sticker|emoji|camera|photo|attach|reaction|like|share)/i.test(
          `${textOf(button)} ${button.getAttribute?.("data-testid") || ""}`,
        ) &&
        styleIsBlue(button),
      );
      if (blueControls.length === 1) {
        return { control: blueControls[0], label: "Facebook blue send button", visibleControls: [...visibleControls] };
      }
      if (blueControls.length > 1) {
        return { control: null, label: "", visibleControls: [...visibleControls] };
      }
    }
    return { control: null, label: "", visibleControls: [...visibleControls] };
  };
  const mainRoot = doc.querySelector?.("[role='main'],main") ?? doc.scrollingElement ?? doc.documentElement;
  const prepareWheelTarget = (root: any, targetName: "feed" | "dialog", includeDocument = false) => {
    const candidates = [...new Set([
      root,
      ...allElements(root, "*"),
      ...(includeDocument ? [doc.scrollingElement, doc.documentElement, doc.body] : []),
    ])].filter(element =>
      element && visible(element) &&
      Number(element.scrollHeight) > Number(element.clientHeight) + 3,
    );
    candidates.sort((a, b) =>
      (Number(b.scrollHeight) - Number(b.clientHeight)) -
      (Number(a.scrollHeight) - Number(a.clientHeight)),
    );
    const element = candidates[0];
    if (!element) return { pageUrl, wheelTargetFound: false, scrolled: false };
    for (const previous of allElements(doc, "[data-aura-reply-wheel-target]")) {
      previous.removeAttribute?.("data-aura-reply-wheel-target");
    }
    element.setAttribute?.("data-aura-reply-wheel-target", targetName);
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, Number(rect.left));
    const right = Math.min(Number(win.innerWidth || doc.documentElement?.clientWidth || 0), Number(rect.right));
    const top = Math.max(0, Number(rect.top));
    const bottom = Math.min(Number(win.innerHeight || doc.documentElement?.clientHeight || 0), Number(rect.bottom));
    const x = Math.max(1, Math.floor((left + right) / 2));
    const y = Math.max(1, Math.floor((top + bottom) / 2));
    const beforeTop = Number(element.scrollTop ?? win.scrollY ?? 0);
    const maxTop = Math.max(0, Number(element.scrollHeight) - Number(element.clientHeight));
    const visibleHeight = Math.min(
      Number(element.clientHeight || win.innerHeight || 0),
      Number(win.innerHeight || element.clientHeight || 0),
    );
    const wheelAmount = Math.max(120, Math.floor(visibleHeight * 0.25));
    const deltaY = Math.min(wheelAmount, Math.max(0, maxTop - beforeTop));
    return {
      pageUrl,
      wheelTargetFound: right > left && bottom > top,
      canScroll: deltaY > 0,
      scrolled: false,
      x,
      y,
      deltaY,
      top: beforeTop,
      maxTop,
      beforeWindowTop: Number(win.scrollY || 0),
    };
  };
  const measureWheelTarget = (targetName: "feed" | "dialog", args: { top?: number; beforeWindowTop?: number }) => {
    const element = doc.querySelector?.(`[data-aura-reply-wheel-target="${targetName}"]`);
    const afterTop = Number(element?.scrollTop ?? win.scrollY ?? 0);
    const afterWindowTop = Number(win.scrollY || 0);
    const scrolled = afterTop > Number(args.top || 0) + 2 ||
      (targetName === "feed" && afterWindowTop > Number(args.beforeWindowTop || 0) + 2);
    return {
      pageUrl,
      wheelTargetFound: Boolean(element),
      scrolled,
      top: afterTop,
      maxTop: element
        ? Math.max(0, Number(element.scrollHeight) - Number(element.clientHeight))
        : 0,
    };
  };
  const closeDialog = (dialog: any) => {
    const closes = buttonsIn(dialog).filter(isCloseControl);
    if (closes.length !== 1) return { clicked: false };
    closes[0].click();
    return { clicked: true };
  };

  if (action === "find-target-post") {
    const target = findTargets(
      args.processedPostKeys ?? [],
      args.sourceUrl,
      args.onlyAuthors === true,
    )[0];
    if (!target) {
      if (args.onlyAuthors !== true) return { pageUrl, postFound: false };
      const commentButtons = buttonsIn(doc).filter(button =>
        visible(button) && /\bcomment\b/i.test(textOf(button)),
      );
      const postLabeledButtons = commentButtons.filter(button =>
        Boolean(authorPostCommentName(button)),
      );
      const safelyMatchedAuthors = postLabeledButtons.filter(button => {
        const found = findAuthorPostRoot(clickableFrom(button));
        return Boolean(found?.key && postAuthorForRoot(found.root));
      }).length;
      return {
        pageUrl,
        postFound: false,
        authorScan: {
          visibleCommentButtons: commentButtons.length,
          postLabeledCommentButtons: postLabeledButtons.length,
          safelyMatchedAuthors,
        },
      };
    }
    target.root.setAttribute?.("data-aura-reply-post-key", target.key);
    return {
      pageUrl,
      postFound: true,
      postKey: target.key,
      postUrl: target.url,
      targetLabel: target.label,
      author: target.author,
    };
  }
  if (action === "click-target-post") {
    const target = findTargets([], args.sourceUrl, args.onlyAuthors === true)
      .find(item => item.key === args.postKey);
    if (!target) return { pageUrl, clicked: false, diagnostic: "The selected post comment control is no longer present." };
    target.root.setAttribute?.("data-aura-reply-post-key", target.key);
    target.control.click();
    return {
      pageUrl,
      postFound: true,
      postKey: target.key,
      postUrl: target.url,
      clicked: true,
      author: postAuthorForRoot(target.root),
      commentCount: args.onlyAuthors === true
        ? authorPostCommentCount(target.control)
        : null,
    };
  }
  if (action === "inspect-comment-dialog") {
    const dialog = findCommentDialog();
    if (!dialog) return { pageUrl, dialogFound: false };
    const rows = rowsInDialog(dialog);
    return {
      pageUrl,
      dialogFound: true,
      commentRows: rows.map(item => ({
        commentKey: item.commentKey,
        name: item.author.name,
        profileUrl: item.author.profileUrl,
        selfAuthored: item.selfAuthored,
        hasMoreReplies: item.hasMoreReplies,
        threadExpanded: item.threadExpanded,
        ...(item.author.photoUrl ? { photoUrl: item.author.photoUrl } : {}),
      })),
    };
  }
  if (
    action === "focus-post-comment-editor" ||
    action === "inspect-post-comment-draft" ||
    action === "submit-post-comment" ||
    action === "inspect-post-comment-confirmation"
  ) {
    const postKey = String(args.postKey || "");
    const dialog = postKey
      ? findPostCommentSurface(postKey, String(args.sourceUrl || ""))
      : null;
    const editor = dialog && postKey ? postCommentEditorIn(dialog, postKey) : null;
    if (!dialog || !editor) {
      if (action === "inspect-post-comment-confirmation") {
        const expectedText = String(args.expectedText || "");
        const beforeReplyCount = Number(args.beforeReplyCount || 0);
        const renderedCount = exactTextCount(doc, expectedText);
        const beforeCommentCount = typeof args.beforeCommentCount === "number"
          ? args.beforeCommentCount
          : null;
        const currentCommentCount = postCommentCountForKey(postKey, String(args.sourceUrl || ""));
        const markedEditors = allElements(doc, editorSelector).filter(candidate =>
          candidate.getAttribute?.("data-aura-post-comment-editor-for") === postKey,
        );
        const draftRemains = markedEditors.some(candidate =>
          editorText(candidate).includes(expectedText),
        );
        const commentCountIncreased = beforeCommentCount !== null &&
          currentCommentCount !== null &&
          currentCommentCount > beforeCommentCount;
        return {
          pageUrl,
          dialogFound: Boolean(findCommentDialog()),
          composerFound: false,
          sent: expectedText.length > 0 &&
            (renderedCount > beforeReplyCount || commentCountIncreased) &&
            !draftRemains,
          beforeReplyCount,
          commentCount: currentCommentCount,
          diagnostic: JSON.stringify({
            surfaceFound: Boolean(dialog),
            editorFound: false,
            renderedCount,
            beforeReplyCount,
            currentCommentCount,
            beforeCommentCount,
            commentCountIncreased,
            draftRemains,
          }),
        };
      }
      return {
        pageUrl,
        dialogFound: Boolean(findCommentDialog()),
        composerFound: false,
        diagnostic: "The post does not have one uniquely identified top-level comment composer.",
      };
    }
    if (action === "focus-post-comment-editor") {
      editor.focus?.();
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        beforeReplyCount: exactTextCount(doc, String(args.expectedText || "")),
      };
    }
    if (action === "inspect-post-comment-draft") {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        draftMatches: editorText(editor).includes(String(args.expectedText || "")),
      };
    }
    if (action === "inspect-post-comment-confirmation") {
      const expectedText = String(args.expectedText || "");
      const renderedCount = exactTextCount(doc, expectedText);
      const beforeCommentCount = typeof args.beforeCommentCount === "number"
        ? args.beforeCommentCount
        : null;
      const currentCommentCount = postCommentCountForKey(postKey, String(args.sourceUrl || ""));
      const commentCountIncreased = beforeCommentCount !== null &&
        currentCommentCount !== null &&
        currentCommentCount > beforeCommentCount;
      const draftRemains = Boolean(editor && editorText(editor).includes(expectedText));
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        sent: expectedText.length > 0 &&
          (renderedCount > Number(args.beforeReplyCount || 0) || commentCountIncreased) &&
          !draftRemains,
        beforeReplyCount: Number(args.beforeReplyCount || 0),
        commentCount: currentCommentCount,
        diagnostic: JSON.stringify({
          renderedCount,
          beforeReplyCount: Number(args.beforeReplyCount || 0),
          currentCommentCount,
          beforeCommentCount,
          commentCountIncreased,
          surfaceFound: true,
          editorFound: true,
          draftRemains,
        }),
      };
    }
    if (!editorText(editor).includes(String(args.expectedText || ""))) {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        clicked: false,
        diagnostic: "The configured message is not present in the post's top-level comment composer.",
      };
    }
    const submit = composerSubmitControl(editor, dialog);
    if (!submit.control) {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        clicked: false,
        diagnostic: `The post comment composer has no unique Send, Comment, or Post control. Visible controls=${JSON.stringify(submit.visibleControls)}.`,
      };
    }
    if (!submit.control.isConnected) {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        clicked: false,
        diagnostic: "The post comment submit control detached before it could be brought into view.",
      };
    }
    const beforeScroll = submit.control.getBoundingClientRect?.();
    const beforeLeft = Number(beforeScroll?.left);
    const beforeTop = Number(beforeScroll?.top);
    submit.control.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const rect = submit.control.getBoundingClientRect?.();
    const x = Number(rect?.left) + Number(rect?.width) / 2;
    const y = Number(rect?.top) + Number(rect?.height) / 2;
    if (!rect?.width || !rect?.height ||
        x < 0 || y < 0 || x >= Number(win.innerWidth) || y >= Number(win.innerHeight)) {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        clicked: false,
        diagnostic: "The unique post comment submit control has no safe visible click point.",
      };
    }
    const hitTarget = doc.elementFromPoint?.(x, y);
    if (!hitTarget || (hitTarget !== submit.control && !submit.control.contains?.(hitTarget))) {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        clicked: false,
        diagnostic: "The post comment submit control is covered or clipped; no nearby control was clicked.",
      };
    }
    return {
      pageUrl,
      dialogFound: true,
      composerFound: true,
      clicked: true,
      submitLabel: submit.label || textOf(submit.control),
      submitTarget: { x, y },
      submitScrolled: Math.abs(Number(rect.left) - beforeLeft) > 1 ||
        Math.abs(Number(rect.top) - beforeTop) > 1,
    };
  }
  if (action === "expand-comment-replies") {
    const dialog = findCommentDialog();
    const row = dialog && findRow(dialog, args.commenterUrl, args.commentKey);
    if (!row) return { pageUrl, dialogFound: Boolean(dialog), clicked: false, diagnostic: "The selected comment thread is no longer present." };
    const expansionButtons = buttonsIn(row.row).filter(isViewRepliesControl);
    if (!expansionButtons.length) return { pageUrl, dialogFound: true, clicked: false };
    if (expansionButtons.length !== 1) {
      return { pageUrl, dialogFound: true, clicked: false, diagnostic: "The comment has more than one possible replies-expansion control." };
    }
    row.row.setAttribute?.("data-aura-reply-comment-key", row.commentKey);
    row.row.setAttribute?.("data-aura-reply-thread-expanded", "true");
    expansionButtons[0].click();
    return { pageUrl, dialogFound: true, clicked: true };
  }
  if (action === "click-comment-reply") {
    const dialog = findCommentDialog();
    const row = dialog && findRow(dialog, args.commenterUrl, args.commentKey);
    if (!row) return { pageUrl, dialogFound: Boolean(dialog), clicked: false, diagnostic: "The selected comment or its Reply button is no longer present." };
    for (const previous of allElements(dialog, "[data-aura-reply-trigger]")) {
      previous.removeAttribute?.("data-aura-reply-trigger");
    }
    for (const editor of editorsIn(dialog)) {
      editor.setAttribute?.("data-aura-reply-editor-before", "true");
      editor.removeAttribute?.("data-aura-reply-editor-for");
      editor.removeAttribute?.("data-aura-reply-editor-prefill");
    }
    row.row.setAttribute?.("data-aura-reply-comment-key", row.commentKey);
    row.replyButton.setAttribute?.("data-aura-reply-trigger", "true");
    row.replyButton.click();
    return {
      pageUrl,
      dialogFound: true,
      clicked: true,
      author: row.author,
      beforeReplyCount: exactTextCount(dialog, String(args.expectedText || "")),
    };
  }
  if (action === "focus-reply-editor" || action === "inspect-reply-draft" ||
      action === "submit-reply" || action === "inspect-reply-confirmation") {
    const dialog = findCommentDialog();
    const row = dialog && findRow(dialog, args.commenterUrl, args.commentKey);
    if (!row) return { pageUrl, dialogFound: Boolean(dialog), composerFound: false, diagnostic: "The selected comment row disappeared." };
    const editor = editorIn(row, dialog);
    if (action === "inspect-reply-confirmation") {
      const expectedText = String(args.expectedText || "");
      const renderedCount = exactTextCount(dialog, expectedText);
      const draftRemains = Boolean(editor && editorText(editor).includes(expectedText));
      const sent = expectedText.length > 0 &&
        renderedCount > Number(args.beforeReplyCount || 0) &&
        !draftRemains;
      return {
        pageUrl,
        dialogFound: true,
        composerFound: Boolean(editor),
        sent,
        beforeReplyCount: Number(args.beforeReplyCount || 0),
        diagnostic: JSON.stringify({ renderedCount, draftRemains }),
      };
    }
    if (!editor) {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: false,
        diagnostic: JSON.stringify({
          rowEditorCount: editorsIn(row.row).length,
          dialogEditors: editorsIn(dialog).map(candidate => ({
            label: textOf(candidate),
            preexisting: candidate.getAttribute?.("data-aura-reply-editor-before") === "true",
            assigned: Boolean(candidate.getAttribute?.("data-aura-reply-editor-for")),
          })),
        }),
      };
    }
    if (action === "focus-reply-editor") {
      editor.focus?.();
      return { pageUrl, dialogFound: true, composerFound: true };
    }
    if (action === "inspect-reply-draft") {
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        draftMatches: editorText(editor).includes(String(args.expectedText || "")),
      };
    }
    if (action === "submit-reply") {
      if (!editorText(editor).includes(String(args.expectedText || ""))) {
        return { pageUrl, dialogFound: true, composerFound: true, clicked: false, diagnostic: "The configured reply is not present in the selected comment composer." };
      }
      const submit = composerSubmitControl(editor, dialog);
      if (!submit.control) {
        return {
          pageUrl,
          dialogFound: true,
          composerFound: true,
          clicked: false,
          diagnostic: `The selected reply composer has no unique Send, Send reply, Comment, or Post submit control. Visible composer controls=${JSON.stringify(submit.visibleControls)}.`,
        };
      }
      if (!submit.control.isConnected) {
        return {
          pageUrl,
          dialogFound: true,
          composerFound: true,
          clicked: false,
          diagnostic: "The reply submit control detached before it could be brought into view.",
        };
      }
      const beforeScroll = submit.control.getBoundingClientRect?.();
      const beforeLeft = Number(beforeScroll?.left);
      const beforeTop = Number(beforeScroll?.top);
      submit.control.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      const rect = submit.control.getBoundingClientRect?.();
      const x = Number(rect?.left) + Number(rect?.width) / 2;
      const y = Number(rect?.top) + Number(rect?.height) / 2;
      if (!rect?.width || !rect?.height ||
          x < 0 || y < 0 || x >= Number(win.innerWidth) || y >= Number(win.innerHeight)) {
        return {
          pageUrl,
          dialogFound: true,
          composerFound: true,
          clicked: false,
          diagnostic: "The unique reply submit control was found but has no safe visible click point.",
        };
      }
      const hitTarget = doc.elementFromPoint?.(x, y);
      if (!hitTarget || (hitTarget !== submit.control && !submit.control.contains?.(hitTarget))) {
        return {
          pageUrl,
          dialogFound: true,
          composerFound: true,
          clicked: false,
          diagnostic: "The reply send button is covered or clipped at its live click point; no nearby composer control was clicked.",
        };
      }
      return {
        pageUrl,
        dialogFound: true,
        composerFound: true,
        clicked: true,
        submitLabel: submit.label || textOf(submit.control),
        submitTarget: { x, y },
        submitScrolled: Math.abs(Number(rect.left) - beforeLeft) > 1 ||
          Math.abs(Number(rect.top) - beforeTop) > 1,
      };
    }
    const expectedText = String(args.expectedText || "");
  }
  if (action === "close-comment-dialog") {
    const dialog = findCommentDialog();
    if (!dialog) return { pageUrl, dialogFound: false, closed: true };
    const editors = editorsIn(dialog);
    const hasUnsentDraft = editors.some(editor => {
      const draft = editorText(editor);
      if (!draft) return false;
      if (editor.getAttribute?.("data-aura-reply-editor-before") === "true") return true;
      if (editor.getAttribute?.("data-aura-reply-editor-for")) {
        return draft !== normalize(editor.getAttribute?.("data-aura-reply-editor-prefill") || "");
      }
      if (editor.getAttribute?.("data-aura-post-comment-editor-for")) {
        return draft !== normalize(editor.getAttribute?.("data-aura-post-comment-editor-prefill") || "");
      }
      return true;
    });
    if (hasUnsentDraft) {
      return {
        pageUrl,
        dialogFound: true,
        clicked: false,
        hasUnsentDraft: true,
        diagnostic: "A non-empty reply draft is still present; refusing to discard it.",
      };
    }
    const result = closeDialog(dialog);
    return { pageUrl, dialogFound: true, clicked: result.clicked };
  }
  if (action === "prepare-dialog-wheel") {
    const dialog = findCommentDialog();
    if (!dialog) return { pageUrl, dialogFound: false, scrolled: false };
    return { ...prepareWheelTarget(dialog, "dialog"), dialogFound: true };
  }
  if (action === "measure-dialog-wheel") {
    return { ...measureWheelTarget("dialog", args), dialogFound: Boolean(findCommentDialog()) };
  }
  if (action === "prepare-feed-wheel") {
    return prepareWheelTarget(mainRoot, "feed", true);
  }
  if (action === "measure-feed-wheel") {
    return measureWheelTarget("feed", args);
  }
  return empty;
}

export type GoogleChromeReplyCommentsResult = {
  totalEligible: number;
  sent: number;
  skipped: number;
  failed: number;
  sentUrls: string[];
  processedUrls: string[];
  nextIndex: number;
  scrollPasses: number;
  stopped: boolean;
  notice?: string;
};

export async function runGoogleChromeReplyComments(
  page: {
    evaluate: (fn: typeof inspectGoogleChromeReplyCommentsPage, action: ReplyPageAction, args?: any) => Promise<ReplyPageResult>;
    goto?: (url: string, options?: any) => Promise<unknown>;
    url?: () => string;
    keyboard?: { type: (text: string, options?: any) => Promise<void> };
    mouse?: {
      move: (x: number, y: number) => Promise<unknown>;
      wheel: (options: { deltaX?: number; deltaY?: number }) => Promise<unknown>;
      click: (x: number, y: number) => Promise<unknown>;
    };
  },
  options: {
    sources: GoogleChromeReplyCommentSource[];
    amount: number;
    delayMinSeconds: number;
    delayMaxSeconds: number;
    skipAlreadyReplied: boolean;
    skipAlreadyMessaged?: boolean;
    skipKnownNames?: string[];
    alreadyRepliedAuthors?: GoogleChromeRepliedAuthor[];
    processedPostKeys?: string[];
    startIndex?: number;
    continueWhereLeftOff?: boolean;
    girlsOnly?: boolean;
    isStopped?: () => boolean;
    onLog?: (message: string, kind?: "step" | "ok" | "fail" | "stop") => void;
    onReplied?: (author: GoogleChromeRepliedAuthor) => void | Promise<void>;
  },
): Promise<GoogleChromeReplyCommentsResult> {
  const stopped = () => options.isStopped?.() === true;
  const log = (message: string, kind: "step" | "ok" | "fail" | "stop" = "step") => options.onLog?.(message, kind);
  const result: GoogleChromeReplyCommentsResult = {
    totalEligible: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    sentUrls: [],
    processedUrls: [],
    nextIndex: Math.max(0, Math.floor(options.startIndex ?? 0)),
    scrollPasses: 0,
    stopped: false,
  };
  const normalizeUrl = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = "";
      url.searchParams.sort();
      return url.toString().replace(/\/+$/, "").toLowerCase();
    } catch {
      return value.trim().replace(/\/+$/, "").toLowerCase();
    }
  };
  const alreadyReplied = new Set<string>();
  for (const author of options.alreadyRepliedAuthors ?? []) {
    alreadyReplied.add(normalizeUrl(author.profileUrl));
  }
  const alreadyMessaged = new Set((options.skipKnownNames ?? []).map(value => {
    return /^https?:\/\//i.test(value) ? normalizeUrl(value) : normalizeIdentityName(value);
  }));
  const processedPosts = new Set(options.continueWhereLeftOff ? options.processedPostKeys ?? [] : []);
  const handledAuthors = new Set<string>();
  const amount = Math.max(1, Math.floor(options.amount));
  const sources = options.sources;
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const scanReadActions = new Set<ReplyPageAction>([
    "find-target-post",
    "prepare-feed-wheel",
    "measure-feed-wheel",
  ]);
  let scanFrameRecoveries = 0;
  const evaluate = async (action: ReplyPageAction, args: Record<string, unknown> = {}) => {
    try {
      return await page.evaluate(inspectGoogleChromeReplyCommentsPage, action, args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transientFrameError =
        /detached frame|execution context was destroyed|cannot find context with specified id/i.test(message);
      if (!scanReadActions.has(action) || !transientFrameError || scanFrameRecoveries >= 3) {
        throw error;
      }
      scanFrameRecoveries++;
      log(`Facebook refreshed the page during a read-only scan; waiting briefly before resuming without repeating input (${scanFrameRecoveries}/3).`);
      await wait(500);
      return page.evaluate(inspectGoogleChromeReplyCommentsPage, action, args);
    }
  };
  const findDialog = async (sourceUrl: string) => {
    const deadline = Date.now() + 20_000;
    let latest: ReplyPageResult = { pageUrl: sourceUrl };
    while (!stopped() && Date.now() < deadline) {
      latest = await evaluate("inspect-comment-dialog", { sourceUrl });
      if (latest.dialogFound) return latest;
      await wait(250);
    }
    if (stopped()) return latest;
    throw new Error(`Facebook did not open the comment post dialog within 20 seconds (${sourceUrl}).`);
  };
  const waitForEditor = async (sourceUrl: string, authorUrl: string, commentKey: string) => {
    const deadline = Date.now() + 12_000;
    let latest: ReplyPageResult = { pageUrl: sourceUrl };
    while (!stopped() && Date.now() < deadline) {
      latest = await evaluate("focus-reply-editor", {
        sourceUrl,
        commenterUrl: authorUrl,
        commentKey,
      });
      if (latest.composerFound) return latest;
      await wait(250);
    }
    if (stopped()) return latest;
    throw new Error(
      `Facebook did not show a reply composer for ${authorUrl} after its Reply button was clicked. ` +
      `Last state=${latest.diagnostic ?? "unavailable"}.`,
    );
  };
  const confirmReply = async (
    sourceUrl: string,
    authorUrl: string,
    commentKey: string,
    message: string,
    beforeReplyCount: number,
  ) => {
    const deadline = Date.now() + 20_000;
    let latest: ReplyPageResult = { pageUrl: sourceUrl };
    let checkedOnce = false;
    while (Date.now() < deadline && (!stopped() || !checkedOnce)) {
      latest = await evaluate("inspect-reply-confirmation", {
        sourceUrl,
        commenterUrl: authorUrl,
        commentKey,
        expectedText: message,
        beforeReplyCount,
      });
      checkedOnce = true;
      if (latest.sent) return latest;
      if (stopped()) break;
      await wait(300);
    }
    if (stopped()) return latest;
    throw new Error(
      `Facebook did not confirm the reply for ${authorUrl}; no duplicate submission was attempted. ` +
      `Last state=${latest.diagnostic ?? "unavailable"}.`,
    );
  };
  const waitForPostCommentEditor = async (sourceUrl: string, postKey: string, message: string) => {
    const deadline = Date.now() + 12_000;
    let latest: ReplyPageResult = { pageUrl: sourceUrl };
    while (!stopped() && Date.now() < deadline) {
      latest = await evaluate("focus-post-comment-editor", {
        sourceUrl,
        postKey,
        expectedText: message,
      });
      if (latest.composerFound) return latest;
      await wait(250);
    }
    if (stopped()) return latest;
    throw new Error(
      `Facebook did not expose a unique top-level comment composer for post ${postKey}. ` +
      `Last state=${latest.diagnostic ?? "unavailable"}.`,
    );
  };
  const confirmPostComment = async (
    sourceUrl: string,
    postKey: string,
    message: string,
    beforeReplyCount: number,
    beforeCommentCount: number | null,
  ) => {
    const deadline = Date.now() + 20_000;
    let latest: ReplyPageResult = { pageUrl: sourceUrl };
    let checkedOnce = false;
    while (Date.now() < deadline && (!stopped() || !checkedOnce)) {
      try {
        latest = await evaluate("inspect-post-comment-confirmation", {
          sourceUrl,
          postKey,
          expectedText: message,
          beforeReplyCount,
          beforeCommentCount,
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (!/detached frame|execution context was destroyed|cannot find context with specified id/i.test(errorMessage)) {
          throw error;
        }
        latest = {
          pageUrl: sourceUrl,
          diagnostic: "Facebook refreshed the post while the comment confirmation was being checked.",
        };
        checkedOnce = true;
        if (stopped()) break;
        await wait(300);
        continue;
      }
      checkedOnce = true;
      if (latest.sent) return latest;
      if (stopped()) break;
      await wait(300);
    }
    if (stopped()) return latest;
    throw new Error(
      `Facebook did not confirm the top-level comment on post ${postKey}; no duplicate submission was attempted. ` +
      `Last state=${latest.diagnostic ?? "unavailable"}.`,
    );
  };
  const closePostDialog = async (sourceUrl: string) => {
    let result = await evaluate("close-comment-dialog", { sourceUrl });
    if (result.hasUnsentDraft) {
      throw new Error(`Facebook still has an unsent reply draft; the post was left open to avoid discarding it (${sourceUrl}).`);
    }
    if (result.dialogFound && !result.clicked) {
      throw new Error(`Facebook's post dialog could not be safely closed: ${result.diagnostic || "no unique visible X control"} (${sourceUrl}).`);
    }
    const deadline = Date.now() + 5_000;
    while (result.dialogFound && Date.now() < deadline) {
      await wait(150);
      result = await evaluate("close-comment-dialog", { sourceUrl });
      if (result.hasUnsentDraft) {
        throw new Error(`Facebook still has an unsent reply draft; the post was left open to avoid discarding it (${sourceUrl}).`);
      }
    }
    if (result.dialogFound) {
      throw new Error(`Facebook's post dialog remained open after its X control was clicked (${sourceUrl}).`);
    }
  };

  if (!sources.length) throw new Error("Enable at least one Reply to Comments source.");
  if (!page.keyboard?.type) throw new Error("The Google Chrome page does not support typing replies.");
  if (!page.mouse?.move || !page.mouse?.wheel) {
    throw new Error("The Google Chrome page does not support mouse-wheel scrolling.");
  }
  const startingIndex = options.continueWhereLeftOff
    ? Math.max(0, Math.min(sources.length - 1, result.nextIndex))
    : 0;
  result.nextIndex = startingIndex;

  for (let sourceIndex = startingIndex; sourceIndex < sources.length && !stopped(); sourceIndex++) {
    const source = sources[sourceIndex];
    result.nextIndex = sourceIndex;
    try {
      let sameSource = false;
      if (options.continueWhereLeftOff && page.url) {
        try {
          const current = new URL(page.url());
          const target = new URL(source.url);
          const currentGroup = current.pathname.match(/^\/groups\/(\d+)/i)?.[1];
          const targetGroup = target.pathname.match(/^\/groups\/(\d+)/i)?.[1];
          sameSource = current.origin === target.origin &&
            (current.href === target.href || Boolean(currentGroup && currentGroup === targetGroup));
        } catch {}
      }
      if (!sameSource) {
        await page.goto?.(source.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      }
    } catch (error: any) {
      throw new Error(`${source.name} could not be opened: ${String(error?.message ?? error).slice(0, 300)}`);
    }
    await wait(700);
    const onlyAuthorsMode = source.type === "groupPosts" && source.onlyAuthors === true;
    log(onlyAuthorsMode
      ? "Reply to Comments: Only Authors is scanning Group Posts for each post's own Comment button."
      : `Reply to Comments: scanning ${source.name} for posts with “View more comments” or “View more answers”.`);
    let feedScrollPasses = 0;
    let noMovementPasses = 0;
    let lastAuthorScanSignature = "";
    while (!stopped() && result.sent < amount && feedScrollPasses < 5000) {
      const target = await evaluate("find-target-post", {
        sourceUrl: source.url,
        processedPostKeys: [...processedPosts],
        onlyAuthors: onlyAuthorsMode,
      });
      if (!target.postFound || !target.postKey) {
        if (onlyAuthorsMode && target.authorScan) {
          const signature = JSON.stringify(target.authorScan);
          if (signature !== lastAuthorScanSignature) {
            lastAuthorScanSignature = signature;
            log(
              `Reply to Comments: Only Authors scan sees ${target.authorScan.postLabeledCommentButtons} post-level Comment buttons and can safely identify ${target.authorScan.safelyMatchedAuthors} authors (visible Comment controls: ${target.authorScan.visibleCommentButtons}).`,
            );
          }
        }
        const wheelTarget = await evaluate("prepare-feed-wheel", { sourceUrl: source.url });
        let movement: ReplyPageResult = { pageUrl: source.url, scrolled: false };
        if (wheelTarget.wheelTargetFound && wheelTarget.canScroll) {
          await page.mouse.move(Number(wheelTarget.x), Number(wheelTarget.y));
          await page.mouse.wheel({ deltaX: 0, deltaY: Number(wheelTarget.deltaY) });
          await wait(120);
          movement = await evaluate("measure-feed-wheel", {
            top: wheelTarget.top,
            beforeWindowTop: wheelTarget.beforeWindowTop,
          });
        }
        result.scrollPasses++;
        feedScrollPasses++;
        if (movement.scrolled) {
          noMovementPasses = 0;
          log(`Reply to Comments: one mouse-wheel scroll moved ${source.name} to find more eligible posts (${feedScrollPasses}, ${wheelTarget.deltaY}px).`);
          await wait(450);
          continue;
        }
        noMovementPasses++;
        if (noMovementPasses >= 2 && wheelTarget.wheelTargetFound && wheelTarget.canScroll) {
          throw new Error(`Facebook's ${source.name} feed did not move after a mouse-wheel scroll; stopping instead of reporting that no eligible posts exist.`);
        }
        if (noMovementPasses < 2) {
          await wait(700);
          continue;
        }
        log(onlyAuthorsMode
          ? "Reply to Comments: no more visible post-level Comment buttons were found in Group Posts."
          : `Reply to Comments: no more posts with a “View more comments” or “View more answers” control were found in ${source.name}.`, "ok");
        break;
      }
      noMovementPasses = 0;
      const postKey = target.postKey;
      const processedKey = `${source.url}|${postKey}`;
      const markPostProcessed = () => {
        processedPosts.add(postKey);
        result.processedUrls.push(processedKey);
      };
      if (onlyAuthorsMode) {
        const postAuthor = target.author;
        if (!postAuthor?.name || !postAuthor.profileUrl) {
          result.failed++;
          log(`Reply to Comments: skipped Group Posts item ${postKey}; the post author could not be identified safely.`, "fail");
          markPostProcessed();
          continue;
        }
        const authorKey = normalizeUrl(postAuthor.profileUrl);
        const authorNameKey = normalizeIdentityName(postAuthor.name);
        if (options.skipAlreadyMessaged &&
            (alreadyMessaged.has(authorKey) ||
             alreadyMessaged.has(authorNameKey) ||
             alreadyMessaged.has(postAuthor.name.toLowerCase()))) {
          result.skipped++;
          handledAuthors.add(authorKey);
          log(`Reply to Comments: skipped ${postAuthor.name}; the account has already messaged this person.`);
          markPostProcessed();
          continue;
        }
        if (alreadyReplied.has(authorKey) || handledAuthors.has(authorKey)) {
          result.skipped++;
          handledAuthors.add(authorKey);
          log(`Reply to Comments: skipped ${postAuthor.name}; this author already has a confirmed reply in the saved history.`, "ok");
          markPostProcessed();
          continue;
        }
        if (options.girlsOnly) {
          const { googleChromeGirlsOnlyRejection } = await import("./googleChromeDmEligibility");
          const rejection = googleChromeGirlsOnlyRejection({ name: postAuthor.name });
          if (rejection) {
            result.skipped++;
            handledAuthors.add(authorKey);
            log(`Reply to Comments: skipped ${postAuthor.name} because Girls Only did not pass: ${rejection}`);
            markPostProcessed();
            continue;
          }
        }
      }
      const opened = await evaluate("click-target-post", {
        sourceUrl: source.url,
        postKey,
        onlyAuthors: onlyAuthorsMode,
      });
      if (!opened.clicked) {
        log(`Reply to Comments: the post target disappeared before it could be opened; rescanning ${source.name}.`, "fail");
        await wait(350);
        continue;
      }
      if (onlyAuthorsMode &&
          (!target.author?.profileUrl || !opened.author?.profileUrl ||
           normalizeUrl(target.author.profileUrl) !== normalizeUrl(opened.author.profileUrl))) {
        throw new Error(
          `Reply to Comments could not verify the same post author before opening ${postKey}; no comment was submitted.`,
        );
      }
      log(`Reply to Comments: opened a post through ${target.targetLabel || (onlyAuthorsMode ? "its own Comment button" : "its comment-expansion control")}.`);
      let commentScrollPasses = 0;
      let postExhausted = false;
      let commentProcessingError: unknown = null;
      let hasCommentProcessingError = false;
      try {
        if (!onlyAuthorsMode) await findDialog(source.url);
        if (onlyAuthorsMode) {
          const author = opened.author;
          if (!author?.name || !author.profileUrl) {
            throw new Error(`Reply to Comments could not identify the author for ${postKey}; no comment was submitted.`);
          }
          const authorKey = normalizeUrl(author.profileUrl);
          const message = source.messages[Math.floor(Math.random() * source.messages.length)]?.trim();
          if (!message) throw new Error(`Enter a reply message for the enabled ${source.name} source.`);
          result.totalEligible++;
          log(`Reply to Comments: preparing one top-level comment on ${author.name}'s post; comment and reply authors are excluded.`);
          const focused = await waitForPostCommentEditor(source.url, postKey, message);
          if (stopped()) {
            log(`Reply to Comments: stopped before typing a top-level comment on ${author.name}'s post.`, "stop");
          } else if (!focused.composerFound) {
            throw new Error(`Facebook did not expose a safe top-level comment composer for ${author.name}'s post.`);
          } else {
            await page.keyboard.type(message);
            const draft = await evaluate("inspect-post-comment-draft", {
              sourceUrl: source.url,
              postKey,
              expectedText: message,
            });
            if (!draft.draftMatches) {
              throw new Error(`The configured comment was not verified in ${author.name}'s post composer; nothing was submitted.`);
            }
            if (stopped()) {
              throw new Error(`Reply to Comments stopped with an unsent top-level comment on ${author.name}'s post.`);
            }
            const submitted = await evaluate("submit-post-comment", {
              sourceUrl: source.url,
              postKey,
              expectedText: message,
            });
            if (!submitted.clicked) {
              throw new Error(`Facebook did not expose a unique safe submit control for ${author.name}'s post comment. ${submitted.diagnostic || ""}`.trim());
            }
            if (!submitted.submitTarget) {
              throw new Error(`Facebook's post comment submit control for ${author.name} had no safe click target.`);
            }
            if (stopped()) {
              throw new Error(`Reply to Comments stopped before submitting the top-level comment on ${author.name}'s post.`);
            }
            if (submitted.submitScrolled) {
              log(`Reply to Comments: scrolled the post composer to expose its submit button for ${author.name}.`);
            }
            await page.mouse.click(submitted.submitTarget.x, submitted.submitTarget.y);
            log(`Reply to Comments: submitted one top-level comment on ${author.name}'s post; checking confirmation.`);
            const confirmation = await confirmPostComment(
              source.url,
              postKey,
              message,
              Number(focused.beforeReplyCount || 0),
              typeof opened.commentCount === "number" ? opened.commentCount : null,
            );
            if (!confirmation.sent) {
              if (stopped()) {
                result.failed++;
                log(`Reply to Comments: stopped before Facebook confirmed the top-level comment on ${author.name}'s post.`, "stop");
              } else {
                throw new Error(`Facebook did not confirm the top-level comment on ${author.name}'s post.`);
              }
            } else {
              await options.onReplied?.(author);
              alreadyReplied.add(authorKey);
              handledAuthors.add(authorKey);
              result.sent++;
              result.sentUrls.push(author.profileUrl);
              postExhausted = true;
              log(`Reply to Comments: confirmed a top-level comment on ${author.name}'s post; this author is now in replied-user history.`, "ok");
              if (result.sent < amount && options.delayMaxSeconds > 0) {
                const delay = options.delayMinSeconds +
                  Math.random() * Math.max(0, options.delayMaxSeconds - options.delayMinSeconds);
                const deadline = Date.now() + delay * 1000;
                while (!stopped() && Date.now() < deadline) await wait(Math.min(250, deadline - Date.now()));
              }
            }
          }
        } else {
        const handledComments = new Set<string>();
        const expandedReplyThreads = new Set<string>();
        while (!stopped() && result.sent < amount && commentScrollPasses < 5000) {
        const dialog = await evaluate("inspect-comment-dialog", { sourceUrl: source.url });
        const nextComment = (dialog.commentRows ?? []).find(row =>
          row.name && row.profileUrl && !handledComments.has(row.commentKey),
        );
        if (!nextComment) {
          const replyThread = (dialog.commentRows ?? []).find(row =>
            row.name && row.profileUrl && row.hasMoreReplies && !row.threadExpanded &&
            !expandedReplyThreads.has(row.commentKey),
          );
          if (replyThread) {
            expandedReplyThreads.add(replyThread.commentKey);
            const expanded = await evaluate("expand-comment-replies", {
              sourceUrl: source.url,
              commenterUrl: replyThread.profileUrl,
              commentKey: replyThread.commentKey,
            });
            if (expanded.clicked) {
              log(`Reply to Comments: expanded replies under ${replyThread.name}.`);
              await wait(350);
              continue;
            }
            log(`Reply to Comments: could not expand additional replies under ${replyThread.name}; continuing with visible comments.`, "fail");
          }
          const wheelTarget = await evaluate("prepare-dialog-wheel", { sourceUrl: source.url });
          let movement: ReplyPageResult = { pageUrl: source.url, scrolled: false };
          if (wheelTarget.wheelTargetFound && wheelTarget.canScroll) {
            await page.mouse.move(Number(wheelTarget.x), Number(wheelTarget.y));
            await page.mouse.wheel({ deltaX: 0, deltaY: Number(wheelTarget.deltaY) });
            await wait(120);
            movement = await evaluate("measure-dialog-wheel", {
              top: wheelTarget.top,
              beforeWindowTop: wheelTarget.beforeWindowTop,
            });
          }
          if (!movement.scrolled) {
            if (wheelTarget.wheelTargetFound && wheelTarget.canScroll) {
              throw new Error(`Facebook's comment view did not move after a mouse-wheel scroll (${source.name}).`);
            }
            await wait(600);
            const refreshed = await evaluate("inspect-comment-dialog", { sourceUrl: source.url });
            const newlyRendered = (refreshed.commentRows ?? []).some(row =>
              row.name && row.profileUrl && !handledComments.has(row.commentKey),
            );
            if (newlyRendered) continue;
            postExhausted = true;
            break;
          }
          commentScrollPasses++;
          log(`Reply to Comments: one mouse-wheel scroll moved the open post to expose more Reply controls (${commentScrollPasses}, ${wheelTarget.deltaY}px).`);
          await wait(400);
          continue;
        }

        handledComments.add(nextComment.commentKey);
        log(`Reply to Comments: selected ${nextComment.name} as the next unhandled commenter.`);
        const authorKey = normalizeUrl(nextComment.profileUrl);
        const nameKey = normalizeIdentityName(nextComment.name);
        if (nextComment.selfAuthored) {
          handledAuthors.add(authorKey);
          handledAuthors.add(nameKey);
          result.skipped++;
          log(`Reply to Comments: skipped ${nextComment.name}; Facebook marked this comment as authored by the current account.`);
          continue;
        }
        if (handledAuthors.has(authorKey)) {
          result.skipped++;
          log(`Reply to Comments: skipped ${nextComment.name}; this run already handled that commenter.`);
          continue;
        }
        if (options.skipAlreadyMessaged &&
            (alreadyMessaged.has(authorKey) || alreadyMessaged.has(nameKey) ||
             alreadyMessaged.has(nextComment.name.toLowerCase()))) {
          handledAuthors.add(authorKey);
          handledAuthors.add(nameKey);
          result.skipped++;
          log(`Reply to Comments: skipped ${nextComment.name}; the account has already messaged this person.`);
          continue;
        }
        if (options.skipAlreadyReplied &&
            alreadyReplied.has(authorKey)) {
          handledAuthors.add(authorKey);
          result.skipped++;
          log(`Reply to Comments: skipped ${nextComment.name}; this person is already in the replied-user history.`);
          continue;
        }
        if (options.girlsOnly) {
          const { googleChromeGirlsOnlyRejection } = await import("./googleChromeDmEligibility");
          const rejection = googleChromeGirlsOnlyRejection({
            name: nextComment.name,
            photoUrl: nextComment.photoUrl,
          });
          if (rejection) {
            handledAuthors.add(authorKey);
            result.skipped++;
            log(`Reply to Comments: skipped ${nextComment.name} because Girls Only did not pass: ${rejection}`);
            continue;
          }
        }
        const message = source.messages[Math.floor(Math.random() * source.messages.length)]?.trim();
        if (!message) {
          result.failed++;
          throw new Error(`Enter a reply message for the enabled ${source.name} source.`);
        }
        result.totalEligible++;
        const clickedReply = await evaluate("click-comment-reply", {
          sourceUrl: source.url,
          commenterUrl: nextComment.profileUrl,
          commentKey: nextComment.commentKey,
          expectedText: message,
        });
        if (!clickedReply.clicked) {
          result.failed++;
          throw new Error(`Facebook did not expose a unique Reply control for ${nextComment.name}.`);
        }
        log(`Reply to Comments: opened the reply composer for ${nextComment.name}.`);
        const beforeReplyCount = Number(clickedReply.beforeReplyCount || 0);
        await waitForEditor(source.url, nextComment.profileUrl, nextComment.commentKey);
        if (stopped()) break;
        const focused = await evaluate("focus-reply-editor", {
          sourceUrl: source.url,
          commenterUrl: nextComment.profileUrl,
          commentKey: nextComment.commentKey,
        });
        if (!focused.composerFound) {
          result.failed++;
          throw new Error(`The reply composer for ${nextComment.name} was not available.`);
        }
        if (stopped()) break;
        await page.keyboard.type(message);
        const draft = await evaluate("inspect-reply-draft", {
          sourceUrl: source.url,
          commenterUrl: nextComment.profileUrl,
          commentKey: nextComment.commentKey,
          expectedText: message,
        });
        if (!draft.draftMatches) {
          result.failed++;
          throw new Error(`The reply text was not verified in ${nextComment.name}'s comment composer; nothing was submitted.`);
        }
        log(`Reply to Comments: verified the unsent draft for ${nextComment.name}; submitting once.`);
        if (stopped()) break;
        const submitted = await evaluate("submit-reply", {
          sourceUrl: source.url,
          commenterUrl: nextComment.profileUrl,
          commentKey: nextComment.commentKey,
          expectedText: message,
        });
        if (!submitted.clicked) {
          result.failed++;
          throw new Error(`Facebook did not expose a unique submit control for ${nextComment.name}'s reply. ${submitted.diagnostic || ""}`.trim());
        }
        if (!submitted.submitTarget) {
          result.failed++;
          throw new Error(`Facebook's reply submit control for ${nextComment.name} had no safe click target.`);
        }
        if (stopped()) break;
        if (submitted.submitScrolled) {
          log(`Reply to Comments: scrolled the active composer to expose its send button for ${nextComment.name}.`);
        }
        await page.mouse.click(submitted.submitTarget.x, submitted.submitTarget.y);
        log(`Reply to Comments: clicked the ${submitted.submitLabel || "reply"} submit control for ${nextComment.name}; checking for a published reply.`);
        const confirmation = await confirmReply(
          source.url,
          nextComment.profileUrl,
          nextComment.commentKey,
          message,
          beforeReplyCount,
        );
        if (!confirmation.sent) {
          if (stopped()) {
            result.failed++;
            log(`Reply to Comments: stopped before Facebook confirmed ${nextComment.name}'s reply.`, "stop");
            break;
          }
          result.failed++;
          throw new Error(`Facebook did not confirm the reply for ${nextComment.name}.`);
        }
        const author = {
          name: nextComment.name,
          profileUrl: nextComment.profileUrl,
          ...(nextComment.photoUrl ? { photoUrl: nextComment.photoUrl } : {}),
        };
        await options.onReplied?.(author);
        alreadyReplied.add(authorKey);
        handledAuthors.add(authorKey);
        result.sent++;
        result.sentUrls.push(author.profileUrl);
        log(`Reply to Comments: confirmed a reply to ${author.name} on ${source.name}.`, "ok");
        if (result.sent < amount && options.delayMaxSeconds > 0) {
          const delay = options.delayMinSeconds +
            Math.random() * Math.max(0, options.delayMaxSeconds - options.delayMinSeconds);
          const deadline = Date.now() + delay * 1000;
          while (!stopped() && Date.now() < deadline) await wait(Math.min(250, deadline - Date.now()));
        }
        }
        if (commentScrollPasses >= 5000) {
          throw new Error(`The comment dialog for ${source.name} did not reach its end after 5,000 measured scrolls.`);
        }
        }
      } catch (error) {
        commentProcessingError = error;
        hasCommentProcessingError = true;
      } finally {
        try {
          await closePostDialog(source.url);
        } catch (cleanupError) {
          if (hasCommentProcessingError) {
            const processingMessage = commentProcessingError instanceof Error
              ? commentProcessingError.message
              : String(commentProcessingError);
            const cleanupMessage = cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError);
            throw new Error(`${processingMessage}; cleanup also failed: ${cleanupMessage}`);
          }
          throw cleanupError;
        }
      }
      if (hasCommentProcessingError) throw commentProcessingError;
      if (postExhausted) {
        processedPosts.add(processedKey);
        result.processedUrls.push(processedKey);
      }
      if (result.sent >= amount) {
        const targetType = sources.some(source => source.type === "groupPosts" && source.onlyAuthors)
          ? "comment"
          : "reply";
        result.notice = `The successful ${targetType} target of ${amount} was reached.`;
        result.nextIndex = sourceIndex;
        break;
      }
    }
    if (feedScrollPasses >= 5000) {
      throw new Error(`The ${source.name} feed did not reach its end after 5,000 measured scrolls.`);
    }
    if (result.sent >= amount) break;
    result.nextIndex = (sourceIndex + 1) % sources.length;
  }
  result.stopped = stopped();
  if (result.stopped) result.notice = "Reply to Comments was stopped.";
  else if (result.sent === 0 && result.skipped === 0) {
    result.notice = "No posts with “View more comments” or “View more answers” were found in the enabled sources.";
  }
  return result;
}

function normalizeIdentityName(value: string): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}
