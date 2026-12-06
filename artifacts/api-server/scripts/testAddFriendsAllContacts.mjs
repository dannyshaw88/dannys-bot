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
  states: [], events: [], logs: [], swipes: [], failDump: false,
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
              export const logAction=()=>{}; export const randomCount=()=>1; export const waitBetweenActions=async()=>{};
              export const tap=async()=>{};`
            : path.endsWith("androidManager")
              ? `export const keyevent=async(s,k)=>globalThis.__allContactsTest.events.push(["back",k]);
                 export const getScreenSizeAsync=async()=>({w:720,h:1640});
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
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 356),
  ...contactRow("Jordan User", "jordan88", 488),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
];
const afterSkipScroll = [
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  ...contactRow("Casey Contact", "casey123", 261),
  ...contactRow("Jordan User", "jordan88", 393),
  node("Invite to Snapchat", "", false, [30, 585, 346, 629]),
];
const emptyFriendRows = [
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "", false, [30, 296, 346, 340]),
  node("Invite to Snapchat", "", false, [30, 680, 346, 724]),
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
fixture.states = [
  entry,
  entry,
  contacts,
  allContactsWithRows,
  [node("All Contacts"), node("Already On Snapchat"), node("Invite to Snapchat")],
];
assert.equal(await tool.runAddFriends(ctx(true)), true);
assert(fixture.events.some(event =>
  event[0] === "coordinate-tap" && event[1] === 550 && event[2] === 388 &&
  event[4] === "automation" && event[5] === true,
), `All Contacts should tap at the live Find Friends X and current placeholder Y: events=${JSON.stringify(fixture.events)} logs=${fixture.logs.join(" | ")}`);
assert(!fixture.logs.some(message => message.includes("no friend-row Add controls")),
  "expected All Contacts placeholders to be detected as contact actions");
assert(fixture.events.some(event => event[0] === "back" && event[1] === 4),
  "All Contacts should return with one additional Android Back");
assert(fixture.events.some(event =>
  event[0] === "coordinate-tap" && event[1] === 550 && event[2] === 388,
), `All Contacts tap must use the live action placeholder's Y rather than the row/avatar center: ${JSON.stringify(fixture.events)}`);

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
    afterSkipScroll,
    emptyFriendRows,
  ];
  assert.equal(await tool.runAddFriends(ctx(true, overrides)), true, `${label}: should continue to the next contact`);
  const addTap = fixture.events.find(event => event[0] === "coordinate-tap");
  assert(addTap, `${label}: expected an Add tap for the next eligible contact`);
  assert.equal(addTap[1], 550, `${label}: expected learned Add X`);
  assert.equal(addTap[2], 425, `${label}: expected the next row's live Add Y after the All Contacts swipe`);
  assert(addTap[3].includes("Jordan User"), `${label}: should add Jordan after skipping Casey`);
  assert(!addTap[3].includes("Casey Contact"), `${label}: must not tap the skipped contact`);
  assert(fixture.swipes.length > 0, `${label}: the All Contacts list must swipe past the skipped contact`);
  assert(fixture.swipes.every(([x1, , x2]) =>
    x1 > 226 && x1 < 498 && x2 > 226 && x2 < 498,
  ), `${label}: swipe through blank content gap only, left of the Add-button action area`);
}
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
console.log("PASS: setting off/on, row matching, Invite exclusion, safe action coordinates, farm-list/word skips, safe continuation, profile-sheet recovery, failed navigation and extra Back.");
await fs.rm(process.env.EQUINOX_DATA_DIR, { recursive: true, force: true });
