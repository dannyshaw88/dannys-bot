import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { transform } from "esbuild";

async function loadBrowserFunctions(sourcePath) {
  const source = await fs.readFile(new URL(sourcePath, import.meta.url), "utf8");
  const { code } = await transform(source, { loader: "ts", format: "esm" });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

class ElementFixture {
  constructor(tagName, attributes = {}, text = "", rect = { x: 10, y: 10, width: 180, height: 24 }) {
    this.tagName = tagName.toUpperCase();
    this.attributes = attributes;
    this.innerText = text;
    this.textContent = text;
    this.children = [];
    this.parentElement = null;
    this.rect = rect;
    this.complete = true;
    this.naturalWidth = 48;
    this.currentSrc = attributes.src ?? "";
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
    return this;
  }

  get href() {
    return this.attributes.href
      ? new URL(this.attributes.href, globalThis.document.location.href).href
      : "";
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  getBoundingClientRect() {
    const { x, y, width, height } = this.rect;
    return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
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
    if (selector === "a[href]") {
      return descendants.filter(element => element.tagName === "A" && element.getAttribute("href"));
    }
    if (selector === "[aria-label]") {
      return descendants.filter(element => element.getAttribute("aria-label"));
    }
    if (selector === "img,image") {
      return descendants.filter(element => element.tagName === "IMG" || element.tagName === "IMAGE");
    }
    return [];
  }
}

globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });

{
  const main = new ElementFixture("main");
  const groupPost = new ElementFixture("div", { role: "article" });
  const groupHeader = new ElementFixture("div");
  const groupName = new ElementFixture("a", { href: "/groups/55/" }, "OnlyFans/Fansly");
  const avaLink = new ElementFixture("a", { href: "/groups/55/user/111/" }, "Ava Lynn");
  const avaAvatar = new ElementFixture("img", { src: "https://scontent.example/ava.jpg" });
  avaLink.append(avaAvatar);
  const avaActions = new ElementFixture(
    "div",
    { role: "button", "aria-label": "Actions for this post by Ava Lynn" },
  );
  groupHeader.append(groupName, avaLink, avaActions);
  const commenter = new ElementFixture("a", { href: "/profile.php?id=333" }, "Unrelated Commenter");
  groupPost.append(groupHeader, commenter);

  const individualPost = new ElementFixture("div", { role: "article" });
  const monicaLink = new ElementFixture("a", { href: "/profile.php?id=222" }, "Monnica Mynx");
  const monicaActions = new ElementFixture(
    "div",
    { role: "button", "aria-label": "Actions for this post by Monnica Mynx" },
  );
  individualPost.append(monicaLink, monicaActions);

  const unresolvedPost = new ElementFixture("div", { role: "article" });
  unresolvedPost.append(
    new ElementFixture("a", { href: "/profile.php?id=444" }, "Different Name"),
    new ElementFixture("div", { "aria-label": "Actions for this post by Missing Link" }),
  );
  main.append(groupPost, individualPost, unresolvedPost);
  globalThis.document = {
    location: { href: "https://www.facebook.com/search/top?q=FANSLY" },
    body: main,
    querySelector: selector => selector.includes("main") ? main : null,
  };
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };

  const { inspectGoogleChromeDmSearchPage } =
    await loadBrowserFunctions("../src/instagram/googleChromeDmSearch.ts");
  const results = inspectGoogleChromeDmSearchPage();
  assert.deepEqual(results.map(row => row.name), ["Ava Lynn", "Monnica Mynx"]);
  assert.deepEqual(results.map(row => row.url), [
    "https://www.facebook.com/profile.php?id=111",
    "https://www.facebook.com/profile.php?id=222",
  ]);
  assert.equal(results[0].photoUrl, "https://scontent.example/ava.jpg");
  assert.equal(results.some(row => row.name === "Unrelated Commenter"), false);
  assert.equal(results.some(row => row.name === "Different Name"), false);
  console.log("PASS: Search collects linked post authors under groups and regular post headings only.");
}

{
  const [browserSession, routes, controller, browserPanel, defaults] = await Promise.all([
    fs.readFile(new URL("../src/instagram/browserSession.ts", import.meta.url), "utf8"),
    fs.readFile(new URL("../src/routes/instagram.ts", import.meta.url), "utf8"),
    fs.readFile(new URL("../../dannys-bot/src/components/GoogleChromeController.tsx", import.meta.url), "utf8"),
    fs.readFile(new URL("../../dannys-bot/src/components/BrowserPanel.tsx", import.meta.url), "utf8"),
    fs.readFile(new URL("../../dannys-bot/src/components/googleChromeSourceDefaults.ts", import.meta.url), "utf8"),
  ]);
  assert.match(browserSession, /sourceType\?: "followers" \| "likes" \| "groupMembers" \| "groupPosts" \| "search"/);
  assert.match(browserSession, /sourceType === "search"\s*\?\s*collectSearchProfiles/);
  assert.match(routes, /new Set\(\["followers", "likes", "groupMembers", "groupPosts", "search"\]\)/);
  assert.match(controller, /name: "Search"/);
  assert.match(browserPanel, /name: "Search"/);
  assert.match(controller, /Search URL/);
  assert.match(browserPanel, /Search URL/);
  assert.match(defaults, /facebook\.com\/search\/top\?q=FANSLY&filters=/);
  console.log("PASS: Search is selectable in both Google Chrome settings and accepted by the run API.");
}
