import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-video-audience-"));

try {
  const outfile = path.join(directory, "find-video-story-audience.mjs");
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/findVideoStoryAudienceControl.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const helper = await import(pathToFileURL(outfile).href);

  const node = (text, desc, resourceId, bounds, visibleToUser = true, clickable = false) => ({
    text,
    desc,
    resourceId,
    bounds,
    visibleToUser,
    clickable,
    className: "",
    packageName: "",
    focusable: false,
    focused: false,
    selected: false,
  });
  const publicRow = node("", "", "com.snapchat.android:id/select_recipients_stories_1", [22, 974, 1058, 1112]);
  const friendsRow = node("", "", "com.snapchat.android:id/select_recipients_stories_0", [22, 833, 1058, 971]);
  const inspectNodes = [
    node("", "", "com.snapchat.android:id/recipient_picker.collection_view", [0, 288, 1080, 2398]),
    node("Post to...", "", "", [45, 715, 184, 760]),
    friendsRow,
    publicRow,
    { ...publicRow },
  ];

  assert.equal(
    helper.findVideoStoryAudienceControl(inspectNodes, "public"),
    publicRow,
    "the textless row 1 resource ID identifies Public, including duplicate inspect nodes",
  );
  assert.equal(
    helper.findVideoStoryAudienceControl(inspectNodes, "friends"),
    friendsRow,
    "the textless row 0 resource ID identifies Friends Only",
  );
  assert.equal(
    helper.findVideoStoryAudienceControl([{ ...publicRow, visibleToUser: false }], "public"),
    undefined,
    "hidden audience rows are never selected",
  );
  const labelFallback = [
    node("My Story", "Public · Friends, followers and everyone", "", [20, 20, 250, 100], true, true),
    node("My Story - Friends only", "Just for friends", "", [20, 120, 250, 200], true, true),
  ];
  assert.equal(
    helper.findVideoStoryAudienceControl(labelFallback, "friends"),
    labelFallback[1],
    "the text fallback requires Friends Only and does not match Public's Friends copy",
  );

  const source = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/tools/uploadVideo.ts"),
    "utf8",
  );
  assert(source.includes('findVideoStoryAudienceControl(state.nodes, "public")'),
    "Upload a Video checks the Public row first");
  assert(source.includes('findVideoStoryAudienceControl(state.nodes, "friends")'),
    "Upload a Video keeps Friends Only as the fallback");

  console.log("PASS: Upload a Video selects the textless live Public row first and Friends Only second.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
