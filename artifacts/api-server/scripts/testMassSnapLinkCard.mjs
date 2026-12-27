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
    Math.round(value * (index % 2 === 0 ? width / 1080 : height / 2460)),
  );
  const rect = bounds => `[${bounds[0]},${bounds[1]}][${bounds[2]},${bounds[3]}]`;

  function makeCard(width, height, { wrapperClass = "android.widget.LinearLayout", nested = false, extra = false, offset = 0 } = {}) {
    const cardBounds = scaleBounds([103, 971 + offset, 978, 1158 + offset], width, height);
    const imageBounds = scaleBounds([103, 971 + offset, 290, 1158 + offset], width, height);
    const contentBounds = scaleBounds([290, 971 + offset, 978, 1158 + offset], width, height);
    const image = `<node class="android.widget.FrameLayout" bounds="${rect(imageBounds)}"><node class="android.widget.ImageView" bounds="${rect(imageBounds)}"/></node>`;
    const content = `<node class="android.view.ViewGroup" bounds="${rect(contentBounds)}"><node class="android.widget.TextView" bounds="${rect(contentBounds)}"/></node>`;
    const accessory = extra
      ? `<node class="android.view.View" bounds="${rect(scaleBounds([920, 980 + offset, 950, 1010 + offset], width, height))}"/>`
      : "";
    const card = `<node class="${wrapperClass}" bounds="${rect(cardBounds)}">${image}${content}${accessory}</node>`;
    const wrapper = nested
      ? `<node class="android.widget.FrameLayout" bounds="${rect(scaleBounds([80, 950 + offset, 1000, 1180 + offset], width, height))}">${card}</node>`
      : card;
    return { xml: `<hierarchy><node class="android.widget.FrameLayout" bounds="${rect([0, 0, width, height])}">${wrapper}</node></hierarchy>`, cardBounds };
  }

  const standard = makeCard(1080, 2460);
  const standardMatch = findMassSnapLinkCardCenter(standard.xml);
  assert.deepEqual(standardMatch?.bounds, standard.cardBounds,
    "the existing two-child card layout remains detectable");

  const smallerWrapper = makeCard(720, 1650, {
    wrapperClass: "android.widget.RelativeLayout",
    nested: true,
    extra: true,
  });
  const smallerWrapperMatch = findMassSnapLinkCardCenter(smallerWrapper.xml);
  assert.deepEqual(smallerWrapperMatch?.bounds, smallerWrapper.cardBounds,
    "a smaller nested wrapper with extra children is selected at a different phone resolution");
  assert.deepEqual(smallerWrapperMatch && { x: smallerWrapperMatch.x, y: smallerWrapperMatch.y }, {
    x: Math.round((smallerWrapper.cardBounds[0] + smallerWrapper.cardBounds[2]) / 2),
    y: Math.round((smallerWrapper.cardBounds[1] + smallerWrapper.cardBounds[3]) / 2),
  }, "the drag point comes from the selected wrapper's live bounds");

  const secondCard = makeCard(720, 1650, { offset: 260 });
  const twoCards = `<hierarchy><node class="android.widget.FrameLayout" bounds="${rect([0, 0, 720, 1650])}">${smallerWrapper.xml.replace(/^<hierarchy><node[^>]*>|<\/node><\/hierarchy>$/g, "")}${secondCard.xml.replace(/^<hierarchy><node[^>]*>|<\/node><\/hierarchy>$/g, "")}</node></hierarchy>`;
  assert.equal(findMassSnapLinkCardCenter(twoCards), null,
    "multiple separate card thumbnails remain ambiguous and are not dragged");

  assert.equal(findMassSnapLinkCardCenter(
    '<hierarchy><node class="android.widget.FrameLayout" bounds="[0,0][720,1650]"><node class="android.widget.TextView" bounds="[10,20][200,80]"/></node></hierarchy>',
  ), null, "a screen without an image-and-content card is rejected");

  console.log("PASS: Mass Snap finds the smallest live link-card wrapper across layouts and resolutions, while rejecting ambiguity.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
