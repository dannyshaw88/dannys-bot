import fs from "node:fs";
import path from "node:path";
import { sqlite } from "../../../../storage";

export type SnapchatAddedFriendHistoryRecord = {
  displayName: string;
  source: "Add Friends" | "Accept Friends";
  addedAt: string;
};

const HEADER = "# ISO timestamp | Tool | Display name";
const MAX_EXPORTED_RECORDS = 200;

function getHistoryPath(slotId: string): string {
  const safeSlotId = slotId.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
  if (!safeSlotId) throw new Error("A stable Snapchat slot ID is required for Added history.");
  const dataDirectory = process.env.EQUINOX_DATA_DIR || path.dirname(sqlite.name);
  return path.join(dataDirectory, "snapchat-added-friends-by-slot", `${safeSlotId}.txt`);
}

function isHistoryLine(line: string): boolean {
  const firstSeparator = line.indexOf(" | ");
  const secondSeparator = firstSeparator < 0 ? -1 : line.indexOf(" | ", firstSeparator + 3);
  if (firstSeparator < 0 || secondSeparator < 0) return false;
  const addedAt = line.slice(0, firstSeparator).trim();
  const source = line.slice(firstSeparator + 3, secondSeparator).trim();
  const displayName = line.slice(secondSeparator + 3).trim();
  return Number.isFinite(Date.parse(addedAt)) &&
    (source === "Add Friends" || source === "Accept Friends") &&
    Boolean(displayName);
}

function formatRecord(record: SnapchatAddedFriendHistoryRecord): string {
  const displayName = record.displayName.replace(/[\r\n\t]/g, " ").replace(/\s+/g, " ").trim();
  if (!Number.isFinite(Date.parse(record.addedAt)) || !displayName) {
    throw new Error("Cannot save an invalid Snapchat Added history record.");
  }
  return `${record.addedAt} | ${record.source} | ${displayName}`;
}

export function appendSnapchatAddedFriendSlotHistory(
  slotId: string | undefined,
  record: SnapchatAddedFriendHistoryRecord,
): boolean {
  if (!slotId?.trim()) return false;
  const filePath = getHistoryPath(slotId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  let existingLines: string[] = [];
  try {
    existingLines = fs.readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .filter(line => line !== HEADER && isHistoryLine(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  existingLines.push(formatRecord(record));
  const recentLines = existingLines.slice(-MAX_EXPORTED_RECORDS);
  fs.writeFileSync(filePath, `${HEADER}\n${recentLines.join("\n")}\n`, "utf8");
  return true;
}

export function exportSnapchatAddedFriendSlotHistory(slotId: string): string {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(getHistoryPath(slotId), "utf8")
      .split(/\r?\n/)
      .filter(line => line !== HEADER && isHistoryLine(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const recentLines = lines.slice(-MAX_EXPORTED_RECORDS);
  return `${HEADER}\n${recentLines.join("\n")}${recentLines.length ? "\n" : ""}`;
}
