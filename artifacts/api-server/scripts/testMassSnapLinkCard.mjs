import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "test-mass-snap-link-card-"));
const bundlePath = path.join(directory, "massSnapLinkCard.mjs");

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/massSnapLinkCard.ts")],
    outfile: bundlePath,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
  });
  const { findMassSnapLinkCardCenter } = await import(pathToFileURL(bundlePath).href);

  const scaleBounds = (bounds, width, height) => bounds.map((value, index) =>
    Math.round(value * (index % 2 === 0 ? width / 720 : height / 1650)),
  );
  const rect = bounds => `[${bounds[0]},${bounds[1]}][${bounds[2]},${bounds[3]}]`;

  function makeCard(width, height, offset = 0) {
    const cardBounds = scaleBounds([190, 640 + offset, 491, 776 + offset], width, height);
    const imageBounds = scaleBounds([190, 640 + offset, 326, 776 + offset], width, height);
    const contentBounds = scaleBounds([326, 640 + offset, 491, 776 + offset], width, height);
    const snapchat = 'package="com.snapchat.android"';
    const card = `<node class="android.widget.LinearLayout" ${snapchat} bounds="${rect(cardBounds)}">` +
      `<node class="android.widget.FrameLayout" ${snapchat} bounds="${rect(imageBounds)}"><node class="android.widget.ImageView" ${snapchat} bounds="${rect(imageBounds)}"/></node>` +
      `<node class="android.view.ViewGroup" ${snapchat} bounds="${rect(contentBounds)}">` +
      `<node class="android.widget.TextView" ${snapchat} bounds="${rect(scaleBounds([326, 658 + offset, 491, 720 + offset], width, height))}"/>` +
      `<node class="android.widget.TextView" ${snapchat} bounds="${rect(scaleBounds([326, 720 + offset, 479, 758 + offset], width, height))}"/>` +
      `</node></node>`;
    return { xml: card, cardBounds };
  }

  const musicPill = `<node class="android.view.View" package="com.snapchat.android" bounds="[168,80][552,160]">` +
    `<node class="android.widget.TextView" package="com.snapchat.android" bounds="[244,103][482,136]"/>` +
    `<node class="android.widget.ImageView" package="com.snapchat.android" bounds="[512,108][536,132]"/>` +
    `</node>`;
  const systemStatusPill = `<node class="android.widget.LinearLayout" package="com.android.systemui" bounds="[47,5][214,68]">` +
    `<node class="android.widget.TextView" package="com.android.systemui" bounds="[47,20][126,53]"/>` +
    `<node class="android.widget.FrameLayout" package="com.android.systemui" bounds="[126,5][214,68]">` +
    `<node class="android.widget.ImageView" package="com.android.systemui" bounds="[126,5][170,68]"/></node>` +
    `</node>`;
  const card720 = makeCard(720, 1650);
  const dumpTree = `<hierarchy><node class="android.widget.FrameLayout" package="com.snapchat.android" bounds="[0,0][720,1650]">${systemStatusPill}${musicPill}${card720.xml}</node></hierarchy>`;
  const actualDumpMatch = findMassSnapLinkCardCenter(dumpTree);
  assert.deepEqual(actualDumpMatch?.bounds, [190, 640, 491, 776],
    "the Snapchat card row is selected while matching SystemUI status and Snapchat music pills are ignored");
  assert.deepEqual(actualDumpMatch && { x: actualDumpMatch.x, y: actualDumpMatch.y }, { x: 341, y: 708 },
    "the drag point is the actual live card-wrapper center from the inspect dump");

  const smallerResolution = makeCard(360, 825);
  const smallerMatch = findMassSnapLinkCardCenter(
    `<hierarchy><node class="android.widget.FrameLayout" package="com.snapchat.android" bounds="[0,0][360,825]">${smallerResolution.xml}</node></hierarchy>`,
  );
  assert.deepEqual(smallerMatch?.bounds, smallerResolution.cardBounds,
    "the same exact card structure is found when rendered smaller on a lower-resolution phone");

  const secondCard = makeCard(720, 1650, 260);
  const twoCards = `<hierarchy><node class="android.widget.FrameLayout" package="com.snapchat.android" bounds="[0,0][720,1650]">${card720.xml}${secondCard.xml}</node></hierarchy>`;
  assert.equal(findMassSnapLinkCardCenter(twoCards), null,
    "multiple actual card rows remain ambiguous and are not dragged");

  assert.equal(findMassSnapLinkCardCenter(
    '<hierarchy><node class="android.widget.FrameLayout" package="com.snapchat.android" bounds="[0,0][720,1650]"><node class="android.widget.TextView" package="com.snapchat.android" bounds="[10,20][200,80]"/></node></hierarchy>',
  ), null, "a screen without an image-and-content card is rejected");

  assert.equal(findMassSnapLinkCardCenter(
    `<hierarchy>${systemStatusPill}</hierarchy>`,
  ), null, "a system UI status-bar row is never treated as a Snapchat link card");

  console.log("PASS: Mass Snap isolates Snapchat's two-child card from SystemUI and nearby controls, and accepts smaller proportional bounds.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
