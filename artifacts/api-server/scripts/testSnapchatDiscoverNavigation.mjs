import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-discover-navigation-"));
globalThis.__snapchatDiscoverFixture = { currentState: null };

const node = (
  text,
  resourceId,
  bounds,
  clickable = false,
  className = "android.widget.TextView",
  scrollable = false,
  desc = "",
) => ({
  text,
  desc,
  resourceId: resourceId ? `com.snapchat.android:id/${resourceId}` : "",
  className,
  packageName: "com.snapchat.android",
  clickable,
  focusable: clickable,
  focused: false,
  selected: false,
  visibleToUser: true,
  scrollable,
  bounds,
});

const storiesList = () => ({
  xml: "",
  nodes: [
    node("Friends", "", [28, 272, 185, 348]),
    node("Discover", "", [28, 724, 214, 800]),
    node("", "page_list", [0, 269, 1080, 2179], false, "androidx.recyclerview.widget.RecyclerView", true),
    node("", "small_discover_tile", [30, 800, 306, 1260], false, "android.widget.FrameLayout"),
    node("Small horizontal Discover item", "", [41, 1202, 253, 1247]),
    node("", "df_large_story", [28, 1282, 531, 2120], false, "android.view.View"),
    node("for you 🎁", "", [50, 1990, 299, 2058]),
    node("Ava Reyes", "", [50, 2058, 234, 2099]),
    node("", "df_large_story", [554, 1282, 1057, 2120], false, "android.view.View"),
    node("Macky", "", [576, 2048, 735, 2116]),
    node("", "df_large_story", [28, 2148, 531, 2179], false, "android.view.View"),
    node("Stories", "", [453, 104, 626, 253]),
    node("", "ngs_community_icon_container", [638, 2185, 836, 2324], true, "android.view.ViewGroup", false, "Stories"),
  ],
});

const scrolledStoriesList = () => ({
  xml: "",
  nodes: [
    node("", "page_list", [0, 269, 1080, 2179], false, "androidx.recyclerview.widget.RecyclerView", true),
    node("", "df_large_story", [28, 350, 531, 1188], false, "android.view.View"),
    node("Second tile title", "", [50, 1110, 250, 1160]),
    node("Stories", "", [453, 104, 626, 253]),
    node("", "ngs_community_icon_container", [638, 2185, 836, 2324], true, "android.view.ViewGroup", false, "Stories"),
  ],
});

const viewer = {
  xml: "",
  nodes: [
    node("", "", [0, 0, 1080, 2179], false, "android.widget.VideoView"),
    node("Story title", "", [50, 1900, 500, 2000]),
  ],
};

// Snapchat paints Discover/Story media inside plain Views on a real phone, so the
// media-layer resource id is often the only available evidence that a tile opened.
const paintedViewer = {
  xml: "",
  nodes: [
    node("", "base_image_layer_container", [0, 0, 1080, 2179], false, "android.view.View"),
    node("Publisher name", "", [50, 120, 500, 200]),
  ],
};

const unidentifiedViewer = {
  xml: "",
  nodes: [
    node("", "some_random_container", [0, 0, 1080, 2179], false, "android.view.View"),
    node("Publisher name", "", [50, 120, 500, 200]),
  ],
};

const titledViewer = {
  xml: '<hierarchy><node resource-id="com.snapchat.android:id/opera_viewer" /></hierarchy>',
  nodes: [
    node("", "opera_viewer", [0, 0, 1080, 2179], false, "android.view.View"),
    node("", "chrome_title", [40, 100, 400, 220]),
  ],
};

try {
  const outfile = path.join(directory, "openDiscover.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/openDiscover.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(builder) {
        builder.onResolve({ filter: /androidManager|\/runtime$|\/openStoriesList$/ }, args => ({
          path: args.path,
          namespace: "discover-fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "discover-fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("/runtime")
            ? `const fixture=globalThis.__snapchatDiscoverFixture;
               export const dump=async()=>fixture.currentState;
               export const shortResourceId=n=>n.resourceId.split('/').pop()??n.resourceId;`
            : importPath.endsWith("openStoriesList")
              ? `export const isStoriesListSurface=nodes=>nodes.some(n=>n.text.trim().toLowerCase()==="friends")&&nodes.some(n=>n.text.trim().toLowerCase()==="discover");
                 export const openStoriesList=async()=>true;`
              : `export const getScreenSizeAsync=async()=>({w:1080,h:2460});`,
          loader: "js",
        }));
      },
    }],
  });

  const {
    discoverPagePositionSignature,
    discoverTileIdentity,
    findDiscoverScrollBounds,
    findDiscoverTiles,
    isDiscoverContentSurface,
    isDiscoverStoriesSurface,
    openDiscover,
  } = await import(pathToFileURL(outfile).href);

  const list = storiesList();
  assert.equal(isDiscoverStoriesSurface(list.nodes, 1080, 2460), true);
  assert.equal(isDiscoverStoriesSurface([
    ...list.nodes,
    node("", "base_image_layer_container", [0, 0, 1080, 2179], false, "android.view.View"),
  ], 1080, 2460), false,
  "a Stories list retained underneath an opened media viewer must not be treated as the active surface");
  const tiles = findDiscoverTiles(list.nodes, 1080, 2460);
  assert.deepEqual(tiles.map(tile => tile.identity), ["Ava Reyes", "Macky"]);
  assert.equal(tiles.every(tile => tile.node.resourceId.endsWith("/df_large_story")), true);
  assert.equal(discoverTileIdentity(list.nodes, tiles[0].node), "Ava Reyes");
  assert.deepEqual(findDiscoverScrollBounds(list.nodes, tiles[0].node, 1080, 2460), [0, 269, 1080, 2179]);
  assert.equal(tiles.some(tile => tile.node.bounds[3] - tile.node.bounds[1] < tile.node.bounds[2] - tile.node.bounds[0]), false,
    "small horizontal Discover items and narrow footer markers are not large tiles");

  const scrolled = scrolledStoriesList();
  assert.equal(isDiscoverStoriesSurface(scrolled.nodes, 1080, 2460), true,
    "the Stories page remains identifiable after its Friends and Discover headings scroll out of view");
  assert.equal(isDiscoverStoriesSurface([
    ...scrolled.nodes.filter(item => item.text !== "Stories"),
    node("", "", [28, 350, 531, 1188], false, "android.widget.ImageView"),
  ], 1080, 2460), true,
  "a scrolled Discover grid stays identifiable without a Stories heading even when its tile thumbnail is a large ImageView");
  assert.equal(isDiscoverStoriesSurface([
    ...scrolled.nodes.filter(item => item.text !== "Stories"),
    node("", "base_image_layer_container", [28, 350, 531, 1188], false, "android.view.View"),
  ], 1080, 2460), true,
  "a tile-sized media layer does not override the live Discover grid");
  assert.equal(isDiscoverStoriesSurface(scrolled.nodes.filter(item =>
    item.text !== "Stories" && !item.resourceId.endsWith("/ngs_community_icon_container"),
  ), 1080, 2460), true,
  "a live Discover grid remains valid after scroll even when Snapchat omits its Stories heading and navigation node");
  assert.equal(findDiscoverTiles(scrolled.nodes, 1080, 2460).length, 1);
  assert.equal(isDiscoverStoriesSurface([
    node("Stories", "", [453, 104, 626, 253]),
    node("", "ngs_community_icon_container", [638, 2185, 836, 2324], true, "android.view.ViewGroup", false, "Stories"),
  ], 1080, 2460), false, "a Stories label alone does not prove the Discover grid is open");
  assert.equal(findDiscoverTiles(list.nodes, 0, 0).length, 0,
    "invalid screen dimensions never produce a tile target");
  assert.notEqual(
    discoverPagePositionSignature(list.nodes, 1080, 2460),
    discoverPagePositionSignature(scrolled.nodes, 1080, 2460),
  );
  assert.equal(isDiscoverContentSurface(viewer.nodes, 1080, 2460), true);
  assert.equal(isDiscoverContentSurface(paintedViewer.nodes, 1080, 2460), true,
    "a large media-layer View is proof the tile opened, even without a media class");
  assert.equal(isDiscoverContentSurface(paintedViewer.nodes, 1080, 2460, paintedViewer.xml), true);
  assert.equal(isDiscoverContentSurface([
    node("", "base_image_layer_container", [28, 350, 531, 1188], false, "android.view.View"),
  ], 1080, 2460), false,
  "a tile-sized media layer alone is not sufficient proof of an opened viewer");
  assert.equal(isDiscoverContentSurface(titledViewer.nodes, 1080, 2460, titledViewer.xml), true,
    "Snapchat's viewer root with its title chrome confirms an opened story");
  assert.equal(isDiscoverContentSurface(unidentifiedViewer.nodes, 1080, 2460, unidentifiedViewer.xml), false,
    "a large View without media evidence is not enough to count a viewed tile");
  assert.equal(isDiscoverContentSurface(list.nodes, 1080, 2460), false);
  assert.equal(isDiscoverContentSurface([
    node("", "", [0, 0, 200, 200], false, "android.widget.ImageView"),
  ], 1080, 2460), false, "a small image node is not sufficient evidence of a content viewer");

  const fixture = globalThis.__snapchatDiscoverFixture;
  fixture.currentState = list;
  assert.equal(await openDiscover({
    serial: "test-phone",
    isAborted: () => false,
    onLog: () => {},
    sleep: async () => {},
  }), true);

  const settingsOutfile = path.join(directory, "viewDiscoverSettings.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/settings/snapchat/viewDiscover.ts")],
    outfile: settingsOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { viewDiscoverSettingsSchema } = await import(pathToFileURL(settingsOutfile).href);
  assert.deepEqual(viewDiscoverSettingsSchema.parse({}), {
    enabled: false,
    min: 1,
    max: 3,
    activatePctMin: 100,
    activatePctMax: 100,
    likePercentMin: 0,
    likePercentMax: 0,
    watchSecondsMin: 5,
    watchSecondsMax: 10,
  });
  assert.throws(() => viewDiscoverSettingsSchema.parse({ min: 0 }), "the item count cannot be configured below one");
  assert.throws(() => viewDiscoverSettingsSchema.parse({ likePercentMax: 101 }), "like percentage must be between 0 and 100");

  const toolsSettingsOutfile = path.join(directory, "snapchatToolsSettings.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/settings/snapchat/index.ts")],
    outfile: toolsSettingsOutfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { snapchatToolsSettingsSchema } = await import(pathToFileURL(toolsSettingsOutfile).href);
  const savedTools = snapchatToolsSettingsSchema.parse({
    acceptFriends: { enabled: true },
    massSnap: { enabled: true },
    viewDiscover: { enabled: true },
  });
  assert.equal(savedTools.acceptFriends.enabled, true, "legacy Accept Friends settings remain readable");
  assert.equal(savedTools.massSnap.enabled, true, "legacy Mass Snap settings remain readable");
  assert.equal(savedTools.viewDiscover.enabled, true);

  const mobilePageSource = await fs.readFile(path.join(apiRoot, "../dannys-bot/src/pages/MobilePage.tsx"), "utf8");
  const copyOptionStart = mobilePageSource.indexOf('{ key: "viewDiscover", label: "View Discover", settings: [');
  const copyOptionEnd = mobilePageSource.indexOf("\n  ] },", copyOptionStart);
  assert.ok(copyOptionStart >= 0 && copyOptionEnd > copyOptionStart, "View Discover is present in Copy Settings");
  const discoverCopyOption = mobilePageSource.slice(copyOptionStart, copyOptionEnd);
  for (const setting of [
    'fields: ["enabled"]',
    'fields: ["activatePctMin", "activatePctMax"]',
    'fields: ["min", "max"]',
    'fields: ["likePercentMin", "likePercentMax"]',
    'fields: ["watchSecondsMin", "watchSecondsMax"]',
  ]) {
    assert.ok(discoverCopyOption.includes(setting), `Copy Settings includes ${setting}`);
  }

  console.log("PASS: View Discover uses only live, large df_large_story tiles, finds the scrollable page, and includes every setting in Copy Settings.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
