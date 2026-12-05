import assert from "node:assert/strict";
import { build } from "esbuild";

const node = (text, id = "title", clickable = false) => ({
  text, desc: "", resourceId: id, clickable, bounds: [10, 100, 700, 150],
});
const fixture = globalThis.__allContactsTest = {
  states: [], events: [], failDump: false,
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
              export const shortResourceId=n=>n.resourceId; export const center=n=>({x:355,y:125});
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
  onLog() {}, sleep: async () => {}, isAborted: () => false,
});
const entry = [node("Find Friends", "section-title"), node("All Contacts", "link", true)];
const contacts = [node("All Contacts")];
assert.equal(nav.allContactsPageVisible(entry), false);
assert.equal(nav.allContactsPageVisible(contacts), true);
assert.deepEqual(scrolling.findFriendsRows([
  ...contacts, node("", "scu_search_friend_cell"),
]).map(n => n.resourceId), ["scu_search_friend_cell"]);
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
console.log("PASS: setting off/on, live label, contact rows, failed navigation, missing control and extra Back.");
