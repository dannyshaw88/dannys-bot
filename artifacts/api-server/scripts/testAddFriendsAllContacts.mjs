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
const ctx = (enabled, addFriendsOverrides = {}) => ({
  serial: "TEST", tools: { addFriends: {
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
const twoContactList = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 356),
  ...contactRow("Jordan User", "jordan88", 488),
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
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 298),
  ...contactRow("Jordan User", "jordan88", 430),
  node("Invite to Snapchat", "", false, [30, 622, 346, 666]),
];
const afterMeasuredCorrection = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 224),
  ...contactRow("Jordan User", "jordan88", 356),
  node("Invite to Snapchat", "", false, [30, 548, 346, 592]),
];
const nextListWithOutOfOrderAddNodes = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  // Accessibility child order can differ from the visual row order. The swipe
  // verified Jordan as next, so Peter must not win merely by appearing first.
  ...contactRow("Peter Lambo", "peterlambo", 488),
  ...contactRow("Morgan Verified", "morganverified", 356),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const twoContactListForIdentityGuard = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 356),
  ...contactRow("Morgan Verified", "morganverified", 488),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const afterSkipForIdentityGuard = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 298),
  ...contactRow("Morgan Verified", "morganverified", 430),
  node("Invite to Snapchat", "", false, [30, 622, 346, 666]),
];
const afterCorrectionForIdentityGuard = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Friends on Snapchat", "section-title", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 224),
  ...contactRow("Morgan Verified", "morganverified", 356),
  node("Invite to Snapchat", "", false, [30, 548, 346, 592]),
];
const emptyFriendRows = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const laterContactRows = [
  node("", "", false, [0, 0, 720, 1640], "android.widget.FrameLayout"),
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
), `All Contacts should scale the measured right-side row target from UI tree to phone coordinates: events=${JSON.stringify(fixture.events)} logs=${fixture.logs.join(" | ")}`);
assert(!fixture.logs.some(message => message.includes("no friend-row Add controls")),
  "expected All Contacts placeholders to be detected as contact actions");
assert(fixture.events.some(event => event[0] === "back" && event[1] === 4),
  "All Contacts should return with one additional Android Back");
assert(fixture.events.some(event =>
  event[0] === "coordinate-tap" && event[1] === 930 && event[2] === 618,
), `All Contacts tap must scale its live row point into the phone's physical screen coordinates: ${JSON.stringify(fixture.events)}`);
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
  assert.equal(await tool.runAddFriends(ctx(true, overrides)), true, `${label}: should continue to the next contact`);
  const addTap = fixture.events.find(event => event[0] === "coordinate-tap");
  assert(addTap, `${label}: expected an Add tap for the next eligible contact`);
  assert.equal(addTap[1], 620, `${label}: expected right-edge position from live row and measured Add geometry`);
  assert.equal(addTap[2], 422, `${label}: expected the next row's live center after measured swipe correction`);
  assert(addTap[3].includes("Jordan User"), `${label}: should add Jordan after skipping Casey`);
  assert(!addTap[3].includes("Casey Contact"), `${label}: must not tap the skipped contact`);
  assert.equal(fixture.swipes.length, 2, `${label}: measure the first swipe and apply one correction`);
  assert(fixture.swipes.every(([x1, , x2]) =>
    x1 > 226 && x1 < 498 && x2 > 226 && x2 < 498,
  ), `${label}: swipe through blank content gap only, left of the Add-button action area`);
  assert(!fixture.logs.some(message =>
    message.includes("not exposed after the swipe") || message.includes("stopping this tool before another row"),
  ), `${label}: don't stop from the old alignment/disappearance guard`);
}

fixture.requested = 1;
fixture.events = [];
fixture.logs = [];
fixture.swipes = [];
fixture.states = [
  entry, entry, contacts,
  twoContactListForIdentityGuard,
  twoContactListForIdentityGuard,
  afterSkipForIdentityGuard,
  afterCorrectionForIdentityGuard,
  nextListWithOutOfOrderAddNodes,
];
assert.equal(await tool.runAddFriends(ctx(true, { skipAdded: true })), true);
const verifiedNextTap = fixture.events.find(event => event[0] === "coordinate-tap");
assert(verifiedNextTap?.[3].includes("Morgan Verified"),
  `after the log verifies Morgan as next, never tap Peter from accessibility child order: ${JSON.stringify(fixture.events)}; ${fixture.logs.join(" | ")}`);
assert(!verifiedNextTap[3].includes("Peter Lambo"),
  "the first candidate in accessibility child order must not replace the verified next contact");
assert(fixture.logs.some(message =>
  message.includes("post-swipe Add target is the verified next contact Morgan Verified"),
), "log the exact name the post-swipe Add is locked to");
fixture.requested = undefined;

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
