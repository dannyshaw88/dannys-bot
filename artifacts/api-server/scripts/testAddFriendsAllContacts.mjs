import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

process.env.EQUINOX_DATA_DIR = path.join(os.tmpdir(), `all-contacts-add-friends-${process.pid}`);
const node = (text, id = "title", clickable = false, bounds = [10, 100, 700, 150], className = "android.widget.TextView") => ({
  text, desc: "", resourceId: id, className, packageName: "com.snapchat.android",
  clickable, focusable: false, focused: false, selected: false, bounds,
});
const fixture = globalThis.__allContactsTest = {
  states: [], events: [], logs: [], swipes: [], failDump: false, screenSize: null,
};
async function load(entry, extraStubs = false) {
  const output = await build({
    entryPoints: [entry], bundle: true, write: false, format: "esm", platform: "node",
    plugins: [{
      name: "phone-boundary",
      setup(b) {
        b.onResolve({ filter: /(?:\/runtime|androidManager|\/storage|\/openAddFriends|\/addFriendsDailyLimit)$/ },
          args => ({ path: args.path, namespace: "fake" }));
        b.onResolve({ filter: /\/handleFriendRequestCooldown$/ }, args => ({ path: args.path, namespace: "fake" }));
        b.onLoad({ filter: /.*/, namespace: "fake" }, ({ path }) => ({
          contents: path.endsWith("/runtime")
            ? `const f=globalThis.__allContactsTest;
              export const dump=async()=>{if(f.failDump)throw Error("dump failed");return {nodes:f.states.shift()??[]}};
              export const tapNode=async(c,n)=>{f.events.push(["tap",n.text]);return true};
              export const shortResourceId=n=>n.resourceId; export const center=n=>({x:Math.round((n.bounds[0]+n.bounds[2])/2),y:Math.round((n.bounds[1]+n.bounds[3])/2)});
              export const logAction=()=>{}; export const randomCount=()=>f.requested??1; export const waitBetweenActions=async()=>{};
              export const tap=async()=>{};`
            : path.endsWith("androidManager")
              ? `export const keyevent=async(s,k)=>globalThis.__allContactsTest.events.push(["back",k]);
                 export const getScreenSizeAsync=async()=>globalThis.__allContactsTest.screenSize??({w:720,h:1640});
                  export const captureScreenPixels=()=>null;
                  export const swipe=async(s,x1,y1,x2,y2,duration)=>globalThis.__allContactsTest.swipes.push([x1,y1,x2,y2,duration]);`
                  + `export const tap=async(s,x,y,source,reason,origin,options)=>globalThis.__allContactsTest.events.push(["coordinate-tap",x,y,reason,origin,options?.exact]);`
              : path.endsWith("/storage") ? `export const sqlite={name:"/tmp/allcontacts-test.db",prepare:()=>({all:()=>[]})};`
              : path.endsWith("handleFriendRequestCooldown") ? `export const handleFriendRequestLimit=async()=>null;`
              : path.endsWith("/openAddFriends")
                ? `export const openAddFriendsForSuggestions=async()=>{globalThis.__allContactsTest.events.push(["entry"]);return true};
                   export const hasSnapchatChatComposer=()=>false;`
                : `export const dailyAddFriendsState=()=>({count:0,limit:null});`,
        }));
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].text).toString("base64")}`);
}
const root = "artifacts/api-server/src/mobile/hst/snapchat/";
const nav = await load(root + "navigation/openAllContacts.ts");
const scrolling = await load(root + "navigation/scrollAddFriendsListOneSlot.ts");
const tool = await load(root + "tools/addFriends.ts", true);
const ctx = (enabled, addFriendsOverrides = {}, serial = "TEST") => ({
  serial, tools: { addFriends: {
    enabled: true, min: 1, max: 1, fromAllContacts: enabled, ...addFriendsOverrides,
  } },
  onLog(message) { fixture.logs.push(message); }, sleep: async () => {}, isAborted: () => false,
});
const entry = [
  node("Find Friends", "section-title"),
  node("All Contacts", "link", true),
  node("", "scu_search_friend_cell", false, [100, 200, 620, 300]),
  node("Add", "gray_add_action", false, [500, 220, 600, 270]),
];
const contacts = [node("All Contacts")];
const allContactsWithRows = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  node("", "", false, [30, 356, 690, 488], "android.widget.FrameLayout"),
  node("", "", false, [30, 356, 690, 488], "android.view.View"),
  node("avatar", "", false, [48, 374, 144, 470], "android.view.View"),
  node("add_button", "", false, [30, 356, 215, 420], "android.view.View"),
  node("Casey Contact", "", false, [30, 356, 158, 400], "javaClass"),
  node("casey123", "", false, [30, 400, 167, 433], "javaClass"),
  node("In my contacts", "", false, [30, 433, 189, 466], "javaClass"),
  node("Invite to Snapchat", "", false, [30, 540, 346, 584]),
  node("", "", false, [30, 600, 690, 732], "android.widget.FrameLayout"),
  node("", "", false, [30, 600, 690, 732], "android.view.View"),
  node("add_button", "", false, [30, 600, 215, 664], "android.view.View"),
  node("Invite only", "", false, [30, 600, 220, 644], "javaClass"),
];
const contactRow = (name, username, top) => [
  node("", "", false, [30, top, 690, top + 132], "android.widget.FrameLayout"),
  node("", "", false, [30, top, 690, top + 132], "android.view.View"),
  node("avatar", "", false, [48, top + 18, 144, top + 114], "android.view.View"),
  node("add_button", "", false, [30, top, 215, top + 64], "android.view.View"),
  node(name, "", false, [30, top, 225, top + 44], "javaClass"),
  node(username, "", false, [30, top + 44, 226, top + 77], "javaClass"),
  node("In my contacts", "", false, [30, top + 77, 189, top + 110], "javaClass"),
];
const scrollableContacts = node(
  "",
  "contacts-list",
  false,
  [0, 130, 720, 1540],
  "androidx.recyclerview.widget.RecyclerView",
);
scrollableContacts.scrollable = true;
const contactsHeaderControls = [
  scrollableContacts,
  node("Search", "contacts-search", true, [44, 180, 616, 260], "android.widget.EditText"),
];
const twoContactList = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 356),
  ...contactRow("Jordan User", "jordan88", 488),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const afterOneListScroll = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 224),
  ...contactRow("Jordan User", "jordan88", 356),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const friendsOnSnapchatTwoRows = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 356),
  ...contactRow("Jordan User", "jordan88", 488),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const afterSkipScroll = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 298),
  ...contactRow("Jordan User", "jordan88", 430),
  node("Invite to Snapchat", "", false, [30, 622, 346, 666]),
];
const afterMeasuredCorrection = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 224),
  ...contactRow("Jordan User", "jordan88", 356),
  node("Invite to Snapchat", "", false, [30, 548, 346, 592]),
];
const emptyFriendRows = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const laterContactRows = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Later Contact", "later999", 430),
  node("Invite to Snapchat", "", false, [30, 622, 346, 666]),
];
const unexpectedProfileSheet = [
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Block", "", false, [30, 380, 200, 430]),
  node("Report", "", false, [30, 440, 200, 490]),
  node("Send Profile To...", "", false, [30, 500, 300, 550]),
  node("Done", "", true, [30, 600, 690, 660]),
];
assert.equal(nav.allContactsPageVisible(entry), false);
assert.equal(nav.allContactsPageVisible(contacts), true);
assert.deepEqual(scrolling.findFriendsRows([
  node("Find Friends", "section-title"),
  node("", "scu_search_friend_cell"),
]).map(n => n.resourceId), ["scu_search_friend_cell"]);
assert.deepEqual(scrolling.findFriendsRows(allContactsWithRows).map(n => n.bounds), [[30, 356, 690, 488]]);
assert.equal(scrolling.contactNameInRow(allContactsWithRows, scrolling.findFriendsRows(allContactsWithRows)[0]), "Casey Contact");
const partialAllContactsRows = [
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Partially Covered", "partial123", 298),
  ...contactRow("Visible Next", "visible456", 430),
  node("Invite to Snapchat", "", false, [30, 622, 346, 666]),
];
assert.equal(
  scrolling.contactNameInRow(partialAllContactsRows, scrolling.findFriendsRows(partialAllContactsRows)[0]),
  "Partially Covered",
  "a row intersecting the sticky header remains a live row; it must not be inferred as removed",
);
const sectionHeaderWrapper = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  ...contactsHeaderControls,
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already on Snapchat", "", false, [30, 296, 346, 340]),
  node("", "", false, [30, 296, 690, 620], "android.widget.FrameLayout"),
  ...contactRow("Abot Michael Clegg", "clegg1111", 356),
  ...contactRow("Abot Peter Lambo", "peterlambo", 488),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const sectionHeaderRows = scrolling.findFriendsRows(sectionHeaderWrapper);
assert.deepEqual(sectionHeaderRows.map(row => row.bounds), [
  [30, 356, 690, 488],
  [30, 488, 690, 620],
], "a broad pinned-header wrapper must not become a contact row");
assert.equal(
  scrolling.contactNameInRow(sectionHeaderWrapper, sectionHeaderRows[0]),
  "Abot Michael Clegg",
  "the section header must never be read as the first contact's name",
);
fixture.swipes = [];
const clickableContactWrapper = [
  ...twoContactList,
  node("", "clickable-contact-wrapper", true, [30, 488, 690, 620], "android.view.View"),
];
const headerSwipeIO = {
  dump: async () => ({ nodes: afterOneListScroll }),
  swipe: async (...gesture) => fixture.swipes.push(gesture),
};
assert.equal(
  await scrolling.scrollAddFriendsListOneSlot(
    ctx(true, {}, "TEST-CLICKABLE"),
    clickableContactWrapper,
    720,
    1640,
    "Casey Contact",
    "skipping",
    headerSwipeIO,
    "Jordan User",
    356,
    340,
    true,
  ),
  true,
  "scroll through the live header lane rather than touching a clickable contact row",
);
assert.equal(fixture.swipes.length, 1, "the safe list-header gesture should scroll exactly once");
assert.equal(fixture.swipes[0][2], 352, "touch-down stays above the first contact row");
assert.equal(fixture.swipes[0][4], 220, "the swipe moves upward through the live header lane");
assert(fixture.swipes[0][1] > 616, "the gesture avoids the live search field and contact contents");

fixture.swipes = [];
const focusableContactWrapper = node("", "focusable-contact-wrapper", false, [30, 488, 690, 620], "android.view.View");
focusableContactWrapper.focusable = true;
const focusableRowWithAddZone = [
  ...twoContactList,
  focusableContactWrapper,
  node("", "all-contacts-add-action-zone", false, [368, 488, 690, 620], "android.view.View"),
];
const focusableWrapperIO = {
  dump: async () => ({ nodes: afterOneListScroll }),
  swipe: async (...gesture) => fixture.swipes.push(gesture),
};
await scrolling.scrollAddFriendsListOneSlot(
  ctx(true, {}, "TEST-FOCUSABLE"),
  focusableRowWithAddZone,
  720,
  1640,
  "Casey Contact",
  "skipping",
  focusableWrapperIO,
  "Jordan User",
  356,
  340,
  true,
);
assert.equal(fixture.swipes.length, 1, "a non-clickable focusable row wrapper must not block list scrolling");
assert.equal(fixture.swipes[0][2], 352, "the scroll gesture starts in the header strip, not a contact row");
assert.equal(fixture.swipes[0][1], fixture.swipes[0][3], "the gesture keeps a stable horizontal lane");

fixture.swipes = [];
fixture.logs = [];
const rowWithAddZone = [
  ...twoContactList,
  node("", "all-contacts-add-action-zone", false, [368, 488, 690, 620], "android.view.View"),
];
const profileOpeningIO = {
  dump: async () => ({ nodes: unexpectedProfileSheet }),
  swipe: async (...gesture) => fixture.swipes.push(gesture),
};
assert.equal(
  await scrolling.scrollAddFriendsListOneSlot(
    ctx(true, {}, "TEST-PROFILE"),
    rowWithAddZone,
    720,
    1640,
    "Casey Contact",
    "skipping",
    profileOpeningIO,
    "Jordan User",
    356,
    340,
    true,
  ),
  false,
  "stop immediately if a swipe produces a profile action sheet instead of list movement",
);
assert.equal(fixture.swipes.length, 1, "do not retry after the profile action sheet appears");
assert(fixture.logs.some(message => message.includes("swipe opened a contact profile action sheet")));

fixture.swipes = [];
const blockedHeaderLane = [
  ...twoContactList,
  node("", "interactive-header-overlay", true, [0, 210, 720, 353], "android.view.View"),
];
assert.equal(
  await scrolling.scrollAddFriendsListOneSlot(
    ctx(true, {}, "TEST-BLOCKED"),
    blockedHeaderLane,
    720,
    1640,
    "Casey Contact",
    "skipping",
    headerSwipeIO,
    "Jordan User",
    356,
    340,
    true,
  ),
  false,
  "refuse to swipe when the live header strip has no clear lane",
);
assert.equal(fixture.swipes.length, 0, "an obstructed header lane must not fall back to a contact-row swipe");

const inspectedScrollContainer = node(
  "",
  "contacts-list",
  false,
  [41, 104, 1039, 2330],
  "androidx.recyclerview.widget.RecyclerView",
);
inspectedScrollContainer.scrollable = true;
const inspectedContactRow = (name, username, top) => [
  node("", "scu_search_friend_cell", false, [41, top, 1039, top + 182], "android.widget.FrameLayout"),
  node("add_button", "", false, [41, top, 292, top + 64], "android.view.View"),
  node("avatar", "", false, [66, top + 30, 150, top + 126], "android.widget.ImageView"),
  node(name, "", false, [160, top + 16, 520, top + 60], "android.widget.TextView"),
  node(username, "", false, [160, top + 60, 520, top + 96], "android.widget.TextView"),
  node("In my contacts", "", false, [160, top + 96, 520, top + 132], "android.widget.TextView"),
];
const inspectedAllContacts = [
  inspectedScrollContainer,
  node("Search", "contacts-search", true, [66, 269, 926, 373], "android.widget.EditText"),
  node("All Contacts", "page-title", false, [100, 140, 620, 220]),
  node("Already on Snapchat", "", false, [41, 417, 463, 477]),
  ...inspectedContactRow("Abot Danny Booth", "danny_booth95", 499),
  ...inspectedContactRow("Abot Michael Clegg", "clegg1111", 681),
  ...inspectedContactRow("Abot Peter Lambo", "anycxs18", 863),
  node("Invite to Snapchat", "", false, [41, 1200, 463, 1244]),
];
const inspectedAfterScroll = [
  inspectedScrollContainer,
  node("Search", "contacts-search", true, [66, 269, 926, 373], "android.widget.EditText"),
  node("All Contacts", "page-title", false, [100, 140, 620, 220]),
  node("Already on Snapchat", "", false, [41, 417, 463, 477]),
  ...inspectedContactRow("Abot Danny Booth", "danny_booth95", 317),
  ...inspectedContactRow("Abot Michael Clegg", "clegg1111", 499),
  ...inspectedContactRow("Abot Peter Lambo", "anycxs18", 681),
  node("Invite to Snapchat", "", false, [41, 1200, 463, 1244]),
];
fixture.swipes = [];
const inspectedGeometryIO = {
  dump: async () => ({ nodes: inspectedAfterScroll }),
  swipe: async (...gesture) => fixture.swipes.push(gesture),
};
assert.equal(
  await scrolling.scrollAddFriendsListOneSlot(
    ctx(true, {}, "TEST-INSPECT-GEOMETRY"),
    inspectedAllContacts,
    1080,
    2460,
    "Abot Danny Booth",
    "skipping",
    inspectedGeometryIO,
    "Abot Michael Clegg",
    499,
    477,
    true,
  ),
  true,
  "advance to Michael by scrolling the live RecyclerView rather than touching his row",
);
assert.equal(fixture.swipes.length, 1, "the inspected one-row move should use one verified swipe");
assert(fixture.swipes[0][1] > 926, "the swipe uses the live clear strip to the right of Search");
assert.equal(fixture.swipes[0][2], 495, "touch-down begins above Danny's row");
assert.equal(fixture.swipes[0][4], 313, "the verified 182px move travels upward above every contact row");

fixture.events = [];
fixture.logs = [];
fixture.states = [entry, entry, contacts, sectionHeaderWrapper, sectionHeaderWrapper];
assert.equal(await tool.runAddFriends(ctx(true)), true);
assert(fixture.logs.some(message => message.includes("action for Abot Michael Clegg is Add")),
  "a header wrapper must still route the first real contact to its Add action");
assert(!fixture.logs.some(message => message.includes("action for Already on Snapchat")),
  "never treat the All Contacts section heading as a contact action");
// Each tool run must preserve entry order and add exactly one nested Back.
for (const enabled of [false, true]) {
  fixture.events = [];
  fixture.states = enabled ? [entry, entry, contacts, []] : [[]];
  assert.equal(await tool.runAddFriends(ctx(enabled)), true);
  assert.deepEqual(fixture.events, enabled
    ? [["entry"], ["tap", "All Contacts"], ["back", 4]] : [["entry"]]);
}
fixture.events = []; fixture.states = [entry, entry];
assert.equal(await tool.runAddFriends(ctx(true)), false);
assert.deepEqual(fixture.events, [["entry"], ["tap", "All Contacts"], ["back", 4]]);
fixture.events = []; fixture.states = [[]];
assert.equal(await tool.runAddFriends(ctx(true)), false);
assert.deepEqual(fixture.events, [["entry"]]);
fixture.events = [];
fixture.logs = [];
fixture.screenSize = { w: 1080, h: 2400 };
fixture.states = [
  entry,
  entry,
  contacts,
  allContactsWithRows,
  [node("All Contacts"), node("Already On Snapchat"), node("Invite to Snapchat")],
];
assert.equal(await tool.runAddFriends(ctx(true)), true);
assert(fixture.events.some(event =>
  event[0] === "coordinate-tap" && event[1] === 930 && event[2] === 618 &&
  event[4] === "automation" && event[5] === true,
), `All Contacts should scale the right-half point of the measured Add target into phone coordinates: events=${JSON.stringify(fixture.events)} logs=${fixture.logs.join(" | ")}`);
assert(!fixture.logs.some(message => message.includes("no friend-row Add controls")),
  "expected All Contacts placeholders to be detected as contact actions");
assert(fixture.events.some(event => event[0] === "back" && event[1] === 4),
  "All Contacts should return with one additional Android Back");
assert(fixture.events.some(event =>
  event[0] === "coordinate-tap" && event[1] === 930 && event[2] === 618,
), `All Contacts tap must use the right half of the measured action target: ${JSON.stringify(fixture.events)}`);
fixture.screenSize = null;

const historyFile = path.join(process.env.EQUINOX_DATA_DIR, "snapchat-added-friends.txt");
await fs.writeFile(historyFile,
  "# ISO timestamp | Tool | Display name\n" +
  `${new Date(Date.now() - 60_000).toISOString()} | Add Friends | casey123\n`);
for (const [label, overrides] of [
  ["farm list username", { skipAdded: true }],
  ["avoid word in contact identity", {
    avoidUsersContainingEnabled: true,
    avoidUsersContainingWords: "Casey",
  }],
]) {
  fixture.events = [];
  fixture.logs = [];
  fixture.swipes = [];
  fixture.states = [
    entry, entry, contacts,
    twoContactList,
    twoContactList,
    afterSkipScroll,
    afterMeasuredCorrection,
    afterMeasuredCorrection,
    emptyFriendRows,
  ];
  assert.equal(await tool.runAddFriends(ctx(true, overrides, `TEST-${label}`)), true, `${label}: should continue to the next contact`);
  const addTap = fixture.events.find(event => event[0] === "coordinate-tap");
  assert(addTap, `${label}: expected an Add tap for the next eligible contact; logs=${fixture.logs.join(" | ")}`);
  assert.equal(addTap[1], 620, `${label}: expected the measured Add-button center from the live row`);
  assert.equal(addTap[2], 422, `${label}: expected the next row's live center after measured swipe correction`);
  assert(addTap[3].includes("Jordan User"), `${label}: should add Jordan after skipping Casey`);
  assert(!addTap[3].includes("Casey Contact"), `${label}: must not tap the skipped contact`);
  assert.equal(fixture.swipes.length, 2, `${label}: measure the first swipe and apply one correction`);
  assert(fixture.swipes.every(([x1, , x2]) =>
    x1 > 616 && x1 === x2,
  ), `${label}: swipe in the live header strip outside search and contact controls`);
  assert(!fixture.logs.some(message =>
    message.includes("not exposed after the swipe") || message.includes("stopping this tool before another row"),
  ), `${label}: don't stop from the old alignment/disappearance guard`);
}

fixture.requested = 2;
fixture.events = [];
fixture.logs = [];
fixture.swipes = [];
fixture.states = [
  entry, entry, contacts,
  twoContactList,
  friendsOnSnapchatTwoRows,
  twoContactList,
  afterSkipScroll,
  afterMeasuredCorrection,
  afterMeasuredCorrection,
  emptyFriendRows,
];
assert.equal(await tool.runAddFriends(ctx(true)), true, "All Contacts must continue after its post-Add swipe");
const addTaps = fixture.events.filter(event => event[0] === "coordinate-tap");
assert(addTaps.some(event => event[3].includes("Casey Contact")), "the first All Contacts user should be added");
assert(addTaps.some(event => event[3].includes("Jordan User") && event[1] === 620 && event[2] === 422),
  `a post-Add swipe should continue from the next user's current live row: ${JSON.stringify(addTaps)}; ${fixture.logs.join(" | ")}`);
assert.equal(fixture.swipes.length, 2, "the post-Add All Contacts advance must use measured correction");
assert(fixture.logs.some(message => message.includes("still shows Add after the dispatched tap")),
  "a contact that remains listed after one Add tap is counted once, not treated as removed");
fixture.requested = undefined;

fixture.events = [];
fixture.logs = [];
fixture.swipes = [];
fixture.states = [
  entry, entry, contacts,
  twoContactList,
  twoContactList,
  laterContactRows,
  laterContactRows,
  laterContactRows,
];
assert.equal(
  await tool.runAddFriends(ctx(true, { skipAdded: true })),
  true,
  "an unmeasurable All Contacts next-row position should stop safely",
);
assert(!fixture.events.some(event => event[0] === "coordinate-tap"),
  `do not tap any row when the expected next position was not verified: ${JSON.stringify(fixture.events)}`);
assert(fixture.logs.some(message =>
  message.includes("could not verify the exact next contact's position"),
), "log that Add Friends stopped because the exact next position could not be verified");
fixture.events = [];
fixture.logs = [];
fixture.states = [
  entry, entry, contacts,
  allContactsWithRows,
  unexpectedProfileSheet,
  emptyFriendRows,
];
assert.equal(await tool.runAddFriends(ctx(true)), true);
assert(fixture.events.some(event => event[0] === "tap" && event[1] === "Done"),
  "an unexpected profile sheet must be closed through its live Done control");
assert(!fixture.logs.some(message => message.includes("added Casey Contact")),
  "an accidental profile open must not be counted as an Add");
assert(fixture.logs.some(message => message.includes("stopping without retrying")),
  "an accidental profile open must stop the run without another Add tap");
console.log("PASS: setting off/on, row matching, Invite exclusion, safe action coordinates, farm-list/word skips, verified-position stop, profile-sheet recovery, failed navigation and extra Back.");
await fs.rm(process.env.EQUINOX_DATA_DIR, { recursive: true, force: true });
