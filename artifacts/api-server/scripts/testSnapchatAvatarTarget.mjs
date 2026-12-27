import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

// Device-free checks for the Snapchat account tree readings. Bundles the pure
// reading module and drives it with synthetic Camera/Profile trees, including
// the tree shapes that previously left the top-left avatar untappable.

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "test-snapchat-avatar-"));
const bundlePath = path.join(directory, "accountTreeReading.mjs");

await build({
  entryPoints: [path.resolve(apiRoot, "src/mobile/hst/snapchat/navigation/accountTreeReading.ts")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});

const reading = await import(pathToFileURL(bundlePath).href);

const node = (id, bounds, { text = "", desc = "", clickable = false } = {}) => ({
  text,
  desc,
  resourceId: id ? `com.snapchat.android:id/${id}` : "",
  className: "android.view.ViewGroup",
  packageName: "com.snapchat.android",
  clickable,
  focusable: false,
  focused: false,
  selected: false,
  bounds,
});

const state = nodes => ({ xml: "", nodes });
const WIDTH = 720;
const HEIGHT = 1600;
const avatarBounds = [41, 0, 182, 141];
const avatarCentre = { x: 112, y: 71 };

// 1. The avatar element is preferred over a larger clickable wrapper that also
//    contains it, and the tap point is the avatar's own centre.
const withWrapper = reading.avatarCandidates(
  state([
    node("root", [0, 0, 720, 1600], { clickable: true }),
    node("header_container", [0, 0, 300, 190], { clickable: true }),
    node("neon_header_avatar", avatarBounds),
  ]),
  WIDTH,
  HEIGHT,
);
assert.ok(withWrapper.length >= 1);
assert.equal(withWrapper[0].rank, 0, "the avatar element must outrank the wrapper around it");
assert.equal(withWrapper[0].why.includes("neon_header_avatar"), true);
assert.deepEqual(reading.center(withWrapper[0].node), avatarCentre);
assert.ok(
  withWrapper.slice(1).every(candidate => candidate.rank > 0),
  "a labelled or wrapper control must never outrank the avatar",
);

// 2. A different build that names the avatar "avatar" is still found, and an
//    untrusted surrounding node is not selected instead of it.
const otherId = reading.avatarCandidates(
  state([
    node("root", [0, 0, 720, 1600], { clickable: true }),
    node("avatar", [72, 20, 210, 158]),
  ]),
  WIDTH,
  HEIGHT,
);
assert.equal(otherId.length, 1, "a full-screen clickable root must not become a candidate");
assert.equal(otherId[0].rank, 0);

// 2b. An avatar-named node far outside the header zone is not a tap target.
assert.equal(
  reading.avatarCandidates(state([node("avatar", [72, 632, 210, 770])]), WIDTH, HEIGHT).length,
  0,
);

// 3. Camera header with no avatar resource id: a labelled profile control wins.
const labelled = reading.avatarCandidates(
  state([node("header_profile_button", [30, 20, 170, 160], { clickable: true, desc: "Profile" })]),
  WIDTH,
  HEIGHT,
);
assert.equal(labelled.length, 1);
assert.equal(labelled[0].rank, 1);

// 4. No avatar id and no label: an unlabelled icon button in the zone is used.
const unlabelled = reading.avatarCandidates(
  state([node("", [30, 20, 170, 160], { clickable: true })]),
  WIDTH,
  HEIGHT,
);
assert.equal(unlabelled.length, 1);
assert.equal(unlabelled[0].rank, 2);

// 5. A labelled header button that is neither profile nor avatar is never
//    chosen in place of the avatar - the action must skip instead of mis-tap.
const unrelated = reading.avatarCandidates(
  state([node("header_settings_button", [30, 20, 170, 160], { clickable: true, desc: "Settings" })]),
  WIDTH,
  HEIGHT,
);
assert.equal(unrelated.length, 0, "an unrelated labelled button must not be tapped");

// 6. Nothing in the top-left zone means no tap target at all.
const empty = reading.avatarCandidates(
  state([node("camera_capture_button", [300, 1300, 420, 1420], { clickable: true, desc: "Capture" })]),
  WIDTH,
  HEIGHT,
);
assert.equal(empty.length, 0);

// 7. Diagnostics stay readable when the tree exposes odd shapes.
assert.match(
  reading.describeTopLeftNodes(state([node("neon_header_avatar", avatarBounds)]), WIDTH, HEIGHT),
  /neon_header_avatar\[41,0,182,141\]/,
);
assert.equal(reading.describeTopLeftNodes(state([]), WIDTH, HEIGHT), "none");
assert.match(reading.screenSignature(state([node("camera_page", [0, 0, 720, 1600])])), /camera_page/);

// 8. Username readings: the dedicated row is authoritative, a differently
//    named row is authoritative, and a bare @handle is reported as unverified.
const exact = reading.profileUsernameReading(
  state([node("profile-username", [40, 300, 400, 340], { text: "@Danny_Test" })]),
);
assert.deepEqual(exact, { value: "Danny_Test", source: "profile-username", authoritative: true });

const renamed = reading.profileUsernameReading(
  state([node("profile_username_text", [40, 300, 400, 340], { text: "danny_test" })]),
);
assert.equal(renamed.authoritative, true);
assert.equal(renamed.value, "danny_test");
assert.match(renamed.source, /profile_username_text/);

const mentionOnly = reading.profileUsernameReading(
  state([node("display_name", [40, 250, 400, 290], { text: "@danny_test" })]),
);
assert.equal(mentionOnly.authoritative, false, "a bare @handle must never authorise a logout");
assert.equal(mentionOnly.value, "danny_test");

assert.equal(reading.profileUsernameReading(state([node("profile_scroll_view", [0, 200, 720, 1500])])), null);
assert.match(reading.profileSurfaceSignature(state([node("avatar", [10, 10, 90, 90])])), /avatar/);

const snapchatProfileSource = await fs.readFile(
  path.join(apiRoot, "src/mobile/hst/snapchat/navigation/openSnapchatProfile.ts"),
  "utf8",
);
assert.match(
  snapchatProfileSource,
  /"camera_page",\s*"camera_capture_button",\s*"lenses_camera_carousel_list"/,
  "Snapchat's live lens carousel is recognized as a Camera surface",
);

// 9. Older Snapchat layouts can expose the profile tabs and exact configured
//    handle as plain text without the newer profile resource IDs.
const olderProfile = state([
  node("", [30, 360, 300, 420], { text: "My account" }),
  node("", [300, 360, 600, 420], { text: "Public Profile" }),
  node("", [40, 300, 320, 340], { text: "cpeters99x" }),
]);
assert.equal(reading.hasSnapchatProfileTabSignature(olderProfile), true);
assert.deepEqual(
  reading.profileUsernameReading(olderProfile, "cpeters99x"),
  {
    value: "cpeters99x",
    source: 'exact visible handle on the Snapchat profile tabs ("no resource-id")',
    authoritative: false,
  },
);
assert.equal(reading.profileUsernameReading(olderProfile, "different_user"), null);
assert.equal(
  reading.hasSnapchatProfileTabSignature(state([node("", [0, 0, 200, 40], { text: "Public Profile" })])),
  false,
  "one profile tab alone must not identify the screen",
);

await fs.rm(directory, { recursive: true, force: true });
console.log("Snapchat avatar target and username reading checks passed.");
