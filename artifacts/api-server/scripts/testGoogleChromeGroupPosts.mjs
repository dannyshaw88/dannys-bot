import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { transform } from "esbuild";

const modulePath = new URL("../src/instagram/googleChromeDmGroupPosts.ts", import.meta.url);
const source = await fs.readFile(modulePath, "utf8");
const { code } = await transform(source, { loader: "ts", format: "esm" });
const module = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const {
  collectGoogleChromeDmGroupPostRecipients,
  inspectGoogleChromeDmGroupPostsPage,
  isGoogleChromeGroupPostsSourcePage,
  isGoogleChromeGroupPostsUrl,
  streamGoogleChromeDmGroupPostRecipients,
} = module;

assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/123/"), true);
assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/123/permalink/999/"), true);
assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/123/posts/999/"), true);
assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/FaceByCreator/"), true);
assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/face.by-creator/posts/999/"), true);
assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/123/members"), false);
assert.equal(isGoogleChromeGroupPostsUrl("https://www.facebook.com/groups/FaceByCreator/members"), false);
assert.equal(isGoogleChromeGroupPostsUrl("https://example.com/groups/123/"), false);
assert.equal(
  isGoogleChromeGroupPostsSourcePage("https://www.facebook.com/groups/123/", "https://www.facebook.com/groups/123/"),
  true,
  "keep the Group Posts group homepage as the source page",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage(
    "https://www.facebook.com/groups/123/",
    "https://www.facebook.com/groups/123/posts/999/",
    "https://www.facebook.com/groups/123/permalink/999/",
  ),
  true,
  "keep the selected post's detail route after opening comments",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage("https://www.facebook.com/groups/123/", "https://www.facebook.com/groups/123/posts/999/"),
  false,
  "do not accept a post route unless it matches the selected source post",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage(
    "https://www.facebook.com/groups/123/",
    "https://www.facebook.com/groups/123/posts/998/",
    "https://www.facebook.com/groups/123/permalink/999/",
  ),
  false,
  "do not accept a different post from the same group as the source",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage("https://www.facebook.com/groups/123/permalink/999/", "https://www.facebook.com/groups/123/permalink/999/"),
  true,
  "keep a configured post permalink as the source page",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage("https://www.facebook.com/groups/123/permalink/999/", "https://www.facebook.com/groups/123/permalink/998/"),
  false,
  "do not accept a different post in the same group",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage(
    "https://www.facebook.com/groups/FaceByCreator/",
    "https://www.facebook.com/groups/facebycreator/",
  ),
  true,
  "group-name URLs compare without case sensitivity",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage(
    "https://www.facebook.com/groups/FaceByCreator/",
    "https://www.facebook.com/groups/123/posts/999/",
    "https://www.facebook.com/groups/123/permalink/999/",
  ),
  true,
  "a Facebook redirect to the selected post's numeric group route is accepted",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage(
    "https://www.facebook.com/groups/FaceByCreator/",
    "https://www.facebook.com/groups/123/posts/999/",
    "https://www.facebook.com/groups/456/permalink/999/",
  ),
  false,
  "a canonical numeric route from another group is rejected",
);
assert.equal(
  isGoogleChromeGroupPostsSourcePage("https://www.facebook.com/groups/123/", "https://www.facebook.com/groups/123/user/456/"),
  false,
  "do not treat the recipient profile as the source page",
);

class ElementFixture {
  constructor(tagName, attributes = {}, text = "", options = {}) {
    this.tagName = tagName.toUpperCase();
    this.attributes = { ...attributes };
    this.innerText = text;
    this.textContent = text;
    this.children = [];
    this.parentElement = null;
    this.rect = options.rect ?? { x: 10, y: 10, width: 250, height: 30 };
    this.display = "block";
    this.scrollTop = 0;
    this.scrollHeight = options.scrollHeight ?? 0;
    this.clientHeight = options.clientHeight ?? 0;
    this.onClick = options.onClick ?? null;
    this.onScroll = options.onScroll ?? null;
    this.onScrollIntoView = options.onScrollIntoView ?? null;
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
    return this;
  }

  get href() {
    const value = this.attributes.href;
    return value ? new URL(value, globalThis.document.location.href).href : "";
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  closest(selector) {
    if (selector !== "[data-aura-group-post-processed='true']") return null;
    let node = this;
    while (node) {
      if (node.getAttribute("data-aura-group-post-processed") === "true") return node;
      node = node.parentElement;
    }
    return null;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  getBoundingClientRect() {
    const { x, y, width, height } = this.rect;
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
  }

  scrollIntoView() {
    this.rect.y = 100;
    this.onScrollIntoView?.(this);
  }

  querySelectorAll(selector) {
    const descendants = [];
    const visit = node => {
      for (const child of node.children) {
        descendants.push(child);
        visit(child);
      }
    };
    visit(this);
    if (selector === "*") return descendants;
    if (selector === "h1,h2,h3") {
      return descendants.filter(element => ["H1", "H2", "H3"].includes(element.tagName));
    }
    if (selector === "a[href]") {
      return descendants.filter(element => element.tagName === "A" && element.getAttribute("href"));
    }
    if (selector === "img,video") {
      return descendants.filter(element => ["IMG", "VIDEO"].includes(element.tagName));
    }
    if (selector === "[role='article']") {
      return descendants.filter(element => element.getAttribute("role") === "article");
    }
    if (selector === "button,[role='button'],[role='tab']") {
      return descendants.filter(element =>
        element.tagName === "BUTTON" ||
        ["button", "tab"].includes(element.getAttribute("role")),
      );
    }
    return [];
  }

  click() {
    this.onClick?.(this);
  }

  dispatchEvent(event) {
    if (event.type === "scroll") this.onScroll?.(this);
    return true;
  }
}

const allNodes = [];
const add = (parent, node) => {
  allNodes.push(node);
  parent.append(node);
  return node;
};
const link = (parent, id, name) => add(
  parent,
  new ElementFixture("a", { href: `/groups/123/user/${id}/` }, name),
);
const linkAt = (parent, id, name, rect) => add(
  parent,
  new ElementFixture("a", { href: `/groups/123/user/${id}/` }, name, { rect }),
);
const button = (parent, label, onClick, attrs = {}) => {
  const { rect, ...attributes } = attrs;
  return add(
    parent,
    new ElementFixture(
      "button",
      { role: "button", "aria-label": label, ...attributes },
      attrs.text ?? "",
      { onClick, rect },
    ),
  );
};

const main = new ElementFixture("main");
const postDialog = new ElementFixture("div", { role: "dialog" }, "", { scrollHeight: 700, clientHeight: 300 });
const postTitle = add(postDialog, new ElementFixture("h2", {}, "Ladenise M Johnson's Post"));
link(postDialog, "10", "Ladenise M Johnson");
add(postDialog, new ElementFixture("a", { href: "/groups/123/permalink/999/" }, "1h"));
button(postDialog, "Close", () => {
  postDialog.display = "none";
  firstPostCard.removeAttribute("data-aura-group-post-processed");
  globalThis.document.location.href = "https://www.facebook.com/groups/123/";
});
const peopleList = new ElementFixture("div", {}, "", { scrollHeight: 600, clientHeight: 200 });
const reactionsDialog = new ElementFixture("div", { role: "dialog" }, "", { scrollHeight: 700, clientHeight: 400 });
let reactionsVisible = false;
const allTab = button(reactionsDialog, "Show 26 people who reacted with All", () => {
  allTab.setAttribute("aria-selected", "true");
}, { role: "tab", text: "All" });
allTab.setAttribute("aria-selected", "false");
link(peopleList, "20", "Like User One");
const moreLiker = link(peopleList, "21", "Like User Two");
moreLiker.display = "none";
peopleList.onScroll = element => {
  if (element.scrollTop > 0) moreLiker.display = "block";
};
reactionsDialog.append(peopleList);
button(reactionsDialog, "Close", () => {
  reactionsVisible = false;
  reactionsDialog.display = "none";
});
button(postDialog, "Actions for this post by Ladenise M Johnson", () => {});
button(postDialog, "Like: 2 people", () => {
  reactionsVisible = true;
  reactionsDialog.display = "block";
}, { rect: { x: 10, y: 200, width: 100, height: 30 } });
const commentRows = new ElementFixture("div", {}, "", { scrollHeight: 1200, clientHeight: 300 });
const firstComment = new ElementFixture("div", { role: "article" }, "", {
  rect: { x: 10, y: 120, width: 500, height: 160 },
});
link(firstComment, "30", "Commenter One");
let moreCommentsLoaded = false;
let finalCommentLoaded = false;
let moreAnswersClicked = false;
let replyActionClicked = false;
let replyExpandClickCount = 0;
button(firstComment, "View 1 reply", () => {
}, { text: "Reply" });
const viewReplies = button(firstComment, "View 3 replies", () => {
  replyActionClicked = true;
  replyExpandClickCount++;
  replyOne.display = "block";
  replyTwo.display = "block";
  replyThree.display = "block";
}, { text: "View 3 replies" });
const replyOne = new ElementFixture("div", { role: "article" });
replyOne.display = "none";
let replyTwoLink;
const replyTwo = new ElementFixture("div", { role: "article" }, "", {
  rect: { x: 10, y: 900, width: 500, height: 80 },
  onScrollIntoView: () => {
    replyTwoLink.rect.y = 760;
  },
});
replyTwo.display = "none";
link(replyOne, "31", "Reply Author One");
replyTwoLink = add(
  replyTwo,
  new ElementFixture("a", { href: "/reply.author.two/" }, "Reply Author Two", {
    rect: { x: 10, y: 910, width: 220, height: 30 },
  }),
);
const replyThree = new ElementFixture("div");
replyThree.display = "none";
link(replyThree, "32", "Reply Author DOM Only");
firstComment.append(replyOne, replyTwo, replyThree);
commentRows.append(firstComment);
const secondComment = new ElementFixture("div", { role: "article" }, "", {
  rect: { x: 10, y: 900, width: 500, height: 160 },
});
link(secondComment, "35", "Commenter Two");
const secondReply = new ElementFixture("div", { role: "article" });
secondReply.display = "none";
link(secondReply, "36", "Reply Author Three");
secondComment.append(secondReply);
button(secondComment, "View 1 reply", () => {
  replyActionClicked = true;
  replyExpandClickCount++;
  secondReply.display = "block";
}, { text: "View 1 reply" });
commentRows.append(secondComment);
const viewMore = button(commentRows, "View more answers", () => {
  if (moreCommentsLoaded) return;
  moreCommentsLoaded = true;
  moreAnswersClicked = true;
  const secondComment = new ElementFixture("div", { role: "article" });
  link(secondComment, "33", "Commenter Two");
  commentRows.append(secondComment);
  viewMore.display = "none";
});
commentRows.onScroll = element => {
  if (element.scrollTop > 0 && !finalCommentLoaded) {
    finalCommentLoaded = true;
    const thirdComment = new ElementFixture("div", { role: "article" });
    link(thirdComment, "34", "Commenter Three");
    commentRows.append(thirdComment);
  }
};
postDialog.append(commentRows);
button(postDialog, "Comment on Ladenise M Johnson's post, 190 comments", () => {
  globalThis.document.location.href = "https://www.facebook.com/groups/123/permalink/999/";
  globalThis.document.readyState = "loading";
  setTimeout(() => {
    globalThis.document.readyState = "complete";
  }, 650);
}, { rect: { x: 10, y: 240, width: 100, height: 30 } });
const firstPostCard = new ElementFixture("article", { role: "article" });
link(firstPostCard, "10", "Ladenise M Johnson");
add(firstPostCard, new ElementFixture("a", { href: "/groups/123/permalink/999/" }, "1h"));
button(firstPostCard, "Actions for this post by Ladenise M Johnson", () => {});
button(firstPostCard, "Like: 2 people", () => {});
button(firstPostCard, "Comment on Ladenise M Johnson's post, 190 comments", () => {});
const nextPostCard = new ElementFixture("article", { role: "article" });
add(nextPostCard, new ElementFixture("h2", {}, "Next Post Author's Post"));
link(nextPostCard, "40", "Next Post Author");
add(nextPostCard, new ElementFixture("a", { href: "/groups/123/permalink/1000/" }, "2h"));
button(nextPostCard, "Actions for this post by Next Post Author", () => {});
button(nextPostCard, "Like", () => {});
button(nextPostCard, "Comment", () => {});
main.append(postDialog, reactionsDialog, firstPostCard, nextPostCard);

globalThis.getComputedStyle = element => {
  let ancestor = element;
  let display = element.display;
  while (ancestor) {
    if (ancestor.display === "none") display = "none";
    ancestor = ancestor.parentElement;
  }
  return {
    display,
    visibility: "visible",
    opacity: "1",
    overflowY: element.scrollHeight > element.clientHeight ? "auto" : "visible",
  };
};
globalThis.document = {
  location: { href: "https://www.facebook.com/groups/123/" },
  readyState: "complete",
  documentElement: { clientWidth: 1280, clientHeight: 800 },
  querySelectorAll(selector) {
    if (selector === "[role='dialog']") {
      return [postDialog, reactionsDialog];
    }
    if (selector === "[role='dialog'],[role='article'],article,main,[role='main']") {
      return [postDialog, reactionsDialog, firstPostCard, nextPostCard, main];
    }
    if (selector === "a[href]") return main.querySelectorAll(selector);
    return [];
  },
};
globalThis.window = { innerWidth: 1280, innerHeight: 800 };

const detachedPageFunction = new Function(`return (${inspectGoogleChromeDmGroupPostsPage.toString()})`)();
assert.equal(detachedPageFunction("inspect-post").author.name, "Ladenise M Johnson");
const firstCommentThreadKey = detachedPageFunction("inspect-comment-threads")
  .commentThreads.find(thread => thread.commenter.name === "Commenter One")?.key;
assert.ok(firstCommentThreadKey, "assigns a stable key to the first top-level comment");
assert.equal(
  detachedPageFunction("inspect-comment-thread", firstCommentThreadKey).replyAuthors.length,
  0,
  "does not collect collapsed reply rows before the exact reply control is expanded",
);

const eventOrder = [];
let sawLoadingCommentsView = false;
const page = {
  async evaluate(fn, action, commentIndex, processedPostUrls, replyProfileSnapshot) {
    assert.equal(fn.toString(), inspectGoogleChromeDmGroupPostsPage.toString());
    eventOrder.push(action);
    if (action === "inspect-comments-ready" && globalThis.document.readyState === "loading") {
      sawLoadingCommentsView = true;
    }
    if (action === "collect-comments" || action === "expand-replies") {
      assert.equal(globalThis.document.readyState, "complete", `${action} waits for the comments view to finish loading`);
    }
    return new Function(`return (${fn.toString()})`)()(
      action,
      commentIndex,
      processedPostUrls,
      replyProfileSnapshot,
    );
  },
};
const logs = [];
const recipientStream = streamGoogleChromeDmGroupPostRecipients(page, {
  onLog: message => logs.push(message),
  sourceUrl: "https://www.facebook.com/groups/123/",
});
const orderedBatches = [];
const firstBatch = await recipientStream.next();
assert.deepEqual(firstBatch.value?.recipients.map(candidate => candidate.name), ["Commenter One"]);
assert.equal(eventOrder.includes("open-likers"), false, "never opens the post engagement list");
assert.ok(eventOrder.includes("open-comments"), "opens the post's comment view");
assert.equal(eventOrder.includes("expand-replies"), false, "does not expand replies until the commenter has been yielded for messaging");
assert.equal(replyActionClicked, false, "waits until after messaging the commenter before expanding replies");
let nextBatch = await recipientStream.next();
assert.deepEqual(nextBatch.value?.recipients.map(candidate => candidate.name), [
  "Reply Author One",
  "Reply Author Two",
  "Reply Author DOM Only",
], "finds reply authors both in nested articles and newly exposed non-article rows");
const firstCommentAfterExpansion = detachedPageFunction("inspect-comment-thread", firstCommentThreadKey);
assert.equal(firstCommentAfterExpansion.commenter.name, "Commenter One",
  "re-finds the same top-level comment by key after its replies render");
assert.deepEqual(firstCommentAfterExpansion.replyAuthors.map(candidate => candidate.name),
  ["Reply Author One", "Reply Author Two", "Reply Author DOM Only"]);
assert.equal(replyActionClicked, true, "clicks the View replies control scoped to this comment");
orderedBatches.push(...(nextBatch.value?.recipients ?? []));
nextBatch = await recipientStream.next();
assert.deepEqual(nextBatch.value?.recipients.map(candidate => candidate.name), ["Commenter Two"], "moves to the next comment only after the first comment's replies");
orderedBatches.push(...(nextBatch.value?.recipients ?? []));
nextBatch = await recipientStream.next();
assert.deepEqual(nextBatch.value?.recipients.map(candidate => candidate.name), ["Reply Author Three"], "expands the second comment's own reply control");
orderedBatches.push(...(nextBatch.value?.recipients ?? []));
nextBatch = await recipientStream.next();
while (!nextBatch.done) {
  orderedBatches.push(...(nextBatch.value?.recipients ?? []));
  nextBatch = await recipientStream.next();
}
const result = {
  recipients: [
    ...(firstBatch.value?.recipients ?? []),
    ...orderedBatches,
  ],
  sourcePostUrl: firstBatch.value?.sourcePostUrl,
  stopped: false,
};
assert.equal(reactionsVisible, false, "never opens the engagement dialog");
assert.equal(moreAnswersClicked, false, "does not target View more answers text controls");
assert.equal(allTab.getAttribute("aria-selected"), "false", "never selects the reactions All tab");
assert.equal(replyActionClicked, true, "expands the exact View replies control after messaging its comment author");
assert.equal(replyExpandClickCount, 2, "clicks one reply expander per comment with replies");
assert.equal(postDialog.display, "none", "closes the comments post view before finishing the selected post");
assert.equal(
  result.sourcePostUrl,
  "https://www.facebook.com/groups/123/permalink/999/",
  "retain the exact selected post so source-page checks cannot accept another post",
);
assert.deepEqual(result.recipients.map(candidate => candidate.name), [
  "Commenter One",
  "Reply Author One",
  "Reply Author Two",
  "Reply Author DOM Only",
  "Commenter Two",
  "Reply Author Three",
  "Commenter Three",
]);
assert.equal(
  result.recipients.find(candidate => candidate.name === "Reply Author Two")?.url,
  "https://www.facebook.com/reply.author.two/",
  "accepts valid Facebook vanity profile URLs for reply authors",
);
assert.equal(new Set(result.recipients.map(candidate => candidate.url)).size, result.recipients.length);
assert.ok(eventOrder.indexOf("open-comments") < eventOrder.indexOf("inspect-comments-ready"));
assert.ok(eventOrder.indexOf("inspect-comments-ready") < eventOrder.indexOf("inspect-comment-thread"));
assert.ok(eventOrder.indexOf("inspect-comment-thread") < eventOrder.indexOf("expand-replies"));
assert.ok(eventOrder.includes("scroll-comments"));
assert.equal(eventOrder.includes("load-more-comments"), false);
assert.equal(eventOrder.includes("collect-visible-commenters"), false);
assert.equal(eventOrder.filter(action => action === "open-comments").length, 2, "scrolls to comments, then performs a fresh live lookup");
assert.equal(sawLoadingCommentsView, true, "the test exercised a Facebook post route while it was still loading");
assert.ok(logs.some(message => message.includes("scrolled the open comment view to expose more comments")));
assert.ok(!result.recipients.some(candidate => candidate.name === "Ladenise M Johnson"));
console.log("PASS: Group Posts messages visible commenter/reply authors in order, scrolls comments, and never targets the author or reactions.");

{
  const virtualizedAuthors = [
    { key: "thread-commenter-a", url: "https://www.facebook.com/groups/123/user/71/", name: "Commenter A" },
    { key: "thread-commenter-b", url: "https://www.facebook.com/groups/123/user/72/", name: "Commenter B" },
    { key: "thread-commenter-c", url: "https://www.facebook.com/groups/123/user/73/", name: "Commenter C" },
  ];
  const actions = [];
  let visibleThread = 0;
  let postFinished = false;
  const virtualizedPage = {
    async evaluate(_fn, action, threadKey) {
      actions.push({ action, threadKey });
      if (action === "inspect-post") {
        return {
          pageUrl: "https://www.facebook.com/groups/123/",
          postFound: !postFinished,
          postUrl: "https://www.facebook.com/groups/123/permalink/1008/",
          candidates: [],
        };
      }
      if (action === "open-comments") {
        return { pageUrl: "https://www.facebook.com/groups/123/permalink/1008/", postFound: true, candidates: [], clicked: true };
      }
      if (action === "inspect-comments-ready") {
        return {
          pageUrl: "https://www.facebook.com/groups/123/permalink/1008/",
          postFound: true,
          candidates: [{ url: "https://www.facebook.com/groups/123/user/70/", name: "Post Author" }, virtualizedAuthors[visibleThread]],
          readyState: "complete",
          commentCount: 0,
          replyCount: 0,
        };
      }
      if (action === "inspect-comment-threads") {
        const thread = virtualizedAuthors[visibleThread];
        return {
          pageUrl: "https://www.facebook.com/groups/123/permalink/1008/",
          postFound: true,
          candidates: [],
          commentThreadCount: 1,
          commentThreads: [{ key: thread.key, commenter: thread }],
        };
      }
      if (action === "scroll-comment-thread") {
        return { pageUrl: "", postFound: true, candidates: [], scrolled: false };
      }
      if (action === "inspect-comment-thread") {
        const thread = virtualizedAuthors.find(candidate => candidate.key === (threadKey?.key ?? threadKey));
        return thread
          ? { pageUrl: "", postFound: true, candidates: [], commentThreadKey: thread.key, commenter: thread, replyAuthors: [] }
          : { pageUrl: "", postFound: true, candidates: [], replyAuthors: [] };
      }
      if (action === "expand-replies") {
        return { pageUrl: "", postFound: true, candidates: [], clicked: false };
      }
      if (action === "scroll-comments") {
        if (visibleThread < virtualizedAuthors.length - 1) {
          visibleThread++;
          return { pageUrl: "", postFound: true, candidates: [], scrolled: true, top: visibleThread * 300, maxTop: 900 };
        }
        return { pageUrl: "", postFound: true, candidates: [], scrolled: false, top: 900, maxTop: 900 };
      }
      if (action === "finish-post") {
        assert.equal(visibleThread, virtualizedAuthors.length - 1,
          "does not finish the post until the virtualized comments have all been reached");
        postFinished = true;
        return { pageUrl: "", postFound: true, candidates: [], postDialogClosed: true };
      }
      return { pageUrl: "", postFound: true, candidates: [], clicked: false, scrolled: false };
    },
  };
  const virtualizedRecipients = [];
  for await (const batch of streamGoogleChromeDmGroupPostRecipients(virtualizedPage, {
    sourceUrl: "https://www.facebook.com/groups/123/",
  })) {
    virtualizedRecipients.push(...batch.recipients);
  }
  assert.deepEqual(
    virtualizedRecipients.map(candidate => candidate.name),
    ["Commenter A", "Commenter B", "Commenter C"],
    "re-identifies each comment by stable key after Facebook replaces the visible article during scrolling",
  );
  assert.deepEqual(
    actions.filter(entry => entry.action === "inspect-comment-thread")
      .map(entry => entry.threadKey?.key ?? entry.threadKey)
      .filter((threadKey, index, threadKeys) => index === 0 || threadKey !== threadKeys[index - 1]),
    ["thread-commenter-a", "thread-commenter-b", "thread-commenter-c"],
    "re-identifies the next thread instead of keeping a stale numeric index after each virtualized scroll",
  );
  console.log("PASS: Group Posts processes each virtualized comment thread before advancing to another post.");
}

{
  const commenters = [
    {
      key: "comment-a-original-node",
      identityKey: "comment-a-identity",
      url: "https://www.facebook.com/groups/123/user/81/",
      name: "First commenter",
    },
    {
      key: "comment-b",
      identityKey: "comment-b-identity",
      url: "https://www.facebook.com/groups/123/user/82/",
      name: "Second commenter",
    },
  ];
  let visibleThreads = [...commenters];
  let postFinished = false;
  const page = {
    async evaluate(_fn, action, threadRef) {
      if (action === "inspect-post") {
        return {
          pageUrl: "https://www.facebook.com/groups/123/",
          postFound: !postFinished,
          postUrl: "https://www.facebook.com/groups/123/permalink/1009/",
          candidates: [],
        };
      }
      if (action === "open-comments") {
        return { pageUrl: "", postFound: true, candidates: [], clicked: true };
      }
      if (action === "inspect-comments-ready") {
        return {
          pageUrl: "https://www.facebook.com/groups/123/permalink/1009/",
          postFound: true,
          candidates: [],
          readyState: "complete",
          commentCount: 0,
          replyCount: 0,
        };
      }
      if (action === "inspect-comment-threads") {
        return {
          pageUrl: "",
          postFound: true,
          candidates: [],
          commentThreads: visibleThreads.map(({ key, identityKey, ...commenter }) => ({
            key,
            identityKey,
            commenter,
          })),
        };
      }
      if (action === "inspect-comment-thread") {
        const thread = visibleThreads.find(candidate =>
          candidate.key === threadRef?.key ||
          candidate.identityKey === threadRef?.identityKey,
        );
        return thread
          ? {
            pageUrl: "",
            postFound: true,
            candidates: [],
            commentThreadKey: thread.key,
            commentThreadIdentityKey: thread.identityKey,
            commenter: { url: thread.url, name: thread.name },
            replyAuthors: [],
            threadFound: true,
          }
          : { pageUrl: "", postFound: true, candidates: [], replyAuthors: [], threadFound: false };
      }
      if (action === "scroll-comment-thread") {
        return { pageUrl: "", postFound: true, candidates: [], scrolled: false };
      }
      if (action === "expand-replies") {
        return { pageUrl: "", postFound: true, candidates: [], clicked: false };
      }
      if (action === "scroll-comments") {
        return { pageUrl: "", postFound: true, candidates: [], scrolled: false };
      }
      if (action === "finish-post") {
        postFinished = true;
        return { pageUrl: "", postFound: true, candidates: [], postDialogClosed: true };
      }
      return { pageUrl: "", postFound: true, candidates: [], clicked: false, scrolled: false };
    },
  };
  const stream = streamGoogleChromeDmGroupPostRecipients(page, {
    sourceUrl: "https://www.facebook.com/groups/123/",
  });
  const first = await stream.next();
  assert.deepEqual(first.value?.recipients.map(candidate => candidate.name), ["First commenter"]);
  // Simulate Facebook replacing the selected article's DOM id after the DM tab closes.
  visibleThreads = [{ ...commenters[0], key: "comment-a-replaced-node" }, commenters[1]];
  const second = await stream.next();
  assert.deepEqual(
    second.value?.recipients.map(candidate => candidate.name),
    ["Second commenter"],
    "a replaced comment must not make the scanner stop before the next live commenter",
  );
  const completion = await stream.next();
  assert.equal(completion.value?.done, true);
  assert.equal(postFinished, true);
  console.log("PASS: Group Posts continues to the next commenter if Facebook replaces the comment just messaged.");
}

{
  globalThis.document.location.href = "https://www.facebook.com/groups/123/";
  globalThis.document.readyState = "complete";
  const commentOnlyPost = new ElementFixture("article", { role: "article" });
  add(commentOnlyPost, new ElementFixture("a", { href: "/groups/123/permalink/1001/" }, "2h"));
  const commentOnlyButton = button(commentOnlyPost, "Comment on Text-only Author's post, 3 comments", () => {});
  globalThis.document.querySelectorAll = selector =>
    selector === "[role='dialog']" ? [] :
      selector === "[role='dialog'],[role='article'],article,main,[role='main']" ? [commentOnlyPost] : [];
  assert.equal(detachedPageFunction("inspect-post").postFound, true, "a comment icon alone identifies a post even without reaction controls");
  assert.equal(detachedPageFunction("open-comments").clicked, true, "opens that post using only its comment icon");
  assert.ok(commentOnlyButton);
  console.log("PASS: Group Posts does not skip commentable posts that lack reaction controls.");
}

{
  globalThis.document.location.href = "https://www.facebook.com/groups/123/";
  const unlabelledPostCard = new ElementFixture("div");
  add(unlabelledPostCard, new ElementFixture("a", { href: "/groups/123/permalink/1002/" }, "2h"));
  button(unlabelledPostCard, "Comment on a text-only group post, 2 comments", () => {});
  const groupMain = new ElementFixture("main", { role: "main" }).append(unlabelledPostCard);
  globalThis.document.querySelectorAll = selector =>
    selector === "[role='dialog']" ? [] :
      selector === "[role='dialog'],[role='article'],article,main,[role='main']" ? [groupMain] : [];
  const found = detachedPageFunction("inspect-post");
  assert.equal(found.postFound, true, "finds a commentable post by its own comment icon and permalink");
  assert.equal(found.postUrl, "https://www.facebook.com/groups/123/permalink/1002/");
  assert.equal(detachedPageFunction("open-comments").clicked, true);
  console.log("PASS: Group Posts finds commentable cards without an author action menu or reaction row.");
}

{
  globalThis.document.location.href = "https://www.facebook.com/groups/123/";
  const groupPost = new ElementFixture("div");
  link(groupPost, "40", "Sabina Dahal");
  link(groupPost, "41", "Visible commenter");
  button(groupPost, "Actions for this post by Sabina Dahal", () => {});
  button(groupPost, "React with Like to Sabina Dahal's post", () => {}, {
    rect: { x: 10, y: 1200, width: 100, height: 30 },
  });
  const commentControl = button(groupPost, "Comment on Sabina Dahal's post, 1 comment", () => {}, {
    rect: { x: 10, y: 1240, width: 100, height: 30 },
  });
  const reactionPeopleControl = button(groupPost, "Like: 1 person", () => {}, {
    rect: { x: 10, y: 1210, width: 100, height: 30 },
  });
  add(groupPost, new ElementFixture("a", { href: "/groups/123/posts/999/" }, "1h"));
  const groupMain = new ElementFixture("div", { role: "main" }).append(groupPost);
  globalThis.document.querySelectorAll = selector => {
    if (selector === "[role='dialog']") return [];
    if (selector === "[role='dialog'],[role='article'],article,main,[role='main']") return [groupMain];
    return [];
  };
  const homepageInspect = detachedPageFunction("inspect-post");
  assert.equal(homepageInspect.postFound, true);
  assert.equal(homepageInspect.author.name, "Sabina Dahal");
  assert.equal(homepageInspect.postUrl, "https://www.facebook.com/groups/123/permalink/999/");
  assert.equal(detachedPageFunction("open-likers").scrolled, true, "scrolls to offscreen reaction controls");
  assert.equal(detachedPageFunction("open-likers").clicked, true, "clicks reactions after rechecking visibility");
  assert.equal(detachedPageFunction("open-comments").scrolled, true, "scrolls to the offscreen Comment control");
  assert.equal(commentControl.getBoundingClientRect().top < 800, true);
  assert.equal(detachedPageFunction("open-comments").clicked, true, "clicks Comment after rechecking visibility");
  assert.equal(reactionPeopleControl.getBoundingClientRect().top < 800, true);
  console.log("PASS: A div[role=main] group feed queues its author and scrolls offscreen post controls into view.");
}

{
  globalThis.document.location.href = "https://www.facebook.com/groups/123/";
  globalThis.document.readyState = "complete";
  let loadedControls = false;
  const lazyMain = new ElementFixture("div", { role: "main" }, "", {
    scrollHeight: 2000,
    clientHeight: 800,
    onScroll: element => {
      if (element.scrollTop > 0 && !loadedControls) {
        loadedControls = true;
        button(lazyMain, "React with Like to Sabina Dahal's post", () => {});
        button(lazyMain, "Comment on Sabina Dahal's post, 1 comment", () => {});
      }
    },
  });
  link(lazyMain, "50", "Sabina Dahal");
  button(lazyMain, "Actions for this post by Sabina Dahal", () => {});
  add(lazyMain, new ElementFixture("a", { href: "/groups/123/posts/1000/" }, "1h"));
  globalThis.document.scrollingElement = lazyMain;
  globalThis.document.querySelectorAll = selector =>
    selector === "[role='dialog']" ? [] :
      selector === "[role='dialog'],[role='article'],article,main,[role='main']" ? [lazyMain] : [];
  const firstScroll = detachedPageFunction("scroll-homepage-feed");
  assert.equal(firstScroll.scrolled, true, "scrolls the feed by measured viewport distance");
  assert.equal(firstScroll.top, 200, "uses a short quarter-viewport step so the feed does not skip posts");
  assert.equal(loadedControls, true, "the scroll exposes controls that were not initially rendered");
  assert.equal(detachedPageFunction("inspect-post").postFound, true, "rescans after scrolling to find the post");
  console.log("PASS: Group Posts scrolls the feed and rescans when Facebook renders post controls lazily.");
}

{
  globalThis.document.location.href = "https://www.facebook.com/groups/123/";
  globalThis.document.readyState = "complete";
  let controlsLoaded = false;
  const postCard = new ElementFixture("div", {}, "", {
    rect: { x: 10, y: 700, width: 600, height: 900 },
    onScrollIntoView: card => {
      card.rect.y = -3;
      if (controlsLoaded) return;
      controlsLoaded = true;
      button(card, "React with Like to Sabina Dahal's post", () => {});
      button(card, "Comment on Sabina Dahal's post, 4 comments", () => {});
    },
  });
  link(postCard, "60", "Sabina Dahal");
  button(postCard, "Actions for this post by Sabina Dahal", () => {});
  add(postCard, new ElementFixture("img", {}, "", { rect: { x: 10, y: 740, width: 600, height: 700 } }));
  const targetedMain = new ElementFixture("main", { role: "main" }).append(postCard);
  globalThis.document.querySelectorAll = selector =>
    selector === "[role='dialog']" ? [] :
      selector === "[role='dialog'],[role='article'],article,main,[role='main']" ? [targetedMain] : [];
  const firstInspect = detachedPageFunction("inspect-post");
  assert.equal(firstInspect.postFound, false, "does not call the post ready before Like and Comment controls exist");
  const targetedScroll = detachedPageFunction("scroll-homepage-feed");
  assert.equal(targetedScroll.scrolled, true, "scrolls the located post card into view");
  assert.equal(controlsLoaded, true, "scrolling the post card exposes its lazy engagement controls");
  assert.equal(detachedPageFunction("inspect-post").postFound, true, "rescans the same post after its controls render");
  console.log("PASS: Group Posts anchors the scroll to the post card when engagement controls have not rendered.");
}

{
  const noAuthorActions = [];
  let groupInspectCalls = 0;
  let completedPathsOnSecondScan = [];
  const noAuthorStream = streamGoogleChromeDmGroupPostRecipients({
    async evaluate(_fn, action, _commentIndex, processedPostUrls) {
      noAuthorActions.push(action);
      if (action === "inspect-post") {
        groupInspectCalls++;
        if (groupInspectCalls > 1) completedPathsOnSecondScan = [...processedPostUrls];
        return {
          pageUrl: "https://www.facebook.com/groups/123/",
          postFound: groupInspectCalls === 1,
          candidates: [],
          ...(groupInspectCalls === 1 ? {} : { done: true }),
        };
      }
      if (action === "open-comments") return { pageUrl: "", postFound: true, candidates: [], clicked: true };
      if (action === "inspect-comments-ready") {
        return {
          pageUrl: "https://www.facebook.com/groups/123/permalink/998/",
          postFound: true,
          candidates: [],
          readyState: "complete",
          commentCount: 0,
          replyCount: 0,
        };
      }
      if (action === "finish-post") {
        return { pageUrl: "", postFound: true, candidates: [], postDialogClosed: true };
      }
      return { pageUrl: "", postFound: true, candidates: [], commentParticipants: [], clicked: false, scrolled: false };
    },
  }, { sourceUrl: "https://www.facebook.com/groups/123/" });
  const noAuthorResult = await noAuthorStream.next();
  assert.equal(noAuthorResult.value?.done, true, "moves past an empty post without requiring a post-author profile");
  assert.ok(noAuthorActions.includes("open-comments"));
  assert.equal(groupInspectCalls, 2, "scans the source post once, then looks for the next post");
  assert.deepEqual(completedPathsOnSecondScan, ["/groups/123/permalink/998/"], "tracks the permalink even when the feed scan did not provide its post URL");
  assert.equal(noAuthorActions.filter(action => action === "open-comments").length, 1, "does not reopen the same post after closing it");
  assert.equal(noAuthorActions.includes("open-likers"), false);
}

{
  const [browserSession, routes, controller, browserPanel] = await Promise.all([
    fs.readFile(new URL("../src/instagram/browserSession.ts", import.meta.url), "utf8"),
    fs.readFile(new URL("../src/routes/instagram.ts", import.meta.url), "utf8"),
    fs.readFile(new URL("../../dannys-bot/src/components/GoogleChromeController.tsx", import.meta.url), "utf8"),
    fs.readFile(new URL("../../dannys-bot/src/components/BrowserPanel.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(browserSession, /sourceType\?: "followers" \| "likes" \| "groupMembers" \| "groupPosts" \| "search"/);
  assert.match(browserSession, /streamGoogleChromeDmGroupPostRecipients/);
  assert.match(routes, /"groupPosts"/);
  assert.match(controller, /name: "Group Posts"/);
  assert.match(controller, /aria-label="Group Posts URL"/);
  assert.match(browserPanel, /name: "Group Posts"/);
  assert.match(browserPanel, /aria-label="Group Posts URL"/);
  assert.match(browserSession, /isGoogleChromeGroupPostsUrl/);
  assert.match(routes, /isGoogleChromeGroupPostsUrl/);
  console.log("PASS: Group Posts is exposed in both Google Chrome settings surfaces and accepted by the Send DMs API.");
}
