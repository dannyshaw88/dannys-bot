import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { transform } from "esbuild";

async function loadBrowserFunctions(sourcePath) {
  const source = await fs.readFile(new URL(sourcePath, import.meta.url), "utf8");
  const { code } = await transform(source, { loader: "ts", format: "esm" });
  return import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
}

class ElementFixture {
  constructor(tagName, attributes = {}, text = "", rect = { x: 10, y: 10, width: 200, height: 40 }) {
    this.tagName = tagName.toUpperCase();
    this.attributes = attributes;
    this.innerText = text;
    this.textContent = text;
    this.className = attributes.class ?? "";
    this.id = attributes.id ?? "";
    this.children = [];
    this.parentElement = null;
    this.rect = rect;
    this.complete = true;
    this.naturalWidth = 60;
    this.currentSrc = attributes.src ?? "";
    this.value = attributes.value ?? "";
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

  closest(selector) {
    for (let node = this; node; node = node.parentElement) {
      if (selector === "[role='listitem']" && node.getAttribute("role") === "listitem") return node;
    }
    return null;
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
    if (selector === "img,image") {
      return descendants.filter(element => element.tagName === "IMG" || element.tagName === "IMAGE");
    }
    if (selector === "*") return descendants;
    if (selector.includes("h1") && selector.includes("[role='heading']")) {
      return descendants.filter(element =>
        /^H[1-6]$/.test(element.tagName) || element.getAttribute("role") === "heading",
      );
    }
    return [];
  }
}

globalThis.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1", overflowY: "visible" });

{
  const oldList = new ElementFixture("div", { role: "list" });
  oldList.append(
    new ElementFixture("div", { role: "listitem" }).append(
      new ElementFixture("a", { href: "/groups/123/user/1000/" }, "Older member"),
    ),
  );
  const heading = new ElementFixture("h2", { role: "heading" }, "New to the group");
  const headingWrap = new ElementFixture("div").append(heading);
  const newList = new ElementFixture("div", { role: "list" });
  const memberRow = new ElementFixture("div", { role: "listitem" });
  const avatarLink = new ElementFixture("a", {
    href: "/groups/123/user/2000/",
    "aria-label": "Fixture New Member",
    "aria-hidden": "true",
  });
  const nameLink = new ElementFixture("a", { href: "/groups/123/user/2000/" }, "Fixture New Member");
  memberRow.append(
    avatarLink,
    nameLink,
    new ElementFixture("image", { "xlink:href": "https://scontent.example/member.jpg" }),
  );
  newList.append(memberRow);
  const newSection = new ElementFixture("section").append(headingWrap, newList);
  const main = new ElementFixture("main").append(oldList, newSection);
  globalThis.document = {
    location: { href: "https://www.facebook.com/groups/123/members" },
    querySelectorAll: selector => selector.includes("h1") && selector.includes("[role='heading']")
      ? [heading]
      : [],
  };
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };

  const { inspectGoogleChromeDmGroupMembersPage } =
    await loadBrowserFunctions("../src/instagram/googleChromeDmGroupMembers.ts");
  memberRow.rect = { x: 10, y: 900, width: 300, height: 80 };
  avatarLink.rect = { x: 10, y: 900, width: 40, height: 40 };
  nameLink.rect = { x: 60, y: 900, width: 150, height: 30 };
  const offscreenSnapshot = inspectGoogleChromeDmGroupMembersPage();
  assert.equal(offscreenSnapshot.headingFound, true);
  assert.equal(offscreenSnapshot.members.length, 0, "offscreen rows are not consumed before the tool scrolls to them");
  memberRow.rect = { x: 10, y: 10, width: 300, height: 80 };
  avatarLink.rect = { x: 10, y: 10, width: 40, height: 40 };
  nameLink.rect = { x: 60, y: 10, width: 150, height: 30 };
  const snapshot = inspectGoogleChromeDmGroupMembersPage();
  assert.equal(snapshot.headingFound, true);
  assert.equal(snapshot.sectionFound, true);
  assert.equal(snapshot.members.length, 1, "the scan must not collect users from the Members list above");
  assert.equal(snapshot.matchingMembers, 1, "duplicate profile links count as one unique group member");
  assert.equal(snapshot.members[0].name, "Fixture New Member");
  assert.equal(snapshot.members[0].url, "https://www.facebook.com/groups/123/user/2000/");
  assert.equal(snapshot.members[0].photoUrl, "https://scontent.example/member.jpg");
  assert.equal(snapshot.matchingLinks, 2, "duplicate avatar/name links resolve to one member");
  console.log("PASS: Group Members scanning stays under “New to the group” and deduplicates Facebook rows.");
}

{
  const root = { scrollTop: 0, scrollHeight: 2000, clientHeight: 800 };
  globalThis.document = {
    scrollingElement: root,
    documentElement: root,
    querySelectorAll: () => [],
  };
  globalThis.window = {
    innerHeight: 800,
    scrollY: 0,
    scrollTo(_x, y) {
      root.scrollTop = y;
      this.scrollY = y;
    },
  };
  const { scrollGoogleChromeDmGroupMembersPage } =
    await loadBrowserFunctions("../src/instagram/googleChromeDmGroupMembers.ts");
  const result = scrollGoogleChromeDmGroupMembersPage();
  assert.equal(result.scrolled, true);
  assert.equal(result.target, "page");
  assert.equal(result.top, 624);
  console.log("PASS: Group Members search advances the page by a bounded viewport step.");
}

{
  const root = { scrollTop: 0, scrollHeight: 800, clientHeight: 800 };
  const nestedList = {
    scrollTop: 0,
    scrollHeight: 1800,
    clientHeight: 600,
    getBoundingClientRect: () => ({ x: 10, y: 10, width: 500, height: 600, right: 510, bottom: 610 }),
  };
  globalThis.document = {
    scrollingElement: root,
    documentElement: root,
    querySelectorAll: selector => selector === "*" ? [nestedList] : [],
  };
  globalThis.window = { innerHeight: 800, scrollY: 0, scrollTo() {} };
  globalThis.getComputedStyle = element => ({
    overflowY: element === nestedList ? "auto" : "visible",
  });
  const { scrollGoogleChromeDmGroupMembersPage } =
    await loadBrowserFunctions("../src/instagram/googleChromeDmGroupMembers.ts");
  const result = scrollGoogleChromeDmGroupMembersPage();
  assert.equal(result.scrolled, true);
  assert.equal(result.target, "nested-list", "Group Members must advance its inner list after the page ends");
  assert.equal(result.top, 468);
  console.log("PASS: Group Members scanning advances its nested lazy-loaded member list.");
}

{
  const browserSession = await fs.readFile(
    new URL("../src/instagram/browserSession.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    browserSession,
    /const scrollSourceList = async \(\) => sourceType === "groupMembers"\s*\? session\.page\.evaluate\(scrollGoogleChromeDmGroupMembersPage\)\s*:\s*session\.page\.evaluate\(scrollGoogleChromeDmFollowers\)/,
    "source scrolling must select the Group Members-specific scroller when that source is active",
  );
  assert.equal(
    (browserSession.match(/session\.page\.evaluate\(scrollGoogleChromeDmFollowers\)/g) ?? []).length,
    1,
    "the generic Followers scroller should only be called by the source-aware selector",
  );
  assert.ok(
    (browserSession.match(/await scrollSourceList\(\)/g) ?? []).length >= 3,
    "saved-position restore, normal scanning, and list-end probes must share source-aware scrolling",
  );
  console.log("PASS: saved-position restore, Group Members scanning, and exhaustion probes share source-aware scrolling.");
}

{
  const heading = new ElementFixture("h2", { role: "heading" }, "Page heading");
  const link = new ElementFixture(
    "a",
    { href: "/groups/123/user/2000/?access_token=private", "aria-label": "Visible link" },
    "Visible link",
  );
  const input = new ElementFixture("input", {
    type: "password",
    value: "private-input-value",
    "aria-label": "Password",
  }, "private-input-value");
  const textarea = new ElementFixture("textarea", { "aria-label": "Private notes" }, "private textarea contents");
  globalThis.document = {
    location: { href: "https://www.facebook.com/groups/123/members?access_token=private" },
    title: "Fixture page",
    readyState: "complete",
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    querySelectorAll: () => [heading, link, input, textarea],
  };
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  const { inspectGoogleChromePageStructure } =
    await loadBrowserFunctions("../src/instagram/googleChromePageInspector.ts");
  const snapshot = inspectGoogleChromePageStructure();
  const serialized = JSON.stringify(snapshot);
  assert.equal(snapshot.title, "Fixture page");
  assert.equal(snapshot.capturedNodes, 4);
  assert.equal(snapshot.url, "https://www.facebook.com/groups/123/members");
  assert.equal(snapshot.nodes[1].href, "https://www.facebook.com/groups/123/user/2000/");
  assert.equal(snapshot.nodes[2].text, undefined, "input display text is omitted");
  assert.equal(snapshot.nodes[3].text, undefined, "textarea contents are omitted");
  assert.equal(serialized.includes("private-input-value"), false, "form values are omitted");
  assert.equal(serialized.includes("private textarea contents"), false, "textarea contents are omitted");
  assert.equal(serialized.includes("access_token"), false, "URL query strings are omitted");
  console.log("PASS: Page inspection captures visible structure without form values or URL query strings.");
}
