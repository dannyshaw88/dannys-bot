import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-public-story-intro-"));
const outfile = path.join(directory, "dismiss-intro.mjs");

globalThis.__snapPublicIntroFixture = {
  states: [],
  taps: [],
  async dump() {
    return this.states.shift() ?? { xml: "", nodes: [] };
  },
  async tap(_context, node) {
    this.taps.push(node);
    return true;
  },
};

try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/navigation/dismissSnapPublicStoryIntro.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "snapchat-public-story-intro-fixtures",
      setup(builder) {
        builder.onResolve({ filter: /\/runtime$/ }, () => ({
          path: "runtime",
          namespace: "snapchat-public-story-intro-fixtures",
        }));
        builder.onLoad({ filter: /.*/, namespace: "snapchat-public-story-intro-fixtures" }, () => ({
          loader: "js",
          contents: `
            export const center = node => ({
              x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
              y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
            });
            export const dump = async serial => globalThis.__snapPublicIntroFixture.dump(serial);
            export const tapNode = async (context, node) => globalThis.__snapPublicIntroFixture.tap(context, node);
          `,
        }));
      },
    }],
  });

  const helper = await import(pathToFileURL(outfile).href);
  const fixture = globalThis.__snapPublicIntroFixture;
  const logs = [];
  const context = {
    serial: "test-phone",
    isAborted: () => false,
    onLog: message => logs.push(message),
    sleep: async () => {},
  };
  const empty = { xml: "", nodes: [] };
  const titleNode = {
    text: "Introducing your Public Story",
    desc: "",
    resourceId: "",
    className: "TextView",
    packageName: "com.snapchat.android",
    clickable: false,
    focusable: false,
    focused: false,
    selected: false,
    visibleToUser: true,
    bounds: [100, 100, 400, 140],
  };
  const okayLabel = {
    ...titleNode,
    text: "OK",
    className: "TextView",
    bounds: [220, 500, 280, 540],
  };
  const okayButton = {
    ...titleNode,
    text: "",
    desc: "",
    resourceId: "public_story_intro_ok",
    className: "Button",
    clickable: true,
    bounds: [180, 480, 320, 560],
  };
  const intro = { xml: "", nodes: [titleNode, okayLabel, okayButton] };

  fixture.states = [intro];
  assert.equal(
    await helper.dismissSnapPublicStoryIntroduction(context, empty),
    "dismissed",
    "detects and dismisses the introduction when it appears after the audience-page read",
  );
  assert.deepEqual(fixture.taps.map(node => node.resourceId), ["public_story_intro_ok"],
    "taps the smallest live clickable control containing the visible OK label");
  assert(logs.some(message => message.includes("dismissed the Introducing Your Public Story notice")));

  fixture.taps.length = 0;
  fixture.states = [{ xml: "", nodes: [] }, intro];
  assert.equal(
    await helper.dismissSnapPublicStoryIntroduction(context, empty),
    "dismissed",
    "keeps polling briefly when the public-story introduction appears on a later UI read",
  );
  assert.equal(fixture.taps.length, 1, "sends only one tap to the introduction button");

  fixture.taps.length = 0;
  fixture.states = [];
  const noButton = { xml: "", nodes: [titleNode] };
  assert.equal(
    await helper.dismissSnapPublicStoryIntroduction(context, noButton),
    "failed",
    "fails closed when the introduction is visible but its live OK control is missing",
  );
  assert.equal(fixture.taps.length, 0, "does not guess a button location");

  fixture.states = [];
  assert.equal(
    await helper.dismissSnapPublicStoryIntroduction(context, empty),
    "not-present",
    "does not mistake an ordinary audience page for the introduction",
  );

  const uploadSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/tools/uploadSnap.ts"),
    "utf8",
  );
  const introCall = uploadSource.indexOf("dismissSnapPublicStoryIntroduction(context, state)");
  const nextPopupCall = uploadSource.indexOf("dismissSnapAddToStoryNotice(context, state)");
  assert(introCall >= 0 && nextPopupCall > introCall,
    "checks for the delayed public-story introduction immediately after selecting the audience");

  console.log("PASS: Upload a Snap detects and dismisses the delayed Public Story introduction safely.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
  delete globalThis.__snapPublicIntroFixture;
}
