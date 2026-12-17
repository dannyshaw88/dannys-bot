import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-upload-daily-"));
const previousDataDir = process.env.EQUINOX_DATA_DIR;
const originalRandom = Math.random;
process.env.EQUINOX_DATA_DIR = directory;

async function bundle(entry, outfile, fixtureName) {
  await build({
    entryPoints: [path.join(apiRoot, entry)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: fixtureName,
      setup(builder) {
        builder.onResolve({ filter: /\/storage$/ }, () => ({
          path: "storage",
          namespace: fixtureName,
        }));
        if (fixtureName === "upload-tool-fixtures") {
          builder.onResolve(
            { filter: /androidManager|\/runtime$|\/navigation\/(?:applySnapImageCrop|attachSnapLink|addSnapCaption|attachImageSnapLink|addImageSnapCaption)$/ },
            args => ({ path: args.path, namespace: fixtureName }),
          );
        }
        builder.onLoad({ filter: /.*/, namespace: fixtureName }, ({ path: importPath }) => {
          if (importPath === "storage") {
            return {
              contents: `export const sqlite = { name: ${JSON.stringify(path.join(directory, "test.db"))} };`,
              loader: "js",
            };
          }
          if (importPath.endsWith("/runtime")) {
            return {
              contents: `
                export const center = node => ({
                  x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
                  y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
                });
                export const dump = async () => ({ xml: "", nodes: [] });
                export const logAction = (context, message) => context.onLog(message);
                export const randomCount = (min, max) => min;
                export const shortResourceId = node => node.resourceId;
                export const tapNode = async () => true;
                export const waitForSnapchatPageSettle = async () => 0;
              `,
              loader: "js",
            };
          }
          if (importPath.includes("androidManager")) {
            return {
              contents: `
                export const getScreenSizeAsync = async () => ({ w: 1, h: 1 });
                export const keyevent = async () => {};
                export const pushFileToDevice = async () => "device-path";
                export const removeDeviceFileStrict = async () => {};
                export const tap = async () => {};
              `,
              loader: "js",
            };
          }
          return {
            contents: `
              export const applySnapImageCrop = async () => true;
              export const attachSnapLink = async () => true;
              export const addSnapCaption = async () => true;
              export const attachImageSnapLink = async () => true;
              export const addImageSnapCaption = async () => true;
            `,
            loader: "js",
          };
        });
      },
    }],
  });
  return await import(pathToFileURL(outfile).href);
}

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

try {
  const snapHelper = await bundle(
    "src/mobile/hst/snapchat/tools/uploadSnapDailyLimit.ts",
    path.join(directory, "snap-helper.mjs"),
    "snap-helper-fixtures",
  );
  const videoHelper = await bundle(
    "src/mobile/hst/snapchat/tools/uploadVideoDailyLimit.ts",
    path.join(directory, "video-helper.mjs"),
    "video-helper-fixtures",
  );
  const today = new Date(2026, 9, 21, 12);
  const tomorrow = new Date(2026, 9, 22, 0, 1);
  const context = {
    serial: "phone-a",
    slotId: "stable-slot",
    slotIdx: 0,
    targetUsername: "@Account.One",
    tools: {
      uploadSnap: { maxUploadsEnabled: true, maxUploadsMin: 2, maxUploadsMax: 5 },
      uploadVideo: { maxUploadsEnabled: true, maxUploadsMin: 3, maxUploadsMax: 7 },
    },
  };

  Math.random = () => 0;
  const snapLimit = snapHelper.dailyUploadSnapState(context, false, today).limit;
  assert.equal(snapLimit, 2);
  for (let call = 0; call < 4; call++) {
    assert.equal(snapHelper.dailyUploadSnapState(context, false, today).limit, snapLimit);
  }
  snapHelper.dailyUploadSnapState(context, true, today);
  const snapReload = await import(`${pathToFileURL(path.join(directory, "snap-helper.mjs")).href}?restart=1`);
  assert.deepEqual(snapReload.dailyUploadSnapState(context, false, today), {
    date: localDay(today), count: 1, limit: 2, rangeMin: 2, rangeMax: 5,
  });
  const editableSnapContext = {
    ...context,
    slotId: "editable-snap-cap",
    tools: {
      ...context.tools,
      uploadSnap: { ...context.tools.uploadSnap, maxUploadsMin: 1, maxUploadsMax: 1 },
    },
  };
  assert.equal(snapHelper.dailyUploadSnapState(editableSnapContext, false, today).limit, 1);
  snapHelper.dailyUploadSnapState(editableSnapContext, true, today);
  editableSnapContext.tools.uploadSnap.maxUploadsMin = 10;
  editableSnapContext.tools.uploadSnap.maxUploadsMax = 10;
  const expandedSnapCap = snapHelper.dailyUploadSnapState(editableSnapContext, false, today);
  assert.deepEqual({ count: expandedSnapCap.count, limit: expandedSnapCap.limit }, { count: 1, limit: 10 },
    "changing Snap's cap from 1 to 10 the same day preserves the upload and updates the cap");
  Math.random = () => 0.999999;
  const videoLimit = videoHelper.dailyUploadVideoState(context, false, today).limit;
  assert.equal(videoLimit, 7);
  videoHelper.dailyUploadVideoState(context, true, today);
  assert.equal(videoHelper.dailyUploadVideoState(context, false, today).count, 1);
  const editableVideoContext = {
    ...context,
    slotId: "editable-video-cap",
    tools: {
      ...context.tools,
      uploadVideo: { ...context.tools.uploadVideo, maxUploadsMin: 1, maxUploadsMax: 1 },
    },
  };
  assert.equal(videoHelper.dailyUploadVideoState(editableVideoContext, false, today).limit, 1);
  videoHelper.dailyUploadVideoState(editableVideoContext, true, today);
  editableVideoContext.tools.uploadVideo.maxUploadsMin = 10;
  editableVideoContext.tools.uploadVideo.maxUploadsMax = 10;
  const expandedVideoCap = videoHelper.dailyUploadVideoState(editableVideoContext, false, today);
  assert.deepEqual({ count: expandedVideoCap.count, limit: expandedVideoCap.limit }, { count: 1, limit: 10 },
    "changing Video's cap from 1 to 10 the same day preserves the upload and updates the cap");
  const legacyCapKey = JSON.stringify(["legacy-cap-slot", "legacy.user"]);
  for (const [tool, filename] of [
    ["snap", "snapchat-upload-snap-daily.json"],
    ["video", "snapchat-upload-video-daily.json"],
  ]) {
    const ledgerPath = path.join(directory, filename);
    const ledger = JSON.parse(await fs.readFile(ledgerPath, "utf8"));
    ledger[legacyCapKey] = { date: localDay(today), count: 1, limit: 1 };
    await fs.writeFile(ledgerPath, JSON.stringify(ledger));
    const legacyContext = {
      ...context,
      slotId: "legacy-cap-slot",
      targetUsername: "@Legacy.User",
      tools: {
        ...context.tools,
        [tool === "snap" ? "uploadSnap" : "uploadVideo"]: {
          ...context.tools[tool === "snap" ? "uploadSnap" : "uploadVideo"],
          maxUploadsMin: 10,
          maxUploadsMax: 10,
        },
      },
    };
    const migrated = tool === "snap"
      ? snapHelper.dailyUploadSnapState(legacyContext, false, today)
      : videoHelper.dailyUploadVideoState(legacyContext, false, today);
    assert.deepEqual({ count: migrated.count, limit: migrated.limit }, { count: 1, limit: 10 },
      `${tool} upgrades an old ledger to current settings without clearing today's count`);
  }
  assert.equal(snapHelper.dailyUploadSnapState(context, false, today).count, 1,
    "Snap and Video limits keep separate counts");
  const otherAccount = { ...context, targetUsername: "replacement.account" };
  assert.equal(videoHelper.dailyUploadVideoState(otherAccount, false, today).count, 0);

  const disabledContext = {
    ...context,
    slotId: "disabled-slot",
    tools: { ...context.tools, uploadSnap: { maxUploadsEnabled: false, maxUploadsMin: 1, maxUploadsMax: 2 } },
  };
  assert.equal(snapHelper.dailyUploadSnapState(disabledContext, true, today).limit, null);
  disabledContext.tools.uploadSnap.maxUploadsEnabled = true;
  assert.equal(snapHelper.dailyUploadSnapState(disabledContext, false, today).count, 1,
    "uploads are counted even while the cap toggle is off");
  assert.equal(snapHelper.dailyUploadSnapState(disabledContext, false, today).limit, 2);
  const zeroLimitContext = {
    ...context,
    slotId: "zero-slot",
    tools: {
      ...context.tools,
      uploadSnap: { maxUploadsEnabled: true, maxUploadsMin: 0, maxUploadsMax: 0 },
    },
  };
  assert.equal(snapHelper.dailyUploadSnapState(zeroLimitContext, false, today).limit, 0);
  assert.equal(snapHelper.dailyUploadSnapState(context, false, tomorrow).count, 0);

  const todayText = localDay(new Date());
  const accountKey = JSON.stringify(["capped-slot", "capped.account"]);
  for (const [tool, ledgerName] of [
    ["snap", "snapchat-upload-snap-daily.json"],
    ["video", "snapchat-upload-video-daily.json"],
  ]) {
    await fs.writeFile(path.join(directory, ledgerName), JSON.stringify({
      [accountKey]: { date: todayText, count: 1, limit: 1 },
    }));
    const entry = tool === "snap"
      ? "src/mobile/hst/snapchat/tools/uploadSnap.ts"
      : "src/mobile/hst/snapchat/tools/uploadVideo.ts";
    const toolModule = await bundle(entry, path.join(directory, `${tool}-tool.mjs`), "upload-tool-fixtures");
    if (tool === "snap") {
      const title = {
        text: "Save changes?", desc: "", resourceId: "", className: "TextView",
        packageName: "com.snapchat.android", clickable: false, focusable: false,
        focused: false, selected: false, visibleToUser: true, bounds: [100, 100, 500, 140],
      };
      const discardLabel = {
        ...title, text: "Discard changes", bounds: [200, 300, 500, 350],
      };
      const discardButton = {
        ...title, text: "", clickable: true, bounds: [180, 280, 520, 370],
      };
      assert.equal(
        toolModule.findSnapDiscardChangesControl([title, discardLabel, discardButton]),
        discardButton,
        "Snap recognizes the visible Discard changes control only inside Save changes");
      assert.equal(
        toolModule.findSnapDiscardChangesControl([
          { ...title, visibleToUser: false },
          { ...discardLabel, visibleToUser: false },
          discardButton,
        ]),
        undefined,
        "Snap ignores hidden Save changes controls",
      );
    }
    let mediaSelections = 0;
    const logs = [];
    const uploadContext = {
      serial: "phone-b",
      slotId: "capped-slot",
      slotIdx: 0,
      targetUsername: "@Capped.Account",
      path,
      tools: {
        uploadSnap: {
          enabled: true, min: 1, max: 1, activatePctMin: 100, activatePctMax: 100,
          maxUploadsEnabled: true, maxUploadsMin: 1, maxUploadsMax: 1,
          directoryPath: directory, selectAtRandom: false,
        },
        uploadVideo: {
          enabled: true, min: 1, max: 1, activatePctMin: 100, activatePctMax: 100,
          maxUploadsEnabled: true, maxUploadsMin: 1, maxUploadsMax: 1,
          directoryPath: directory, selectAtRandom: false, addLink: false, linkUrl: "", caption: "",
        },
      },
      pickLocalFolderImage: async () => { mediaSelections++; return "photo.jpg"; },
      pickLocalFolderVideo: async () => { mediaSelections++; return "clip.mp4"; },
      onLog: message => logs.push(message),
      onProgress: () => {},
      onMetric: () => {},
      isAborted: () => false,
      effectiveTypingProfile: () => ({}),
      sleep: async () => {},
    };
    const result = tool === "snap"
      ? await toolModule.runUploadSnap(uploadContext)
      : await toolModule.runUploadVideo(uploadContext);
    assert.equal(result, "not-started", `${tool} skips cleanly after reaching its daily cap`);
    assert.equal(mediaSelections, 0, `${tool} does not select or stage media after reaching its daily cap`);
    assert(logs.some(message => message.includes("Max Uploads/Day 1/1")),
      `${tool} logs its per-day count and cap`);
  }

  const snapSchema = await bundle(
    "src/mobile/hst/settings/snapchat/uploadSnap.ts",
    path.join(directory, "snap-schema.mjs"),
    "snap-schema-fixtures",
  );
  const videoSchema = await bundle(
    "src/mobile/hst/settings/snapchat/uploadVideo.ts",
    path.join(directory, "video-schema.mjs"),
    "video-schema-fixtures",
  );
  for (const schemaModule of [snapSchema, videoSchema]) {
    const parsed = schemaModule.uploadSnapSettingsSchema?.parse({})
      ?? schemaModule.uploadVideoSettingsSchema.parse({});
    assert.equal(parsed.maxUploadsEnabled, false);
    assert.equal(parsed.maxUploadsMin, 1);
    assert.equal(parsed.maxUploadsMax, 2);
  }
  const snapSettings = snapSchema.uploadSnapSettingsSchema.parse({});
  assert.equal(snapSettings.addLink, false);
  assert.equal(snapSettings.linkUrl, "");
  assert.equal(snapSettings.caption, "");

  const androidManagerSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/androidManager.ts"),
    "utf8",
  );
  const mobilePageSource = await fs.readFile(
    path.resolve(apiRoot, "../dannys-bot/src/pages/MobilePage.tsx"),
    "utf8",
  );
  const snapUploadSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/tools/uploadSnap.ts"),
    "utf8",
  );
  const videoUploadSource = await fs.readFile(
    path.join(apiRoot, "src/mobile/hst/snapchat/tools/uploadVideo.ts"),
    "utf8",
  );
  for (const [tool, source] of [["Upload a Snap", snapUploadSource], ["Upload a Video", videoUploadSource]]) {
    assert(source.includes('replace(/[?!.]+$/, "") === "share to public story"'),
      `${tool} recognizes the Share to Public Story confirmation`);
    assert(source.includes("state.nodes.filter(node => node.visibleToUser !== false)"),
      `${tool} ignores hidden accessibility nodes when detecting the popup`);
    assert(source.includes('findLabeledControl(visibleNodes, "share")'),
      `${tool} targets the visible Share button`);
    assert(source.includes('findLabeledControl(visibleNodes, "cancel")'),
      `${tool} confirms the Share dialog is open`);
    assert(source.includes('findLabeledControl(visibleNodes, "ok")'),
      `${tool} targets the visible OK button on the optional introduction popup`);
    if (tool === "Upload a Snap") {
      assert(source.includes("continuing to the final Send chevron"),
        "Upload a Snap treats the Public Story Share prompt as an intermediate step");
      assert(source.includes("tapping the final Send chevron to publish"),
        "Upload a Snap always taps the final Send chevron after dismissing optional prompts");
      assert(source.includes('findLabeledControl(visibleNodes, "discard changes")'),
        "Upload a Snap detects the live Discard changes control");
      assert(source.includes("Discard changes while returning from the editor"),
        "Upload a Snap checks for Save changes after Send and during exit");
      assert.match(source, /for \(let press = 1; press <= 2 && discardResult !== "blocked"; press\+\+\)/,
        "Upload a Snap uses two Android Back presses after adding Discard changes handling");
      assert(source.includes("Android Back press ${press}/2"),
        "Upload a Snap logs the reduced two-press cleanup");
      assert.doesNotMatch(source, /if \(!publicStoryShared\)/,
        "Upload a Snap cannot skip the final Send chevron after an intermediate prompt");
    } else {
      assert.match(source, /if \(!publicStoryShared\) \{\s*const \{ w: screenWidth, h: screenHeight \}/,
        `${tool} retains the existing Public Story share-confirmation submission flow`);
    }
  }
  for (const controlId of [
    "snapchatUploadSnapClickText",
  ]) {
    assert(androidManagerSource.includes(`"${controlId}"`), `${controlId} is accepted by the device calibration map`);
    assert(mobilePageSource.includes(`id: "${controlId}"`), `${controlId} is available in Mirror Controls`);
  }

  console.log("PASS: daily caps persist and update after same-day setting edits; Snap/Video popup handling and link/caption settings remain registered.");
} finally {
  Math.random = originalRandom;
  if (previousDataDir === undefined) delete process.env.EQUINOX_DATA_DIR;
  else process.env.EQUINOX_DATA_DIR = previousDataDir;
  await fs.rm(directory, { recursive: true, force: true });
}
