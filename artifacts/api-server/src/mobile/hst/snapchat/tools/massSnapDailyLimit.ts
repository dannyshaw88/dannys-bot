import fs from "node:fs";
import path from "node:path";
import { sqlite } from "../../../../storage";
import type { SnapchatContext } from "../context";

type DayState = {
  date: string;
  count: number;
  limit: number | null;
  rangeMin?: number;
  rangeMax?: number;
};

type LimitContext = Pick<
  SnapchatContext,
  "slotId" | "slotIdx" | "serial" | "targetUsername" | "tools"
>;

function localDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function ledgerPath(): string {
  return path.join(
    process.env.EQUINOX_DATA_DIR || path.dirname(sqlite.name),
    "snapchat-mass-snap-daily.json",
  );
}

export function dailyMassSnapState(
  context: LimitContext,
  increment = false,
  now = new Date(),
): DayState {
  const filename = ledgerPath();
  let ledger: Record<string, DayState> = {};
  try {
    ledger = JSON.parse(fs.readFileSync(filename, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const username = (context.targetUsername ?? "").trim().replace(/^@/, "").toLowerCase();
  const key = JSON.stringify([context.slotId || `${context.serial}:${context.slotIdx ?? 0}`, username]);
  const date = localDay(now);
  let state = ledger[key];
  if (!state || state.date !== date) state = { date, count: 0, limit: null };

  const settings = context.tools.massSnap;
  if (settings.maxMassSnapsEnabled) {
    const first = Math.max(0, Math.trunc(settings.maxMassSnapsMin ?? 1));
    const second = Math.max(0, Math.trunc(settings.maxMassSnapsMax ?? 2));
    const min = Math.min(first, second);
    const max = Math.max(first, second);
    if (state.limit === null || state.rangeMin !== min || state.rangeMax !== max) {
      state.limit = min + Math.floor(Math.random() * (max - min + 1));
      state.rangeMin = min;
      state.rangeMax = max;
    }
  }
  if (increment) state.count++;

  ledger[key] = state;
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(ledger));
  fs.renameSync(temporary, filename);
  return state;
}
