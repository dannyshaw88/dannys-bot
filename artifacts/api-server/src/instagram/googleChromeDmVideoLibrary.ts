import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const GOOGLE_CHROME_DM_VIDEO_MAX_BYTES = 25_000_000;

const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".3gp", ".3g2", ".webm", ".mkv"]);
const LIBRARY_DIRECTORY_NAME = "google-chrome-dm-video";
const METADATA_FILE_NAME = "video.json";

export type GoogleChromeDmVideo = {
  filePath: string;
  fileName: string;
  sizeBytes: number;
};

export type GoogleChromeDmVideoFile = GoogleChromeDmVideo;

type StoredVideoMetadata = {
  storedFileName: string;
  fileName: string;
  sizeBytes: number;
};

function getLibraryDirectory(): string {
  const dataDirectory = process.env.EQUINOX_DATA_DIR
    ?? (process.env.DATABASE_PATH
      ? path.dirname(process.env.DATABASE_PATH)
      : path.join(process.cwd(), "data"));
  return path.join(dataDirectory, LIBRARY_DIRECTORY_NAME);
}

function readMetadata(): StoredVideoMetadata | null {
  try {
    const metadataPath = path.join(getLibraryDirectory(), METADATA_FILE_NAME);
    const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8")) as Partial<StoredVideoMetadata>;
    if (
      typeof metadata.storedFileName !== "string" ||
      !/^video-[a-f0-9-]+\.(mp4|mov|m4v|3gp|3g2|webm|mkv)$/i.test(metadata.storedFileName) ||
      typeof metadata.fileName !== "string" ||
      !Number.isSafeInteger(metadata.sizeBytes) ||
      Number(metadata.sizeBytes) <= 0
    ) return null;
    return metadata as StoredVideoMetadata;
  } catch {
    return null;
  }
}

export function getGoogleChromeDmVideo(): GoogleChromeDmVideo | null {
  const metadata = readMetadata();
  if (!metadata) return null;
  const filePath = path.join(getLibraryDirectory(), metadata.storedFileName);
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > GOOGLE_CHROME_DM_VIDEO_MAX_BYTES) return null;
    return { filePath, fileName: metadata.fileName, sizeBytes: stat.size };
  } catch {
    return null;
  }
}

export async function listGoogleChromeDmVideoFiles(folderPath: string): Promise<GoogleChromeDmVideoFile[]> {
  if (!path.isAbsolute(folderPath)) {
    throw new Error("Choose an absolute PC folder path.");
  }
  const folderStat = await fs.promises.stat(folderPath).catch(() => null);
  if (!folderStat?.isDirectory()) {
    throw new Error("The selected video folder is not available.");
  }

  const entries = await fs.promises.readdir(folderPath, { withFileTypes: true });
  const files = await Promise.all(entries.map(async entry => {
    if (!entry.isFile() || !ALLOWED_VIDEO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      return null;
    }
    const filePath = path.join(folderPath, entry.name);
    const stat = await fs.promises.stat(filePath).catch(() => null);
    if (!stat?.isFile()) return null;
    return { filePath, fileName: entry.name, sizeBytes: stat.size };
  }));

  return files
    .filter((file): file is GoogleChromeDmVideoFile => file !== null)
    .sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: "base" }));
}

export async function saveGoogleChromeDmVideo(sourcePath: string): Promise<GoogleChromeDmVideo> {
  if (!path.isAbsolute(sourcePath)) throw new Error("Choose a video from the Windows file picker.");
  const extension = path.extname(sourcePath).toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(extension)) {
    throw new Error("Choose an MP4, MOV, M4V, 3GP, 3G2, WebM, or MKV video.");
  }

  const sourceStat = await fs.promises.stat(sourcePath).catch(() => null);
  if (!sourceStat?.isFile()) throw new Error("The selected video is no longer available.");
  if (sourceStat.size <= 0) throw new Error("The selected video is empty.");
  if (sourceStat.size > GOOGLE_CHROME_DM_VIDEO_MAX_BYTES) {
    throw new Error("Messenger allows video attachments up to 25 MB.");
  }

  const directory = getLibraryDirectory();
  await fs.promises.mkdir(directory, { recursive: true });
  const storedFileName = `video-${crypto.randomUUID()}${extension}`;
  const destinationPath = path.join(directory, storedFileName);
  const temporaryVideoPath = `${destinationPath}.tmp`;
  const metadataPath = path.join(directory, METADATA_FILE_NAME);
  const temporaryMetadataPath = `${metadataPath}.tmp`;
  const previous = readMetadata();

  try {
    await fs.promises.copyFile(sourcePath, temporaryVideoPath);
    await fs.promises.rename(temporaryVideoPath, destinationPath);
    const metadata: StoredVideoMetadata = {
      storedFileName,
      fileName: path.basename(sourcePath),
      sizeBytes: sourceStat.size,
    };
    await fs.promises.writeFile(temporaryMetadataPath, JSON.stringify(metadata), "utf8");
    await fs.promises.rename(temporaryMetadataPath, metadataPath);
  } catch (error) {
    await fs.promises.rm(temporaryVideoPath, { force: true }).catch(() => {});
    await fs.promises.rm(destinationPath, { force: true }).catch(() => {});
    await fs.promises.rm(temporaryMetadataPath, { force: true }).catch(() => {});
    throw error;
  }

  if (previous && previous.storedFileName !== storedFileName) {
    await fs.promises.rm(path.join(directory, previous.storedFileName), { force: true }).catch(() => {});
  }
  return { filePath: destinationPath, fileName: path.basename(sourcePath), sizeBytes: sourceStat.size };
}

export async function clearGoogleChromeDmVideo(): Promise<void> {
  const directory = getLibraryDirectory();
  const metadata = readMetadata();
  await fs.promises.rm(path.join(directory, METADATA_FILE_NAME), { force: true });
  if (metadata) {
    await fs.promises.rm(path.join(directory, metadata.storedFileName), { force: true });
  }
}
