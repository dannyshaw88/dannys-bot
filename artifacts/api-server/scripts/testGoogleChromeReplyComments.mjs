import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { transform } from "esbuild";
import puppeteer from "puppeteer";

const sourcePath = new URL("../src/instagram/googleChromeReplyComments.ts", import.meta.url);
const source = await fs.readFile(sourcePath, "utf8");
const { code } = await transform(source, { loader: "ts", format: "esm" });
const module = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const { inspectGoogleChromeReplyCommentsPage, runGoogleChromeReplyComments } = module;

const schedulerSourcePath = new URL("../src/instagram/googleChromeDmScheduler.ts", import.meta.url);
const schedulerSource = await fs.readFile(schedulerSourcePath, "utf8");
const { code: schedulerCode } = await transform(schedulerSource, { loader: "ts", format: "esm" });
const schedulerModule = await import(`data:text/javascript;base64,${Buffer.from(schedulerCode).toString("base64")}`);
const { prepareGoogleChromeDmRepeatBody, updateGoogleChromeReplyRefreshSetting } = schedulerModule;
const replyRepeatBody = {
  toolType: "reply-comments",
  refreshEachExecution: true,
  continueWhereLeftOff: true,
  processedUrls: ["old-post"],
  startIndex: 8,
  nextIndex: 9,
};
assert.deepEqual(prepareGoogleChromeDmRepeatBody(replyRepeatBody), {
  ...replyRepeatBody,
  continueWhereLeftOff: false,
  processedUrls: [],
  startIndex: 0,
  nextIndex: 0,
});
assert.equal(prepareGoogleChromeDmRepeatBody({
  ...replyRepeatBody,
  refreshEachExecution: false,
}), null);
const mixedRepeatBody = {
  toolType: "universal",
  tasks: [
    { toolType: "send-dms", startIndex: 4 },
    replyRepeatBody,
  ],
};
assert.deepEqual(prepareGoogleChromeDmRepeatBody(mixedRepeatBody)?.tasks, [
  mixedRepeatBody.tasks[0],
  {
    ...replyRepeatBody,
    continueWhereLeftOff: false,
    processedUrls: [],
    startIndex: 0,
    nextIndex: 0,
  },
]);
const disabledMixedBody = updateGoogleChromeReplyRefreshSetting(mixedRepeatBody, false);
assert.deepEqual(
  prepareGoogleChromeDmRepeatBody(disabledMixedBody)?.tasks,
  [mixedRepeatBody.tasks[0]],
);

const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH ||
  execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.setContent(`
    <script>
      window.wheelCount = 0;
      window.addEventListener("wheel", () => { window.wheelCount++; });
    </script>
    <main>
      <article role="article" data-post="first">
        <a href="https://www.facebook.com/groups/321/permalink/543/">First post</a>
        <button id="first-target">View more comments</button>
      </article>
      <div aria-hidden="true" style="height: 1200px"></div>
      <article role="article" data-post="second">
        <a href="https://www.facebook.com/groups/321/permalink/544/">Second post</a>
        <button id="second-target">View more answers</button>
      </article>
      <article role="article" data-post="ignored">
        <a href="https://www.facebook.com/groups/321/permalink/545/">No comments control</a>
        <button>Share</button>
      </article>
    </main>
    <script>
      window.openedPosts = [];
      window.replySendClicks = 0;
      window.gifClicks = 0;
      const postText = post => post.dataset.post === "first" ? "First post" : "Second post";
      const addDialog = post => {
        const dialog = document.createElement("section");
        dialog.setAttribute("role", "dialog");
        dialog.style.cssText = "position:fixed;top:20px;left:20px;z-index:999;background:white";
        dialog.innerHTML = "<h2>Author's Post</h2><button aria-label='Close'>×</button>";
        const mainComposer = document.createElement("div");
        mainComposer.setAttribute("contenteditable", "true");
        mainComposer.setAttribute("role", "textbox");
        mainComposer.setAttribute("aria-label", "Comment as Test User");
        dialog.append(mainComposer);
        const names = post.dataset.post === "first"
          ? [
              { name: "Saved Person", id: "11" },
              { name: "New Person", id: "12" },
              { name: "Daniel Shaw", id: "14", selfAttribution: true },
            ]
          : [{ name: "New Person", id: "12" }];
        for (const person of names) {
          const row = document.createElement("div");
          row.setAttribute("role", "article");
          row.dataset.author = person.name;
          const author = document.createElement("a");
          author.href = "/profile.php?id=" + person.id;
          author.innerText = person.name;
          if (person.selfAttribution) {
            const selfMarker = document.createElement("span");
            selfMarker.innerText = "Commented on by Daniel Shaw";
            row.append(selfMarker);
          }
          const reply = document.createElement("button");
          reply.innerText = "Reply";
          reply.addEventListener("click", () => {
            const editor = document.createElement("div");
            editor.setAttribute("contenteditable", "true");
            editor.setAttribute("role", "textbox");
            editor.setAttribute("aria-label", "Write a reply");
            editor.innerText = person.name;
            const composer = document.createElement("div");
            const emoji = document.createElement("button");
            emoji.setAttribute("aria-label", "Emoji");
            emoji.style.cssText = "width:24px;height:24px;color:#65676b";
            const gif = document.createElement("button");
            gif.setAttribute("aria-label", "GIF");
            gif.style.cssText = "width:24px;height:24px;color:#0866ff";
            gif.addEventListener("click", () => { window.gifClicks++; });
            const send = document.createElement("div");
            send.setAttribute("role", "button");
            send.setAttribute("tabindex", "0");
            send.style.cssText = "width:24px;height:24px;color:#0866ff";
            send.innerHTML = "<svg width='20' height='20' viewBox='0 0 20 20'><path d='M2 10L18 2L13 18L9 12Z' fill='currentColor'></path></svg>";
            send.addEventListener("click", () => {
              window.replySendClicks++;
              const published = document.createElement("p");
              published.innerText = editor.innerText;
              dialog.append(published);
              composer.remove();
            });
            composer.append(editor, emoji, gif, send);
            row.after(composer);
            editor.focus();
          });
          row.append(author, reply);
          if (post.dataset.post === "first" && person.name === "New Person") {
            const moreReplies = document.createElement("button");
            moreReplies.innerText = "View 1 reply";
            moreReplies.addEventListener("click", () => {
              moreReplies.remove();
              const nested = document.createElement("div");
              nested.setAttribute("role", "article");
              const nestedAuthor = document.createElement("a");
              nestedAuthor.href = "/profile.php?id=13";
              nestedAuthor.innerText = "Nested Person";
              const nestedReply = document.createElement("button");
              nestedReply.innerText = "Reply";
              nestedReply.addEventListener("click", () => {
                const editor = document.createElement("div");
                editor.setAttribute("contenteditable", "true");
                editor.setAttribute("role", "textbox");
                editor.innerText = nestedAuthor.innerText;
                const composer = document.createElement("div");
                const emoji = document.createElement("button");
                emoji.setAttribute("aria-label", "Emoji");
                emoji.style.cssText = "width:24px;height:24px;color:#65676b";
                const gif = document.createElement("button");
                gif.setAttribute("aria-label", "GIF");
                gif.style.cssText = "width:24px;height:24px;color:#0866ff";
                gif.addEventListener("click", () => { window.gifClicks++; });
                const send = document.createElement("div");
                send.setAttribute("role", "button");
                send.setAttribute("tabindex", "0");
                send.style.cssText = "width:24px;height:24px;color:#0866ff";
                send.innerHTML = "<svg width='20' height='20' viewBox='0 0 20 20'><path d='M2 10L18 2L13 18L9 12Z' fill='currentColor'></path></svg>";
                send.addEventListener("click", () => {
                  window.replySendClicks++;
                  const published = document.createElement("p");
                  published.innerText = editor.innerText;
                  dialog.append(published);
                  composer.remove();
                });
                composer.append(editor, emoji, gif, send);
                nested.after(composer);
                editor.focus();
              });
              nested.append(nestedAuthor, nestedReply);
              row.append(nested);
            });
            row.append(moreReplies);
          }
          dialog.append(row);
        }
        dialog.querySelector("button[aria-label='Close']").addEventListener("click", () => dialog.remove());
        document.body.append(dialog);
      };
      for (const target of [document.querySelector("#first-target"), document.querySelector("#second-target")]) {
        target.addEventListener("click", () => {
          const post = target.closest("article");
          window.openedPosts.push(post.dataset.post);
          target.remove();
          addDialog(post);
        });
      }
    </script>
  `);
  const replied = [];
  const logs = [];
  let result;
  try {
    result = await runGoogleChromeReplyComments({
      evaluate: (fn, action, args) => page.evaluate(fn, action, args),
      goto: async () => {},
      url: () => "https://www.facebook.com/groups/321/",
      keyboard: page.keyboard,
      mouse: page.mouse,
    }, {
      sources: [{
        type: "groupPosts",
        name: "Group Posts",
        url: "https://www.facebook.com/groups/321/",
        messages: ["Thanks for sharing this."],
      }],
      amount: 5,
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipAlreadyReplied: true,
      alreadyRepliedAuthors: [{
        name: "Saved Person",
        profileUrl: "https://www.facebook.com/profile.php?id=11",
      }],
      continueWhereLeftOff: true,
      onReplied: author => replied.push(author),
      onLog: message => logs.push(message),
    });
  } catch (error) {
    console.error(logs.join("\n"));
    throw error;
  }

  assert.equal(result.sent, 2, "the new commenter and their expanded reply should receive a reply");
  assert.equal(await page.evaluate(() => window.replySendClicks), 2,
    "the visible blue send arrow is clicked exactly once for each reply");
  assert.equal(await page.evaluate(() => window.gifClicks), 0,
    "the nearby blue GIF control is never mistaken for the send arrow");
  assert.equal(result.skipped, 3, "saved history, the current account, and the duplicate author on the next post should be skipped");
  assert.deepEqual(replied.map(author => author.name), ["New Person", "Nested Person"], "only confirmed replies are added to saved history");
  assert.ok(logs.some(message => message.includes("skipped Daniel Shaw; Facebook marked this comment as authored by the current account")),
    "Facebook's own-comment attribution prevents replies to the current account");
  assert.deepEqual(await page.evaluate(() => window.openedPosts), ["first", "second"], "only posts with a View more control open");
  assert.equal(await page.$("[role='dialog']"), null, "the post dialog closes after comment processing");
  assert.equal(result.processedUrls.length, 2, "fully exhausted eligible posts are checkpointed");
  assert.ok(result.scrollPasses > 0, "the feed is scrolled to reach a post below the initial viewport");
  const wheelCount = await page.evaluate(() => window.wheelCount);
  assert.ok(wheelCount > 0, "feed scrolling dispatches native mouse-wheel input");
  assert.equal(
    wheelCount,
    logs.filter(message => message.includes("one mouse-wheel scroll moved Group Posts to find more eligible posts")).length,
    "each confirmed feed-scroll log corresponds to exactly one wheel input",
  );

  await page.setContent(`
    <main>
      <article role="article">
        <a href="https://www.facebook.com/groups/321/permalink/999/">Unsent reply test post</a>
        <button id="unsent-target">View more comments</button>
      </article>
    </main>
    <script>
      window.replyTriggerClicks = 0;
      document.querySelector("#unsent-target").addEventListener("click", () => {
        const dialog = document.createElement("section");
        dialog.setAttribute("role", "dialog");
        dialog.style.cssText = "position:fixed;top:20px;left:20px;z-index:999;background:white";
        dialog.innerHTML = "<h2>Unsent reply test Post</h2><button aria-label='Close'>×</button>";
        const mainComposer = document.createElement("div");
        mainComposer.setAttribute("contenteditable", "true");
        mainComposer.setAttribute("role", "textbox");
        mainComposer.setAttribute("aria-label", "Comment as Test User");
        dialog.append(mainComposer);
        const row = document.createElement("div");
        row.setAttribute("role", "article");
        const author = document.createElement("a");
        author.href = "/profile.php?id=99";
        author.innerText = "Unsent Reply Author";
        const reply = document.createElement("button");
        reply.innerText = "Reply";
        reply.addEventListener("click", () => {
          window.replyTriggerClicks++;
          const editor = document.createElement("div");
          editor.setAttribute("contenteditable", "true");
          editor.setAttribute("role", "textbox");
          editor.setAttribute("aria-label", "Write a reply");
          editor.innerText = author.innerText;
          const composer = document.createElement("div");
          composer.append(editor);
          row.after(composer);
          editor.focus();
        });
        row.append(author, reply);
        dialog.append(row);
        document.body.append(dialog);
      });
    </script>
  `);
  let unsentReplyError;
  try {
    await runGoogleChromeReplyComments({
      evaluate: (fn, action, args) => page.evaluate(fn, action, args),
      goto: async () => {},
      url: () => "https://www.facebook.com/groups/321/",
      keyboard: page.keyboard,
      mouse: page.mouse,
    }, {
      sources: [{
        type: "groupPosts",
        name: "Group Posts",
        url: "https://www.facebook.com/groups/321/",
        messages: ["This must remain an unsent draft."],
      }],
      amount: 1,
      delayMinSeconds: 0,
      delayMaxSeconds: 0,
      skipAlreadyReplied: false,
      continueWhereLeftOff: false,
      onLog: () => {},
    });
  } catch (error) {
    unsentReplyError = error;
  }
  assert.ok(unsentReplyError instanceof Error, "a composer without a submit button fails explicitly");
  assert.match(unsentReplyError.message, /did not expose a unique submit control/i,
    "the actual submit-control failure remains visible");
  assert.match(unsentReplyError.message, /cleanup also failed: Facebook still has an unsent reply draft/i,
    "cleanup reports why it left the unsent draft open");
  assert.equal(await page.evaluate(() => window.replyTriggerClicks), 1,
    "the original Reply trigger is not clicked again as if it submitted the reply");
  assert.notEqual(await page.$("[role='dialog']"), null,
    "the post is left open instead of discarding an unsubmitted reply draft");

  await page.setContent(`
    <article role="article">
      <a href="https://www.facebook.com/groups/321/permalink/1000/">Scroll target post</a>
      <button id="scroll-target">View more comments</button>
    </article>
    <script>
      window.replySendClicks = 0;
      window.gifClicks = 0;
      window.focusScrollTop = 0;
      window.scrollTopAtSend = 0;
      document.querySelector("#scroll-target").addEventListener("click", () => {
        const dialog = document.createElement("section");
        dialog.setAttribute("role", "dialog");
        dialog.style.cssText = "position:fixed;top:20px;left:20px;width:600px;height:260px;overflow:auto;background:white";
        dialog.innerHTML = "<div style='position:sticky;top:0;background:white'><h2>Scroll Target Post</h2><button aria-label='Close'>×</button></div>";
        const mainComposer = document.createElement("div");
        mainComposer.setAttribute("contenteditable", "true");
        mainComposer.setAttribute("role", "textbox");
        mainComposer.setAttribute("aria-label", "Comment as Test User");
        const row = document.createElement("div");
        row.setAttribute("role", "article");
        const author = document.createElement("a");
        author.href = "/profile.php?id=21";
        author.innerText = "Scroll Test Person";
        const reply = document.createElement("button");
        reply.innerText = "Reply";
        reply.addEventListener("click", () => {
          const editor = document.createElement("div");
          editor.setAttribute("contenteditable", "true");
          editor.setAttribute("role", "textbox");
          editor.setAttribute("aria-label", "Write a reply");
          editor.innerText = author.innerText;
          editor.addEventListener("focus", () => {
            requestAnimationFrame(() => { window.focusScrollTop = dialog.scrollTop; });
          }, { once: true });
          const composer = document.createElement("div");
          const gif = document.createElement("button");
          gif.setAttribute("aria-label", "GIF");
          gif.style.cssText = "width:24px;height:24px;color:#0866ff";
          gif.addEventListener("click", () => { window.gifClicks++; });
          const spacerInsideComposer = document.createElement("div");
          spacerInsideComposer.style.height = "400px";
          const send = document.createElement("div");
          send.setAttribute("role", "button");
          send.setAttribute("tabindex", "0");
          send.style.cssText = "width:24px;height:24px;color:#0866ff";
          send.innerHTML = "<svg width='20' height='20' viewBox='0 0 20 20'><path d='M2 10L18 2L13 18L9 12Z' fill='currentColor'></path></svg>";
          send.addEventListener("click", () => {
            window.replySendClicks++;
            window.scrollTopAtSend = dialog.scrollTop;
            const published = document.createElement("p");
            published.innerText = editor.innerText;
            dialog.append(published);
            composer.remove();
          });
          composer.append(editor, gif, spacerInsideComposer, send);
          row.after(composer);
          editor.focus();
        });
        row.append(author, reply);
        dialog.append(mainComposer, row);
        dialog.querySelector("button[aria-label='Close']").addEventListener("click", () => dialog.remove());
        document.body.append(dialog);
      });
    </script>
  `);
  const scrolledResult = await runGoogleChromeReplyComments({
    evaluate: (fn, action, args) => page.evaluate(fn, action, args),
    goto: async () => {},
    url: () => "https://www.facebook.com/groups/321/",
    keyboard: page.keyboard,
    mouse: page.mouse,
  }, {
    sources: [{
      type: "groupPosts",
      name: "Group Posts",
      url: "https://www.facebook.com/groups/321/",
      messages: ["The send control must be visible before clicking."],
    }],
    amount: 1,
    delayMinSeconds: 0,
    delayMaxSeconds: 0,
    skipAlreadyReplied: false,
    continueWhereLeftOff: false,
    onLog: () => {},
  });
  assert.equal(scrolledResult.sent, 1, "a reply submits after its send arrow is scrolled into view");
  assert.equal(await page.evaluate(() => window.replySendClicks), 1,
    "the exposed blue send arrow receives the single click");
  assert.equal(await page.evaluate(() => window.gifClicks), 0,
    "the adjacent blue GIF button does not receive the click");
  assert.ok(await page.evaluate(() => window.scrollTopAtSend > window.focusScrollTop),
    "the active composer scrolls farther after focus to expose the send button");

  await page.setContent(`
    <aside><p>Thanks for sharing your post.</p></aside>
    <main>
      <article role="article" data-post="alice-first">
        <h3>Alice Example's post</h3>
        <a href="/profile.php?id=41">Alice Example</a>
        <div class="post-body">A unique first post from Alice.</div>
        <div role="button" aria-label="Comment on Alice Example's post, 1 comment">1</div>
        <div role="article" class="existing-comment">
          <a href="/profile.php?id=51">Commenter One</a>
          <button>Reply</button>
        </div>
      </article>
      <article role="article" data-post="alice-second">
        <h3>Alice Example's post</h3>
        <a href="/profile.php?id=41">Alice Example</a>
        <div class="post-body">A unique second post from Alice.</div>
        <div role="button" aria-label="Comment on Alice Example's post, 1 comment">1</div>
      </article>
      <article role="article" data-post="bob-post">
        <h3>Bob Example's post</h3>
        <a href="/profile.php?id=42">Bob Example</a>
        <div class="post-body">A unique post from Bob.</div>
        <div role="button" aria-label="Comment on Bob Example's post, 1 comment">1</div>
      </article>
    </main>
    <script>
      window.onlyAuthorsOpened = [];
      window.topLevelCommentClicks = 0;
      window.replyButtonClicks = 0;
      const addTopLevelComposer = post => {
        const composer = document.createElement("div");
        composer.setAttribute("data-composer", "top-level");
        const editor = document.createElement("div");
        editor.setAttribute("contenteditable", "true");
        editor.setAttribute("role", "textbox");
        editor.setAttribute("aria-label", "Comment as Test User");
        editor.style.cssText = "display:block;min-height:24px";
        const submit = document.createElement("button");
        submit.innerText = "Comment";
        submit.style.cssText = "display:inline-block;background:rgb(24,119,242);min-width:72px;min-height:28px";
        submit.addEventListener("click", () => {
          window.topLevelCommentClicks++;
          if (post.dataset.post === "bob-post") {
            post.querySelector(":scope > [role='button']")
              .setAttribute("aria-label", "Comment on Bob Example's post, 2 comments");
          } else {
            const published = document.createElement("div");
            published.setAttribute("role", "article");
            published.innerText = editor.innerText;
            document.body.append(published);
          }
          editor.innerText = "";
        });
        composer.append(editor, submit);
        post.append(composer);
      };
      for (const button of document.querySelectorAll("main article > [role='button']")) {
        button.addEventListener("click", () => {
          const post = button.closest("article");
          window.onlyAuthorsOpened.push(post.dataset.post);
          addTopLevelComposer(post);
        });
      }
      for (const button of document.querySelectorAll(".existing-comment button")) {
        button.addEventListener("click", () => { window.replyButtonClicks++; });
      }
    </script>
  `);
  const authorHistory = [];
  let detachFirstScanRead = true;
  let detachFirstPostConfirmationRead = true;
  const authorOnlyResult = await runGoogleChromeReplyComments({
    evaluate: (fn, action, args) => {
      if (action === "find-target-post" && detachFirstScanRead) {
        detachFirstScanRead = false;
        throw new Error("Execution context was destroyed");
      }
      if (action === "inspect-post-comment-confirmation" && detachFirstPostConfirmationRead) {
        detachFirstPostConfirmationRead = false;
        throw new Error("Attempted to use detached Frame 'test-frame'");
      }
      return page.evaluate(fn, action, args);
    },
    goto: async () => {},
    url: () => "https://www.facebook.com/groups/321/",
    keyboard: page.keyboard,
    mouse: page.mouse,
  }, {
    sources: [{
      type: "groupPosts",
      name: "Group Posts",
      url: "https://www.facebook.com/groups/321/",
      messages: ["Thanks for sharing your post."],
      onlyAuthors: true,
    }],
    amount: 5,
    delayMinSeconds: 0,
    delayMaxSeconds: 0,
    skipAlreadyReplied: false,
    continueWhereLeftOff: false,
    onReplied: author => authorHistory.push(author),
    onLog: () => {},
  });
  assert.equal(authorOnlyResult.sent, 2,
    "Only Authors comments once on each unique post author");
  const finalOnlyAuthorsScan = await page.evaluate(
    inspectGoogleChromeReplyCommentsPage,
    "find-target-post",
    {
      sourceUrl: "https://www.facebook.com/groups/321/",
      processedPostKeys: authorOnlyResult.processedUrls,
      onlyAuthors: true,
    },
  );
  assert.deepEqual(finalOnlyAuthorsScan.authorScan, {
    visibleCommentButtons: 5,
    postLabeledCommentButtons: 3,
    safelyMatchedAuthors: 3,
  }, "Only Authors diagnostics distinguish visible Comment controls from safely matched post authors");
  assert.equal(authorOnlyResult.skipped, 1,
    "another post by the already-commented author is skipped even when Skip already replied is off");
  assert.deepEqual(authorHistory.map(author => author.name), ["Alice Example", "Bob Example"],
    "only confirmed post authors are added to replied-user history");
  assert.deepEqual(await page.evaluate(() => window.onlyAuthorsOpened), ["alice-first", "bob-post"],
    "the duplicate author's second post is not opened");
  assert.equal(await page.evaluate(() => window.topLevelCommentClicks), 2,
    "Only Authors submits only top-level post comments");
  assert.equal(await page.evaluate(() => window.replyButtonClicks), 0,
    "Only Authors never opens or submits a comment reply");
  assert.deepEqual(
    await page.$$eval("[data-composer='top-level'] [contenteditable='true']", editors =>
      editors.map(editor => editor.textContent),
    ),
    ["", ""],
    "each inline top-level composer is cleared after its comment is confirmed");

  await page.setContent(`
    <article role="article">
      <h3>Alice Example's post</h3>
      <a href="/profile.php?id=41">Alice Example</a>
      <div class="post-body">Another unique Alice post.</div>
      <div role="button" aria-label="Comment on Alice Example's post, 2 comments">2</div>
    </article>
    <script>
      window.savedAuthorOpened = false;
      document.querySelector("article > [role='button']").addEventListener("click", () => {
        window.savedAuthorOpened = true;
      });
    </script>
  `);
  const savedAuthorResult = await runGoogleChromeReplyComments({
    evaluate: (fn, action, args) => page.evaluate(fn, action, args),
    goto: async () => {},
    url: () => "https://www.facebook.com/groups/321/",
    keyboard: page.keyboard,
    mouse: page.mouse,
  }, {
    sources: [{
      type: "groupPosts",
      name: "Group Posts",
      url: "https://www.facebook.com/groups/321/",
      messages: ["This must not be duplicated."],
      onlyAuthors: true,
    }],
    amount: 1,
    delayMinSeconds: 0,
    delayMaxSeconds: 0,
    skipAlreadyReplied: false,
    alreadyRepliedAuthors: [{
      name: "Alice Example",
      profileUrl: "https://www.facebook.com/profile.php?id=41",
    }],
    continueWhereLeftOff: false,
    onLog: () => {},
  });
  assert.equal(savedAuthorResult.sent, 0,
    "Only Authors always respects persisted replied-author history");
  assert.equal(savedAuthorResult.skipped, 1,
    "a previously replied-to post author is skipped independently of the generic history toggle");
  assert.equal(await page.evaluate(() => window.savedAuthorOpened), false,
    "a post from a previously replied-to author is skipped before opening");

  console.log("Google Chrome Reply to Comments fixture passed.");
} finally {
  await browser.close();
}
