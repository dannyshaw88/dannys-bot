import assert from "node:assert/strict";
import { build } from "esbuild";

const node = (text, id = "title", clickable = false, bounds = [10, 100, 700, 150]) => ({
  text, desc: "", resourceId: id, clickable, bounds,
});
const fixture = globalThis.__allContactsTest = {
  states: [], events: [], logs: [], failDump: false,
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
                 export const captureScreenPixels=()=>null; export const swipe=async()=>{}; export const tap=async()=>{};`
              : path.endsWith("/storage") ? `export const sqlite={name:"/tmp/allcontacts-test.db"};`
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
const ctx = enabled => ({
  serial: "TEST", tools: { addFriends: { enabled: true, min: 1, max: 1, fromAllContacts: enabled } },
  onLog(message) { fixture.logs.push(message); }, sleep: async () => {}, isAborted: () => false,
});
const entry = [node("Find Friends", "section-title"), node("All Contacts", "link", true)];
const contacts = [node("All Contacts")];
const allContactsWithRows = [
  node("All Contacts", "page-title", false, [100, 80, 620, 130]),
  node("Already On Snapchat", "section-title", false, [100, 150, 620, 190]),
  node("", "scu_search_friend_cell", false, [100, 200, 620, 300]),
  node("Casey Contact", "result-title", false, [140, 210, 420, 245]),
  // The All Contacts button can be a gray TextView with a different ID.
  node("Add", "gray_add_action", false, [500, 220, 600, 270]),
];
assert.equal(nav.allContactsPageVisible(entry), false);
assert.equal(nav.allContactsPageVisible(contacts), true);
assert.deepEqual(scrolling.findFriendsRows([
  ...contacts, node("", "scu_search_friend_cell"),
]).map(n => n.resourceId), ["scu_search_friend_cell"]);
assert.deepEqual(scrolling.findFriendsRows(allContactsWithRows).map(n => n.resourceId), ["scu_search_friend_cell"]);
// Each tool run must preserve entry order and add exactly one nested Back.
for (const enabled of [false, true]) {
  fixture.events = [];
  fixture.states = enabled ? [entry, contacts, []] : [[]];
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
fixture.states = [entry, contacts, allContactsWithRows, allContactsWithRows, allContactsWithRows, []];
assert.equal(await tool.runAddFriends(ctx(true)), true);
assert(fixture.events.some(event => event[0] === "tap" && event[1] === "Add"),
  `All Contacts should tap a live row Add label even when it has a different ID and is not marked clickable: events=${JSON.stringify(fixture.events)} logs=${fixture.logs.join(" | ")}`);
assert(!fixture.logs.some(message => message.includes("no friend-row Add controls")),
  "expected the gray Add label to be detected as a contact action");
assert(fixture.events.some(event => event[0] === "back" && event[1] === 4),
  "All Contacts should return with one additional Android Back");
console.log("PASS: setting off/on, section row discovery, gray Add fallback, failed navigation, missing control and extra Back.");
