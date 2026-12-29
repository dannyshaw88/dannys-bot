import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "google-chrome-dm-video-"));
const sourceDir = path.join(root, "source");
const dataDir = path.join(root, "user-data");
const previousDataDirectory = process.env.EQUINOX_DATA_DIR;
await fs.mkdir(sourceDir, { recursive: true });
process.env.EQUINOX_DATA_DIR = dataDir;

try {
  const buildResult = await build({
    entryPoints: [new URL("../src/instagram/googleChromeDmVideoLibrary.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    external: ["node:*"],
    logLevel: "silent",
  });
  const modulePath = path.join(root, "googleChromeDmVideoLibrary.mjs");
  await fs.writeFile(modulePath, buildResult.outputFiles[0].text);
  const library = await import(pathToFileURL(modulePath).href);

  await fs.writeFile(path.join(sourceDir, "clip-10.mov"), Buffer.from("ten"));
  await fs.writeFile(path.join(sourceDir, "clip-2.mp4"), Buffer.from("two"));
  await fs.writeFile(path.join(sourceDir, "cover.jpg"), Buffer.from("not a video"));
  await fs.mkdir(path.join(sourceDir, "nested"), { recursive: true });
  await fs.writeFile(path.join(sourceDir, "nested", "hidden.mp4"), Buffer.from("nested"));
  const listed = await library.listGoogleChromeDmVideoFiles(sourceDir);
  assert.deepEqual(listed.map(file => file.fileName), ["clip-2.mp4", "clip-10.mov"],
    "the selected folder lists supported video files in natural order without descending into subfolders");
  await assert.rejects(library.listGoogleChromeDmVideoFiles("relative-folder"), /absolute PC folder path/);
  await assert.rejects(library.listGoogleChromeDmVideoFiles(path.join(root, "missing")), /folder is not available/);

  const sourcePath = path.join(sourceDir, "repeat-me.mp4");
  await fs.writeFile(sourcePath, Buffer.from("video bytes"));
  const saved = await library.saveGoogleChromeDmVideo(sourcePath);
  assert.equal(saved.fileName, "repeat-me.mp4");
  assert.equal(saved.sizeBytes, 11);
  assert.notEqual(saved.filePath, sourcePath, "Aura Farming keeps its own reusable local copy");
  assert.equal(await fs.readFile(saved.filePath, "utf8"), "video bytes");
  assert.deepEqual(library.getGoogleChromeDmVideo(), saved);
  const reloadedLibrary = await import(`${pathToFileURL(modulePath).href}?after-restart`);
  assert.deepEqual(reloadedLibrary.getGoogleChromeDmVideo(), saved,
    "the selected video remains available after a fresh API module loads");

  const followersVideo = await library.saveGoogleChromeDmVideo(sourcePath, "followers");
  const likesVideo = await library.saveGoogleChromeDmVideo(sourcePath, "likes");
  assert.notEqual(followersVideo.filePath, likesVideo.filePath,
    "each source stores an independent local copy");
  assert.deepEqual(library.getGoogleChromeDmVideo("followers"), followersVideo);
  assert.deepEqual(library.getGoogleChromeDmVideo("likes"), likesVideo);
  assert.equal(library.getGoogleChromeDmVideo("groupMembers"), null,
    "saving one source does not populate another source");

  const tooLargePath = path.join(sourceDir, "too-large.mp4");
  await fs.writeFile(tooLargePath, Buffer.alloc(0));
  await fs.truncate(tooLargePath, library.GOOGLE_CHROME_DM_VIDEO_MAX_BYTES + 1);
  await assert.rejects(
    library.saveGoogleChromeDmVideo(tooLargePath),
    /up to 25 MB/,
  );
  await assert.rejects(
    library.saveGoogleChromeDmVideo(path.join(sourceDir, "not-video.txt").replace(/$/, "")),
    /Choose an MP4/,
  );
  assert.equal(library.getGoogleChromeDmVideo()?.fileName, "repeat-me.mp4",
    "a rejected replacement leaves the saved video intact");

  const replacementPath = path.join(sourceDir, "replacement.mov");
  await fs.writeFile(replacementPath, Buffer.from("replacement"));
  const replacement = await library.saveGoogleChromeDmVideo(replacementPath);
  assert.equal(replacement.fileName, "replacement.mov");
  await assert.rejects(fs.access(saved.filePath), "replacing a video removes only Aura Farming's previous copy");

  await library.clearGoogleChromeDmVideo();
  assert.equal(library.getGoogleChromeDmVideo(), null);
  await library.clearGoogleChromeDmVideo("followers");
  assert.equal(library.getGoogleChromeDmVideo("followers"), null);
  assert.deepEqual(library.getGoogleChromeDmVideo("likes"), likesVideo,
    "removing one source video leaves other source videos intact");
  console.log("PASS: local source videos copy, validate, persist, and remain isolated.");
} finally {
  if (previousDataDirectory === undefined) delete process.env.EQUINOX_DATA_DIR;
  else process.env.EQUINOX_DATA_DIR = previousDataDirectory;
  await fs.rm(root, { recursive: true, force: true });
}
