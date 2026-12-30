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
    <main>
      <article role="article" data-post="first">
        <a href="https://www.facebook.com/groups/321/permalink/543/">First post</a>
        <button id="first-target">View more comments</button>
      </article>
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
      const postText = post => post.dataset.post === "first" ? "First post" : "Second post";
      const addDialog = post => {
        const dialog = document.createElement("section");
        dialog.setAttribute("role", "dialog");
        dialog.innerHTML = "<h2>Author's Post</h2><button aria-label='Close'>×</button>";
        const names = post.dataset.post === "first"
          ? [{ name: "Saved Person", id: "11" }, { name: "New Person", id: "12" }]
          : [{ name: "New Person", id: "12" }];
        for (const person of names) {
          const row = document.createElement("div");
          row.setAttribute("role", "article");
          row.dataset.author = person.name;
          const author = document.createElement("a");
          author.href = "/profile.php?id=" + person.id;
          author.innerText = person.name;
          const reply = document.createElement("button");
          reply.innerText = "Reply";
          reply.addEventListener("click", () => {
            const editor = document.createElement("div");
            editor.setAttribute("contenteditable", "true");
            editor.setAttribute("role", "textbox");
            editor.setAttribute("aria-label", "Write a reply");
            const send = document.createElement("button");
            send.innerText = "Send";
            send.addEventListener("click", () => {
              const published = document.createElement("p");
              published.innerText = editor.innerText;
              row.append(published);
              editor.remove();
              send.remove();
            });
            row.append(editor, send);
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
                const send = document.createElement("button");
                send.innerText = "Send";
                send.addEventListener("click", () => {
                  const published = document.createElement("p");
                  published.innerText = editor.innerText;
                  nested.append(published);
                  editor.remove();
                  send.remove();
                });
                nested.append(editor, send);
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
  const result = await runGoogleChromeReplyComments({
    evaluate: (fn, action, args) => page.evaluate(fn, action, args),
    goto: async () => {},
    url: () => "https://www.facebook.com/groups/321/",
    keyboard: page.keyboard,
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
  });

  assert.equal(result.sent, 2, "the new commenter and their expanded reply should receive a reply");
  assert.equal(result.skipped, 2, "saved history and the duplicate author on the next post should both be skipped");
  assert.deepEqual(replied.map(author => author.name), ["New Person", "Nested Person"], "only confirmed replies are added to saved history");
  assert.deepEqual(await page.evaluate(() => window.openedPosts), ["first", "second"], "only posts with a View more control open");
  assert.equal(await page.$("[role='dialog']"), null, "the post dialog closes after comment processing");
  assert.equal(result.processedUrls.length, 2, "fully exhausted eligible posts are checkpointed");
  console.log("Google Chrome Reply to Comments fixture passed.");
} finally {
  await browser.close();
}
