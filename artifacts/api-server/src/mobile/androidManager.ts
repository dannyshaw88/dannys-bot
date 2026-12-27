import { spawn as nativeSpawn, spawnSync as nativeSpawnSync, execFile as nativeExecFile, ChildProcess } from "child_process";
import path from "path";
import fs from "fs";
import os from "os";
import zlib from "zlib";
import sharp from "sharp";
import { createHash, randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { logger } from "../lib/logger";
import { beginStartupPhase } from "../diagnostics/startupTiming";
import { resolveAdbTransportArgs } from "./adbTransportRegistry";
import * as recorder from "./sessionRecorder";
import { getDebugScreenshotFolderName } from "./debugScreenshotPaths";
import { runUiautomator2Input } from "./uiautomator2Input";
import { captureUiHierarchy } from "./uiHierarchyCaptureCoordinator";
import { countUsefulAccessibilityNodes } from "./accessibilityTreeQuality";
import {
  addUsbStayAwakeBit,
  revalidateActiveScreenTimeoutLease,
  SCREEN_TIMEOUT_LEASE_TARGET_MS,
} from "./screenTimeoutLeasePolicy";
import {
  loadWhatsAppSentNumberIndex,
  normalizeWhatsAppPhoneNumber,
  parseAndroidPhonebook,
  reserveWhatsAppPhoneNumber,
} from "./whatsappContactNumberIndex";

const spawn: typeof nativeSpawn = ((command: any, argsOrOptions: any, options?: any) =>
  Array.isArray(argsOrOptions)
    ? nativeSpawn(command, resolveAdbTransportArgs(command, argsOrOptions), options)
    : nativeSpawn(command, argsOrOptions)) as typeof nativeSpawn;
const spawnSync: typeof nativeSpawnSync = ((command: any, argsOrOptions: any, options?: any) =>
  Array.isArray(argsOrOptions)
    ? nativeSpawnSync(command, resolveAdbTransportArgs(command, argsOrOptions), options)
    : nativeSpawnSync(command, argsOrOptions)) as typeof nativeSpawnSync;
const execFile: typeof nativeExecFile = ((command: any, argsOrOptions: any, optionsOrCallback?: any, callback?: any) =>
  Array.isArray(argsOrOptions)
    ? nativeExecFile(command, resolveAdbTransportArgs(command, argsOrOptions), optionsOrCallback, callback)
    : nativeExecFile(command, argsOrOptions, optionsOrCallback)) as typeof nativeExecFile;
const execFileP = (
  command: string,
  args: readonly string[],
  options?: any,
): Promise<{ stdout: any; stderr: any }> =>
  new Promise((resolve, reject) => {
    execFile(command, [...args], options ?? {}, (error: any, stdout: any, stderr: any) => {
      if (error) {
        if (stdout !== undefined) error.stdout = stdout;
        if (stderr !== undefined) error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
const whatsappPhonebookCache = new Map<string, {
  loadedAt: number;
  byName: Map<string, Set<string>>;
}>();
const lastUiDumpDriverFallbackAt = new Map<string, number>();
const uiDumpDriverPreferred = new Set<string>();
const uiDumpShellKilledUntil = new Map<string, number>();
type UiDumpDeviceRuntime = {
  requests: number;
  coalescedRequests: number;
  freshnessWaits: number;
  shellCaptures: number;
  androidKilledCaptures: number;
  cooldownSkips: number;
  driverFallbacks: number;
  active: boolean;
  lastStartedAt: string | null;
  lastCompletedAt: string | null;
  lastDurationMs: number | null;
  lastResult: "complete" | "empty" | null;
};
const uiDumpRuntimeBySerial = new Map<string, UiDumpDeviceRuntime>();

function uiDumpRuntime(serial: string): UiDumpDeviceRuntime {
  let stats = uiDumpRuntimeBySerial.get(serial);
  if (!stats) {
    stats = {
      requests: 0, coalescedRequests: 0, freshnessWaits: 0, shellCaptures: 0,
      androidKilledCaptures: 0, cooldownSkips: 0, driverFallbacks: 0,
      active: false, lastStartedAt: null, lastCompletedAt: null,
      lastDurationMs: null, lastResult: null,
    };
    uiDumpRuntimeBySerial.set(serial, stats);
  }
  return stats;
}

export function getUiDumpRuntimeSnapshot() {
  return {
    processUptimeSeconds: Math.round(process.uptime()),
    devices: [...uiDumpRuntimeBySerial.entries()].map(([serial, stats]) => ({
      serial,
      ...stats,
    })),
  };
}
// A cycle can reach the same screen through overlapping checks. Share an
// in-flight capture only until a completed phone input changes that screen;
// the capture coordinator waits for the old fixed-path dump before a fresh one.

async function getWhatsAppPhonebook(
  adb: string,
  serial: string,
): Promise<Map<string, Set<string>>> {
  const cached = whatsappPhonebookCache.get(serial);
  if (cached && Date.now() - cached.loadedAt < 30 * 60_000) return cached.byName;
  let stdout = "";
  let stderr = "";
  try {
    const query = await execFileP(adb, [
      "-s", serial, "shell", "content", "query",
      "--uri", "content://com.android.contacts/data/phones",
      // ContactsContract.CommonDataKinds.Phone stores the normalized number in
      // data4; "normalized_number" is not a column on the data/phones URI.
      "--projection", "display_name:data1:data4",
    ], {
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
    } as any);
    stdout = String(query.stdout ?? "");
    stderr = String(query.stderr ?? "");
  } catch (error) {
    logger.warn({ serial, error: String(error) }, "WhatsApp phonebook lookup failed; continuing with numbers visible in the contact list");
    return new Map();
  }
  const output = stdout;
  const byName = parseAndroidPhonebook(output);
  if (byName.size === 0) {
    const diagnostics = {
      serial,
      outputBytes: Buffer.byteLength(output),
      outputRows: output.split(/\r?\n/).filter(line => /^\s*Row:/i.test(line)).length,
      hasDisplayNameField: /display_name=/i.test(output),
      hasData1Field: /data1=/i.test(output),
      stderrPresent: Boolean(stderr.trim()),
    };
    logger.warn(diagnostics, "WhatsApp Android phonebook query returned no parseable recipients");
    return byName;
  }
  whatsappPhonebookCache.set(serial, { loadedAt: Date.now(), byName });
  return byName;
}

const inputTransactionContext = new AsyncLocalStorage<string>();
const inputGateTails = new Map<string, Promise<void>>();

async function runWithDeviceInputGate<T>(serial: string, operation: () => Promise<T>): Promise<T> {
  if (inputTransactionContext.getStore() === serial) {
    return operation();
  }

  const previous = inputGateTails.get(serial) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => {
    release = resolve;
  });
  inputGateTails.set(serial, current);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (inputGateTails.get(serial) === current) {
      inputGateTails.delete(serial);
    }
  }
}

/**
 * Hold a device's input gate across a complete scan/action/verification
 * sequence. Individual input helpers inherit the transaction context, while
 * unrelated callers queue behind it instead of injecting a gesture between a
 * live node scan and its tap.
 */
export async function withInputTransaction<T>(
  serial: string,
  operation: () => Promise<T>,
): Promise<T> {
  return runWithDeviceInputGate(serial, () =>
    inputTransactionContext.run(serial, operation),
  );
}

/**
 * A device can disappear between the initial cycle readiness check and any
 * later ADB command. Keep this distinct from an automation/UI failure so the
 * route and clients can tell the user to reconnect the phone without exposing
 * a Windows command line or a misleading coordinate fallback.
 */
export class AndroidDeviceUnavailableError extends Error {
  readonly serial: string;
  readonly operation: string;

  constructor(serial: string, operation: string) {
    super(`Android device ${serial} became unavailable during ${operation}`);
    this.name = "AndroidDeviceUnavailableError";
    this.serial = serial;
    this.operation = operation;
  }
}

const ADB_DEVICE_UNAVAILABLE_RE =
  /(?:device\s+['"]?[^'"\r\n]+['"]?\s+(?:not found|offline|unauthorized)|no devices?(?:\/emulators?)?\s+found|device offline|transport(?:\s+error)?)/i;

export function isAndroidDeviceUnavailableError(error: unknown): boolean {
  if (error instanceof AndroidDeviceUnavailableError) return true;
  const value = error as { message?: unknown; stderr?: unknown; stdout?: unknown } | null;
  const detail = [
    value?.message,
    value?.stderr,
    value?.stdout,
  ].filter((part): part is string => typeof part === "string").join("\n");
  return ADB_DEVICE_UNAVAILABLE_RE.test(detail);
}

/**
 * Non-blocking ADB runner. Returns stdout on success OR on timeout/error
 * (empty string), never throws. Keeps the event loop free — unlike spawnSync.
 */
async function runAdb(adbPath: string, args: string[], timeoutMs = 8000): Promise<string> {
  try {
    const { stdout } = await execFileP(adbPath, args, { encoding: "utf8", timeout: timeoutMs } as any);
    return (stdout as string) ?? "";
  } catch (e: any) {
    return (e.stdout as string | undefined) ?? "";
  }
}

/**
 * Non-blocking ADB runner that throws on non-zero exit or timeout.
 */
async function runAdbStrict(adbPath: string, args: string[], timeoutMs = 8000): Promise<string> {
  try {
    const { stdout } = await execFileP(adbPath, args, { encoding: "utf8", timeout: timeoutMs } as any);
    return (stdout as string) ?? "";
  } catch (e: any) {
    if (e.killed || e.signal) throw new Error(`adb timed out (args: ${args.slice(0, 3).join(" ")})`);
    const msg = ((e.stderr as string | undefined) || (e.stdout as string | undefined) || "unknown").trim();
    throw new Error(msg || `adb exited with code ${e.code}`);
  }
}

async function runAdbCaptured(
  adbPath: string,
  args: string[],
  timeoutMs = 8000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const result = await execFileP(adbPath, args, { encoding: "utf8", timeout: timeoutMs } as any);
    return {
      stdout: (result.stdout as string) ?? "",
      stderr: (result.stderr as string) ?? "",
      exitCode: 0,
    };
  } catch (error: any) {
    return {
      stdout: (error.stdout as string | undefined) ?? "",
      stderr: (error.stderr as string | undefined) ?? "",
      exitCode: typeof error.code === "number" ? error.code : -1,
    };
  }
}

export type ToolStatus = {
  found: boolean;
  path: string | null;
  version: string | null;
};

export type AndroidToolset = {
  adb: ToolStatus;
  emulator: ToolStatus;
  avdmanager: ToolStatus;
  scrcpy: ToolStatus;
  sdkRoot: string | null;
};

// Tool discovery runs synchronously because it is also used by startup and
// device-management paths. Never repeat those probes for every thumbnail or
// screencap poll: on Windows a stalled adb/emulator executable can block the
// Node event loop for several seconds per tool.
const TOOLSET_CACHE_TTL_MS = 30_000;
let cachedToolset: { value: AndroidToolset; checkedAt: number } | null = null;
let asyncToolsetInFlight: Promise<AndroidToolset> | null = null;
const screenSizeCache = new Map<string, { value: { w: number; h: number }; checkedAt: number }>();
const screenSizeInFlight = new Map<string, Promise<{ w: number; h: number }>>();

export type AvdInfo = {
  name: string;
  running: boolean;
  serial: string | null;
};

export type DeviceInfo = {
  serial: string;
  state: string;
  product?: string;
  model?: string;
  avdName?: string;
};

const runningEmulators = new Map<string, ChildProcess>();
const runningScrcpy = new Map<string, ChildProcess>();

function which(cmd: string): string | null {
  const isWin = process.platform === "win32";
  const exts = isWin ? (process.env.PATHEXT?.split(";") ?? [".EXE", ".CMD", ".BAT"]) : [""];
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  for (const d of dirs) {
    for (const ext of exts) {
      const full = path.join(d, cmd + ext);
      try {
        if (fs.statSync(full).isFile()) return full;
      } catch { /* ignore */ }
    }
  }
  return null;
}

/** Scan common user locations for scrcpy.exe on Windows — so PATH config is not required. */
function findScrcpyInCommonLocations(): string | null {
  if (process.platform !== "win32") return null;
  const home = os.homedir();
  const searchRoots = [
    path.join(home, "Desktop"),
    path.join(home, "Downloads"),
    path.join(home, "AppData", "Local", "Programs"),
    "C:\\scrcpy",
    "C:\\Program Files\\scrcpy",
    "C:\\tools",
  ];
  for (const root of searchRoots) {
    try {
      // Check root itself first
      const direct = path.join(root, "scrcpy.exe");
      if (fs.existsSync(direct)) return direct;
      // Then scan one level of subdirectories (e.g. scrcpy-win64-v3.1/)
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(root, entry.name, "scrcpy.exe");
        try {
          if (fs.statSync(candidate).isFile()) return candidate;
        } catch { /* ignore */ }
      }
    } catch { /* root doesn't exist, skip */ }
  }
  return null;
}

function candidateSdkRoots(): string[] {
  const out: string[] = [];
  const env = process.env;
  const push = (p?: string | null) => { if (p && !out.includes(p)) out.push(p); };
  push(env.ANDROID_HOME);
  push(env.ANDROID_SDK_ROOT);
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA;
    const userProf = env.USERPROFILE;
    if (local) push(path.join(local, "Android", "Sdk"));
    if (userProf) push(path.join(userProf, "AppData", "Local", "Android", "Sdk"));
    push("C:\\Android\\Sdk");
    push("C:\\Program Files\\Android\\android-sdk");
    push("C:\\Program Files (x86)\\Android\\android-sdk");
  } else if (process.platform === "darwin") {
    const home = os.homedir();
    push(path.join(home, "Library", "Android", "sdk"));
  } else {
    const home = os.homedir();
    push(path.join(home, "Android", "Sdk"));
    push("/opt/android-sdk");
  }
  return out;
}

function findInSdk(toolName: string, sdkRoot: string): string | null {
  const isWin = process.platform === "win32";
  const exe = isWin ? `${toolName}.exe` : toolName;
  const bat = isWin ? `${toolName}.bat` : null;
  const candidates = [
    path.join(sdkRoot, "platform-tools", exe),
    path.join(sdkRoot, "emulator", exe),
    path.join(sdkRoot, "cmdline-tools", "latest", "bin", exe),
    path.join(sdkRoot, "cmdline-tools", "latest", "bin", bat ?? ""),
    path.join(sdkRoot, "tools", "bin", exe),
    path.join(sdkRoot, "tools", "bin", bat ?? ""),
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch { /* ignore */ }
  }
  return null;
}

function getVersion(toolPath: string, args: string[] = ["--version"]): string | null {
  try {
    const r = spawnSync(toolPath, args, { encoding: "utf8", timeout: 5000 });
    const out = (r.stdout || r.stderr || "").trim().split("\n")[0];
    return out || null;
  } catch { return null; }
}

async function getVersionAsync(toolPath: string, args: string[] = ["--version"]): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileP(toolPath, args, {
      encoding: "utf8",
      timeout: 5000,
    } as any);
    const out = String(stdout || stderr || "").trim().split("\n")[0];
    return out || null;
  } catch { return null; }
}

// ── Emulator-bundled ADB search paths ──────────────────────────────────────────
// BlueStacks, LDPlayer, Nox etc. all ship their own adb.exe — we look there
// first so users never need to install Android Studio.

function emulatorAdbCandidates(): string[] {
  if (process.platform !== "win32") return [];
  const local = process.env.LOCALAPPDATA ?? "";
  const pf    = process.env.PROGRAMFILES ?? "C:\\Program Files";
  const pf86  = process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
  return [
    // BlueStacks 5 / 10
    path.join(pf, "BlueStacks_nxt", "HD-Adb.exe"),
    path.join(pf86, "BlueStacks_nxt", "HD-Adb.exe"),
    path.join(pf, "BlueStacks", "HD-Adb.exe"),
    path.join(pf86, "BlueStacks", "HD-Adb.exe"),
    // LDPlayer 9
    "C:\\LDPlayer\\LDPlayer9\\adb.exe",
    path.join(local, "Programs", "LDPlayer9", "adb.exe"),
    // LDPlayer 4
    "C:\\LDPlayer\\LDPlayer4.0\\adb.exe",
    path.join(local, "Programs", "LDPlayer4.0", "adb.exe"),
    // Nox
    path.join(pf, "Nox", "bin", "nox_adb.exe"),
    path.join(pf86, "Nox", "bin", "nox_adb.exe"),
    "C:\\Program Files\\Nox\\bin\\nox_adb.exe",
    // MuMu Player 12
    path.join(pf, "MuMu Player", "shell", "adb.exe"),
    path.join(pf, "MuMuPlayer-12.0", "shell", "adb.exe"),
    // MEmu
    path.join(pf, "Microvirt", "MEmu", "adb.exe"),
    path.join(pf86, "Microvirt", "MEmu", "adb.exe"),
    // Genymotion
    path.join(pf, "Genymobile", "Genymotion", "tools", "adb.exe"),
  ];
}

/**
 * Manual ADB path override — shared with routes/usb-phones.ts.
 * Lets a user paste the folder containing adb.exe directly in the UI instead
 * of editing the Windows PATH. Read from the same on-disk file so both
 * detection paths (USB phone list + emulator/scrcpy/Instagram automation)
 * agree on which adb binary to use.
 */
function loadAdbOverridePath(): string | null {
  try {
    const dir = process.env.ADB_TOOLS_DIR || process.cwd();
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "adb-path-override.json"), "utf8"));
    const folder = typeof raw?.folder === "string" ? raw.folder.trim() : "";
    if (!folder) return null;
    const candidate = path.join(folder, process.platform === "win32" ? "adb.exe" : "adb");
    return fs.statSync(candidate).isFile() ? candidate : null;
  } catch { return null; }
}

function findAdbPath(): string | null {
  // 1. User-provided override always wins.
  const override = loadAdbOverridePath();
  if (override) return override;
  // 2. PATH / env
  let p = which("adb");
  if (p) return p;
  // 3. Android SDK
  const sdkCandidates = candidateSdkRoots();
  const sdkRoot = sdkCandidates.find(r => { try { return fs.statSync(r).isDirectory(); } catch { return false; } }) ?? null;
  if (sdkRoot) { p = findInSdk("adb", sdkRoot); if (p) return p; }
  // 4. Emulator bundled adb
  for (const c of emulatorAdbCandidates()) {
    try { if (fs.statSync(c).isFile()) return c; } catch { /* ignore */ }
  }
  return null;
}

export function detectToolset(): AndroidToolset {
  const now = Date.now();
  if (cachedToolset && now - cachedToolset.checkedAt < TOOLSET_CACHE_TTL_MS) {
    return cachedToolset.value;
  }
  if (cachedToolset) {
    // Never synchronously refresh an already-known toolset from a live request
    // path. Return the last known-good paths immediately and refresh in the
    // background; the async detector coalesces this refresh with any in flight.
    void detectToolsetAsync().catch(() => {});
    return cachedToolset.value;
  }

  const sdkCandidates = candidateSdkRoots();
  const sdkRoot = sdkCandidates.find(p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } }) ?? null;

  function locate(name: string): ToolStatus {
    let p: string | null = null;
    if (name === "adb") {
      p = findAdbPath();
    } else {
      p = which(name);
      if (!p && sdkRoot) p = findInSdk(name, sdkRoot);
      if (!p && name === "scrcpy") p = findScrcpyInCommonLocations();
    }
    if (p) return { found: true, path: p, version: getVersion(p) };
    return { found: false, path: null, version: null };
  }

  const value: AndroidToolset = {
    adb: locate("adb"),
    emulator: locate("emulator"),
    avdmanager: locate("avdmanager"),
    scrcpy: locate("scrcpy"),
    sdkRoot,
  };
  cachedToolset = { value, checkedAt: now };
  return value;
}

/**
 * Non-blocking tool discovery for request paths that can run while the mirror,
 * screenshot polling, or automation is active. The synchronous detector remains
 * for startup/device-management callers, but must not be used from high-frequency
 * request handlers: its version probes can hold the Windows API process hostage
 * until their child-process timeouts expire.
 */
export async function detectToolsetAsync(): Promise<AndroidToolset> {
  const now = Date.now();
  if (cachedToolset && now - cachedToolset.checkedAt < TOOLSET_CACHE_TTL_MS) {
    return cachedToolset.value;
  }
  if (asyncToolsetInFlight) return asyncToolsetInFlight;

  asyncToolsetInFlight = (async () => {
    const sdkCandidates = candidateSdkRoots();
    const sdkRoot = sdkCandidates.find(p => {
      try { return fs.statSync(p).isDirectory(); } catch { return false; }
    }) ?? null;

    const locatePath = (name: string): string | null => {
      let p: string | null = null;
      if (name === "adb") {
        p = findAdbPath();
      } else {
        p = which(name);
        if (!p && sdkRoot) p = findInSdk(name, sdkRoot);
        if (!p && name === "scrcpy") p = findScrcpyInCommonLocations();
      }
      return p;
    };

    const paths = {
      adb: locatePath("adb"),
      emulator: locatePath("emulator"),
      avdmanager: locatePath("avdmanager"),
      scrcpy: locatePath("scrcpy"),
    };
    const [adbVersion, emulatorVersion, avdmanagerVersion, scrcpyVersion] =
      await Promise.all([
        paths.adb ? getVersionAsync(paths.adb) : Promise.resolve(null),
        paths.emulator ? getVersionAsync(paths.emulator) : Promise.resolve(null),
        paths.avdmanager ? getVersionAsync(paths.avdmanager) : Promise.resolve(null),
        paths.scrcpy ? getVersionAsync(paths.scrcpy) : Promise.resolve(null),
      ]);

    const value: AndroidToolset = {
      adb: { found: !!paths.adb, path: paths.adb, version: adbVersion },
      emulator: { found: !!paths.emulator, path: paths.emulator, version: emulatorVersion },
      avdmanager: { found: !!paths.avdmanager, path: paths.avdmanager, version: avdmanagerVersion },
      scrcpy: { found: !!paths.scrcpy, path: paths.scrcpy, version: scrcpyVersion },
      sdkRoot,
    };
    cachedToolset = { value, checkedAt: Date.now() };
    return value;
  })();

  try {
    return await asyncToolsetInFlight;
  } finally {
    asyncToolsetInFlight = null;
  }
}

// ── Emulator auto-discovery ────────────────────────────────────────────────────
// Known default ADB ports for popular emulators.
export const KNOWN_EMULATOR_PORTS: Array<{ label: string; address: string }> = [
  { label: "BlueStacks (instance 1)", address: "127.0.0.1:5555" },
  { label: "BlueStacks (instance 2)", address: "127.0.0.1:5565" },
  { label: "BlueStacks (instance 3)", address: "127.0.0.1:5575" },
  { label: "BlueStacks (instance 4)", address: "127.0.0.1:5585" },
  { label: "LDPlayer",                address: "127.0.0.1:5554" },
  { label: "LDPlayer (alt)",          address: "127.0.0.1:5556" },
  { label: "Nox Player",              address: "127.0.0.1:62001" },
  { label: "MuMu Player",             address: "127.0.0.1:7555" },
  { label: "MEmu",                    address: "127.0.0.1:21503" },
  { label: "Genymotion",              address: "127.0.0.1:5555" },
];

/** Connect to an ADB address (e.g. "127.0.0.1:5555"). Returns ok + message. */
export async function connectDevice(address: string): Promise<{ ok: boolean; message: string }> {
  const adbPath = findAdbPath();
  if (!adbPath) return { ok: false, message: "adb not found. Install BlueStacks, LDPlayer, or Nox — they include adb automatically." };
  const r = spawnSync(adbPath, ["connect", address], { encoding: "utf8", timeout: 8000 });
  const out = (r.stdout || r.stderr || "").trim();
  const ok = /connected|already connected/i.test(out);
  return { ok, message: out || "No response from adb" };
}

/** Disconnect an ADB address. */
export async function disconnectDevice(address: string): Promise<void> {
  const adbPath = findAdbPath();
  if (!adbPath) return;
  spawnSync(adbPath, ["disconnect", address], { encoding: "utf8", timeout: 5000 });
}

/** Try all known emulator ports and return which ones responded. */
export async function autoDiscoverEmulators(): Promise<Array<{ address: string; label: string; connected: boolean; message: string }>> {
  const results = await Promise.all(
    KNOWN_EMULATOR_PORTS.map(async ({ label, address }) => {
      const r = await connectDevice(address);
      return { address, label, connected: r.ok, message: r.message };
    }),
  );
  return results;
}

export function requireTool(t: ToolStatus, name: string): string {
  if (!t.found || !t.path) throw new Error(`${name} is not installed or not found on this system`);
  return t.path;
}

export async function listAvds(): Promise<string[]> {
  const tools = detectToolset();
  if (!tools.emulator.found || !tools.emulator.path) return [];
  const stdout = await runAdb(tools.emulator.path, ["-list-avds"], 8000);
  return stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

export async function listDevices(): Promise<DeviceInfo[]> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return [];
  const adb = tools.adb.path;
  const stdout = await runAdb(adb, ["devices", "-l"], 8000);
  const lines = stdout.split(/\r?\n/).slice(1);
  const out: DeviceInfo[] = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    const parts = s.split(/\s+/);
    if (parts.length < 2) continue;
    const dev: DeviceInfo = { serial: parts[0], state: parts[1] };
    for (const p of parts.slice(2)) {
      const m = p.match(/^(\w+):(.+)$/);
      if (m) (dev as any)[m[1]] = m[2];
    }
    if (dev.serial.startsWith("emulator-")) {
      const avdOut = await runAdb(adb, ["-s", dev.serial, "emu", "avd", "name"], 4000);
      const first = avdOut.split(/\r?\n/)[0]?.trim();
      if (first) dev.avdName = first;
    }
    out.push(dev);
  }
  return out;
}

export async function getAvdInfo(): Promise<AvdInfo[]> {
  const [avds, devices] = await Promise.all([listAvds(), listDevices()]);
  return avds.map(name => {
    const dev = devices.find(d => d.avdName === name);
    return { name, running: !!dev, serial: dev?.serial ?? null };
  });
}

// ── Device-ID / IMEI spoofing helpers ─────────────────────────────────────────
// On emulators (AVDs) the android_id setting is writable without root.
// Instagram uses android_id + advertising ID to fingerprint devices; setting a
// unique android_id per instance gives each emulator a distinct identity.

/**
 * adb reverse tcp:PORT tcp:PORT
 * Makes Android's localhost:PORT tunnel through ADB to the host's localhost:PORT.
 * This is how the proxy relay is reached without any Windows Firewall rules.
 */
export async function adbReverse(serial: string, port: number, hostPort = port): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  await runAdbStrict(adb, ["-s", serial, "reverse", `tcp:${port}`, `tcp:${hostPort}`], 8000);
}

/**
 * Remove a specific adb reverse rule, or all rules if port is not given.
 * Called on proxy clear / reset / deep-reset.
 */
export async function adbReverseRemove(serial: string, port?: number): Promise<void> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return;
  const args = port
    ? ["-s", serial, "reverse", "--remove", `tcp:${port}`]
    : ["-s", serial, "reverse", "--remove-all"];
  await runAdb(tools.adb.path, args, 5000);
}

export async function hasAdbReverse(serial: string, port: number): Promise<boolean> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return false;
  const output = await runAdb(tools.adb.path, ["-s", serial, "reverse", "--list"], 5000);
  return output.split(/\r?\n/).some(line => {
    const fields = line.trim().split(/\s+/);
    return fields.includes(`tcp:${port}`) && fields.length >= 2;
  });
}

/** Check the Gnirehtet abstract-socket reverse rule for one device. */
export async function hasAdbReverseLocalAbstract(serial: string, port: number): Promise<boolean> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return false;
  const output = await runAdb(tools.adb.path, ["-s", serial, "reverse", "--list"], 5000);
  return output.split(/\r?\n/).some(line => {
    const fields = line.trim().split(/\s+/);
    return fields.includes("localabstract:gnirehtet") && fields.includes(`tcp:${port}`);
  });
}

export async function getAndroidId(serial: string): Promise<string | null> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return null;
  const stdout = await runAdb(
    tools.adb.path,
    ["-s", serial, "shell", "settings", "get", "secure", "android_id"],
    5000,
  );
  const val = stdout.trim();
  return val && val !== "null" ? val : null;
}

export async function setAndroidId(serial: string, id: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  await runAdbStrict(
    adb,
    ["-s", serial, "shell", "settings", "put", "secure", "android_id", id],
    10000,
  );
}

export function randomAndroidId(): string {
  const chars = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 16; i++) out += chars[Math.floor(Math.random() * 16)];
  return out;
}

export async function createAvd(name: string, packageName = "system-images;android-30;google_apis;x86_64"): Promise<void> {
  const tools = detectToolset();
  const avd = requireTool(tools.avdmanager, "avdmanager");
  const r = spawnSync(avd, ["create", "avd", "-n", name, "-k", packageName, "-d", "pixel_5", "--force"], {
    encoding: "utf8",
    input: "no\n",
    timeout: 60000,
  });
  if (r.status !== 0) {
    throw new Error(`avdmanager failed: ${r.stderr || r.stdout || "unknown error"}`);
  }
}

export function startEmulator(
  avdName: string,
  opts: { noWindow?: boolean; port?: number; proxy?: { host: string; port: number; user?: string; pass?: string } } = {},
): { pid: number; serial: string } {
  const tools = detectToolset();
  const emu = requireTool(tools.emulator, "emulator");
  const args = ["-avd", avdName, "-no-snapshot-load", "-no-boot-anim"];
  if (opts.noWindow) args.push("-no-window");
  const port = opts.port ?? null;
  if (port) args.push("-port", String(port));
  // Proxy: pass credentials in the URL so the emulator's HTTP stack uses them
  if (opts.proxy) {
    const { host, port: pport, user, pass } = opts.proxy;
    const auth = (user && pass) ? `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@` : "";
    args.push("-http-proxy", `http://${auth}${host}:${pport}`);
  }
  const child = spawn(emu, args, { detached: false, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.on("data", d => logger.debug({ avdName, out: d.toString() }, "emulator stdout"));
  child.stderr?.on("data", d => logger.debug({ avdName, err: d.toString() }, "emulator stderr"));
  child.on("exit", (code) => { runningEmulators.delete(avdName); logger.info({ avdName, code }, "emulator exited"); });
  runningEmulators.set(avdName, child);
  const serial = port ? `emulator-${port}` : "pending";
  return { pid: child.pid ?? 0, serial };
}

/**
 * Returns the default gateway IP of the Android device — i.e. the IP address
 * that the Windows host exposes to the Android VM. This is what we set the
 * relay to listen on so BlueStacks can reach it.
 * Parses `ip route show default` output: "default via 10.0.2.2 dev eth0 ..."
 */
export function getDeviceGateway(serial: string): string {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");

  // Attempt 1: ip route show default
  const r1 = spawnSync(
    adb,
    ["-s", serial, "shell", "ip", "route", "show", "default"],
    { encoding: "utf8", timeout: 5000 },
  );
  const m1 = (r1.stdout ?? "").match(/default via ([\d.]+)/);
  if (m1) return m1[1];

  // Attempt 2: full ip route table (BlueStacks sometimes omits "default via" in the first command)
  const r2 = spawnSync(
    adb,
    ["-s", serial, "shell", "ip", "route"],
    { encoding: "utf8", timeout: 5000 },
  );
  const m2 = (r2.stdout ?? "").match(/default via ([\d.]+)/);
  if (m2) return m2[1];

  // Attempt 3: getprop net.eth0.gw (works on some older AOSP images)
  const r3 = spawnSync(
    adb,
    ["-s", serial, "shell", "getprop", "net.eth0.gw"],
    { encoding: "utf8", timeout: 4000 },
  );
  const gw3 = (r3.stdout ?? "").trim();
  if (gw3 && /^\d+\.\d+\.\d+\.\d+$/.test(gw3)) return gw3;

  // Fallback: 10.0.2.2 is the host machine IP for both standard Android
  // emulators and BlueStacks 5 NAT mode — safe default when route table
  // is unparseable.
  console.log(`[androidManager] getDeviceGateway(${serial}): route table unreadable, using 10.0.2.2`);
  return "10.0.2.2";
}

export async function setDeviceProxy(
  serial: string,
  proxy: { host: string; port: number; user?: string; pass?: string } | null,
): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  if (proxy) {
    // Android's global http_proxy setting only accepts "host:port" — credentials
    // cannot be embedded in this field.  Using any other format (e.g. user:pass@host:port)
    // silently breaks the setting and traffic bypasses the proxy entirely.
    const val = `${proxy.host}:${proxy.port}`;
    await runAdbStrict(adb, ["-s", serial, "shell", "settings", "put", "global", "http_proxy", val], 8000);
    await runAdb(adb, ["-s", serial, "shell", "settings", "put", "global", "https_proxy", val], 5000);
  } else {
    await Promise.all([
      runAdb(adb, ["-s", serial, "shell", "settings", "delete", "global", "http_proxy"], 5000),
      runAdb(adb, ["-s", serial, "shell", "settings", "delete", "global", "https_proxy"], 5000),
    ]);
  }
  // Broadcast PROXY_CHANGE so apps already running pick up the new setting
  // without needing a restart (equivalent to what Android Settings does).
  await runAdb(adb, ["-s", serial, "shell", "am", "broadcast", "-a", "android.intent.action.PROXY_CHANGE"], 5000);
}

export async function stopEmulator(serial: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  spawnSync(adb, ["-s", serial, "emu", "kill"], { encoding: "utf8", timeout: 5000 });
  for (const [name, child] of runningEmulators) {
    if (child.pid && serial.includes(String(child.pid))) {
      try { child.kill(); } catch { /* ignore */ }
      runningEmulators.delete(name);
    }
  }
}

export async function waitForBoot(serial: string, timeoutMs = 120000): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const r = spawnSync(adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], { encoding: "utf8", timeout: 3000 });
    if ((r.stdout || "").trim() === "1") return true;
    await new Promise(res => setTimeout(res, 2000));
  }
  return false;
}

export async function installApk(serial: string, apkPath: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  if (!fs.existsSync(apkPath)) throw new Error(`APK not found at ${apkPath}`);
  const r = spawnSync(adb, ["-s", serial, "install", "-r", "-g", apkPath], { encoding: "utf8", timeout: 180000 });
  if (r.status !== 0 || !/Success/i.test(r.stdout || "")) {
    throw new Error(`adb install failed: ${r.stderr || r.stdout || "unknown error"}`);
  }
}

export function getCachedApkPath(): string {
  return process.env.DATABASE_PATH
    ? path.join(path.dirname(process.env.DATABASE_PATH), "browser-data", "instagram.apk")
    : path.join(process.cwd(), "server", "browser-data", "instagram.apk");
}

export async function pullAndCacheInstalledApk(serial: string): Promise<string> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const r = spawnSync(adb, ["-s", serial, "shell", "pm", "path", "com.instagram.android"], { encoding: "utf8", timeout: 10000 });
  const match = (r.stdout ?? "").match(/package:(.+)/);
  if (!match) throw new Error("Could not find Instagram APK path on device");
  const deviceApkPath = match[1].trim();
  const cachePath = getCachedApkPath();
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const pullR = spawnSync(adb, ["-s", serial, "pull", deviceApkPath, cachePath], { encoding: "utf8", timeout: 120000 });
  if (pullR.status !== 0) throw new Error(`adb pull failed: ${pullR.stderr || pullR.stdout}`);
  console.log(`[androidManager] Instagram APK cached to ${cachePath} (${fs.statSync(cachePath).size} bytes)`);
  return cachePath;
}

export async function installFromCachedApk(serial: string): Promise<void> {
  const cachePath = getCachedApkPath();
  await installApk(serial, cachePath);
}

export async function uninstallPackage(serial: string, pkg: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  spawnSync(adb, ["-s", serial, "uninstall", pkg], { encoding: "utf8", timeout: 30000 });
}

export async function isPackageInstalled(serial: string, pkg: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const stdout = await runAdb(adb, ["-s", serial, "shell", "pm", "list", "packages", pkg], 5000);
  return stdout.split(/\r?\n/).some(l => l.trim() === `package:${pkg}`);
}

type InstagramLaunchOptions = {
  diagnostic?: boolean;
  diagnosticContext?: string;
};

export type InstagramForegroundSnapshot = {
  focusedWindow: string | null;
  focusedApp: string | null;
  topResumedActivity: string | null;
  screenOn: boolean | null;
};

type InstagramLaunchFrameSummary = {
  width: number;
  height: number;
  sampled: number;
  nearWhitePct: number;
  nearBlackPct: number;
  meanLuma: number;
  lumaVariance: number;
};

function summarizeInstagramLaunchFrame(
  image: { width: number; height: number; channels: number; pixels: Buffer } | null,
): InstagramLaunchFrameSummary | null {
  if (!image || image.channels < 3 || image.width < 1 || image.height < 1) return null;

  // Exclude the status and navigation bars. The attached failure evidence has
  // both bars visible while the app content is uniformly white.
  const yStart = Math.floor(image.height * 0.08);
  const yEnd = Math.ceil(image.height * 0.92);
  const xStep = Math.max(1, Math.floor(image.width / 120));
  const yStep = Math.max(1, Math.floor(image.height / 120));
  const stride = image.width * image.channels;
  let sampled = 0;
  let nearWhite = 0;
  let nearBlack = 0;
  let lumaSum = 0;
  let lumaSquaredSum = 0;

  for (let y = yStart; y < yEnd; y += yStep) {
    const row = y * stride;
    for (let x = 0; x < image.width; x += xStep) {
      const offset = row + x * image.channels;
      const r = image.pixels[offset];
      const g = image.pixels[offset + 1];
      const b = image.pixels[offset + 2];
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sampled++;
      if (r >= 245 && g >= 245 && b >= 245) nearWhite++;
      if (r <= 10 && g <= 10 && b <= 10) nearBlack++;
      lumaSum += luma;
      lumaSquaredSum += luma * luma;
    }
  }

  if (!sampled) return null;
  const meanLuma = lumaSum / sampled;
  return {
    width: image.width,
    height: image.height,
    sampled,
    nearWhitePct: Number(((nearWhite / sampled) * 100).toFixed(2)),
    nearBlackPct: Number(((nearBlack / sampled) * 100).toFixed(2)),
    meanLuma: Number(meanLuma.toFixed(2)),
    lumaVariance: Number(Math.max(0, lumaSquaredSum / sampled - meanLuma * meanLuma).toFixed(2)),
  };
}

function isInstagramWhiteScreen(summary: InstagramLaunchFrameSummary | null): boolean {
  if (!summary) return false;
  return summary.nearWhitePct >= 97 &&
    summary.meanLuma >= 247 &&
    summary.lumaVariance <= 120;
}

/**
 * Watches Instagram's rendered content for the first 20 seconds after launch.
 * A single near-white frame is not enough: Instagram can show a white
 * skeleton/loading surface while the home feed is still rendering. Require
 * consecutive white samples and a delayed confirmation before pressing Back.
 */
export async function clearInstagramWhiteScreenAfterLaunch(
  serial: string,
  onLog?: (message: string) => void,
): Promise<boolean> {
  const watchDeadline = Date.now() + 20_000;
  let whiteDetected = false;
  let lastSummary: InstagramLaunchFrameSummary | null = null;
  let consecutiveWhiteSamples = 0;

  onLog?.("▶ Watching Instagram launch screen for up to 20 seconds…");
  while (Date.now() < watchDeadline) {
    const foreground = await getForegroundSnapshot(serial).catch(() => null);
    if (foreground && isInstagramForeground(foreground)) {
      lastSummary = summarizeInstagramLaunchFrame(await _captureScreenPixels(serial));
      if (isInstagramWhiteScreen(lastSummary)) {
        consecutiveWhiteSamples++;
        // One frame can be the normal splash/skeleton transition. Require two
        // samples 750ms apart before doing any recovery action.
        if (consecutiveWhiteSamples >= 2) {
          whiteDetected = true;
          break;
        }
      } else {
        consecutiveWhiteSamples = 0;
      }
    }
    await _sleep(750);
  }

  if (!whiteDetected) {
    onLog?.("  ✓ No persistent white Instagram screen detected");
    return true;
  }

  // Give Instagram one more render interval before touching navigation. This
  // catches the common case where the second sample is still the home-feed
  // skeleton and the real content arrives shortly afterward.
  onLog?.("⚠ Consecutive white Instagram frames detected — confirming after 1.5s before Back");
  await _sleep(1_500);
  const confirmationForeground = await getForegroundSnapshot(serial).catch(() => null);
  const confirmationSummary = summarizeInstagramLaunchFrame(await _captureScreenPixels(serial));
  if (
    !confirmationForeground ||
    !isInstagramForeground(confirmationForeground) ||
    !isInstagramWhiteScreen(confirmationSummary)
  ) {
    onLog?.("  ✓ Instagram rendered during white-screen confirmation; no Back recovery needed");
    return true;
  }

  let backPresses = 0;
  while (whiteDetected) {
    backPresses++;
    onLog?.(`⚠ White Instagram screen detected — pressing Android Back (${backPresses})`);
    await pressBack(serial);
    await _sleep(5_000);

    const foreground = await getForegroundSnapshot(serial).catch(() => null);
    if (!foreground || !isInstagramForeground(foreground)) {
      onLog?.("⚠ Android Back left Instagram before a usable screen appeared — stopping safely");
      return false;
    }

    lastSummary = summarizeInstagramLaunchFrame(await _captureScreenPixels(serial));
    whiteDetected = isInstagramWhiteScreen(lastSummary);
  }

  onLog?.(`  ✓ Instagram white screen cleared after ${backPresses} Android Back press${backPresses === 1 ? "" : "es"} — continuing`);
  return true;
}

function isInstagramForeground(snapshot: InstagramForegroundSnapshot): boolean {
  return [snapshot.focusedWindow, snapshot.focusedApp, snapshot.topResumedActivity]
    .some(value => typeof value === "string" && /com\.instagram\.android/i.test(value));
}

export function isInstagramChallengeActivity(snapshot: InstagramForegroundSnapshot): boolean {
  return [snapshot.focusedWindow, snapshot.focusedApp, snapshot.topResumedActivity]
    .some(value => typeof value === "string" && /com\.instagram\.android.*challenge\.activity\./i.test(value));
}

async function logInstagramChallengeDiagnostics(
  serial: string,
  startedAt: number,
  adb: string,
  diagnosticContext: string,
): Promise<void> {
  const foreground = await getForegroundSnapshot(serial).catch(() => ({
    focusedWindow: null,
    focusedApp: null,
    topResumedActivity: null,
    screenOn: null,
  }));
  if (!isInstagramChallengeActivity(foreground)) return;

  logger.warn({
    serial,
    diagnosticContext,
    elapsedMs: Date.now() - startedAt,
    foreground,
  }, "[instagram-challenge-probe] started");

  const [xml, webviewProvider, webviewState, instagramPackage, logcat] = await Promise.all([
    getUiDump(serial).catch(() => ""),
    runAdb(adb, ["-s", serial, "shell", "cmd", "webviewupdate", "get-current-webview-package"], 5000),
    runAdb(adb, ["-s", serial, "shell", "dumpsys", "webviewupdate"], 5000),
    runAdb(adb, ["-s", serial, "shell", "dumpsys", "package", "com.instagram.android"], 5000),
    runAdb(adb, ["-s", serial, "shell", "logcat", "-d", "-v", "threadtime", "-t", "800"], 10000),
  ]);

  const uiNodeTags = (xml.match(/<node\b[^>]*>/g) ?? []).slice(0, 80).map(tag => {
    const className = tag.match(/\bclass="([^"]*)"/i)?.[1] ?? null;
    const resourceId = tag.match(/\bresource-id="([^"]*)"/i)?.[1] ?? null;
    const bounds = tag.match(/\bbounds="([^"]*)"/i)?.[1] ?? null;
    const text = tag.match(/\btext="([^"]*)"/i)?.[1] ?? "";
    const contentDesc = tag.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "";
    return {
      className,
      resourceId,
      bounds,
      hasText: Boolean(text),
      textLength: text.length,
      hasContentDesc: Boolean(contentDesc),
      contentDescLength: contentDesc.length,
    };
  });
  const relevantLogcat = logcat
    .split(/\r?\n/)
    .filter(line => /challenge|webview|chromium|cronet|graphql|okhttp|networksecurity|ssl|tls|dns|socket|http|exception|fatal|androidruntime/i.test(line))
    .slice(-240);
  const packageVersion = instagramPackage.match(/versionName=([^\s]+)/i)?.[1] ?? null;

  logger.warn({
    serial,
    diagnosticContext,
    elapsedMs: Date.now() - startedAt,
    foreground,
    uiNodeCount: uiNodeTags.length,
    uiNodeTags,
    webviewProvider: webviewProvider.trim() || null,
    webviewState: webviewState.split(/\r?\n/).filter(line => /current|provider|package|version|error|fallback/i.test(line)).slice(-80),
    instagramPackageVersion: packageVersion,
    relevantLogcat,
  }, "[instagram-challenge-probe] empty-or-unrendered-challenge");
}

async function collectInstagramLaunchSample(
  serial: string,
  phase: string,
  startedAt: number,
  adb: string,
  diagnosticContext: string,
): Promise<void> {
  const [foreground, pid, frame, surfaces] = await Promise.all([
    getForegroundSnapshot(serial).catch(() => ({
      focusedWindow: null,
      focusedApp: null,
      topResumedActivity: null,
      screenOn: null,
    })),
    runAdb(adb, ["-s", serial, "shell", "pidof", "com.instagram.android"], 3000),
    _captureScreenPixels(serial),
    runAdb(adb, ["-s", serial, "shell", "dumpsys", "SurfaceFlinger", "--list"], 5000),
  ]);
  const surfaceMatches = surfaces
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /instagram|surfaceview|bufferqueue/i.test(line))
    .slice(0, 20);
  logger.info({
    serial,
    diagnosticContext,
    phase,
    elapsedMs: Date.now() - startedAt,
    foreground,
    instagramForeground: isInstagramForeground(foreground),
    instagramPid: pid.trim() || null,
    frame: summarizeInstagramLaunchFrame(frame),
    surfaceMatches,
  }, "[instagram-launch-probe] sample");
}

async function logInstagramLaunchLogcat(
  serial: string,
  startedAt: number,
  adb: string,
  diagnosticContext: string,
): Promise<void> {
  const logcat = await runAdb(adb, [
    "-s", serial, "shell", "logcat", "-d", "-v", "threadtime", "-t", "400",
  ], 8000);
  const relevantLogcat = logcat
    .split(/\r?\n/)
    .filter(line => /instagram|ActivityTaskManager|WindowManager|SurfaceFlinger|BufferQueue|OpenGLRenderer|FATAL EXCEPTION|AndroidRuntime/i.test(line))
    .slice(-120);
  logger.info({
    serial,
    diagnosticContext,
    elapsedMs: Date.now() - startedAt,
    lines: relevantLogcat,
  }, "[instagram-launch-probe] logcat");
}

async function runInstagramLaunchDiagnostic(
  serial: string,
  startInstagram: () => unknown,
  diagnosticContext = "unspecified",
): Promise<void> {
  const startedAt = Date.now();
  const adb = requireTool(detectToolset().adb, "adb");

  await collectInstagramLaunchSample(serial, "before-am-start", startedAt, adb, diagnosticContext);
  let launchStatus: number | null = null;
  let launchStdout = "";
  let launchStderr = "";
  try {
    const result = startInstagram() as { status?: number | null; stdout?: Buffer | string; stderr?: Buffer | string };
    launchStatus = result?.status ?? null;
    launchStdout = result?.stdout ? String(result.stdout).trim().slice(0, 1000) : "";
    launchStderr = result?.stderr ? String(result.stderr).trim().slice(0, 500) : "";
  } catch (error: any) {
    launchStderr = error?.message ?? String(error);
  }
  logger.info({
    serial,
    diagnosticContext,
    launchStatus,
    launchStdout: launchStdout || null,
    launchStderr: launchStderr || null,
  }, "[instagram-launch-probe] am-start");
  await collectInstagramLaunchSample(serial, "after-am-start", startedAt, adb, diagnosticContext);

  await new Promise(resolve => setTimeout(resolve, 250));
  await collectInstagramLaunchSample(serial, "plus-250ms", startedAt, adb, diagnosticContext);
  await new Promise(resolve => setTimeout(resolve, 750));
  await collectInstagramLaunchSample(serial, "plus-1000ms", startedAt, adb, diagnosticContext);
  await new Promise(resolve => setTimeout(resolve, 2000));
  await collectInstagramLaunchSample(serial, "plus-3000ms", startedAt, adb, diagnosticContext);
  await logInstagramChallengeDiagnostics(serial, startedAt, adb, diagnosticContext);
  await logInstagramLaunchLogcat(serial, startedAt, adb, diagnosticContext);
}

type InstagramLaunchWatch = { cancelled: boolean };
const instagramLaunchWatches = new Map<string, InstagramLaunchWatch>();

/**
 * Arms a one-shot watcher for a manually opened Instagram app. This is
 * separate from launchInstagram(): tapping Instagram on the physical phone
 * never calls that function, so an am-start probe cannot see the transition.
 */
export function armInstagramLaunchDiagnostic(serial: string): { windowMs: number } {
  const previousWatch = instagramLaunchWatches.get(serial);
  if (previousWatch) previousWatch.cancelled = true;
  const watch: InstagramLaunchWatch = { cancelled: false };
  instagramLaunchWatches.set(serial, watch);
  const windowMs = 15_000;

  void (async () => {
    const startedAt = Date.now();
    let adb: string;
    try {
      adb = requireTool(detectToolset().adb, "adb");
      const baseline = await getForegroundSnapshot(serial);
      let sawNonInstagram = !isInstagramForeground(baseline);
      const deadline = Date.now() + windowMs;
      logger.info({
        serial,
        windowMs,
        baseline,
        baselineInstagramForeground: !sawNonInstagram,
      }, "[instagram-launch-probe] manual-watch-armed");

      while (!watch.cancelled && Date.now() < deadline) {
        const foreground = await getForegroundSnapshot(serial);
        const instagramForeground = isInstagramForeground(foreground);
        if (!instagramForeground) sawNonInstagram = true;
        if (sawNonInstagram && instagramForeground) {
          logger.info({
            serial,
            elapsedMs: Date.now() - startedAt,
            foreground,
          }, "[instagram-launch-probe] manual-foreground-detected");
          await collectInstagramLaunchSample(serial, "manual-foreground-detected", startedAt, adb, "manual-watch");
          await new Promise(resolve => setTimeout(resolve, 250));
          await collectInstagramLaunchSample(serial, "manual-plus-250ms", startedAt, adb, "manual-watch");
          await new Promise(resolve => setTimeout(resolve, 750));
          await collectInstagramLaunchSample(serial, "manual-plus-1000ms", startedAt, adb, "manual-watch");
          await new Promise(resolve => setTimeout(resolve, 2000));
          await collectInstagramLaunchSample(serial, "manual-plus-3000ms", startedAt, adb, "manual-watch");
          await logInstagramChallengeDiagnostics(serial, startedAt, adb, "manual-watch");
          await logInstagramLaunchLogcat(serial, startedAt, adb, "manual-watch");
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }

      logger.info({
        serial,
        elapsedMs: Date.now() - startedAt,
        cancelled: watch.cancelled,
      }, "[instagram-launch-probe] manual-watch-expired");
    } catch (error: any) {
      logger.warn({
        serial,
        error: error?.message ?? String(error),
      }, "[instagram-launch-probe] manual-watch-failed");
    } finally {
      if (instagramLaunchWatches.get(serial) === watch) {
        instagramLaunchWatches.delete(serial);
      }
    }
  })();

  return { windowMs };
}

export async function launchInstagram(
  serial: string,
  options?: InstagramLaunchOptions,
): Promise<void> {
  const endStartupPhase = beginStartupPhase(serial, "launch-instagram");
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    // Use am start instead of monkey — monkey can trigger ADB server restarts
    // which kill scrcpy connections. am start is a clean single-activity launch.
    const start = () => spawnSync(adb, ["-s", serial, "shell", "am", "start", "-n",
      "com.instagram.android/com.instagram.mainactivity.LauncherActivity",
      "--activity-clear-top",
    ], { encoding: "utf8", timeout: 10000 });

    if (options?.diagnostic) {
      await runInstagramLaunchDiagnostic(serial, start, options.diagnosticContext);
      return;
    }
    start();
  } catch (error) {
    endStartupPhase(true);
    throw error;
  } finally {
    endStartupPhase();
  }
}

export async function launchSnapchat(serial: string): Promise<void> {
  const endStartupPhase = beginStartupPhase(serial, "launch-snapchat");
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    const result = spawnSync(adb, [
      "-s", serial, "shell", "am", "start", "-W",
      "-a", "android.intent.action.MAIN",
      "-c", "android.intent.category.LAUNCHER",
      "-p", "com.snapchat.android",
      "--activity-clear-top",
    ], { encoding: "utf8", timeout: 10000 });
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    if (
      result.error ||
      result.status !== 0 ||
      /\b(?:Error:|No activity found|unable to resolve|Status:\s*error)\b/i.test(output)
    ) {
      throw new Error(`Could not launch Snapchat${output.trim() ? `: ${output.trim().slice(0, 240)}` : ""}`);
    }
    logger.info(
      { serial, status: result.status, output: output.trim().slice(0, 400) },
      "[snapchat] am start completed",
    );
  } catch (error) {
    endStartupPhase(true);
    throw error;
  } finally {
    endStartupPhase();
  }
}

/**
 * Open a validated web URL with Android's explicit Instagram package
 * constraint. This is separate from launchInstagram(): the Share Reel tool
 * must deep-link to the configured source instead of merely bringing the
 * current Instagram surface to the foreground.
 */
export async function openInstagramUrl(serial: string, url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("invalid URL");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname
  ) {
    throw new Error("only http:// and https:// links are supported");
  }
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  // Message links are routed through Instagram's URL handler activity. Use
  // that same in-app route first so a Reel URL is resolved by Instagram
  // without leaving to Chrome or relying on Android's generic resolver.
  try {
    await runAdbStrict(adb, [
      "-s", serial, "shell", "am", "start", "-W",
      "-n", "com.instagram.android/com.instagram.url.UrlHandlerActivity",
      "-a", "android.intent.action.VIEW",
      "-d", url,
      "--activity-clear-top",
    ], 15000);
  } catch (handlerError: any) {
    // Instagram has renamed this activity on some builds. Keep the package-
    // constrained fallback, but never fall back to an external browser.
    await runAdbStrict(adb, [
      "-s", serial, "shell", "am", "start", "-W",
      "-a", "android.intent.action.VIEW",
      "-d", url,
      "-p", "com.instagram.android",
      "--activity-clear-top",
    ], 15000).catch((fallbackError: any) => {
      throw new Error(
        `Instagram URL handler failed: ${handlerError?.message ?? "unknown"}; ` +
        `package-constrained fallback failed: ${fallbackError?.message ?? "unknown"}`,
      );
    });
  }
}

/**
 * Open the Google Chrome app on the device and handle the Chrome first-run
 * experience (FRE) if it appears.
 *
 * On first-ever launch Chrome shows a "Make Chrome your own" screen with a
 * "Continue as [Name]" button (resource-id: signin_fre_continue_button).
 * This function detects that screen via UIAutomator and taps the button
 * automatically so the FRE never blocks subsequent automation.
 */
/**
 * Finds tappable article cards in the Chrome Discover feed from a UI-dump XML.
 * Cards are clickable ViewGroups that span ~70–95 % of the screen width and are
 * at least 150 px tall.  Share buttons and Card-menu buttons are excluded by
 * their content-desc prefix.
 */
/**
 * Find a tappable internal link inside a Chrome article page.
 * Returns the centre of a random candidate, or null if none found.
 *
 * Strategy: scan all clickable nodes in the UIAutomator dump.  Exclude
 * Chrome's own chrome-UI elements (address bar at top, nav bar at bottom)
 * by bounding the candidate's centre-y to a mid-screen band.  Also skip
 * nodes that are too wide (full-width banners/headers) or too small (icon
 * buttons) — inline text links are typically narrow and short.
 */
function _findChromeInternalLink(
  xml: string,
  screenW: number,
  screenH: number,
): { x: number; y: number } | null {
  const topGuard    = Math.round(screenH * 0.12); // skip top ~12 % (address bar + toolbar)
  const bottomGuard = Math.round(screenH * 0.90); // skip bottom ~10 % (nav bar)
  const minW = 20;
  const maxW = Math.round(screenW * 0.88); // skip full-width containers

  const candidates: { x: number; y: number }[] = [];
  const nodeRe = /<node[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const tag = m[0];
    // Must have non-empty text — raw links in Chrome WebView carry their
    // anchor text here; buttons and image-only tappables usually don't.
    const textM = tag.match(/\btext="([^"]+)"/);
    if (!textM || textM[1].trim().length === 0) continue;
    const bm = tag.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x1 = parseInt(bm[1], 10), y1 = parseInt(bm[2], 10);
    const x2 = parseInt(bm[3], 10), y2 = parseInt(bm[4], 10);
    const cx = Math.round((x1 + x2) / 2);
    const cy = Math.round((y1 + y2) / 2);
    const w  = x2 - x1;
    if (cy < topGuard || cy > bottomGuard) continue;
    if (w < minW || w > maxW) continue;
    candidates.push({ x: cx, y: cy });
  }
  if (candidates.length === 0) return null;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function _findChromeFeedCards(
  xml: string,
  screenW: number,
): Array<{ x: number; y: number }> {
  const results: Array<{ x: number; y: number }> = [];
  const nodeRe = /<node[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const node = m[0];
    const bm = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x1 = parseInt(bm[1], 10), y1 = parseInt(bm[2], 10);
    const x2 = parseInt(bm[3], 10), y2 = parseInt(bm[4], 10);
    const w = x2 - x1, h = y2 - y1;
    if (w < screenW * 0.70 || w > screenW * 0.95) continue; // too narrow or full-width container
    if (h < 150) continue;                                   // ignore small buttons
    const dm = node.match(/content-desc="([^"]*)"/);
    const desc = dm ? dm[1] : "";
    if (desc.startsWith("Share ") || desc.startsWith("Card menu ")) continue;
    results.push({ x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) });
  }
  return results;
}

/**
 * Universal cookie / consent banner accepter for Chrome article pages.
 *
 * Strategy:
 *   1. Banner presence — check the XML for any cookie/consent/GDPR keyword.
 *      We use case-insensitive substring checks so we don't rely on regex
 *      backslash escaping (which the build tool can corrupt in template literals).
 *   2. Accept button — try a priority-ordered list of common accept-button
 *      labels via _findElem, which already handles case-insensitive matching
 *      and both exact and partial text= / content-desc= attribute searches.
 *
 * Returns the tap coordinates if a banner was found and an accept button
 * located, or null if the page has no consent banner or the button text
 * wasn't recognised.
 */
function _findCookieAcceptButton(xml: string): { x: number; y: number } | null {
  const low = xml.toLowerCase();
  const hasBanner =
    low.includes("cookie") ||
    low.includes("consent") ||
    low.includes("contentpass") ||
    low.includes("personalised ads") ||
    low.includes("personalized ads") ||
    low.includes("gdpr") ||
    low.includes("privacy policy") ||
    low.includes("we and our") ||
    low.includes("our partners");
  if (!hasBanner) return null;

  // Priority order: most-specific first so we always pick the affirmative
  // "accept all" action rather than a weaker partial match.
  return _findElem(xml,
    "Accept All & Continue",
    "Accept all & continue",
    "Accept All and Continue",
    "Accept All",
    "Accept all",
    "ACCEPT ALL",
    "Accept all cookies",
    "Accept Cookies",
    "Accept cookies",
    "Accept & Continue",
    "Accept and Continue",
    "Allow All",
    "Allow all",
    "Allow all cookies",
    "Agree All",
    "Agree all",
    "I Agree",
    "I agree",
    "I Accept",
    "I accept",
    "Agree & Continue",
    "Agree and Continue",
    "Agree and continue",
    "Agree",
    "Accept",
    "OK, got it",
    "Ok, got it",
  );
}

/**
 * Build a broad, local-only pool of ordinary Google searches for Chrome
 * history activity.  The combinations are intentionally generated from
 * human-readable topic phrases rather than being a tiny fixed list or an
 * external/paid keyword service.  This gives repeated device runs thousands
 * of plausible variations while keeping every query safe to type and easy to
 * audit in source.
 */
const CHROME_MANUAL_SEARCH_QUERIES = (() => {
  const nounTopics = [
    "fish recipes", "easy dinner recipes", "healthy lunch ideas", "budget meal ideas",
    "meal prep recipes", "vegetarian dinner ideas", "slow cooker recipes", "air fryer recipes",
    "baking recipes for beginners", "homemade pizza recipes", "coffee shops near me",
    "dog friendly parks", "best dog food", "cat care tips", "local hiking trails",
    "weekend trips", "beach holidays", "city breaks", "family activities",
    "free things to do", "museums near me", "budget hotels", "cheap flights",
    "train travel tips", "packing lists", "weather this weekend", "local news today",
    "football fixtures", "man united football fixtures", "movie reviews",
    "films to watch", "TV series recommendations", "live music near me",
    "concert tickets", "book recommendations", "podcasts to listen to",
    "birthday gift ideas", "gifts for parents", "summer outfits", "running shoes",
    "winter coats", "home office ideas", "small bedroom ideas", "living room decor",
    "garden ideas", "house plants", "how to grow tomatoes", "DIY storage ideas",
    "paint colors for a kitchen", "kitchen organization", "bathroom cleaning tips",
    "stain removal tips", "cleaning white shoes", "laundry tips", "ways to save money",
    "monthly budget ideas", "grocery deals", "energy saving tips", "mortgage rates",
    "bank holiday dates", "public holidays", "tax deadlines", "job interview tips",
    "CV examples", "remote jobs", "part time jobs", "online courses",
    "learn Spanish", "learn guitar", "photography tips", "phone camera tips",
    "laptop comparisons", "wireless headphones", "best phone apps",
    "wifi troubleshooting", "printer troubleshooting", "sleep tips",
    "healthy breakfast ideas", "exercise at home", "walking routes",
    "skincare routine", "haircuts for men", "dentist near me", "NHS dentist",
    "allergy symptoms", "first aid basics", "recipe conversions", "time zones",
    "sunrise time", "sunset time", "plant care", "DIY home repairs",
    "car maintenance", "MOT checklist", "petrol prices", "parking near me",
    "public transport times", "local events", "things to do this weekend",
    "best restaurants near me", "takeaway recommendations", "vegetable garden ideas",
    "storage solutions for small homes", "cheap furniture", "second hand furniture",
    "best mattress", "sofa reviews", "kitchen appliances", "coffee machine reviews",
    "best water bottle", "backpack recommendations", "school holiday dates",
    "calendar dates", "public swimming pools", "cinema times", "theatre shows",
    "football results", "tennis results", "golf news", "weather forecast",
    "rain radar", "sunny holiday destinations", "best places to visit",
    "family holiday ideas", "day trips from London", "places to visit in England",
    "museum opening times", "library opening times", "local markets",
    "farmers markets near me", "photography locations", "sunset viewpoints",
    "best board games", "party games", "puzzle books", "craft ideas",
    "knitting patterns", "drawing tutorials", "home workout videos",
    "yoga for beginners", "running plan for beginners", "healthy snack ideas",
    "protein breakfast ideas", "vegetarian meal prep", "food storage tips",
    "how to tell if food is off", "best dog breeds", "dog walking tips",
    "puppy training advice", "cat toys", "pet insurance", "bird identification",
    "local wildlife", "garden birds", "house cleaning schedule", "decluttering tips",
    "wardrobe organization", "bathroom storage", "recycle old electronics",
    "electricity prices", "mobile phone deals", "SIM only deals", "broadband deals",
    "best bank accounts", "credit score tips", "money saving challenges",
    "student discounts", "cheap days out", "free parking", "bus timetable",
    "train ticket prices", "airport parking", "travel insurance", "passport renewal",
    "visa requirements", "language translation", "currency exchange rates",
    "how to use Google Maps", "map directions", "nearby petrol stations",
    "car insurance quotes", "used car reviews", "bike routes", "cycling gear",
    "walking boots", "rain jackets", "gift ideas for a friend", "Christmas gift ideas",
    "wedding guest outfits", "party food ideas", "birthday cake ideas",
    "date night ideas", "family recipes", "quick recipes", "one pot meals",
    "slow cooker dinner", "pasta recipes", "chicken recipes", "vegetable recipes",
    "dessert recipes", "smoothie recipes", "bread recipes", "pancake recipes",
    "how to make coffee", "best tea brands", "restaurant reviews", "pubs near me",
    "breakfast places near me", "lunch places near me", "local takeaway menus",
    "new movie releases", "best comedy films", "documentaries to watch",
    "music festivals", "radio stations", "new book releases", "audiobook recommendations",
    "historical podcasts", "science podcasts", "news podcasts", "weather apps",
    "calendar apps", "note taking apps", "photo editing apps", "budgeting apps",
    "language learning apps", "best browser extensions", "phone battery tips",
    "how to free phone storage", "laptop buying guide", "tablet reviews",
    "smartwatch reviews", "bluetooth speaker reviews", "home printer reviews",
    "camera accessories", "USB cable types", "how to back up photos",
    "online safety tips", "password manager reviews", "learn coding online",
    "spreadsheet tutorials", "presentation ideas", "public speaking tips",
    "work from home ideas", "career change advice", "apprenticeship vacancies",
    "local job vacancies", "cover letter examples", "interview questions",
    "professional development courses", "study tips", "revision timetable",
    "school project ideas", "science experiments at home", "maths help",
    "history facts", "space news", "animal facts", "why is the sky blue",
    "how plants grow", "interesting facts", "word definitions", "grammar checker",
  ];

  const actionTopics = [
    "cook fish", "cook rice", "boil eggs", "clean white shoes", "remove red wine stains",
    "grow tomatoes", "sleep better", "save money", "plan a holiday", "pack a suitcase",
    "train a puppy", "teach a dog recall", "make coffee", "bake bread", "fix a dripping tap",
    "unblock a sink", "change a light bulb", "paint a room", "organize a wardrobe",
    "declutter a house", "wash a duvet", "remove limescale", "check tyre pressure",
    "jump start a car", "change engine oil", "prepare for a job interview", "write a CV",
    "learn Spanish", "learn guitar", "take better photos", "edit phone photos",
    "improve WiFi", "back up a phone", "transfer photos", "choose running shoes",
    "start running", "stretch hamstrings", "build a morning routine", "meditate",
    "reduce screen time", "choose a mattress", "sleep on a flight", "care for houseplants",
    "repot a plant", "identify birds", "make a packed lunch", "meal prep chicken",
    "freeze leftovers", "make pancakes", "cook pasta", "make a curry", "choose a dog breed",
    "introduce cats", "keep food fresh", "tell if food is off", "find a lost phone",
    "remove an app", "clear browser history", "use Google Maps", "read a train timetable",
    "convert currency", "calculate percentages", "make a spreadsheet", "learn coding",
    "start a side hustle", "apply for jobs", "prepare a presentation", "improve public speaking",
    "plan a birthday", "choose a gift", "make a budget", "reduce household bills",
    "compare energy tariffs", "book cheap flights", "find a hotel", "plan a day trip",
    "make a shopping list", "organize digital photos", "clean a phone screen",
    "remove sticker residue", "wash a car", "check a car battery", "prepare for an MOT",
    "find cheap petrol", "plan a walking route", "choose walking boots", "make a smoothie",
    "pack a healthy lunch", "cook vegetables", "make homemade pizza", "store fresh herbs",
    "choose a coffee machine", "clean a washing machine", "remove mould safely",
    "organize a small bedroom", "make a home office", "hang a picture", "fill a wall hole",
    "fix a loose door handle", "change a shower head", "clean a microwave",
    "clean an oven", "remove pet hair", "keep a house cool", "save electricity",
    "check a weather forecast", "find local events", "buy train tickets", "renew a passport",
    "compare travel insurance", "learn a new language", "study more effectively",
    "make flashcards", "choose a laptop", "connect wireless headphones", "fix a printer",
    "improve phone battery life", "free up storage space", "set up a new phone",
    "protect an online account", "spot a scam message", "use a password manager",
    "make a photo collage", "edit a video", "start a podcast", "find a new book",
    "choose a film to watch", "find live music", "make a birthday cake",
    "host a dinner party", "plan a date night", "choose a board game",
    "start a vegetable garden", "attract birds to a garden", "look after a cat",
    "keep a dog entertained", "choose pet insurance", "make a home workout",
    "begin yoga", "improve flexibility", "build muscle at home", "eat more vegetables",
    "prepare a healthy breakfast", "plan weekly meals", "drink more water",
    "create a sleep routine", "deal with jet lag", "stay calm before an interview",
  ];

  const nounPatterns = [
    "best {topic}", "easy {topic}", "cheap {topic}", "latest {topic}",
    "{topic} near me", "{topic} today", "{topic} this weekend",
    "reviews for {topic}", "ideas for {topic}", "tips for {topic}",
    "a guide to {topic}", "where to find {topic}", "what to know about {topic}",
    "top rated {topic}", "{topic} for beginners", "{topic} on a budget",
  ];
  const actionPatterns = [
    "how to {topic}", "best way to {topic}", "easy way to {topic}",
    "tips for {topic}", "what do I need to {topic}", "how long does it take to {topic}",
    "can I {topic}", "common mistakes when you {topic}",
    "a beginner guide to {topic}", "what is the easiest way to {topic}",
    "should I {topic}", "when is the best time to {topic}",
    "simple steps to {topic}", "things to know before you {topic}",
  ];
  const directQueries = [
    "how to cook fish", "is my food off", "man united football fixtures", "weather today",
    "what dog is the best breed", "am I happy", "easy dinner ideas", "how to sleep better",
    "best places to visit", "why is the sky blue", "how long to boil eggs",
    "local news today", "how to clean white shoes", "best movies to watch",
    "how to grow tomatoes", "what time does the sun set", "how to save money",
    "healthy lunch ideas",
  ];
  // Keep a visible share of searches conversational and sentence-like.  The
  // generated topic queries above are useful for variety, but these are closer
  // to how people actually phrase occasional Google searches in their history.
  const naturalSentenceQueries = [
    "what can I make for dinner with the ingredients I have",
    "what should I pack for a weekend trip",
    "how can I make my bedroom feel more spacious",
    "which exercises are easiest to do at home",
    "what is the best way to clean a fabric sofa",
    "how long should I bake homemade bread",
    "where can I find a quiet coffee shop nearby",
    "what are some easy meals for a busy week",
    "how do I keep my phone battery healthy",
    "which plants are good for a sunny windowsill",
    "what should I look for when buying a used car",
    "how can I save money on my monthly bills",
    "what are the best day trips from London",
    "how do I prepare for my first job interview",
    "what should I take on a long flight",
    "how can I improve the signal on my home wifi",
    "which books are good for learning a new language",
    "what is a simple way to organize family photos",
    "how do I remove a coffee stain from a white shirt",
    "where are the best walking routes near me",
    "what can I do with leftover vegetables",
    "how often should I water a houseplant",
    "what are some good films to watch tonight",
    "how do I choose the right running shoes",
    "which museums are open this weekend",
    "what is the easiest way to plan a weekly budget",
    "how can I make better photos with my phone",
    "what should I know before adopting a dog",
    "how do I make a quick healthy breakfast",
    "where can I find affordable furniture nearby",
    "what are some fun things to do on a rainy day",
    "how can I make my home office more comfortable",
    "which foods are good for a packed lunch",
    "what is the best way to remove limescale",
    "how do I compare travel insurance policies",
    "what should I plant in my garden this month",
    "how can I sleep better when traveling",
    "where can I find local events this evening",
    "what are some beginner friendly yoga exercises",
    "how do I back up photos from my phone",
    "which headphones are good for commuting",
    "what is a good present for a friend's birthday",
    "how can I make a small kitchen more practical",
    "what should I do if my car will not start",
    "where can I find the best train ticket prices",
    "how do I write a simple cover letter",
    "what are some easy recipes for a slow cooker",
    "which apps can help me learn Spanish",
    "how can I reduce the amount of plastic I use",
    "what should I see on a first visit to Edinburgh",
    "how do I clean a laptop screen safely",
    "what are some ways to make a morning routine",
    "where can I find a good place for Sunday lunch",
    "how can I make my internet connection more reliable",
    "what should I check before booking a holiday apartment",
    "which snacks are easy to take on a walk",
    "how do I get candle wax out of fabric",
    "what are some interesting podcasts for a long drive",
    "how can I keep my garden birds coming back",
    "what is the best way to learn basic photography",
    "where can I find swimming pools with public sessions",
    "how do I make a spreadsheet for household expenses",
    "what should I wear to a casual summer wedding",
    "which cities are good for a short break by train",
    "how can I use less electricity at home",
    "what are some simple activities for a family weekend",
    "how do I choose a mattress that will last",
    "where can I find beginner guitar lessons nearby",
    "what should I do with old electronics before recycling them",
    "how can I make homemade pizza without a pizza oven",
    "which weather app gives the most useful forecast",
    "what are the best ways to stay organized at work",
  ];

  const queries = new Set<string>();
  const add = (query: string) => {
    const normalized = query.replace(/\s+/g, " ").trim();
    if (normalized) queries.add(normalized);
  };
  for (const query of directQueries) add(query);
  for (const query of naturalSentenceQueries) add(query);
  for (const topic of nounTopics) {
    for (const pattern of nounPatterns) add(pattern.replace("{topic}", topic));
  }
  for (const topic of actionTopics) {
    for (const pattern of actionPatterns) add(pattern.replace("{topic}", topic));
  }
  return [...queries];
})();

// Google history should be made up of short, natural-looking searches rather
// than a stream of isolated keywords. Every selected query must contain
// exactly 2–5 words; one-word searches are intentionally excluded.
const CHROME_SEARCH_QUERIES_BY_WORD_COUNT: Record<number, string[]> = {
  2: CHROME_MANUAL_SEARCH_QUERIES.filter(
    query => query.split(/\s+/).filter(Boolean).length === 2,
  ),
  3: CHROME_MANUAL_SEARCH_QUERIES.filter(
    query => query.split(/\s+/).filter(Boolean).length === 3,
  ),
  4: CHROME_MANUAL_SEARCH_QUERIES.filter(
    query => query.split(/\s+/).filter(Boolean).length === 4,
  ),
  5: CHROME_MANUAL_SEARCH_QUERIES.filter(
    query => query.split(/\s+/).filter(Boolean).length === 5,
  ),
};
const CHROME_SEARCH_WORD_COUNTS = [2, 3, 4, 5];
const CHROME_NON_EMPTY_SEARCH_WORD_COUNTS = CHROME_SEARCH_WORD_COUNTS.filter(
  count => (CHROME_SEARCH_QUERIES_BY_WORD_COUNT[count] ?? []).length > 0,
);

function chooseChromeManualSearchQuery(usedQueries: Set<string>): {
  query: string;
  wordCount: number;
} {
  // Randomly vary every query between 2 and 5 words. This keeps searches
  // natural-looking while ensuring the history never falls back to a single
  // isolated keyword.
  const wordCount = 2 + Math.floor(Math.random() * 4);
  const preferred = CHROME_SEARCH_QUERIES_BY_WORD_COUNT[wordCount] ?? [];
  const available = preferred.filter(query => !usedQueries.has(query));
  const fallback = CHROME_SEARCH_WORD_COUNTS
    .filter(count => count !== wordCount)
    .flatMap(count => CHROME_SEARCH_QUERIES_BY_WORD_COUNT[count] ?? [])
    .filter(query => !usedQueries.has(query));
  const allAvailable = CHROME_NON_EMPTY_SEARCH_WORD_COUNTS
    .flatMap(count => CHROME_SEARCH_QUERIES_BY_WORD_COUNT[count] ?? [])
    .filter(query => !usedQueries.has(query));
  const pool = available.length > 0
    ? available
    : fallback.length > 0
      ? fallback
      : allAvailable.length > 0
        ? allAvailable
        : preferred;
  if (pool.length === 0) {
    throw new Error("Chrome manual search query pool is empty");
  }
  const query = pool[Math.floor(Math.random() * pool.length)];
  const selectedWordCount = query.split(/\s+/).filter(Boolean).length;
  return {
    query,
    wordCount: selectedWordCount,
  };
}

type WhatsAppLiveNode = {
  text: string;
  contentDesc: string;
  resourceId: string;
  className: string;
  clickable: boolean;
  enabled: boolean;
  focused: boolean;
  checked: boolean;
  selected: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x: number;
  y: number;
};

function parseWhatsAppLiveNodes(xml: string): WhatsAppLiveNode[] {
  const nodes: WhatsAppLiveNode[] = [];
  for (const raw of xml.match(/<node\b[^>]*>/gi) ?? []) {
    const attr = (name: string) => raw.match(new RegExp(`\\b${name}="([^"]*)"`, "i"))?.[1] ?? "";
    const bounds = attr("bounds").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    nodes.push({
      text: attr("text").trim(),
      contentDesc: attr("content-desc").trim(),
      resourceId: (attr("resource-id") || attr("id")).trim(),
      className: attr("class").trim(),
      clickable: attr("clickable").toLowerCase() === "true",
      enabled: attr("enabled").toLowerCase() !== "false",
      focused: attr("focused").toLowerCase() === "true",
      checked: attr("checked").toLowerCase() === "true",
      selected: attr("selected").toLowerCase() === "true",
      x1, y1, x2, y2,
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
    });
  }
  return nodes;
}

/**
 * Add an exact number of currently unselected contacts to Google Messages'
 * live "Add people" picker. This deliberately stops on that screen: it never
 * composes, sends, or confirms an SMS.
 */
export async function runSmsContactSelection(
  serial: string,
  opts?: { contactCount?: number; contactScrollPixels?: number },
): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  const targetCount = Math.max(1, Math.min(10_000, Math.round(opts?.contactCount ?? 1)));
  const scrollPixels = Math.max(40, Math.min(1_000, Math.round(opts?.contactScrollPixels ?? 130)));
  const describe = (xml: string) => {
    const nodes = parseWhatsAppLiveNodes(xml);
    return {
    addPeople: /\b(?:Add people|New group MMS)\b/i.test(xml),
    contactList: nodes.some(node => /contact_list/i.test(node.resourceId)),
    rows: nodes.filter(node =>
      /contact_row_test_prefix_/i.test(node.resourceId),
    ).length,
    };
  };
  const wait = (ms: number) => _sleep(ms);
  const tapSettleMs = 100;
  const settleRecheckMs = 100;
  const isSmsContactPicker = (xml: string) =>
    /\b(?:Add people|New group MMS)\b/i.test(xml) &&
    parseWhatsAppLiveNodes(xml).some(node => /contact_row_test_prefix_/i.test(node.resourceId));
  const topChips = (xml: string, listTop: number) => new Set(
    parseWhatsAppLiveNodes(xml)
      .filter(node => node.y2 <= listTop + 8 && node.text.trim())
      .map(node => node.text.trim().toLocaleLowerCase().replace(/\s+/g, " "))
      .filter(text => !["add people", "to:", "anyone else?", "search", "contacts"].includes(text)),
  );
  const contactRows = (xml: string): {
    rows: Array<WhatsAppLiveNode & { isSelected: boolean }>;
    list: WhatsAppLiveNode | undefined;
    selectedNames: Set<string>;
  } => {
    const nodes = parseWhatsAppLiveNodes(xml);
    const rows = nodes
      .filter(node => /contact_row_test_prefix_/i.test(node.resourceId))
      .filter(node => node.x2 > node.x1 && node.y2 - node.y1 >= 35)
      .sort((a, b) => a.y1 - b.y1);
    const list = nodes.find(node => /contact_list/i.test(node.resourceId)) ?? (rows.length
      ? (() => {
          const x1 = Math.min(...rows.map(row => row.x1));
          const y1 = Math.min(...rows.map(row => row.y1));
          const x2 = Math.max(...rows.map(row => row.x2));
          const y2 = Math.max(...rows.map(row => row.y2));
          return {
            text: "",
            contentDesc: "",
            resourceId: "contact_list_inferred_from_live_rows",
            className: "View",
            clickable: false,
            enabled: true,
            focused: false,
            checked: false,
            selected: false,
            x1, y1, x2, y2,
            x: Math.round((x1 + x2) / 2),
            y: Math.round((y1 + y2) / 2),
          };
        })()
      : undefined);
    if (!rows.length || !list) return { rows: [], list, selectedNames: new Set<string>() };
    const selectedNames = topChips(xml, list.y1);
    return {
      rows: rows.map(row => {
        const rowName = nodes.find(node =>
          node !== row &&
          node.text.trim() &&
          node.x1 >= row.x1 && node.x2 <= row.x2 &&
          node.y1 >= row.y1 && node.y2 <= row.y2 &&
          node.y1 < row.y1 + (row.y2 - row.y1) * 0.7 &&
          !/^\+?[\d\s().-]+$/.test(node.text.trim()) &&
          !/^RCS$/i.test(node.text.trim()),
        )?.text.trim() ?? "";
        const selectedDescendant = nodes.some(node =>
          node.checked &&
          node.x1 >= row.x1 && node.x2 <= row.x2 &&
          node.y1 >= row.y1 && node.y2 <= row.y2,
        );
        const name = row.text.trim().toLocaleLowerCase().replace(/\s+/g, " ");
        return {
          ...row,
          text: row.text.trim() || rowName,
          isSelected: row.checked || row.selected || selectedDescendant ||
            selectedNames.has((row.text.trim() || rowName).toLocaleLowerCase().replace(/\s+/g, " ")),
        };
      }),
      list,
      selectedNames,
    };
  };

  try {
    // SMS is selection-only on the already-open group-recipient picker. Never
    // launch Messages or navigate to a group from this action.
    let xml = await _uiDump(adb, serial);
    if (!isSmsContactPicker(xml)) {
      const surface = describe(xml);
      steps.push("SMS stopped — the existing New group MMS/Add people picker was not visible; no contact was tapped");
      return { ok: false, steps, error: `Messages contact picker was not found (${JSON.stringify(surface)})` };
    }

    let selectedThisRun = 0;
    const tapped = new Set<string>();
    let noProgressSwipes = 0;
    const maxTurns = targetCount * 5 + 1_000;
    const contactPageKey = (pageXml: string) => contactRows(pageXml).rows
      .map(row => `${row.resourceId}:${row.text}:${row.y1}:${row.y2}`)
      .join("|");
    const scrollContactPicker = async (pageXml: string) => {
      const page = contactRows(pageXml);
      if (!page.list || page.rows.length === 0) {
        return { xml: pageXml, changed: false, error: "No live contact rows are available to scroll" };
      }
      const x = Math.round((page.list.x1 + page.list.x2) / 2);
      const visibleBottom = Math.max(...page.rows.map(row => row.y2));
      const startY = Math.min(page.list.y2 - scrollPixels, visibleBottom - 24);
      const endY = startY - scrollPixels;
      if (startY - endY !== scrollPixels || endY <= page.list.y1 + 20) {
        return { xml: pageXml, changed: false, error: `A safe ${scrollPixels}-pixel contact-list scroll is unavailable` };
      }
      const beforeKey = contactPageKey(pageXml);
      await runInputShell(
        serial,
        ["swipe", String(x), String(startY), String(x), String(endY), "300"],
        "scroll-sms-contact-picker",
      );
      await wait(settleRecheckMs);
      let nextXml = await _uiDump(adb, serial);
      if (!isSmsContactPicker(nextXml)) {
        return { xml: nextXml, changed: false, error: `Messages left the Add people picker during a ${scrollPixels}-pixel scroll` };
      }
      let changed = contactPageKey(nextXml) !== beforeKey;
      if (!changed) {
        // Keep end-of-list detection reliable without making every normal
        // scroll wait for a long fixed settle delay.
        await wait(settleRecheckMs);
        nextXml = await _uiDump(adb, serial);
        if (!isSmsContactPicker(nextXml)) {
          return { xml: nextXml, changed: false, error: `Messages left the Add people picker during a ${scrollPixels}-pixel scroll` };
        }
        changed = contactPageKey(nextXml) !== beforeKey;
      }
      return {
        xml: nextXml,
        changed,
        error: "",
      };
    };
    for (let turn = 0; selectedThisRun < targetCount && turn < maxTurns; turn++) {
      const current = contactRows(xml);
      if (!current.list || current.rows.length === 0) {
        steps.push(`SMS stopped — no live contact rows were parsed after selecting ${selectedThisRun}/${targetCount}`);
        return { ok: false, steps, error: "The Add people picker contains no safely identifiable contact rows" };
      }
      const candidate = current.rows.find(row =>
        !row.isSelected &&
        !tapped.has(`${row.resourceId}|${row.text.trim().toLocaleLowerCase()}`),
      );
      if (candidate) {
        const key = `${candidate.resourceId}|${candidate.text.trim().toLocaleLowerCase()}`;
        const beforeNames = current.selectedNames;
        tapped.add(key);
        await _adbTapAsync(adb, serial, candidate.x, candidate.y);
        await wait(tapSettleMs);
        let afterXml = await _uiDump(adb, serial);
        if (!isSmsContactPicker(afterXml)) {
          steps.push("SMS stopped — the Add people screen changed after a contact tap; no further contacts were selected");
          return { ok: false, steps, error: "Messages left the Add people picker after a selection tap" };
        }
        let after = contactRows(afterXml);
        let selectedByState = after.rows.find(row =>
          row.resourceId === candidate.resourceId && row.isSelected,
        );
        let selectedByChip = after.selectedNames.size > beforeNames.size ||
          after.selectedNames.has(candidate.text.trim().toLocaleLowerCase().replace(/\s+/g, " "));
        if (!selectedByState && !selectedByChip) {
          // Retry confirmation once after a short adaptive settle, rather than
          // imposing the old long delay on every successful contact tap.
          await wait(settleRecheckMs);
          afterXml = await _uiDump(adb, serial);
          if (!isSmsContactPicker(afterXml)) {
            steps.push("SMS stopped — the Add people screen changed after a contact tap; no further contacts were selected");
            return { ok: false, steps, error: "Messages left the Add people picker after a selection tap" };
          }
          after = contactRows(afterXml);
          selectedByState = after.rows.find(row =>
            row.resourceId === candidate.resourceId && row.isSelected,
          );
          selectedByChip = after.selectedNames.size > beforeNames.size ||
            after.selectedNames.has(candidate.text.trim().toLocaleLowerCase().replace(/\s+/g, " "));
        }
        if (!selectedByState && !selectedByChip) {
          steps.push(`SMS stopped — selection of "${candidate.text}" was not exposed by the live picker; no additional contacts were tapped`);
          return { ok: false, steps, error: "Contact selection could not be confirmed from the live Messages UI" };
        }
        selectedThisRun++;
        steps.push(`SMS selected contact ${selectedThisRun}/${targetCount}: ${candidate.text.trim() || "unnamed contact"}`);
        xml = afterXml;
        if (selectedThisRun === targetCount) break;
      }

      // Progress one small row-like amount after each tap (or whenever every
      // visible row is already selected). The first interaction is always a
      // verified contact tap; never begin with a full-screen swipe.
      const scroll = await scrollContactPicker(xml);
      if (scroll.error) {
        steps.push(`SMS stopped — ${scroll.error} after selecting ${selectedThisRun}/${targetCount}`);
        return { ok: false, steps, error: scroll.error };
      }
      if (!scroll.changed) noProgressSwipes++;
      else noProgressSwipes = 0;
      xml = scroll.xml;
      if (noProgressSwipes >= 2) {
        steps.push(`SMS stopped — no new contact rows appeared after two ${scrollPixels}-pixel scrolls; selected ${selectedThisRun}/${targetCount}`);
        return { ok: false, steps, error: `No contact-list movement after two ${scrollPixels}-pixel scrolls` };
      }
    }

    if (selectedThisRun !== targetCount) {
      steps.push(`SMS stopped — selected ${selectedThisRun} of ${targetCount} requested contacts`);
      return { ok: false, steps, error: "Reached the SMS contact selection safety limit" };
    }
    steps.push(`SMS complete — selected exactly ${selectedThisRun} new contacts; left the Messages group picker open without sending`);
    return { ok: true, steps };
  } catch (error: any) {
    steps.push(`SMS failed — ${error?.message ?? String(error)}`);
    return { ok: false, steps, error: error?.message ?? String(error) };
  }
}

function resolveWhatsAppSpintax(template: string): string {
  let resolved = template;
  for (let pass = 0; pass < 10 && /\{[^{}|]+\|[^{}]+\}/.test(resolved); pass++) {
    resolved = resolved.replace(/\{([^{}]+)\}/g, (_, group: string) => {
      const options = group.split("|");
      return options[Math.floor(Math.random() * options.length)];
    });
  }
  return resolved;
}

/**
 * Send a configured spintax message to a random number of distinct contacts
 * from WhatsApp's live New Chat picker. Every target and Send control must be
 * discovered from the current UI dump; this intentionally skips rather than
 * guessing if WhatsApp exposes an unexpected screen or layout.
 */
export async function runWhatsAppApp(
  serial: string,
  opts?: {
    userCountMin?: number;
    userCountMax?: number;
    message: string;
    recentContactKeys?: string[];
    dismissDirection?: "left" | "up" | "custom";
    appCloseGestureMacro?: RecordedAppCloseGestureMacro;
    swipeGesture?: {
      x1: number; y1: number; x2: number; y2: number;
      durationMinMs: number; durationMaxMs: number;
      jitterX: number; jitterY: number;
      startJitterMinY?: number; startJitterMaxY?: number;
      pauseMinMs?: number; pauseMaxMs?: number;
      settleMinMs?: number; settleMaxMs?: number;
    };
    media?: {
      fileName: string;
      mimeType: string;
      dataUrl: string;
    } | null;
    useDeviceGalleryMedia?: boolean;
  },
): Promise<{ ok: boolean; steps: string[]; error?: string; keepScreenOn?: boolean }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  const runStartedAt = Date.now();
  let leaveWhatsAppOpenOnFailure = false;
  let whatsappLaunched = false;
  let openScreenReason = "no WhatsApp send was confirmed";
  let sent = 0;
  const messageTemplate = String(opts?.message ?? "").trim();
  if (!messageTemplate) throw new Error("WhatsApp message is empty");
  const min = Math.max(1, Math.round(opts?.userCountMin ?? 1));
  const max = Math.max(min, Math.round(opts?.userCountMax ?? min));
  const targetCount = min + Math.floor(Math.random() * (max - min + 1));
  let tempMediaPath: string | null = null;
  let remoteMediaPath: string | null = null;
  let remoteMediaReused = false;
  let retainRemoteMediaPath = false;
  let galleryMediaTimestamp: number | null = null;
  const useDeviceGalleryMedia = opts?.useDeviceGalleryMedia === true;
  const isImageMedia = useDeviceGalleryMedia || Boolean(opts?.media && (
    /^image\//i.test(opts.media.mimeType) ||
    /\.(?:jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(opts.media.fileName)
  ));
  const calibratedGalleryTap = (() => {
    try {
      return getCalibratedNavigationControl(serial, "whatsappFirstMediaGallery");
    } catch {
      return null;
    }
  })();
  let galleryTapForMedia = useDeviceGalleryMedia ? null : calibratedGalleryTap;
  const excludedLabels = new Set([
    "new chat", "new conversation", "new contact", "create group",
    "new group", "new community", "broadcast lists", "communities",
    "chats", "calls", "updates", "settings", "search", "back",
    "more options", "message yourself",
  ]);
  const whatsappDebug = (message: string, details: Record<string, unknown> = {}) => {
    const line = `WhatsApp debug: ${message}`;
    steps.push(line);
    logger.info({ serial, ...details }, `[whatsapp] ${message}`);
  };
  logger.info({
    serial,
    isImageMedia,
    hasCalibratedGalleryTap: Boolean(calibratedGalleryTap),
  }, "[whatsapp] run started");

  const findLiveLabel = (xml: string, labels: string[], resourceIds: string[] = []): WhatsAppLiveNode | null => {
    const wanted = new Set(labels.map(label => label.toLowerCase()));
    const nodes = parseWhatsAppLiveNodes(xml);
    // Prefer the actual control over an ancestor such as send_container or
    // buttons. Exact resource IDs are available in the supplied WhatsApp
    // dumps; substring matching remains a fallback for build-specific
    // package prefixes.
    const exactIdMatch = nodes.find(node =>
      resourceIds.some(id => {
        const resourceId = node.resourceId.toLowerCase();
        const wantedId = id.toLowerCase();
        return resourceId === wantedId || resourceId.endsWith(`/${wantedId}`);
      }),
    );
    if (exactIdMatch) return exactIdMatch;
    const idMatch = nodes.find(node =>
      resourceIds.some(id => node.resourceId.toLowerCase().includes(id.toLowerCase())),
    );
    if (idMatch) return idMatch;
    return nodes.find(node =>
      wanted.has(node.text.toLowerCase()) || wanted.has(node.contentDesc.toLowerCase()),
    ) ?? null;
  };
  const findTextMessageSendControl = (xml: string): WhatsAppLiveNode | null => {
    const candidates = parseWhatsAppLiveNodes(xml).filter(node => {
      const text = node.text.trim().toLowerCase();
      const contentDesc = node.contentDesc.trim().toLowerCase();
      const resourceId = node.resourceId.toLowerCase();
      const exactSendId = /(?:^|\/)send(?:_button)?$/.test(resourceId);
      return node.clickable && node.enabled && (
        exactSendId || text === "send" || contentDesc === "send"
      );
    });
    return candidates.sort((a, b) => {
      const areaA = (a.x2 - a.x1) * (a.y2 - a.y1);
      const areaB = (b.x2 - b.x1) * (b.y2 - b.y1);
      return areaA - areaB || b.y - a.y || b.x - a.x;
    })[0] ?? null;
  };

  const getContactCandidates = (xml: string): WhatsAppLiveNode[] =>
    parseWhatsAppLiveNodes(xml)
      // The contact picker exposes real contacts as Button nodes with this
      // resource id. This excludes New group/contact/community and every
      // toolbar/control row without relying on display text.
      .filter(node => node.resourceId.toLowerCase().includes("contactpicker_row_name"))
      .filter(node => node.className === "android.widget.Button")
      .filter(node => node.text.length >= 1 && node.text.length <= 120)
      .filter(node => !excludedLabels.has(node.text.toLowerCase()))
      .filter(node => !/\(you\)$/i.test(node.text) && !/\(you\)$/i.test(node.contentDesc))
      .filter(node => !/message yourself/i.test(node.text) && !/message yourself/i.test(node.contentDesc))
      .sort((a, b) => a.y - b.y);

  const describeWhatsAppSurface = (xml: string) => {
    const nodes = parseWhatsAppLiveNodes(xml);
    const candidates = getContactCandidates(xml);
    return {
      xmlLength: xml.length,
      hasWhatsApp: xml.includes("com.whatsapp"),
      hasContactPicker: /contact_picker_layout|contact_list|contactpicker_row_name/i.test(xml),
      hasConversation: /conversation_root_layout|conversation_contact_name/i.test(xml),
      fabTextCount: nodes.filter(node => /(?:^|\/)fabText$/i.test(node.resourceId)).length,
      contactRowCount: nodes.filter(node => node.resourceId.toLowerCase().includes("contactpicker_row_name")).length,
      usableContactCount: candidates.length,
      visibleContactLabels: candidates.slice(0, 8).map(node => node.text),
      visibleResourceIds: [...new Set(nodes.map(node => node.resourceId).filter(Boolean))].slice(0, 20),
    };
  };

  const waitForContactList = async (initialXml: string, attempt: number): Promise<{
    xml: string;
    candidates: WhatsAppLiveNode[];
  }> => {
    let currentXml = initialXml;
    const maxPolls = 9;
    const pollDelayMs = 650;
    for (let poll = 1; poll <= maxPolls; poll++) {
      if (poll > 1) await _sleep(pollDelayMs);
      const summary = describeWhatsAppSurface(currentXml);
      whatsappDebug(
        `contact-list settle poll ${poll}/${maxPolls} for attempt ${attempt}: ` +
        `picker=${summary.hasContactPicker} rows=${summary.contactRowCount} usable=${summary.usableContactCount}`,
        summary,
      );
      if (summary.usableContactCount > 0) {
        return { xml: currentXml, candidates: getContactCandidates(currentXml) };
      }
      if (poll < maxPolls) {
        currentXml = await _uiDump(adb, serial);
      }
    }
    return { xml: currentXml, candidates: getContactCandidates(currentXml) };
  };

  const contactPageKey = (xml: string) => getContactCandidates(xml)
    .map(node => `${node.text.trim().toLocaleLowerCase()}\u0000${node.contentDesc.trim().toLocaleLowerCase()}`)
    .join("\u0001");
  const contactRowIdentity = (node: WhatsAppLiveNode) =>
    `${node.text.trim().toLocaleLowerCase()}\u0000${node.contentDesc.trim().toLocaleLowerCase()}`;
  const contactPageOverlapCount = (leftXml: string, rightXml: string) => {
    const leftRows = new Set(getContactCandidates(leftXml).map(contactRowIdentity));
    return getContactCandidates(rightXml)
      .filter(node => leftRows.has(contactRowIdentity(node))).length;
  };
  const swipeContactListDown = async (
    currentXml: string,
    attempt: number,
    pageNumber: number,
    mode: "forward" | "restore" = "forward",
    travelScale = 1,
    retryCount = 0,
  ): Promise<{ xml: string; changed: boolean; unsafe: boolean }> => {
    const rows = getContactCandidates(currentXml);
    if (rows.length < 2) return { xml: currentXml, changed: false, unsafe: false };
    const top = Math.min(...rows.map(row => row.y1));
    const bottom = Math.max(...rows.map(row => row.y2));
    const x = Math.round(rows.reduce((sum, row) => sum + row.x, 0) / rows.length);
    const startY = bottom - 12;
    const listHeight = bottom - top;
    const durationMs = mode === "restore" ? 350 : 650;
    const settleMs = mode === "restore" ? 400 : 750;
    const travel = mode === "restore"
      ? Math.max(100, Math.min(240, Math.round(listHeight * 0.48 * travelScale)))
      : Math.max(60, Math.min(140, Math.round(listHeight * 0.25 * travelScale)));
    const endY = Math.max(top + 12, startY - travel);
    const actualTravel = startY - endY;
    if (actualTravel < 60) return { xml: currentXml, changed: false, unsafe: false };
    const beforeKey = contactPageKey(currentXml);
    whatsappDebug(`scrolling WhatsApp contact list down to page ${pageNumber + 1}`, {
      attempt,
      pageNumber,
      mode,
      retryCount,
      visibleRows: rows.length,
      swipe: { x, startY, endY, actualTravel, durationMs },
    });
    await runInputShell(
      serial,
      ["swipe", String(x), String(startY), String(x), String(endY), String(durationMs)],
      "scroll-whatsapp-contact-list",
    );
    await _sleep(settleMs);
    const nextXml = await _uiDump(adb, serial);
    const afterKey = contactPageKey(nextXml);
    const changed = Boolean(afterKey && afterKey !== beforeKey);
    const overlapRows = contactPageOverlapCount(currentXml, nextXml);
    if (changed && overlapRows === 0) {
      whatsappDebug("contact scroll exposed no overlapping rows; reversing before trying a shorter swipe", {
        attempt,
        pageNumber,
        retryCount,
        beforePageKey: beforeKey,
        afterPageKey: afterKey,
        actualTravel,
      });
      await runInputShell(
        serial,
        ["swipe", String(x), String(endY), String(x), String(startY), String(durationMs)],
        "restore-whatsapp-contact-list",
      );
      await _sleep(settleMs);
      const recoveredXml = await _uiDump(adb, serial);
      const recovered = contactPageKey(recoveredXml) === beforeKey;
      whatsappDebug(
        recovered
          ? "contact scroll safely reversed after losing row overlap"
          : "contact scroll could not be safely reversed after losing row overlap",
        {
          attempt,
          pageNumber,
          retryCount,
          recovered,
          recoveredPageKey: contactPageKey(recoveredXml),
          beforePageKey: beforeKey,
        },
      );
      if (!recovered || retryCount >= 2) {
        return { xml: recoveredXml, changed: false, unsafe: true };
      }
      return swipeContactListDown(
        recoveredXml,
        attempt,
        pageNumber,
        mode,
        travelScale * 0.5,
        retryCount + 1,
      );
    }
    whatsappDebug(
      changed ? "contact list advanced after scroll" : "contact list did not advance after scroll",
      { attempt, pageNumber, retryCount, beforePageKey: beforeKey, afterPageKey: afterKey, overlapRows },
    );
    return { xml: nextXml, changed, unsafe: !changed && retryCount > 0 };
  };

  const getWhatsAppGalleryDateHints = (timestamp: number): string[] => {
    const hints = new Set<string>();
    // WhatsApp exposes only a localized date/time in media_item_view's
    // content-desc, not the MediaStore filename. Generate the same instant
    // across plausible phone timezone offsets because the API host and phone
    // do not have to use the same locale. Keep the exact minute so this never
    // falls back to the first visible thumbnail.
    for (let timezoneOffsetHours = -14; timezoneOffsetHours <= 14; timezoneOffsetHours++) {
      for (let minuteOffset = -2; minuteOffset <= 2; minuteOffset++) {
        const date = new Date((timestamp + timezoneOffsetHours * 3600 + minuteOffset * 60) * 1000);
        const day = date.getDate();
        const month = date.toLocaleString("en-GB", { month: "long" });
        const year = date.getFullYear();
        const hour = date.getHours();
        const minute = String(date.getMinutes()).padStart(2, "0");
        hints.add(`${day} ${month} ${year} ${hour}:${minute}`);
        hints.add(`${day} ${month} ${year} ${String(hour).padStart(2, "0")}:${minute}`);
      }
    }
    return [...hints];
  };

  const pressBack = async () => {
    await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "whatsapp-back");
    await _sleep(500);
  };

  try {
    if (!useDeviceGalleryMedia && opts?.media?.dataUrl) {
      const match = opts.media.dataUrl.match(/^data:[^;]+;base64,(.*)$/s);
      if (!match) throw new Error("WhatsApp attachment is not a valid data URL");
      const safeName = path.basename(opts.media.fileName).replace(/[<>:"/\\|?*\x00-\x1F]/g, "_") || "attachment";
      const mediaBytes = Buffer.from(match[1], "base64");
      tempMediaPath = path.join(os.tmpdir(), `whatsapp-${Date.now()}-${safeName}`);
      fs.writeFileSync(tempMediaPath, mediaBytes);
      if (isImageMedia) {
        // Image attachments must enter WhatsApp through Gallery, just like
        // Make a Post. Documents/Download is a different picker and does not
        // make the staged image the selected media item.
        const mimeType = opts.media.mimeType.toLowerCase().split(";", 1)[0].trim();
        const mimeExtension: Record<string, string> = {
          "image/jpeg": ".jpg",
          "image/png": ".png",
          "image/webp": ".webp",
          "image/gif": ".gif",
          "image/heic": ".heic",
          "image/heif": ".heif",
          "image/avif": ".avif",
          "image/bmp": ".bmp",
        };
        const requestedExtension = path.extname(safeName).toLowerCase();
        const safeExtension = mimeExtension[mimeType] ?? (
          [".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".avif", ".bmp"].includes(requestedExtension)
            ? requestedExtension
            : ".jpg"
        );
        const imageDigest = createHash("sha256").update(mediaBytes).digest("hex");
        const stagedName = `IMG_${imageDigest}${safeExtension}`;
        remoteMediaPath = `/sdcard/DCIM/Camera/${stagedName}`;
        retainRemoteMediaPath = true;
        let existingSize: number | null = null;
        try {
          const probe = await execFileP(adb, [
            "-s", serial, "shell", "stat", "-c", "%s", remoteMediaPath,
          ], { encoding: "utf8", timeout: 5000 } as any);
          const parsedSize = Number(String(probe.stdout ?? "").trim());
          if (Number.isSafeInteger(parsedSize) && parsedSize >= 0) existingSize = parsedSize;
        } catch {
          // No file at the content-addressed path; import it below.
        }
        if (existingSize === mediaBytes.length) {
          remoteMediaReused = true;
          whatsappDebug("reusing identical image already imported on device", {
            sha256: imageDigest,
            byteLength: mediaBytes.length,
            devicePath: remoteMediaPath,
          });
        } else {
          if (existingSize !== null) {
            await runAdbStrict(adb, ["-s", serial, "shell", "rm", "-f", remoteMediaPath], 5000);
          }
          await runAdbStrict(adb, ["-s", serial, "push", tempMediaPath, remoteMediaPath], 30000);
          await scanMediaFile(serial, remoteMediaPath, true);
          whatsappDebug("imported image to device content cache", {
            sha256: imageDigest,
            byteLength: mediaBytes.length,
            devicePath: remoteMediaPath,
          });
        }
        galleryTapForMedia = remoteMediaReused ? null : calibratedGalleryTap;
        let indexed: Awaited<ReturnType<typeof queryMediaStoreFile>> = {
          found: false,
          raw: "",
          fields: {},
        };
        if (calibratedGalleryTap && !remoteMediaReused) {
          whatsappDebug("skipping MediaStore lookup because calibrated Gallery tap is configured", {
            devicePath: remoteMediaPath,
          });
        } else {
          indexed = await queryMediaStoreFile(serial, remoteMediaPath);
          if (remoteMediaReused && !indexed.found) {
            await scanMediaFile(serial, remoteMediaPath, true);
          }
          for (let mediaPoll = 1; mediaPoll < 4 && !indexed.found; mediaPoll++) {
            await _sleep(450);
            indexed = await queryMediaStoreFile(serial, remoteMediaPath);
          }
        }
        // WhatsApp's Gallery accessibility date is based on the media's
        // taken/EXIF timestamp when one exists. date_added/date_modified is
        // the scan time and can point at today even when the displayed photo
        // date is weeks old.
        const timestampCandidates = [
          indexed.fields.date_taken,
          indexed.fields.date_modified,
          indexed.fields.date_added,
        ]
          .map(value => Number(value))
          .map(value => value > 1_000_000_000_000 ? value / 1000 : value)
          .filter(value => Number.isFinite(value) && value > 1_000_000_000);
        galleryMediaTimestamp = indexed.found
          ? timestampCandidates[0] ?? null
          : null;
        whatsappDebug(
          remoteMediaReused ? "reused cached image is ready for Gallery" : "image attachment staged for Gallery",
          {
          fileName: safeName,
          devicePath: remoteMediaPath,
          reusedFromDeviceCache: remoteMediaReused,
          mediaStoreFound: indexed.found,
          mediaStoreDateTaken: indexed.fields.date_taken ?? null,
          mediaStoreDateModified: indexed.fields.date_modified ?? null,
          mediaStoreDateAdded: indexed.fields.date_added ?? null,
          galleryMediaTimestamp,
          },
        );
      } else {
        remoteMediaPath = `/sdcard/Download/${safeName}`;
        await runAdb(adb, ["-s", serial, "push", tempMediaPath, remoteMediaPath], 30000);
        // Give DocumentsUI a chance to index the pushed file before WhatsApp
        // opens its Document picker. This is harmless on devices that already
        // expose Download immediately.
        await runAdb(adb, [
          "-s", serial, "shell", "am", "broadcast",
          "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
          "-d", `file://${remoteMediaPath}`,
        ], 8000).catch(() => {});
      }
      steps.push(
        `WhatsApp attachment ${remoteMediaReused ? "reused from device cache" : "staged"}: ` +
        (remoteMediaReused ? path.basename(remoteMediaPath!) : safeName),
      );
    }
    if (useDeviceGalleryMedia) {
      steps.push("WhatsApp will select the first existing Gallery item on the device (no media upload)");
    }
    const launchStartedAt = Date.now();
    logger.info({
      serial,
      elapsedSinceRunStartMs: launchStartedAt - runStartedAt,
    }, "[whatsapp] am start begin");
    const launch = spawnSync(adb, [
      "-s", serial, "shell", "am", "start", "-n", "com.whatsapp/.Main",
      "--activity-clear-top",
    ], { encoding: "utf8", timeout: 10000 });
    logger.info({
      serial,
      elapsedMs: Date.now() - launchStartedAt,
      elapsedSinceRunStartMs: Date.now() - runStartedAt,
      status: launch.status,
    }, "[whatsapp] am start completed");
    const launchOutput = `${launch.stdout ?? ""}${launch.stderr ?? ""}`;
    if (/error|does not exist|exception/i.test(launchOutput) || launch.status !== 0) {
      spawnSync(adb, [
        "-s", serial, "shell", "monkey", "-p", "com.whatsapp",
        "-c", "android.intent.category.LAUNCHER", "1",
      ], { encoding: "utf8", timeout: 10000 });
    }
    await _sleep(2200);
    let xml = await _uiDump(adb, serial);
    if (!xml.includes("com.whatsapp")) {
      throw new Error("WhatsApp did not appear in the live UI");
    }
    whatsappDebug("launched WhatsApp", {
      ...describeWhatsAppSurface(xml),
      elapsedSinceRunStartMs: Date.now() - launchStartedAt,
    });
    whatsappLaunched = true;
    steps.push(`WhatsApp launched — selected ${targetCount} contact${targetCount === 1 ? "" : "s"}`);

    // This is deliberately an internal row identity rather than a display
    // name. Duplicate contact names are common; the live row's label plus
    // bounds distinguish duplicate rows within this picker view and remain
    // stable when we return to the same list.
    const usedContactKeys = new Set<string>();
    let contactPickerScrollDepth = 0;
    let firstContactPageKey = "";
    let lastContactPageXml = "";
    let sentNumbers: Set<string> | null = null;
    let resolveRecipientNumber: ((node: WhatsAppLiveNode) => string | null) | null = null;
    for (let attempt = 0; attempt < targetCount; attempt++) {
      xml = await _uiDump(adb, serial);
      let newChat = findLiveLabel(
        xml,
        ["send message", "new chat", "new conversation"],
        ["fabText", "menuitem_new_chat"],
      );
      if (!newChat) {
        // If a contact picker or conversation is still visible, return to the
        // WhatsApp home surface once, then require a fresh live match.
        await pressBack();
        xml = await _uiDump(adb, serial);
        newChat = findLiveLabel(
          xml,
          ["send message", "new chat", "new conversation"],
          ["fabText", "menuitem_new_chat"],
        );
      }
      if (!newChat) {
        steps.push(`WhatsApp stopped — New Chat control not found after ${sent} message${sent === 1 ? "" : "s"}`);
        break;
      }
      await _adbTapAsync(adb, serial, newChat.x, newChat.y);
      whatsappDebug(`tapped Send message control for attempt ${attempt + 1}`, {
        attempt: attempt + 1,
        x: newChat.x,
        y: newChat.y,
        resourceId: newChat.resourceId,
        text: newChat.text,
        contentDesc: newChat.contentDesc,
      });
      await _sleep(900);

      xml = await _uiDump(adb, serial);
      const settled = await waitForContactList(xml, attempt + 1);
      xml = settled.xml;
      steps.push("WhatsApp New Chat opened — checking contacts before selecting a recipient");
      const openedPageKey = contactPageKey(xml);
      if (!firstContactPageKey) firstContactPageKey = openedPageKey;
      if (!lastContactPageXml) lastContactPageXml = xml;
      // New Chat may reset to the top between recipients. Restore by matching
      // the last observed rows, not by replaying a blind count of swipes.
      if (
        contactPickerScrollDepth > 0 &&
        openedPageKey === firstContactPageKey &&
        contactPageKey(lastContactPageXml) !== firstContactPageKey
      ) {
        const anchorPageKey = contactPageKey(lastContactPageXml);
        const anchorRowCount = getContactCandidates(lastContactPageXml).length;
        const requiredAnchorOverlap = Math.min(2, Math.max(1, anchorRowCount));
        let restoredPages = 0;
        let restoredToAnchor = false;
        while (
          restoredPages < 150 &&
          contactPageKey(xml) !== anchorPageKey &&
          contactPageOverlapCount(xml, lastContactPageXml) < requiredAnchorOverlap
        ) {
          const restored = await swipeContactListDown(xml, attempt + 1, restoredPages, "restore");
          if (restored.unsafe) {
            leaveWhatsAppOpenOnFailure = true;
            openScreenReason = "contact picker could not be safely restored";
            steps.push("WhatsApp stopped — a small contact-list scroll lost row overlap and could not be safely reversed");
            break;
          }
          if (!restored.changed) {
            break;
          }
          xml = restored.xml;
          restoredPages++;
        }
        restoredToAnchor =
          contactPageKey(xml) === anchorPageKey ||
          contactPageOverlapCount(xml, lastContactPageXml) >= requiredAnchorOverlap;
        if (!restoredToAnchor) {
          leaveWhatsAppOpenOnFailure = true;
          openScreenReason = "contact picker could not return to its last verified page";
          steps.push(`WhatsApp stopped — could not restore the last verified contact-list position after ${restoredPages} small scrolls`);
          break;
        }
        const restoredOverlapRows = contactPageOverlapCount(xml, lastContactPageXml);
        const restoredPageKey = contactPageKey(xml);
        lastContactPageXml = xml;
        whatsappDebug(`restored contact picker to the last verified rows after ${restoredPages} small scrolls`, {
          attempt: attempt + 1,
          restoredPages,
          anchorPageKey,
          actualPageKey: restoredPageKey,
          overlapRows: restoredOverlapRows,
        });
      } else if (openedPageKey !== firstContactPageKey) {
        // If WhatsApp preserved a non-first page, trust that live position.
        lastContactPageXml = xml;
      }
      if (!sentNumbers || !resolveRecipientNumber) {
        try {
          sentNumbers = loadWhatsAppSentNumberIndex(serial);
          const phonebook = await getWhatsAppPhonebook(adb, serial);
          // Migrate names retained by the old settings-based history only when
          // Android resolves each name to exactly one phone number.
          for (const oldKey of opts?.recentContactKeys ?? []) {
            const oldName = oldKey.split("\u0000", 1)[0]?.trim().toLocaleLowerCase().replace(/\s+/g, " ");
            const matches = oldName ? phonebook.get(oldName) : undefined;
            if (matches?.size === 1) {
              const number = [...matches][0];
              if (!sentNumbers.has(number)) {
                reserveWhatsAppPhoneNumber(serial, number);
                sentNumbers.add(number);
              }
            }
          }
          resolveRecipientNumber = (node: WhatsAppLiveNode): string | null => {
            const visibleNumbers = (`${node.text} ${node.contentDesc}`.match(/(?:\+|00)?\d[\d\s().-]{5,}\d/g) ?? [])
              .map(normalizeWhatsAppPhoneNumber)
              .filter((number): number is string => Boolean(number));
            const uniqueVisibleNumbers = [...new Set(visibleNumbers)];
            if (uniqueVisibleNumbers.length === 1) return uniqueVisibleNumbers[0];
            if (uniqueVisibleNumbers.length > 1) return null;
            const nameKey = node.text.trim().toLocaleLowerCase().replace(/\s+/g, " ");
            const matches = phonebook.get(nameKey);
            return matches?.size === 1 ? [...matches][0] : null;
          };
        } catch (error) {
          leaveWhatsAppOpenOnFailure = true;
          openScreenReason = "Android contact-number lookup failed";
          throw error;
        }
      }
      const identifyFreshCandidates = (sourceXml: string) => {
        const unselectedCandidates = getContactCandidates(sourceXml).filter(node => {
          const key = `${node.text}\u0000${node.contentDesc}\u0000${node.x1},${node.y1},${node.x2},${node.y2}`;
          return !usedContactKeys.has(key);
        }).filter((node, index, all) =>
          all.findIndex(other =>
            other.text === node.text &&
            other.contentDesc === node.contentDesc &&
            other.x1 === node.x1 &&
            other.y1 === node.y1,
          ) === index,
        );
        // A recipient already in persisted history must never be used as a
        // fallback; visible numbers are only candidates when not reserved.
        const candidates = unselectedCandidates
          .map(node => ({ node, number: resolveRecipientNumber!(node) }))
          .filter((entry): entry is { node: WhatsAppLiveNode; number: string } =>
            typeof entry.number === "string" &&
            entry.number.length > 0 &&
            !sentNumbers!.has(entry.number),
          );
        return {
          unselectedCandidates,
          candidates,
          unknownNumberCount: unselectedCandidates.filter(node => !resolveRecipientNumber!(node)).length,
        };
      };
      let fresh = identifyFreshCandidates(xml);
      let scrollsThisAttempt = 0;
      let consecutiveNoProgressSwipes = 0;
      let unsafeScrollDetected = false;
      while (fresh.candidates.length === 0 && scrollsThisAttempt < 150) {
        const scrolled = await swipeContactListDown(xml, attempt + 1, contactPickerScrollDepth);
        scrollsThisAttempt++;
        if (scrolled.unsafe) {
          unsafeScrollDetected = true;
          break;
        }
        if (!scrolled.changed) {
          consecutiveNoProgressSwipes++;
          if (consecutiveNoProgressSwipes >= 2) break;
          continue;
        }
        consecutiveNoProgressSwipes = 0;
        xml = scrolled.xml;
        contactPickerScrollDepth++;
        lastContactPageXml = xml;
        fresh = identifyFreshCandidates(xml);
      }
      if (unsafeScrollDetected) {
        leaveWhatsAppOpenOnFailure = true;
        openScreenReason = "contact list advanced without a safe row overlap";
        steps.push("WhatsApp stopped — contact-list position became uncertain; WhatsApp left open to avoid skipping contacts");
        break;
      }
      const { unselectedCandidates, candidates } = fresh;
      if (candidates.length === 0) {
        const { unknownNumberCount } = fresh;
        whatsappDebug(
          `contact-list has no fresh identifiable number after ${sent} sent`,
          {
            ...describeWhatsAppSurface(xml),
            sentNumberIndexSize: sentNumbers.size,
            unselectedCandidateCount: unselectedCandidates.length,
            unknownNumberCount,
            contactPickerScrollDepth,
            scrollsThisAttempt,
          },
        );
        steps.push(
          unknownNumberCount > 0
            ? `WhatsApp stopped — ${unknownNumberCount} visible contacts could not be matched to one phone number`
            : unselectedCandidates.length > 0
            ? `WhatsApp stopped — all ${unselectedCandidates.length} visible contacts are already in the sent-number index`
            : `WhatsApp stopped — no fresh contacts found after ${sent} message${sent === 1 ? "" : "s"} and ${contactPickerScrollDepth} contact-list scrolls`,
        );
        await pressBack();
        break;
      }
      const { node: contact, number: contactNumber } = candidates[Math.floor(Math.random() * candidates.length)];
      const contactKey = `${contact.text}\u0000${contact.contentDesc}\u0000${contact.x1},${contact.y1},${contact.x2},${contact.y2}`;
      usedContactKeys.add(contactKey);
      whatsappDebug(`selected contact row "${contact.text}"`, {
        attempt: attempt + 1,
        contactKey,
        recipientNumberHash: createHash("sha256").update(contactNumber).digest("hex"),
        freshCandidateCount: candidates.length,
        sentNumberIndexSize: sentNumbers.size,
        resourceId: contact.resourceId,
        bounds: `[${contact.x1},${contact.y1}][${contact.x2},${contact.y2}]`,
        remainingVisibleCandidates: candidates.length - 1,
      });
      await _adbTapAsync(adb, serial, contact.x, contact.y);
      await _sleep(900);

      xml = await _uiDump(adb, serial);
      // WhatsApp's message field is the live `entry` EditText. It is already
      // focused by the normal tap above, so use UiAutomator2 text entry. Do not
      // open the long-press edit menu: on Xiaomi this shows Autofill instead
      // of Paste and wastes up to 20 seconds before the verified fallback.
      const composer = parseWhatsAppLiveNodes(xml).find(node =>
        node.resourceId.toLowerCase().endsWith("/entry") &&
        node.className === "android.widget.EditText" &&
        node.x2 > node.x1 && node.y2 > node.y1,
      );
      if (!composer) {
        whatsappDebug(`message composer not found for "${contact.text}"`, describeWhatsAppSurface(xml));
        steps.push(`WhatsApp skipped "${contact.text}" — message composer not found`);
        await pressBack();
        break;
      }
      whatsappDebug(`message composer found for "${contact.text}"`, {
        resourceId: composer.resourceId,
        text: composer.text,
        contentDesc: composer.contentDesc,
        focused: composer.focused,
        bounds: `[${composer.x1},${composer.y1}][${composer.x2},${composer.y2}]`,
      });
      await _adbTapAsync(adb, serial, composer.x, composer.y);
      await _sleep(500);
      xml = await _uiDump(adb, serial);
      let focusedComposer = parseWhatsAppLiveNodes(xml).find(node =>
        node.resourceId.toLowerCase().endsWith("/entry") &&
        node.className === "android.widget.EditText" &&
        node.x2 > node.x1 && node.y2 > node.y1,
      );
      // Some WhatsApp builds need a second tap after the keyboard starts
      // animating before the EditText becomes the active input target.
      if (focusedComposer && !focusedComposer.focused) {
        await _adbTapAsync(adb, serial, focusedComposer.x, focusedComposer.y);
        await _sleep(400);
        xml = await _uiDump(adb, serial);
        focusedComposer = parseWhatsAppLiveNodes(xml).find(node =>
          node.resourceId.toLowerCase().endsWith("/entry") &&
          node.className === "android.widget.EditText" &&
          node.x2 > node.x1 && node.y2 > node.y1,
        ) ?? focusedComposer;
      }
      const resolvedMessage = resolveWhatsAppSpintax(messageTemplate);
      const messageFingerprint = createHash("sha256")
        .update(resolvedMessage, "utf8")
        .digest("hex")
        .slice(0, 12);
      whatsappDebug(`typing configured message into composer for "${contact.text}"`, {
        messageLength: resolvedMessage.length,
        messageFingerprint,
        composerFocused: Boolean(focusedComposer?.focused),
      });
      await inputText(serial, resolvedMessage);
      whatsappDebug(`message input command completed for "${contact.text}"`, {
        messageLength: resolvedMessage.length,
        messageFingerprint,
      });
      steps.push(`WhatsApp typed message for "${contact.text}"`);

      if ((remoteMediaPath && opts?.media) || useDeviceGalleryMedia) {
        xml = await _uiDump(adb, serial);
        const attach = findLiveLabel(xml, ["attach"], ["input_attach_button"]);
        if (!attach) {
          whatsappDebug(`attachment control not found for "${contact.text}"`, describeWhatsAppSurface(xml));
          steps.push(`WhatsApp skipped "${contact.text}" — attachment control not found`);
          await pressBack();
          break;
        }
        whatsappDebug(`tapping Attach for "${contact.text}"`, {
          resourceId: attach.resourceId,
          contentDesc: attach.contentDesc,
          x: attach.x,
          y: attach.y,
        });
        await _adbTapAsync(adb, serial, attach.x, attach.y);
        await _sleep(600);
        xml = await _uiDump(adb, serial);
        const attachmentPicker = isImageMedia
          ? findLiveLabel(xml, ["gallery"], ["pickfiletype_gallery_holder"])
          : findLiveLabel(xml, ["document"], ["pickfiletype_document_holder"]);
        const attachmentPickerName = isImageMedia ? "Gallery" : "Document";
        if (!attachmentPicker) {
          whatsappDebug(`${attachmentPickerName} option not found for "${contact.text}"`, describeWhatsAppSurface(xml));
          steps.push(`WhatsApp skipped "${contact.text}" — ${attachmentPickerName} attachment option not found`);
          await pressBack();
          break;
        }
        whatsappDebug(`tapping ${attachmentPickerName} for "${contact.text}"`, {
          resourceId: attachmentPicker.resourceId,
          contentDesc: attachmentPicker.contentDesc,
          x: attachmentPicker.x,
          y: attachmentPicker.y,
        });
        await _adbTapAsync(adb, serial, attachmentPicker.x, attachmentPicker.y);
        await _sleep(1000);
        xml = await _uiDump(adb, serial);
         let mediaItems: WhatsAppLiveNode[] = [];
         if (isImageMedia) {
            const galleryDateHints = !useDeviceGalleryMedia && galleryMediaTimestamp
             ? getWhatsAppGalleryDateHints(galleryMediaTimestamp)
             : [];
            if (galleryTapForMedia) {
              whatsappDebug("using calibrated WhatsApp first-media Gallery tap", {
                x: galleryTapForMedia.x,
                y: galleryTapForMedia.y,
              });
            }
           const galleryMediaSelector = (currentXml: string) =>
             parseWhatsAppLiveNodes(currentXml).filter(node =>
               node.resourceId.toLowerCase().endsWith("/media_item_view") &&
               node.className === "android.widget.ImageView" &&
               node.x2 > node.x1 && node.y2 > node.y1,
             );
           const gallerySelectionState = (currentXml: string) => {
             const currentNodes = parseWhatsAppLiveNodes(currentXml);
             const gallerySend = findLiveLabel(currentXml, ["send 1 media", "send media"], ["send_media_btn"]);
             const galleryCounter = currentNodes.find(node =>
               node.resourceId.toLowerCase().endsWith("/send_media_counter"),
             );
             const selectedTray = currentNodes.find(node =>
               node.resourceId.toLowerCase().endsWith("/gallery_selected_media"),
             );
             const selectedThumbnail = currentNodes.find(node =>
               node.resourceId.toLowerCase().endsWith("/selected_media_item_thumbnail"),
             );
             const selectedSendButton = currentNodes.find(node =>
               node.resourceId.toLowerCase().endsWith("/send_media_btn"),
             );
             const hasAnySelectedState = Boolean(
               galleryCounter || selectedTray || selectedThumbnail || selectedSendButton,
             );
             return {
               verified: Boolean(
                 gallerySend &&
                 galleryCounter?.text === "1" &&
                 (selectedTray || selectedThumbnail),
               ),
               hasAnySelectedState,
               sendControlFound: Boolean(gallerySend),
               selectedMediaCount: galleryCounter?.text ?? null,
               selectedTrayFound: Boolean(selectedTray),
               selectedThumbnailFound: Boolean(selectedThumbnail),
             };
           };

            // WhatsApp expands the Gallery sheet after the first thumbnail tap.
            // When a device-specific point exists, use it directly: the point
            // is intentionally the physical first-thumbnail tap and must not
            // depend on Gallery exposing a filename/date/accessibility node.
           let stagedItem: WhatsAppLiveNode | null = null;
            let calibratedTapPerformed = false;
           let lastTargetSignature = "";
           let stableTargetPolls = 0;
           let galleryReadyXml = xml;
            if (galleryTapForMedia) {
              const beforeTap = gallerySelectionState(galleryReadyXml);
              if (!beforeTap.verified) {
                await _sleep(250);
                await tapCalibratedNavigationControl(
                  serial,
                  "whatsappFirstMediaGallery",
                  message => whatsappDebug(message),
                );
                calibratedTapPerformed = true;
                whatsappDebug("tapped calibrated WhatsApp first-media Gallery point", {
                  x: galleryTapForMedia.x,
                  y: galleryTapForMedia.y,
                  beforeTap,
                });
              } else {
                calibratedTapPerformed = true;
                whatsappDebug("Gallery already reports selected media before calibrated tap", beforeTap);
              }
            } else if (galleryDateHints.length === 0 && !useDeviceGalleryMedia) {
              whatsappDebug("Gallery scan aborted — staged image has no MediaStore date identity", {
                galleryMediaTimestamp,
                mediaStoreFound: false,
              });
            }
            for (let galleryPoll = 1; !galleryTapForMedia && galleryPoll <= 4 &&
              (galleryDateHints.length > 0 || useDeviceGalleryMedia); galleryPoll++) {
             if (galleryPoll > 1) {
               await _sleep(300);
               galleryReadyXml = await _uiDump(adb, serial);
             }
             const selectionState = gallerySelectionState(galleryReadyXml);
             const candidates = galleryMediaSelector(galleryReadyXml);
             mediaItems = candidates;
             if (selectionState.verified) {
                if (useDeviceGalleryMedia) {
                  // A preselected item cannot be proven to be the first item
                  // requested by this mode, so do not send an unknown selection.
                  xml = galleryReadyXml;
                  whatsappDebug("Gallery already had a selected item before first-item selection; refusing unknown media", {
                    galleryPoll,
                    ...selectionState,
                  });
                  break;
                }
               // Do not tap again if WhatsApp already reports the complete
               // selected state (for example after a delayed first tap).
               stagedItem = null;
               xml = galleryReadyXml;
               whatsappDebug("Gallery already reports selected media before tap", {
                 galleryPoll,
                 ...selectionState,
               });
               break;
             }
             if (selectionState.hasAnySelectedState) {
               // The sheet is in the middle of expanding. Keep polling; a
               // second tap here could deselect the image.
               whatsappDebug("Gallery selection transition still settling", {
                 galleryPoll,
                 mediaItemCount: candidates.length,
                 ...selectionState,
               });
               continue;
             }
              const matches = useDeviceGalleryMedia
                ? candidates
                : candidates.filter(node =>
                    galleryDateHints.some(hint =>
                      node.contentDesc.toLowerCase().includes(hint.toLowerCase()),
                    ),
                  );
               if (remoteMediaReused && matches.length > 1) {
                 whatsappDebug("reused Gallery image is ambiguous; refusing to tap", {
                   matchingTargetCount: matches.length,
                   mediaItemDescriptions: matches.slice(0, 12).map(node => node.contentDesc),
                 });
                 break;
               }
              if (matches.length >= 1) {
                // The accessibility tree exposes only a date rounded to the
                // minute. When another photo shares that minute, Gallery
                // orders the newest one first; the staged copy is the newest
                // matching item because it was pushed immediately before the
                // picker opened. Keep this live-node choice deterministic,
                // rather than introducing a device-specific mirror tap.
                const candidate = [...matches].sort((a, b) =>
                  a.y1 - b.y1 || a.x1 - b.x1,
                )[0];
               const signature = [
                 candidate.contentDesc,
                 candidate.x1,
                 candidate.y1,
                 candidate.x2,
                 candidate.y2,
               ].join("|");
               stableTargetPolls = signature === lastTargetSignature
                 ? stableTargetPolls + 1
                 : 1;
               lastTargetSignature = signature;
                if (stableTargetPolls >= 1) {
                 stagedItem = candidate;
                 xml = galleryReadyXml;
                 whatsappDebug("Gallery pre-selection surface ready", {
                   galleryPoll,
                   stableTargetPolls,
                    matchingTargetCount: matches.length,
                    selectedFirstGalleryItem: useDeviceGalleryMedia,
                    selectedNewestVisibleMatch: !useDeviceGalleryMedia && matches.length > 1,
                   contentDesc: candidate.contentDesc,
                   x: candidate.x,
                   y: candidate.y,
                   bounds: `[${candidate.x1},${candidate.y1}][${candidate.x2},${candidate.y2}]`,
                 });
                 break;
               }
             } else {
               stableTargetPolls = 0;
               lastTargetSignature = "";
             }
             whatsappDebug("Gallery pre-selection poll", {
               galleryPoll,
               mediaItemCount: candidates.length,
               matchingTargetCount: matches.length,
               mediaItemDescriptions: candidates.slice(0, 12).map(node => node.contentDesc),
             });
           }
              whatsappDebug(useDeviceGalleryMedia ? "first on-device Gallery item scan" : "Gallery media scan", {
             galleryMediaTimestamp,
             galleryDateHints,
             mediaItemCount: mediaItems.length,
             mediaItemDescriptions: mediaItems.slice(0, 12).map(node => node.contentDesc),
             stagedItemFound: Boolean(stagedItem),
           });
             if (!stagedItem && !calibratedTapPerformed) {
             const alreadySelected = gallerySelectionState(xml).verified;
              if (!alreadySelected || useDeviceGalleryMedia) {
                steps.push(useDeviceGalleryMedia
                  ? `WhatsApp skipped "${contact.text}" — no first media item could be selected from Gallery`
                  : `WhatsApp skipped "${contact.text}" — staged image was not uniquely identified in Gallery`);
               await pressBack();
               break;
             }
           } else {
              whatsappDebug(
                calibratedTapPerformed
                  ? `calibrated first Gallery tap already performed for "${contact.text}"`
                  : `tapping staged Gallery image for "${contact.text}"`,
                stagedItem
                  ? {
                      contentDesc: stagedItem.contentDesc,
                      x: stagedItem.x,
                      y: stagedItem.y,
                      bounds: `[${stagedItem.x1},${stagedItem.y1}][${stagedItem.x2},${stagedItem.y2}]`,
                    }
                   : { x: galleryTapForMedia?.x, y: galleryTapForMedia?.y },
              );
              if (!calibratedTapPerformed) {
                await _adbTapAsync(adb, serial, stagedItem.x, stagedItem.y);
              }

             // Poll the live selected-state markers. Do not use a fixed sleep
             // followed by an unconditional second tap: the sheet moves the
             // thumbnail from (for example) y=1459 to y=879 after selection,
             // and a late retry at the old/new coordinate can toggle it off.
             let selection = {
               verified: false,
               hasAnySelectedState: false,
               sendControlFound: false,
               selectedMediaCount: null as string | null,
               selectedTrayFound: false,
               selectedThumbnailFound: false,
             };
             for (let selectionPoll = 1; selectionPoll <= 12 && !selection.verified; selectionPoll++) {
               if (selectionPoll > 1) await _sleep(300);
               xml = await _uiDump(adb, serial);
               selection = gallerySelectionState(xml);
               whatsappDebug(`Gallery selection poll ${selectionPoll}/12`, {
                 ...selection,
                  contentDesc: stagedItem?.contentDesc ?? "calibrated first Gallery media",
                  x: stagedItem?.x ?? galleryTapForMedia?.x,
                  y: stagedItem?.y ?? galleryTapForMedia?.y,
               });
             }

             // One guarded retry is allowed only when the first tap produced
             // no selected-state marker at all. If any marker appeared, keep
             // polling/verify rather than risking a deselecting second tap.
             if (!selection.verified && !selection.hasAnySelectedState) {
               await _sleep(350);
               xml = await _uiDump(adb, serial);
               selection = gallerySelectionState(xml);
               if (!selection.hasAnySelectedState) {
                 whatsappDebug("Gallery first tap produced no selected state — guarded retry", {
                    contentDesc: stagedItem?.contentDesc ?? "calibrated first Gallery media",
                    x: stagedItem?.x ?? galleryTapForMedia?.x,
                    y: stagedItem?.y ?? galleryTapForMedia?.y,
                 });
                  if (galleryTapForMedia) {
                    await tapCalibratedNavigationControl(
                      serial,
                      "whatsappFirstMediaGallery",
                      message => whatsappDebug(message),
                    );
                  } else {
                    await _adbTapAsync(adb, serial, stagedItem.x, stagedItem.y);
                  }
                 for (let selectionPoll = 1; selectionPoll <= 12 && !selection.verified; selectionPoll++) {
                   if (selectionPoll > 1) await _sleep(300);
                   xml = await _uiDump(adb, serial);
                   selection = gallerySelectionState(xml);
                   whatsappDebug(`Gallery retry selection poll ${selectionPoll}/12`, {
                     ...selection,
                     contentDesc: stagedItem?.contentDesc ?? "calibrated first Gallery media",
                     x: stagedItem?.x ?? galleryTapForMedia?.x,
                     y: stagedItem?.y ?? galleryTapForMedia?.y,
                   });
                 }
               }
             }
             if (!selection.verified) {
               whatsappDebug(`Gallery image selection was not verified for "${contact.text}"`, {
                 ...describeWhatsAppSurface(xml),
                 ...selection,
               });
               steps.push(`WhatsApp skipped "${contact.text}" — Gallery image selection was not verified`);
               await pressBack();
               break;
             }
           }
         } else {
          const attachmentNames = new Set([opts.media.fileName, path.basename(remoteMediaPath)]);
          let fileNode = parseWhatsAppLiveNodes(xml).find(node =>
            attachmentNames.has(node.text) ||
            attachmentNames.has(node.contentDesc) ||
            [...attachmentNames].some(name => node.text.endsWith(name) || node.contentDesc.endsWith(name)),
          );
          if (!fileNode) {
            const download = findLiveLabel(xml, ["download", "downloads"]);
            if (download) {
              await _adbTapAsync(adb, serial, download.x, download.y);
              await _sleep(700);
              xml = await _uiDump(adb, serial);
              fileNode = parseWhatsAppLiveNodes(xml).find(node =>
                attachmentNames.has(node.text) ||
                attachmentNames.has(node.contentDesc) ||
                [...attachmentNames].some(name => node.text.endsWith(name) || node.contentDesc.endsWith(name)),
              );
            }
          }
          if (!fileNode) {
            whatsappDebug(`staged attachment not visible for "${contact.text}"`, {
              ...describeWhatsAppSurface(xml),
              expectedFileNames: [...attachmentNames],
            });
            steps.push(`WhatsApp skipped "${contact.text}" — staged attachment was not visible`);
            await pressBack();
            break;
          }
          whatsappDebug(`tapping staged attachment for "${contact.text}"`, {
            text: fileNode.text,
            contentDesc: fileNode.contentDesc,
            x: fileNode.x,
            y: fileNode.y,
          });
          await _adbTapAsync(adb, serial, fileNode.x, fileNode.y);
          await _sleep(900);
        }
      }

      xml = await _uiDump(adb, serial);
      const expectsMediaSend = Boolean(remoteMediaPath || useDeviceGalleryMedia);
      const send = expectsMediaSend
        ? findLiveLabel(xml, ["send 1 media", "send media"], ["send_media_btn"])
        : findTextMessageSendControl(xml);
      if (!send) {
        const textSendCandidates = expectsMediaSend ? undefined : parseWhatsAppLiveNodes(xml)
          .filter(node => /send/i.test(`${node.text} ${node.contentDesc} ${node.resourceId}`))
          .map(node => ({
            text: node.text,
            contentDesc: node.contentDesc,
            resourceId: node.resourceId,
            className: node.className,
            clickable: node.clickable,
            enabled: node.enabled,
            bounds: `[${node.x1},${node.y1}][${node.x2},${node.y2}]`,
          }));
        whatsappDebug(`Send control not found for "${contact.text}"`, {
          ...describeWhatsAppSurface(xml),
          textSendCandidates,
        });
        steps.push(`WhatsApp skipped "${contact.text}" — Send control not found`);
        await pressBack();
        break;
      }
      whatsappDebug(`tapping final Send for "${contact.text}"`, {
        resourceId: send.resourceId,
        text: send.text,
        contentDesc: send.contentDesc,
        clickable: send.clickable,
        enabled: send.enabled,
        x: send.x,
        y: send.y,
        withAttachment: expectsMediaSend,
      });
      // Record before tapping Send. If Android accepts the message but the
      // process is interrupted before the response returns, the next run must
      // still know not to message this number again.
      reserveWhatsAppPhoneNumber(serial, contactNumber);
      sentNumbers!.add(contactNumber);
      await _adbTapAsync(adb, serial, send.x, send.y);
      await _sleep(700);
      sent++;
      steps.push(`WhatsApp sent a randomized message${expectsMediaSend ? " with attachment" : ""} to ${contact.text} (${sent}/${targetCount})`);
      await pressBack();
    }
    if (sent === 0) {
      leaveWhatsAppOpenOnFailure = whatsappLaunched;
      return {
        ok: false,
        steps,
        error: "WhatsApp did not send a message to any contact",
        keepScreenOn: leaveWhatsAppOpenOnFailure,
      };
    }
    return { ok: true, steps };
  } catch (error: any) {
    if (whatsappLaunched && sent === 0) {
      leaveWhatsAppOpenOnFailure = true;
    }
    return {
      ok: false,
      steps,
      error: error?.message ?? "WhatsApp messaging failed",
      keepScreenOn: leaveWhatsAppOpenOnFailure,
    };
  } finally {
    if (leaveWhatsAppOpenOnFailure) {
      steps.push(`WhatsApp left open because ${openScreenReason}`);
    } else if (sent > 0) {
      try {
        const dismissDirection = opts?.dismissDirection
          ?? getModelDismissDirection(getDeviceModel(serial));
        await closeInstagramViaRecents(
          serial,
          dismissDirection,
          (message) => whatsappDebug(message),
          opts?.swipeGesture,
          "com.whatsapp",
          "WhatsApp",
          opts?.appCloseGestureMacro,
        );
        await keyevent(serial, 3 /* KEYCODE_HOME */);
        await _sleep(500);
        steps.push("WhatsApp closed via floating-window recents gesture");
      } catch (closeError: any) {
        const message = closeError?.message ?? String(closeError);
        whatsappDebug(`could not close WhatsApp via floating-window recents: ${message}`);
        steps.push(`WhatsApp close warning: ${message}`);
      }
    }
    if (tempMediaPath) {
      try { fs.unlinkSync(tempMediaPath); } catch {}
    }
    if (remoteMediaPath && !retainRemoteMediaPath) {
      try {
        await removeDeviceFile(serial, remoteMediaPath);
        steps.push(`WhatsApp staged media deleted from device: ${path.basename(remoteMediaPath)}`);
        whatsappDebug("deleted staged media from device", {
          devicePath: remoteMediaPath,
        });
      } catch (cleanupError: any) {
        const message = cleanupError?.message ?? String(cleanupError);
        whatsappDebug(`could not delete staged media from device: ${message}`, {
          devicePath: remoteMediaPath,
        });
        steps.push(`WhatsApp media cleanup warning: ${message}`);
      }
    } else if (remoteMediaPath && retainRemoteMediaPath) {
      steps.push(`WhatsApp cached image retained on device: ${path.basename(remoteMediaPath)}`);
    }
  }
}

export async function runChromeApp(
  serial: string,
  opts?: {
    swipeGesture: {
      x1: number; y1: number; x2: number; y2: number;
      durationMinMs: number; durationMaxMs: number; jitterX: number; jitterY: number;
      startJitterMinY?: number; startJitterMaxY?: number;
    };
    typingProfile: TypingSpeedProfile;
    scrollMin?: number; scrollMax?: number;
    storyTapMin?: number; storyTapMax?: number;
    tappedStoryScrollMin?: number; tappedStoryScrollMax?: number;
    internalLinkPctMin?: number; internalLinkPctMax?: number;
    manualSearches?: boolean;
    manualSearchPctMin?: number; manualSearchPctMax?: number;
    manualSearchCountMin?: number; manualSearchCountMax?: number;
    manualSearchScrollMin?: number; manualSearchScrollMax?: number;
    manualSearchLinkPctMin?: number; manualSearchLinkPctMax?: number;
    manualSearchDwellMin?: number; manualSearchDwellMax?: number;
     tapTrendingStoryMin?: number; tapTrendingStoryMax?: number;
    dismissDirection?: "left" | "up" | "custom";
    appCloseGestureMacro?: RecordedAppCloseGestureMacro;
  },
): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  if (!opts?.swipeGesture) throw new Error("Swipe Gesture Profile is required for Chrome content scrolling");
  const profileSwipeDuration = () => {
    const min = Math.min(opts.swipeGesture.durationMinMs, opts.swipeGesture.durationMaxMs);
    const max = Math.min(150, Math.max(opts.swipeGesture.durationMinMs, opts.swipeGesture.durationMaxMs));
    if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error("Swipe Gesture Profile duration is invalid");
    return Math.max(1, Math.round(min + Math.random() * (max - min)));
  };
  try {
    // Launch Chrome — standard main activity, clear any existing task stack.
    // On some devices am start returns an error (Chrome not found under the
    // primary package name, or activity class mismatch) and Android leaves the
    // current foreground app untouched — which is often the Google app.
    // We inspect the am start stdout to detect failure and fall back to monkey,
    // which simulates tapping the Chrome launcher icon and is always reliable.
    const amResult = spawnSync(adb, ["-s", serial, "shell", "am", "start", "-n",
      "com.android.chrome/com.google.android.apps.chrome.Main",
      "--activity-clear-top",
    ], { encoding: "utf8", timeout: 10000 });
    const amOut = (amResult.stdout ?? "") + (amResult.stderr ?? "");
    const amFailed = amOut.includes("Error") || amOut.includes("does not exist") || amResult.status !== 0;
    if (amFailed) {
      // Fallback: monkey tap — equivalent to pressing the Chrome icon in the launcher.
      spawnSync(adb, ["-s", serial, "shell", "monkey",
        "-p", "com.android.chrome",
        "-c", "android.intent.category.LAUNCHER", "1",
      ], { encoding: "utf8", timeout: 10000 });
      steps.push(`Chrome: am start failed (${amOut.trim().slice(0, 80)}) — used monkey fallback`);
    } else {
      steps.push("Chrome launched");
    }

    // Allow time for the app to render its first frame.
    await _sleep(2500);

    // Verify Chrome is actually in the foreground by checking the UI dump for
    // com.android.chrome resource-ids.  If the Google app (or anything else)
    // opened instead, force-launch Chrome via monkey and wait again.
    const xmlPre = await _uiDump(adb, serial);
    const chromeInFg = xmlPre.includes("com.android.chrome");
    if (!chromeInFg) {
      steps.push("Chrome: not in foreground after launch — retrying with monkey");
      spawnSync(adb, ["-s", serial, "shell", "monkey",
        "-p", "com.android.chrome",
        "-c", "android.intent.category.LAUNCHER", "1",
      ], { encoding: "utf8", timeout: 10000 });
      await _sleep(2500);
    }

    // Get the current UI state (reuse the foreground-check dump if Chrome was
    // already in the foreground, otherwise take a fresh one after monkey launch).
    let xml = chromeInFg ? xmlPre : await _uiDump(adb, serial);

    // ── Tap home button to ensure Chrome is on its homepage ──────────────────
    // Chrome remembers the last-visited page across sessions.  Tapping the home
    // button (id="home_button", desc="Open the homepage") resets it to the New
    // Tab / Discover feed before any scrolling or story tapping begins.
    // If the home button isn't visible (e.g. FRE is showing) we skip silently.
    {
      const homePos = _findElem(xml,
        "com.android.chrome:id/home_button",
        "home_button",
        "Open the homepage",
      );
      if (homePos) {
        await _adbTap(adb, serial, homePos.x, homePos.y);
        steps.push("Chrome: tapped home button — navigating to homepage");
        await _sleep(1500); // wait for NTP / Discover feed to load
        xml = await _uiDump(adb, serial); // re-dump: page changed after home tap
      } else {
        steps.push("Chrome: home button not visible — skipping (FRE or custom NTP?)");
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    // Detection: id="fre_pager" is the unique ViewPager container for the
    // Chrome first-run experience.  id="signin_fre_continue_button" is the
    // "Continue as [Name]" button.  Either is sufficient to confirm FRE.
    const isFre =
      xml.includes("fre_pager") ||
      xml.includes("signin_fre_continue_button") ||
      xml.includes("Make Chrome your own");

    if (isFre) {
      steps.push("Chrome FRE detected");

      // 1. Try to tap the "Continue as [Name]" button by resource-id.
      //    The full resource-id in raw UIAutomator XML is:
      //    resource-id="com.android.chrome:id/signin_fre_continue_button"
      let continuePos = _findElem(xml,
        "com.android.chrome:id/signin_fre_continue_button",
        "signin_fre_continue_button",
      );

      // 2. Fallback: scan for text="Continue as …" in case resource-id varies.
      if (!continuePos) {
        const m = xml.match(
          /text="(Continue as [^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/,
        );
        if (m) {
          continuePos = {
            x: Math.round((parseInt(m[2], 10) + parseInt(m[4], 10)) / 2),
            y: Math.round((parseInt(m[3], 10) + parseInt(m[5], 10)) / 2),
          };
          steps.push(`Chrome FRE: found by text — "${m[1]}"`);
        }
      }

      if (continuePos) {
        await _adbTap(adb, serial, continuePos.x, continuePos.y);
        steps.push("Chrome FRE: tapped Continue");
        await _sleep(1500);
      } else {
        steps.push("Chrome FRE: button not found — no tap");
      }

      // ── Page 2: "Save time, type less" (history sync offer) ──────────────
      // After "Continue as [Name]" Chrome may immediately advance to a sync
      // page.  Detection: id="history_sync_title" or text "Save time, type
      // less".  Correct action: tap "No, thanks" (id="button_secondary").
      const xml2 = await _uiDump(adb, serial);
      const isHistorySync =
        xml2.includes("history_sync_title") ||
        xml2.includes("Save time, type less") ||
        xml2.includes("button_secondary");
      if (isHistorySync) {
        steps.push("Chrome FRE page 2 detected (history sync)");
        const noThanksPos = _findElem(xml2,
          "com.android.chrome:id/button_secondary",
          "button_secondary",
          "No, thanks",
          "No thanks",
        );
        if (noThanksPos) {
          await _adbTap(adb, serial, noThanksPos.x, noThanksPos.y);
          steps.push("Chrome FRE page 2: tapped No, thanks");
          await _sleep(1200);
        } else {
          steps.push("Chrome FRE page 2: No-thanks button not found — no tap");
        }
      }

      // ── Page 3: "Turn on an ad privacy feature" (Privacy Sandbox EEA) ────
      // Detection: id="privacy_sandbox_consent_eea_view" or title text.
      // Correct action: tap "No, thanks" (id="no_button", left button).
      const xml3 = await _uiDump(adb, serial);
      const isPrivacySandbox =
        xml3.includes("privacy_sandbox_consent_eea_view") ||
        xml3.includes("Turn on an ad privacy feature") ||
        xml3.includes("privacy_sandbox_dialog_scroll_view");
      if (isPrivacySandbox) {
        steps.push("Chrome FRE page 3 detected (Privacy Sandbox)");
        const noPos = _findElem(xml3,
          "com.android.chrome:id/no_button",
          "no_button",
          "No, thanks",
          "No thanks",
        );
        if (noPos) {
          await _adbTap(adb, serial, noPos.x, noPos.y);
          steps.push("Chrome FRE page 3: tapped No, thanks");
          await _sleep(1200);
        } else {
          steps.push("Chrome FRE page 3: No-thanks button not found — no tap");
        }
      }

      // ── Page 4: "Other ad privacy features now available" ─────────────────
      // Detection: id="privacy_sandbox_m1_notice_eea_bullet_one" or title text.
      // Correct action: tap the "More ↓" button (id="more_button", bottom-right)
      // which scrolls/advances past this informational screen.
      const xml4 = await _uiDump(adb, serial);
      const isOtherAdPrivacy =
        xml4.includes("privacy_sandbox_m1_notice_eea_bullet_one") ||
        xml4.includes("Other ad privacy features now available");
      if (isOtherAdPrivacy) {
        steps.push("Chrome FRE page 4 detected (Other ad privacy)");
        const morePos = _findElem(xml4,
          "com.android.chrome:id/more_button",
          "more_button",
          "More",
        );
        if (morePos) {
          await _adbTap(adb, serial, morePos.x, morePos.y);
          steps.push("Chrome FRE page 4: tapped More");
          await _sleep(1200);

          // After "More" the same screen scrolls to reveal "Got it" + "Settings"
          // buttons (id="ack_button").  Tap "Got it" to finish this page.
          const xml4b = await _uiDump(adb, serial);
          const gotItPos = _findElem(xml4b,
            "com.android.chrome:id/ack_button",
            "ack_button",
            "Got it",
          );
          if (gotItPos) {
            await _adbTap(adb, serial, gotItPos.x, gotItPos.y);
            steps.push("Chrome FRE page 4b: tapped Got it");
            await _sleep(1200);
          } else {
            steps.push("Chrome FRE page 4b: Got-it button not found — no tap");
          }
        } else {
          steps.push("Chrome FRE page 4: More button not found — no tap");
        }
      }
    } else {
      steps.push("Chrome FRE: not shown");
    }

    // ── "Chrome notifications make things easier" promo dialog ───────────────
    // Appears on devices where Chrome hasn't previously been granted the OS
    // notification permission.  Shows a two-button sheet (modal_dialog_view)
    // with "No, thanks" (negative_button) and "Continue" (positive_button).
    // Always dismiss with "No, thanks" — we never want Chrome to request the
    // OS notification permission on the device.
    // If FRE pages were just processed the UI has changed, so take a fresh
    // dump.  If FRE wasn't shown the original dump is still current.
    {
      const notifXml = isFre ? await _uiDump(adb, serial) : xml;
      const isNotifDialog =
        notifXml.includes("modal_dialog_view") ||
        notifXml.includes("Chrome notifications make things easier") ||
        notifXml.includes('"negative_button"');
      if (isNotifDialog) {
        steps.push("Chrome: notification promo dialog detected");
        const noThanksPos = _findElem(notifXml,
          "com.android.chrome:id/negative_button",
          "negative_button",
          "No, thanks",
          "No thanks",
        );
        if (noThanksPos) {
          await _adbTap(adb, serial, noThanksPos.x, noThanksPos.y);
          steps.push("Chrome: tapped No, thanks (notification promo)");
          await _sleep(1000);
        } else {
          steps.push("Chrome: No-thanks button not found in notification dialog — no tap");
        }
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    // ── Scroll the Chrome feed + interleaved story taps ──────────────────────
    const scrollMin             = opts?.scrollMin             ?? 0;
    const scrollMax             = opts?.scrollMax             ?? 0;
    const storyTapMin           = opts?.storyTapMin           ?? 0;
    const storyTapMax           = opts?.storyTapMax           ?? 0;
    const tappedStoryScrollMin  = opts?.tappedStoryScrollMin  ?? 0;
    const tappedStoryScrollMax  = opts?.tappedStoryScrollMax  ?? 0;
    const internalLinkPctMin    = opts?.internalLinkPctMin    ?? 0;
    const internalLinkPctMax    = opts?.internalLinkPctMax    ?? 0;
    const manualSearchPctMin    = opts?.manualSearchPctMin    ?? 0;
    const manualSearchPctMax    = opts?.manualSearchPctMax    ?? 0;
    const manualSearchCountMin  = opts?.manualSearchCountMin  ?? 1;
    const manualSearchCountMax  = opts?.manualSearchCountMax  ?? 1;
    const manualSearchScrollMin = opts?.manualSearchScrollMin ?? 0;
    const manualSearchScrollMax = opts?.manualSearchScrollMax ?? 0;
    const manualSearchLinkPctMin = opts?.manualSearchLinkPctMin ?? 0;
    const manualSearchLinkPctMax = opts?.manualSearchLinkPctMax ?? 0;
    const manualSearchDwellMin  = opts?.manualSearchDwellMin  ?? 3;
    const manualSearchDwellMax  = opts?.manualSearchDwellMax  ?? 8;
     const tapTrendingStoryMin   = opts?.tapTrendingStoryMin   ?? 0;
     const tapTrendingStoryMax   = opts?.tapTrendingStoryMax   ?? 0;

    const randomRange = (min: number, max: number, floor = false): number => {
      const low = Math.min(min, max);
      const high = Math.max(min, max);
      const value = low + Math.random() * Math.max(0, high - low);
      return floor ? Math.round(value) : value;
    };
    const waitAfterChromeScroll = async (label: string): Promise<void> => {
      const waitMs = 25_000 + Math.floor(Math.random() * 5_001);
      steps.push(`${label}: waiting ${(waitMs / 1000).toFixed(1)}s after scroll`);
      await _sleep(waitMs);
    };

    const findGoogleResultLink = (resultXml: string): { x: number; y: number } | null => {
      const candidates: Array<{ x: number; y: number }> = [];
      const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
      let nodeMatch: RegExpExecArray | null;
      while ((nodeMatch = nodeRe.exec(resultXml)) !== null) {
        const attrs = nodeMatch[1];
        if (/class="android\.widget\.EditText"/i.test(attrs)) continue;
        if (/resource-id="[^"]*com\.android\.chrome/i.test(attrs)) continue;
        const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
        if (!bounds) continue;
        const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
        const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
        const width = x2 - x1;
        const height = y2 - y1;
        const cy = Math.round((y1 + y2) / 2);
        if (width < 90 || height < 24 || cy < 90 || cy > 0.9 * _getScreenSize(resultXml).h) continue;
        const label = [
          attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
          attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
          attrs.match(/\bhint="([^"]*)"/i)?.[1] ?? "",
        ].join(" ").replace(/\s+/g, " ").trim();
        if (label.length < 8) continue;
        if (/^(images?|news|maps?|shopping|videos?|more|settings|tools|sign in|next|previous)$/i.test(label)) continue;
        candidates.push({ x: Math.round((x1 + x2) / 2), y: cy });
      }
      return candidates.length > 0
        ? candidates[Math.floor(Math.random() * candidates.length)]
        : null;
    };

    const returnGoogleToHomepage = async (): Promise<void> => {
      const pageXml = await _uiDump(adb, serial);
      const homeButton = _findElem(
        pageXml,
        "com.google.android.apps.chrome:id/home_button",
        "com.android.chrome:id/home_button",
        ":id/home_button",
        "home_button",
        "Open the homepage",
      );
      if (homeButton) {
        await _adbTap(adb, serial, homeButton.x, homeButton.y);
        await _sleep(1300);
      } else {
        await keyevent(serial, 4);
        await _sleep(900);
      }
    };

    const runOneManualGoogleSearch = async (
      query: string,
      searchNumber: number,
      totalSearches: number,
    ): Promise<void> => {
      // Navigate to Google separately for every query so each search starts
      // from a clean homepage rather than inheriting the previous results page.
      if (manualSearchPctMax <= 0) return;
      const openGoogle = spawnSync(adb, [
        "-s", serial, "shell", "am", "start",
        "-n", "com.android.chrome/com.google.android.apps.chrome.Main",
        "-a", "android.intent.action.VIEW",
        "-d", "https://www.google.com",
      ], { encoding: "utf8", timeout: 10000 });
      const openOutput = `${openGoogle.stdout ?? ""}${openGoogle.stderr ?? ""}`;
      if (openGoogle.status !== 0 || /error|does not exist/i.test(openOutput)) {
        steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: could not open google.com — ${openOutput.trim().slice(0, 120)}`);
        return;
      }
      steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: opened google.com`);
      await _sleep(2200 + Math.floor(Math.random() * 900));

      const googleXml = await _uiDump(adb, serial);
      // Google localises the visible hint and changes the resource id between
      // Chrome builds. Prefer a real EditText node from the current dump and
      // use its hint/text/resource-id only as a narrowing signal.
      let searchField: { x: number; y: number } | null = null;
      const editTextRe = /<node\s([^>]*class="android\.widget\.EditText"[^>]*)>/gi;
      let editMatch: RegExpExecArray | null;
      while ((editMatch = editTextRe.exec(googleXml)) !== null) {
        const attrs = editMatch[1];
        const bounds = attrs.match(/bounds="([^"]+)"/i);
        if (!bounds) continue;
        const label = [
          attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
          attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
          attrs.match(/\bhint="([^"]*)"/i)?.[1] ?? "",
          attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "",
        ].join(" ").toLowerCase();
        if (!/(search|google|query|\bq\b)/i.test(label)) continue;
        searchField = _parseCenter(bounds[1]);
        if (searchField) break;
      }
      // Some builds expose the field without a useful label. It is still safe
      // to use only an EditText node, rather than guessing from screen size.
      if (!searchField) {
        editTextRe.lastIndex = 0;
        const fallback = editTextRe.exec(googleXml);
        const bounds = fallback?.[1].match(/bounds="([^"]+)"/i);
        if (bounds) searchField = _parseCenter(bounds[1]);
      }
      if (!searchField) {
        steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: Google search field not found for "${query}" — skipped safely`);
        await keyevent(serial, 4); // KEYCODE_BACK
        await _sleep(900);
        return;
      }

      await _adbTap(adb, serial, searchField.x, searchField.y);
      await _sleep(300);
      await typeViaOnscreenKeyboard(serial, query, opts!.typingProfile, msg => steps.push(`Chrome manual search: ${msg}`));
      await keyevent(serial, 66); // KEYCODE_ENTER
      steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: searched "${query}"`);
      await _sleep(2500 + Math.floor(Math.random() * 1500));

      let resultXml = await _uiDump(adb, serial);
      const { w: resultWidth, h: resultHeight } = _getScreenSize(resultXml);
      const resultScrolls = manualSearchScrollMax > 0
        ? randomRange(manualSearchScrollMin, manualSearchScrollMax, true)
        : 0;
      if (resultScrolls > 0) {
        steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: scrolling results ${resultScrolls}x`);
        const scrollX = Math.round(resultWidth / 2);
        for (let scroll = 0; scroll < resultScrolls; scroll++) {
          await swipe(serial, scrollX, Math.round(resultHeight * 0.78), scrollX, Math.round(resultHeight * 0.28), profileSwipeDuration());
          await waitAfterChromeScroll(
            `Chrome manual search ${searchNumber}/${totalSearches} results scroll ${scroll + 1}/${resultScrolls}`,
          );
        }
        resultXml = await _uiDump(adb, serial);
      }

      const linkPct = randomRange(manualSearchLinkPctMin, manualSearchLinkPctMax);
      if (manualSearchLinkPctMax > 0 && Math.random() * 100 < linkPct) {
        const resultLink = findGoogleResultLink(resultXml);
        if (resultLink) {
          await _adbTap(adb, serial, resultLink.x, resultLink.y);
          const dwellSeconds = randomRange(manualSearchDwellMin, manualSearchDwellMax);
          steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: opened a confirmed result link; dwelling ${dwellSeconds.toFixed(1)}s`);
          await _sleep(Math.round(dwellSeconds * 1000));
          await keyevent(serial, 4);
          await _sleep(900);
          steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: returned from result link`);
        } else {
          steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: link roll fired but no confirmed result link was found`);
        }
      } else if (manualSearchLinkPctMax > 0) {
        steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: result-link roll did not fire`);
      }

      await returnGoogleToHomepage();
      steps.push(`Chrome manual search ${searchNumber}/${totalSearches}: returned to Google homepage`);
    };

    const runManualGoogleSearches = async (): Promise<void> => {
      if (manualSearchPctMax <= 0) return;
      const activationPct = randomRange(manualSearchPctMin, manualSearchPctMax);
      if (Math.random() * 100 >= activationPct) {
        steps.push("Chrome manual searches: activation roll did not fire");
        return;
      }

      const totalSearches = Math.max(1, Math.min(50, randomRange(manualSearchCountMin, manualSearchCountMax, true)));
      const usedQueries = new Set<string>();
      steps.push(`Chrome manual searches: activated for ${totalSearches} fresh Google quer${totalSearches === 1 ? "y" : "ies"}`);
      for (let searchNumber = 1; searchNumber <= totalSearches; searchNumber++) {
        const selected = chooseChromeManualSearchQuery(usedQueries);
        const query = selected.query;
        usedQueries.add(query);
        steps.push(
          `Chrome manual search ${searchNumber}/${totalSearches}: selected ${selected.wordCount}-word query`,
        );
        await runOneManualGoogleSearch(query, searchNumber, totalSearches);
      }
    };

    /**
     * Google Trending content is rendered inside a Chrome WebView. On affected
     * builds UIAutomator exposes only the outer WebView, so the cards have no
     * useful text, clickable state, or bounds in the dump. Detect the live
     * repeated neutral-gray separators from the current screenshot instead of
     * guessing a page coordinate.
     */
    const findGoogleTrendingSearchRows = (
      img: { width: number; height: number; channels: number; pixels: Buffer },
    ): Array<{ x: number; y: number }> => {
      const { width, height, channels, pixels } = img;
      const x1 = Math.round(width * 0.08);
      const x2 = Math.round(width * 0.92);
      const scanTop = Math.round(height * 0.22);
      const scanBottom = Math.round(height * 0.80);
      const separatorYs: number[] = [];

      for (let y = scanTop; y <= scanBottom; y++) {
        let neutralGrayPixels = 0;
        for (let x = x1; x <= x2; x += 2) {
          const idx = y * width * channels + x * channels;
          const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
          const luminance = (r + g + b) / 3;
          if (
            Math.max(r, g, b) - Math.min(r, g, b) <= 18 &&
            luminance >= 150 &&
            luminance <= 245
          ) {
            neutralGrayPixels++;
          }
        }
        if (neutralGrayPixels >= Math.round((x2 - x1) * 0.27)) {
          separatorYs.push(y);
        }
      }

      const separators: number[] = [];
      for (const y of separatorYs) {
        if (separators.length === 0 || y - separators[separators.length - 1] > 3) {
          separators.push(y);
        } else {
          separators[separators.length - 1] = Math.round(
            (separators[separators.length - 1] + y) / 2,
          );
        }
      }

      let bestRun: number[] = [];
      for (let start = 0; start < separators.length; start++) {
        const run = [separators[start]];
        let averageGap = 0;
        for (let next = start + 1; next < separators.length; next++) {
          const gap = separators[next] - separators[next - 1];
          if (gap < Math.max(38, height * 0.025) || gap > height * 0.16) break;
          if (run.length >= 2 && Math.abs(gap - averageGap) > Math.max(28, averageGap * 0.55)) break;
          run.push(separators[next]);
          averageGap = (averageGap * (run.length - 2) + gap) / (run.length - 1);
        }
        if (run.length > bestRun.length) bestRun = run;
      }

      if (bestRun.length < 3) return [];
      return bestRun.slice(0, -1).map((top, index) => ({
        x: Math.round(width / 2),
        y: Math.round((top + bestRun[index + 1]) / 2),
      }));
    };

    const readChromeUrl = (xml: string): string | null => {
      const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
      let match: RegExpExecArray | null;
      while ((match = nodeRe.exec(xml)) !== null) {
        const attrs = match[1];
        if (!attrs.includes("url_bar")) continue;
        return attrs.match(/\btext="([^"]*)"/i)?.[1] ?? null;
      }
      return null;
    };

    const runTrendingGoogleStories = async (): Promise<void> => {
      if (tapTrendingStoryMax <= 0) {
        steps.push("Chrome trending stories: disabled because Tap Trending Storys max is 0");
        return;
      }
      const totalStories = Math.max(0, Math.min(50, randomRange(tapTrendingStoryMin, tapTrendingStoryMax, true)));
      if (totalStories <= 0) return;

      const openGoogle = spawnSync(adb, [
        "-s", serial, "shell", "am", "start",
        "-n", "com.android.chrome/com.google.android.apps.chrome.Main",
        "-a", "android.intent.action.VIEW",
        "-d", "https://www.google.com",
      ], { encoding: "utf8", timeout: 10000 });
      const openOutput = `${openGoogle.stdout ?? ""}${openGoogle.stderr ?? ""}`;
      if (openGoogle.status !== 0 || /error|does not exist/i.test(openOutput)) {
        steps.push("Chrome trending stories: could not open google.com — skipped safely");
        return;
      }

      steps.push(`Chrome trending stories: opened google.com for up to ${totalStories} stor${totalStories === 1 ? "y" : "ies"}`);
      await _sleep(2200 + Math.floor(Math.random() * 900));
      const usedCenters = new Set<string>();
      let tapped = 0;

      for (let storyNumber = 1; storyNumber <= totalStories; storyNumber++) {
        const screen = await _captureScreenPixels(serial);
        const rows = screen
          ? findGoogleTrendingSearchRows(screen)
              .filter(row => !usedCenters.has(`${row.x},${row.y}`))
          : [];
        if (rows.length === 0) {
          steps.push(`Chrome trending stories: no screenshot-confirmed row for ${storyNumber}/${totalStories} — skipped`);
          break;
        }

        const story = rows[Math.floor(Math.random() * rows.length)];
        usedCenters.add(`${story.x},${story.y}`);
        await _adbTap(adb, serial, story.x, story.y);
        await _sleep(1800 + Math.floor(Math.random() * 1200));

        const afterUrl = readChromeUrl(await _uiDump(adb, serial));
        const navigationConfirmed = !!afterUrl &&
          afterUrl !== "google.com" &&
          !/^https?:\/\/(?:www\.)?google\.com\/?$/i.test(afterUrl);
        if (!navigationConfirmed) {
          steps.push(`Chrome trending stories: row tap ${storyNumber}/${totalStories} was not confirmed — skipped`);
          await returnGoogleToHomepage();
          continue;
        }

        tapped++;
        steps.push(`Chrome trending stories: tapped story ${storyNumber}/${totalStories}`);
        await returnGoogleToHomepage();
      }

      await returnGoogleToHomepage();
      steps.push(`Chrome trending stories: completed ${tapped}/${totalStories} confirmed tap${tapped === 1 ? "" : "s"}`);
    };

    const storyTapTotal = storyTapMax > 0
      ? Math.round(storyTapMin + Math.random() * Math.max(0, storyTapMax - storyTapMin)) : 0;

    // cx/fromY/toY are shared with readAndBack via closure.  They are set from
    // the feed UI dump at the start of each tap cycle (and for scroll-only runs)
    // so the article swipes always use the correct screen geometry.
    let cx    = 0;
    let fromY = 0;
    let toY   = 0;

    // Helper: scroll inside a tapped article page then press Back.
    // Uses cx/fromY/toY captured from the enclosing scope — updated each cycle.
    const readAndBack = async (tapNum: number) => {
      await _sleep(1800 + Math.floor(Math.random() * 1200)); // 1.8–3 s page load wait

      // ── Universal cookie / consent banner dismissal ────────────────────────
      // Some article pages show a cookie-consent overlay immediately on load.
      // Detect it from the UI dump and tap the accept button before scrolling
      // so subsequent taps land on real article content, not the banner.
      {
        const cookieXml = await _uiDump(adb, serial);
        const acceptPos = _findCookieAcceptButton(cookieXml);
        if (acceptPos) {
          await _adbTap(adb, serial, acceptPos.x, acceptPos.y);
          steps.push(`Chrome story ${tapNum}: cookie/consent banner detected — tapped accept`);
          await _sleep(900); // brief wait for banner to dismiss and page to settle
        } else {
          // Check if a banner keyword is present even though no accept button was
          // found — means we're looking at an unusual banner layout we can't
          // interact with.  Press Back to exit the article cleanly so the feed
          // loop can continue rather than scrolling a banner-blocked page.
          const low = cookieXml.toLowerCase();
          const hasBanner =
            low.includes("cookie") ||
            low.includes("consent") ||
            low.includes("contentpass") ||
            low.includes("personalised ads") ||
            low.includes("personalized ads") ||
            low.includes("gdpr") ||
            low.includes("privacy policy") ||
            low.includes("we and our") ||
            low.includes("our partners");
          if (hasBanner) {
            await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "chrome-story-exit-banner");
            steps.push(`Chrome story ${tapNum}: cookie banner detected but no accept button found — pressed Back`);
            await _sleep(800 + Math.floor(Math.random() * 400));
            return; // skip article scroll; feed loop resumes normally
          }
        }
      }
      // ──────────────────────────────────────────────────────────────────────

      const articleScrolls = tappedStoryScrollMax > 0
        ? Math.round(tappedStoryScrollMin + Math.random() * Math.max(0, tappedStoryScrollMax - tappedStoryScrollMin))
        : 0;
      if (articleScrolls > 0) {
        steps.push(`Chrome story ${tapNum}: scrolling article ${articleScrolls}x`);
        for (let sc = 0; sc < articleScrolls; sc++) {
          await swipe(serial, cx, fromY, cx, toY, profileSwipeDuration());
          await waitAfterChromeScroll(
            `Chrome story ${tapNum} article scroll ${sc + 1}/${articleScrolls}`,
          );
        }
      } else {
        // No article scrolls configured — keep the original flat reading pause
        await _sleep(200 + Math.floor(Math.random() * 2000)); // 0.2–2.2 s extra reading time
      }

      // ── Internal link click (optional) ────────────────────────────────────
      // Roll once per story visit.  If it fires, dump the article UI, find a
      // tappable inline link, tap it, wait for the linked page to load, then
      // press Back to return to the article — before the outer Back that
      // returns to the Chrome feed.
      if (internalLinkPctMax > 0) {
        const linkPct = internalLinkPctMin + Math.random() * Math.max(0, internalLinkPctMax - internalLinkPctMin);
        if (Math.random() * 100 < linkPct) {
          const articleXml = await _uiDump(adb, serial);
          const { w: alw, h: alh } = _getScreenSize(articleXml);
          const linkPos = _findChromeInternalLink(articleXml, alw, alh);
          if (linkPos) {
            await _adbTap(adb, serial, linkPos.x, linkPos.y);
            steps.push(`Chrome story ${tapNum}: tapped internal link at (${linkPos.x},${linkPos.y})`);
            await _sleep(1800 + Math.floor(Math.random() * 1200)); // wait for linked page to load
            await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "chrome-story-return-to-article");
            await _sleep(700 + Math.floor(Math.random() * 600));
          } else {
            steps.push(`Chrome story ${tapNum}: internal link roll fired but no link found`);
          }
        }
      }
      // ──────────────────────────────────────────────────────────────────────

      await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "chrome-story-return-to-feed");
      await _sleep(800 + Math.floor(Math.random() * 700)); // 0.8–1.5 s for feed to re-render
    };

    // ── Helper: press the Chrome Home button to return to the Discover feed ──
    // Used at the start of each story-tap cycle so every cycle begins from the
    // same known state rather than wherever the last article left the browser.
    const pressHomeButton = async (label: string) => {
      const hXml = await _uiDump(adb, serial);
      const homePos = _findElem(hXml,
        "com.android.chrome:id/home_button",
        "home_button",
        "Open the homepage",
      );
      if (homePos) {
        await _adbTap(adb, serial, homePos.x, homePos.y);
        steps.push(`Chrome ${label}: pressed Home button — navigating to homepage`);
        await _sleep(1500);
      } else {
        steps.push(`Chrome ${label}: Home button not visible — skipping (already on feed?)`);
      }
    };
    // ─────────────────────────────────────────────────────────────────────────

    // ── Helper: scroll the Chrome Discover feed N times and return a fresh dump ─
    const scrollFeedCycle = async (cycleScrolls: number, label: string): Promise<{ xml: string; sw: number; sh: number } | null> => {
      await _sleep(1200); // let the feed settle after home-button nav
      const feedXml = await _uiDump(adb, serial);
      if (!feedXml.includes("feed_stream_recycler_view")) {
        steps.push(`Chrome ${label}: feed_stream_recycler_view not detected — skipping`);
        return null;
      }
      const { w: sw, h: sh } = _getScreenSize(feedXml);
      // Update shared geometry used by readAndBack
      cx    = Math.round(sw / 2);
      fromY = Math.round(sh * 0.75);
      toY   = Math.round(sh * 0.25);
      if (cycleScrolls > 0) {
        steps.push(`Chrome ${label}: scrolling feed ${cycleScrolls}x`);
        for (let s = 0; s < cycleScrolls; s++) {
          await swipe(serial, cx, fromY, cx, toY, profileSwipeDuration());
          await waitAfterChromeScroll(`Chrome ${label} feed scroll ${s + 1}/${cycleScrolls}`);
        }
      }
      // Return a fresh dump after scrolling so card detection is current
      const afterXml = cycleScrolls > 0 ? await _uiDump(adb, serial) : feedXml;
      return { xml: afterXml, sw, sh };
    };
    // ─────────────────────────────────────────────────────────────────────────

    // Wrap the entire scroll/tap block in its own try/catch so any mid-run
    // exception is caught and logged here, and the Chrome close step below
    // always executes regardless.
    try {
      if (storyTapTotal > 0) {
        // ── Story-tap driven loop ─────────────────────────────────────────────
        // Each iteration is one complete cycle:
        //   Home button → N feed scrolls → tap card → article scroll + link → Back
        // This repeats storyTapTotal times so every tap gets a fresh feed pass.
        await _sleep(1500); // let Chrome settle after FRE / launch

        for (let t = 0; t < storyTapTotal; t++) {
          const tapNum = t + 1;
          const label  = `tap ${tapNum}/${storyTapTotal}`;

          // On the first cycle the initial home-button tap at launch already
          // positioned Chrome on the homepage; skip the extra press.
          // On subsequent cycles press Home to reset from wherever the previous
          // article left the browser.
          if (t > 0) {
            await pressHomeButton(label);
          }

          // Roll a fresh scroll count for this cycle
          const cycleScrolls = scrollMax > 0
            ? Math.round(scrollMin + Math.random() * Math.max(0, scrollMax - scrollMin))
            : 0;

          const feed = await scrollFeedCycle(cycleScrolls, label);
          if (!feed) continue; // feed not detected — skip this tap, try next

          const cards = _findChromeFeedCards(feed.xml, feed.sw);
          if (cards.length > 0) {
            const card = cards[Math.floor(Math.random() * cards.length)];
            await _adbTap(adb, serial, card.x, card.y);
            steps.push(`Chrome feed: story tap ${tapNum}/${storyTapTotal}`);
            await readAndBack(tapNum);
          } else {
            steps.push(`Chrome feed: story tap ${tapNum}/${storyTapTotal} — no cards found`);
          }
        }
        // ─────────────────────────────────────────────────────────────────────

      } else if (scrollMax > 0) {
        // ── Scroll-only run (no story taps configured) ────────────────────────
        await _sleep(1500);
        const scrollCount = Math.round(scrollMin + Math.random() * Math.max(0, scrollMax - scrollMin));
        await scrollFeedCycle(scrollCount, "scroll-only");
        // ─────────────────────────────────────────────────────────────────────
      }
    } catch (scrollErr: any) {
      // Log the error but do NOT re-throw — the Chrome close step must always run.
      steps.push(`Chrome: scroll/tap error — ${String(scrollErr?.message ?? scrollErr)}`);
    }
    // ─────────────────────────────────────────────────────────────────────────

    // Run the optional search after the normal Chrome activity so it cannot
    // change the page state used by the existing feed/story flow. It remains
    // before the verified recents close, so Google history is written normally.
    if (manualSearchPctMax > 0) {
      try {
        await runManualGoogleSearches();
      } catch (searchErr: any) {
        // Manual search is optional. Never prevent the verified Chrome close
        // gesture if it fails on a particular device or Chrome build.
        steps.push(`Chrome manual search: failed safely — ${String(searchErr?.message ?? searchErr)}`);
      }
    }

    // Run trending-story taps after manual searches and result dwell, before
    // the verified Chrome close path.
    try {
      await runTrendingGoogleStories();
    } catch (trendingErr: any) {
      steps.push(`Chrome trending stories: failed safely — ${String(trendingErr?.message ?? trendingErr)}`);
    }

    // ── Close Chrome via recents (open floaty windows + swipe gesture) ──────
    // Always runs regardless of whether any scrolls/taps were configured.
    const dismissDir = opts?.dismissDirection
      ?? getModelDismissDirection(getDeviceModel(serial));
    const { w: rw, h: rh } = getScreenSize(serial);
    await openRecentApps(serial);
    await _sleep(1200); // wait for OEM recents overlay to settle
    const rcx = Math.round(rw / 2);
    if (dismissDir === "custom") {
      const replayed = await replayRecordedAppCloseGestureMacro(serial, opts?.appCloseGestureMacro);
      steps.push(replayed > 0
        ? `Chrome: replayed ${replayed} recorded app-close swipe(s)`
        : "Chrome: custom close gesture selected, but no recorded swipes are saved");
    } else if (dismissDir === "up") {
      await swipe(serial, rcx, Math.round(rh * 0.65), rcx, 0, 150);
    } else {
      await swipe(serial, rcx, Math.round(rh * 0.45), Math.round(rw * 0.05), Math.round(rh * 0.45), 400);
    }
    if (dismissDir !== "custom") steps.push(`Chrome: opened recents + swiped away (${dismissDir})`);
    await _sleep(800);
    // ──────────────────────────────────────────────────────────────────────────

    return { ok: true, steps };
  } catch (e: any) {
    return { ok: false, steps, error: String(e?.message ?? e) };
  }
}

/**
 * Returns tappable YouTube homepage video cards from a UIAutomator dump.
 * Identifies them by the content-desc patterns YouTube writes for video items:
 * the string ends with "– play video" or contains "Go to channel" alongside a
 * duration/upload-time component. Excludes nav bar, tiny icon nodes, and
 * channel-avatar items.
 */
function _findYoutubeVideoCards(
  xml: string,
  screenH: number,
): Array<{ x: number; y: number }> {
  const results: Array<{ x: number; y: number }> = [];
  const nodeRe = /<node[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const node = m[0];
    const dm = node.match(/content-desc="([^"]*)"/);
    const desc = dm ? dm[1] : "";
    // "play video" is YouTube's own a11y suffix on every video card.
    // "Go to channel" + a time component covers cards that render a full
    // accessibility description but omit the "play video" suffix.
    const isVideo =
      desc.includes("play video") ||
      (desc.includes("Go to channel") &&
        (desc.includes("hour") || desc.includes("minute") ||
         desc.includes("second") || desc.includes(" ago")));
    if (!isVideo) continue;
    const bm = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const y1 = parseInt(bm[2], 10), y2 = parseInt(bm[4], 10);
    if (y2 - y1 < 80) continue; // skip tiny icon/badge nodes
    const cy = Math.round((y1 + y2) / 2);
    // Avoid system-bar and bottom-nav areas.
    if (cy < screenH * 0.08 || cy > screenH * 0.92) continue;
    results.push({ x: Math.round((parseInt(bm[1], 10) + parseInt(bm[3], 10)) / 2), y: cy });
  }
  return results;
}

/**
 * Opens the YouTube app on the device, dismisses the OS notification-
 * permission dialog if it appears, scrolls the homepage feed X–Y times,
 * optionally taps a video (rolls a click %) and presses Back, then closes
 * the app via the device's floating-windows recents gesture (same pattern
 * as runChromeApp).
 *
 * Detection uses standard Android permission dialog resource-ids because
 * that dialog is rendered by the OS, not the YouTube package.
 */
export async function runYoutubeApp(
  serial: string,
  opts?: {
    swipeGesture: {
      x1: number; y1: number; x2: number; y2: number;
      durationMinMs: number; durationMaxMs: number; jitterX: number; jitterY: number;
      startJitterMinY?: number; startJitterMaxY?: number;
    };
    scrollMin?: number; scrollMax?: number;
    clickPctMin?: number; clickPctMax?: number;
    /** Seconds to spend watching a tapped video before pressing Back. */
    watchTimeMin?: number; watchTimeMax?: number;
    /** Chance (0–100%) to tap the Shorts tab after the video-tap section. */
    clickShortsPctMin?: number; clickShortsPctMax?: number;
    /** Number of swipe-ups to perform inside the Shorts feed. */
    shortsScrollMin?: number; shortsScrollMax?: number;
    /** Seconds to spend on each Short. */
    shortsWatchTimeMin?: number; shortsWatchTimeMax?: number;
    /** Chance (0–100%) to tap the Like button on each Short viewed. */
    shortsLikePctMin?: number; shortsLikePctMax?: number;
    dismissDirection?: "left" | "up" | "custom";
    appCloseGestureMacro?: RecordedAppCloseGestureMacro;
  },
): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  if (!opts?.swipeGesture) throw new Error("Swipe Gesture Profile is required for YouTube content scrolling");
  const profileSwipeDuration = () => {
    const min = Math.min(opts.swipeGesture.durationMinMs, opts.swipeGesture.durationMaxMs);
    const max = Math.min(150, Math.max(opts.swipeGesture.durationMinMs, opts.swipeGesture.durationMaxMs));
    if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error("Swipe Gesture Profile duration is invalid");
    return Math.max(1, Math.round(min + Math.random() * (max - min)));
  };
  try {
    // Launch YouTube main activity.
    spawnSync(adb, ["-s", serial, "shell", "am", "start", "-n",
      "com.google.android.youtube/com.google.android.youtube.HomeActivity",
      "--activity-clear-top",
    ], { encoding: "utf8", timeout: 10000 });
    steps.push("YouTube launched");

    // Allow time for the app (and any permission dialog) to render.
    await _sleep(2500);

    // Dump the UI tree and check for the notification-permission dialog.
    const xml = await _uiDump(adb, serial);
    const hasNotifDialog =
      xml.includes("permission_deny_button") ||
      xml.includes("Allow YouTube to send you notifications");

    if (hasNotifDialog) {
      steps.push("YouTube: notification permission dialog detected");
      const denyPos = _findElem(xml,
        "android:id/permission_deny_button",
        "permission_deny_button",
        "Don't allow",
        "Don\u2019t allow",
      );
      if (denyPos) {
        await _adbTap(adb, serial, denyPos.x, denyPos.y);
        steps.push("YouTube: tapped Don't allow");
        await _sleep(800);
      } else {
        steps.push("YouTube: deny button not found — skipping tap");
      }
    } else {
      steps.push("YouTube: notification dialog not shown");
    }

    // ── Scroll and optional video tap ─────────────────────────────────────────
    const scrollMin          = opts?.scrollMin          ?? 0;
    const scrollMax          = opts?.scrollMax          ?? 0;
    const clickPctMin        = opts?.clickPctMin        ?? 0;
    const clickPctMax        = opts?.clickPctMax        ?? 0;
    const watchTimeMin       = opts?.watchTimeMin       ?? 3;
    const watchTimeMax       = opts?.watchTimeMax       ?? 8;
    const clickShortsPctMin  = opts?.clickShortsPctMin  ?? 0;
    const clickShortsPctMax  = opts?.clickShortsPctMax  ?? 0;
    const shortsScrollMin    = opts?.shortsScrollMin    ?? 0;
    const shortsScrollMax    = opts?.shortsScrollMax    ?? 0;
    const shortsWatchTimeMin = opts?.shortsWatchTimeMin ?? 3;
    const shortsWatchTimeMax = opts?.shortsWatchTimeMax ?? 8;
    const shortsLikePctMin   = opts?.shortsLikePctMin   ?? 0;
    const shortsLikePctMax   = opts?.shortsLikePctMax   ?? 0;

    const scrollCount = scrollMax > 0
      ? Math.round(scrollMin + Math.random() * Math.max(0, scrollMax - scrollMin))
      : 0;

    // cx/fromY/toY are set once from the feed dump and reused throughout
    // (upward scroll, Shorts navigation, etc.).
    let cx    = 0;
    let fromY = 0;
    let toY   = 0;
    let feedDetected = false;

    if (scrollCount > 0 || clickPctMax > 0 || clickShortsPctMax > 0) {
      // Let the homepage settle after launch / dialog dismissal.
      await _sleep(1500);

      const feedXml = await _uiDump(adb, serial);
      const onHomepage =
        feedXml.includes("browse_fragment_layout_coordinator_layout") ||
        feedXml.includes('"results"');

      if (!onHomepage) {
        steps.push("YouTube: homepage not detected — skipping scroll/tap");
      } else {
        feedDetected = true;
        const { w: sw, h: sh } = _getScreenSize(feedXml);
        cx    = Math.round(sw / 2);
        fromY = Math.round(sh * 0.75);
        toY   = Math.round(sh * 0.25);

        // ── Scroll loop ─────────────────────────────────────────────────────
        if (scrollCount > 0) {
          steps.push(`YouTube: scrolling homepage ${scrollCount}x`);
          for (let i = 0; i < scrollCount; i++) {
            await swipe(serial, cx, fromY, cx, toY, profileSwipeDuration());
            await _sleep(700 + Math.floor(Math.random() * 800));
          }
        }

        // ── Optional video tap ───────────────────────────────────────────────
        if (clickPctMax > 0) {
          const pct = clickPctMin + Math.random() * Math.max(0, clickPctMax - clickPctMin);
          if (Math.random() * 100 < pct) {
            const cardXml = await _uiDump(adb, serial);
            const { h: cardH } = _getScreenSize(cardXml);
            const cards = _findYoutubeVideoCards(cardXml, cardH);
            if (cards.length > 0) {
              const card = cards[Math.floor(Math.random() * cards.length)];
              await _adbTap(adb, serial, card.x, card.y);
              steps.push(`YouTube: tapped video card at (${card.x},${card.y})`);
              await _sleep(2500 + Math.floor(Math.random() * 1500));
              const afterXml = await _uiDump(adb, serial);
              const openedVideo =
                afterXml.includes("watch_while_layout_coordinator_layout") ||
                afterXml.includes("next_gen_watch_container_layout") ||
                !afterXml.includes("browse_fragment_layout_coordinator_layout");
              if (openedVideo) {
                // Configurable watch time before pressing Back.
                const watchMs = Math.round(
                  (watchTimeMin + Math.random() * Math.max(0, watchTimeMax - watchTimeMin)) * 1000,
                );
                steps.push(`YouTube: watching video for ~${Math.round(watchMs / 1000)}s`);
                // Poll for the skip-ad button during the watch window.
                // id="skip_ad_button" / desc="Skip ad" appears after a
                // countdown on skippable pre-roll ads.  We check every
                // ~5 s; if found we tap immediately and continue watching
                // so the session still looks natural.
                {
                  const skipPollMs = 4800 + Math.floor(Math.random() * 800);
                  let watchedMs = 0;
                  while (watchedMs < watchMs) {
                    const chunkMs = Math.min(skipPollMs, watchMs - watchedMs);
                    await _sleep(chunkMs);
                    watchedMs += chunkMs;
                    if (watchedMs >= watchMs) break; // done — skip the dump
                    const adXml = await _uiDump(adb, serial);
                    const skipBtn = _findElem(adXml, "skip_ad_button", "Skip ad", "Skip");
                    if (skipBtn) {
                      await _adbTap(adb, serial, skipBtn.x, skipBtn.y);
                      steps.push(`YouTube: skipped ad at ~${Math.round(watchedMs / 1000)}s`);
                      await _sleep(500 + Math.floor(Math.random() * 300));
                    }
                  }
                }
                await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "youtube-return-after-video");
                steps.push("YouTube: video confirmed opened — pressed Back");
                await _sleep(800 + Math.floor(Math.random() * 600));
              } else {
                steps.push("YouTube: tap did not open a video — skipping Back press");
              }
            } else {
              steps.push("YouTube: click roll fired but no video cards found in dump");
            }
          } else {
            steps.push("YouTube: click roll not fired");
          }
        }

        // ── Optional Shorts tab ──────────────────────────────────────────────
        // The Shorts button in the bottom nav bar is only reliably tappable
        // from the top of the homepage (the bar hides when the user scrolls
        // down).  After the video-tap section we are back in the feed but
        // potentially scrolled down, so scroll back up the same number of
        // times we scrolled down to restore the top-of-feed state.
        if (clickShortsPctMax > 0 && feedDetected) {
          const shortsPct = clickShortsPctMin + Math.random() * Math.max(0, clickShortsPctMax - clickShortsPctMin);
          if (Math.random() * 100 < shortsPct) {
            // Scroll UP to return to the top of the homepage feed.
            // Add 2 extra scrolls on top of the feed scroll count to ensure
            // we always reach the very top even if the feed drifted further.
            const scrollBackCount = scrollCount + 2;
            steps.push(`YouTube: Shorts roll fired — scrolling back to top (${scrollBackCount}x up)`);
            for (let i = 0; i < scrollBackCount; i++) {
              // Reverse swipe direction: toY→fromY scrolls the feed upward.
              await swipe(serial, cx, toY, cx, fromY, profileSwipeDuration());
              await _sleep(500 + Math.floor(Math.random() * 500));
            }

            // ── Dismiss YouTube mini-player if present ──────────────────────
            // After pressing Back from a video, YouTube sometimes keeps a
            // mini-player pinned at the bottom of the screen.  Its X close
            // button sits in the bottom-right corner and blocks the Shorts
            // nav icon until dismissed.  Tap it if it is visible, then wait
            // for the dismiss animation before looking for Shorts.
            const preNavXml = await _uiDump(adb, serial);
            const { h: ytScreenH } = getScreenSize(serial);
            const miniCloseBtn = _findElem(preNavXml, "Close");
            if (miniCloseBtn && miniCloseBtn.y > ytScreenH * 0.5) {
              await _adbTap(adb, serial, miniCloseBtn.x, miniCloseBtn.y);
              steps.push("YouTube: dismissed mini-player (tapped X close button)");
              await _sleep(900 + Math.floor(Math.random() * 400));
            }

            // Find and tap the Shorts nav button.
            const navXml = await _uiDump(adb, serial);
            const shortsBtn = _findElem(navXml, "Shorts");
            if (shortsBtn) {
              await _adbTap(adb, serial, shortsBtn.x, shortsBtn.y);
              steps.push("YouTube: tapped Shorts button");
              await _sleep(2000); // wait for Shorts feed to load

              const shortsTotal = shortsScrollMax > 0
                ? Math.round(shortsScrollMin + Math.random() * Math.max(0, shortsScrollMax - shortsScrollMin))
                : 0;

              const { w: ssx, h: ssh } = getScreenSize(serial);
              const scx    = Math.round(ssx / 2);
              const sfromY = Math.round(ssh * 0.75);
              const stoY   = Math.round(ssh * 0.25);

              // Helper: roll the Shorts like chance and tap if fired.
              const rollShortsLike = async (shortLabel: string) => {
                if (shortsLikePctMax <= 0) return;
                const likePct = shortsLikePctMin + Math.random() * Math.max(0, shortsLikePctMax - shortsLikePctMin);
                if (Math.random() * 100 < likePct) {
                  const likeXml = await _uiDump(adb, serial);
                  const likeBtn = _findElem(likeXml, " likes");
                  if (likeBtn) {
                    await _adbTap(adb, serial, likeBtn.x, likeBtn.y);
                    steps.push(`YouTube Shorts: liked ${shortLabel}`);
                    await _sleep(500 + Math.floor(Math.random() * 300));
                  } else {
                    steps.push(`YouTube Shorts: like button not found on ${shortLabel} — skipping`);
                  }
                }
              };

              // Watch the first Short that loads.
              const firstWatchMs = Math.round(
                (shortsWatchTimeMin + Math.random() * Math.max(0, shortsWatchTimeMax - shortsWatchTimeMin)) * 1000,
              );
              steps.push(`YouTube Shorts: watching Short 1 for ~${Math.round(firstWatchMs / 1000)}s`);
              await _sleep(firstWatchMs);
              await rollShortsLike("Short 1");

              // Swipe up through additional Shorts.
              for (let s = 0; s < shortsTotal; s++) {
                // Swipe up = advance to the next Short.
                await swipe(serial, scx, sfromY, scx, stoY, profileSwipeDuration());
                await _sleep(1000 + Math.floor(Math.random() * 500)); // wait for Short to load
                const watchMs = Math.round(
                  (shortsWatchTimeMin + Math.random() * Math.max(0, shortsWatchTimeMax - shortsWatchTimeMin)) * 1000,
                );
                steps.push(`YouTube Shorts: watching Short ${s + 2}/${shortsTotal + 1} for ~${Math.round(watchMs / 1000)}s`);
                await _sleep(watchMs);
                await rollShortsLike(`Short ${s + 2}`);
              }
            } else {
              steps.push("YouTube: Shorts button not found in bottom nav — skipping");
            }
          } else {
            steps.push("YouTube: Shorts roll not fired");
          }
        }
        // ────────────────────────────────────────────────────────────────────
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    // ── Close YouTube via floating-windows recents ────────────────────────────
    // Always runs, same pattern as runChromeApp.
    const dismissDir = opts?.dismissDirection
      ?? getModelDismissDirection(getDeviceModel(serial));
    const { w: rw, h: rh } = getScreenSize(serial);
    await openRecentApps(serial);
    await _sleep(1200);
    const rcx = Math.round(rw / 2);
    if (dismissDir === "custom") {
      const replayed = await replayRecordedAppCloseGestureMacro(serial, opts?.appCloseGestureMacro);
      steps.push(replayed > 0
        ? `YouTube: replayed ${replayed} recorded app-close swipe(s)`
        : "YouTube: custom close gesture selected, but no recorded swipes are saved");
    } else if (dismissDir === "up") {
      await swipe(serial, rcx, Math.round(rh * 0.65), rcx, 0, 150);
    } else {
      await swipe(serial, rcx, Math.round(rh * 0.45), Math.round(rw * 0.05), Math.round(rh * 0.45), 400);
    }
    if (dismissDir !== "custom") steps.push(`YouTube: opened recents + swiped away (${dismissDir})`);
    await _sleep(800);
    // ─────────────────────────────────────────────────────────────────────────

    return { ok: true, steps };
  } catch (e: any) {
    return { ok: false, steps, error: String(e?.message ?? e) };
  }
}

/**
 * Instagram occasionally shows Meta's EU/UK "ads choice" consent screen on
 * launch ("Make a choice about your ads" → Get started → pick "Use for free
 * with ads" → Continue → Agree). It's a full-screen modal that blocks
 * everything behind it, so if it appears mid-automation-cycle every
 * subsequent scripted tap lands on it instead of the feed and the whole
 * cycle silently does nothing. This walks through it end-to-end if present,
 * and is a no-op (single UI dump, no taps) if the dialog isn't showing.
 */
/**
 * Expose a single UIAutomator dump to callers that want to share one dump
 * across multiple checks (ads-choice → interstitials → account-switch pre-check
 * → profile-tab lookup) instead of doing 4 sequential dumps.  Each dump costs
 * 5–15 s on a loaded device; sharing one saves up to 30 s per cycle.
 */
export async function getUiDump(serial: string): Promise<string> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  return _uiDump(adb, serial);
}

/**
 * Accept Android's USB/MTP phone-data consent dialog when it is visible.
 * This is deliberately separate from Instagram interstitial handling because
 * it is a system dialog and image-upload tools genuinely need the access.
 */
export async function acceptUsbPhoneDataDialog(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;

  const lowerXml = xml.toLowerCase();
  const isUsbPhoneDataDialog =
    lowerXml.includes("allow access to phone data") &&
    lowerXml.includes("connected device will be able to access data on this phone");
  if (!isUsbPhoneDataDialog) return false;

  const allowPos = _findElem(xml, "Allow");
  if (!allowPos) {
    logger.warn({ serial }, "[android-usb] phone-data access dialog detected but live Allow button was not resolved");
    return false;
  }

  await _adbTap(adb, serial, allowPos.x, allowPos.y);
  await _sleep(600);
  logger.info({ serial }, "[android-usb] accepted phone-data access dialog");
  return true;
}

export async function dismissAdsChoiceDialog(
  serial: string,
  preloadedXml?: string, // reuse a dump taken moments earlier — skips an extra 5-15 s dump
): Promise<{ dismissed: boolean; steps: string[] }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  let xml = preloadedXml ?? await _uiDump(adb, serial);

  // Only proceed if this actually looks like the ads-choice screen — avoid
  // tapping "Get started" blind on some unrelated dialog that happens to
  // share a button label.
  const looksLikeAdsChoice = /ads?\b/i.test(xml) && (xml.includes("Get started") || xml.includes("choice about your ads"));
  if (!looksLikeAdsChoice) return { dismissed: false, steps };

  // 1. "Get started"
  let pos = _findElem(xml, "Get started", "GET STARTED");
  if (!pos) return { dismissed: false, steps };
  await _adbTap(adb, serial, pos.x, pos.y);
  steps.push("ads-choice: tapped Get started");
  await _sleep(800); // reduced from 1200ms — UI transition is faster than worst-case

  // 2. Select "Use for free with ads" (radio option), then Continue
  xml = await _uiDump(adb, serial);
  pos = _findElem(xml, "Use for free with ads", "Free with ads");
  if (pos) {
    // Instagram sometimes pre-selects "Use for free with ads" when the screen
    // loads.  Tapping a radio button that is ALREADY selected deselects it,
    // leaving no option chosen — the Continue button then refuses to advance
    // and the dialog is never dismissed.
    // Detection: the outer ViewGroup's content-desc ends with
    // "Radio button . Selected" when selected, "Radio button . Unselected" when not.
    // We find the index of "Use for free with ads" in the XML and look for
    // "Radio button . Selected" within the next ~600 chars (the same desc attr).
    const freeIdx = xml.indexOf("Use for free with ads");
    const selectedMarkerIdx = freeIdx !== -1 ? xml.indexOf("Radio button . Selected", freeIdx) : -1;
    const alreadySelected = selectedMarkerIdx !== -1 && (selectedMarkerIdx - freeIdx) < 600;
    if (!alreadySelected) {
      await _adbTap(adb, serial, pos.x, pos.y);
      steps.push("ads-choice: selected Use for free with ads");
      await _sleep(400); // reduced from 500ms
      xml = await _uiDump(adb, serial);
    } else {
      steps.push("ads-choice: Use for free with ads already selected — skipping tap");
    }
  }
  pos = _findElem(xml, "Continue", "CONTINUE");
  if (pos) {
    await _adbTap(adb, serial, pos.x, pos.y);
    steps.push("ads-choice: tapped Continue");
    await _sleep(800); // reduced from 1200ms
    xml = await _uiDump(adb, serial);
  }

  // 3. "Agree" on the final confirmation page
  pos = _findElem(xml, "Agree", "AGREE", "I agree", "Allow");
  if (pos) {
    await _adbTap(adb, serial, pos.x, pos.y);
    steps.push("ads-choice: tapped Agree");
    await _sleep(800); // reduced from 1200ms
  }

  return { dismissed: true, steps };
}

/**
 * Dismiss any Instagram interstitial/popup that blocks the current screen.
 * Looks for common "soft-dismiss" button labels — "Not now", "Skip", "Maybe
 * later", etc. — and taps the first one it finds.  This is intentionally
 * non-destructive: it will never tap "Turn on", "Allow", "Continue", or any
 * positive-action button, so it can be called safely at any point in the
 * automation cycle without accidentally accepting unwanted permissions.
 *
 * Known popups handled:
 *   • "Your notifications are off" → taps "Not now"
 *   • "Turn on notifications" (variant) → taps "Not now" / "Skip"
 *   • Android system permission dialogs → taps "Don't allow" / "Deny"
 *   • "Save your login info?" → taps "Not now"
 *   • Any other sheet with a "Skip", "Maybe later", "Later", "Cancel" button
 *
 * Returns the label that was tapped, or null if nothing needed dismissing.
 */
export async function dismissInstagramInterstitials(
  serial: string,
  preloadedXml?: string, // reuse a dump taken moments earlier — skips an extra 5-15 s dump
): Promise<string | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = preloadedXml ?? await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;

  // ── Specific popup guards ────────────────────────────────────────────────
  // These check for a known popup title before tapping "OK" / generic
  // buttons, so we never accidentally dismiss a legitimate compose screen.

  // Android's USB/MTP consent dialog is required for phone-side media access.
  // Make a Post and Random Actions → Update Avatar upload images through the
  // phone's shared storage, so this dialog must be accepted rather than
  // treated like a dismissible permission prompt.  The dialog can reappear
  // after a USB hub/cable re-enumeration; the title guard keeps the affirmative
  // "Allow" tap scoped to this exact system dialog.
  const lowerUsbXml = xml.toLowerCase();
  const isUsbPhoneDataDialog =
    lowerUsbXml.includes("allow access to phone data") &&
    lowerUsbXml.includes("connected device will be able to access data on this phone");
  if (isUsbPhoneDataDialog) {
    const allowPos = _findElem(xml, "Allow");
    if (allowPos) {
      await _adbTap(adb, serial, allowPos.x, allowPos.y);
      await _sleep(600);
      logger.info({ serial }, "[android-usb] accepted phone-data access dialog");
      return "USB phone-data access — Allow";
    }
    logger.warn({ serial }, "[android-usb] phone-data access dialog detected but live Allow button was not resolved");
    return null;
  }

  // "Collect the posts you love" bottom sheet — appears after tapping the
  // save/ribbon icon on a feed post when the account has no existing
  // collections. The sheet slides up and presents "Start a collection" CTA.
  // The correct dismiss is to tap the transparent background_dimmer ABOVE the
  // sheet. The sheet's top edge varies by device, so derive the scrim point
  // from the live node bounds instead of using a fixed screen percentage.
  //
  // Detection uses id="pinned_save_row" (the saved-item row inside the sheet,
  // unique to this sheet type) OR the empty-state title text as a fallback.
  // We NEVER use "Start a collection" as a tap target because that would
  // create a collection instead of dismissing the sheet.
  if (xml.includes('id="pinned_save_row"') || xml.includes('text="Collect the posts you love"')) {
    const { w: _csW, h: _csH } = _getScreenSize(xml);
    const collectionMarkerRe = /pinned_save_row|collect the posts you love|start a collection|save to collection/i;
    const collectionNodeRe = /<node\b([^>]*)>/gi;
    let collectionSheetTop: number | null = null;
    let collectionNode: RegExpExecArray | null;
    while ((collectionNode = collectionNodeRe.exec(xml)) !== null) {
      const attrs = collectionNode[1];
      if (!collectionMarkerRe.test(attrs)) continue;
      const bounds = attrs.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
      if (!bounds) continue;
      const y1 = Number(bounds[2]);
      const y2 = Number(bounds[4]);
      if (y2 > y1) collectionSheetTop = collectionSheetTop === null ? y1 : Math.min(collectionSheetTop, y1);
    }
    if (collectionSheetTop === null) {
      await pressBack(serial);
      await _sleep(400);
      return "Collect the posts you love — bounds unavailable, Back";
    }
    const safetyGap = Math.max(24, Math.min(72, Math.round(_csH * 0.05)));
    const safeMaxY = collectionSheetTop - safetyGap;
    if (safeMaxY < 4) {
      await pressBack(serial);
      await _sleep(400);
      return "Collect the posts you love — no safe scrim, Back";
    }
    const safeMinY = Math.max(2, Math.round(safeMaxY * 0.35));
    const scrimX = Math.round(_csW * (0.20 + Math.random() * 0.60));
    const scrimY = Math.round(safeMinY + Math.random() * Math.max(1, safeMaxY - safeMinY));
    await _adbTap(adb, serial, scrimX, scrimY);
    await _sleep(400);
    return `Collect the posts you love — scrim tap (${scrimX},${scrimY}), sheetTop=${collectionSheetTop}`;
  }

  // "Sharing posts" bottom sheet — Instagram shows this on the caption/share
  // screen the first time an account posts, explaining public sharing & reuse.
  // The sheet has id="igds_button" children: "OK" (tap to proceed) and
  // "Manage Settings" (tap to open settings). We must tap "OK".
  // Guard: only act when text="Sharing posts" is present in the tree.
  if (xml.includes('text="Sharing posts"')) {
    const okPos = _findElem(xml, "OK");
    if (okPos) {
      await _adbTap(adb, serial, okPos.x, okPos.y);
      await _sleep(600);
      return "Sharing posts — OK";
    }
  }

  // "Interacting with content shared from Facebook" full-screen dialog —
  // appears mid-story (and sometimes mid-feed) when Instagram detects
  // cross-platform content. Unlike most popups this dialog CANNOT be
  // dismissed by tapping outside — the only valid dismiss is the "OK"
  // primary button (id="primary_button"). Tapping any other area does
  // nothing and the automation gets completely stuck.
  //
  // Detection: resource-id="...:id/dialog_container" is the unique wrapper; the headline
  // guard accepts the title variants used by different Instagram builds
  // (some expose it as text, others as content-desc, and some omit
  // "Interacting with"). This remains specific to the Facebook-shared
  // education dialog and does not tap a generic OK button.
  const lowerXml = xml.toLowerCase();
  const isFacebookSharedDialog =
    lowerXml.includes("dialog_container") &&
    lowerXml.includes("shared from facebook") &&
    (lowerXml.includes("interacting with content") ||
      lowerXml.includes("content shared from facebook"));
  if (isFacebookSharedDialog) {
    // Do not use substring resource-id matching here: the dialog exposes
    // `primary_button_row` before the actual `primary_button` node. Resolve
    // only the live Button whose exact resource-id is primary_button and whose
    // own label is OK, otherwise this dialog can drift into the Learn more
    // action on builds with different wrapper hit targets.
    const okPos = _findLiveNodeByExactResIdAndText(xml, "primary_button", "OK");
    if (okPos) {
      await _adbTap(adb, serial, okPos.x, okPos.y);
      await _sleep(600);
      logger.info({ serial }, "[instagram] shared-Facebook story dialog detected — tapped OK");
      return "Interacting with content from Facebook — OK";
    }
    logger.warn({ serial }, "[instagram] shared-Facebook story dialog detected but live OK button was not resolved");
  }

  // "Allow the use of cookies by Instagram?" full-screen consent dialog —
  // appears on first launch (and occasionally mid-session) on fresh or
  // factory-reset accounts. Unlike the generic dismiss labels below, the only
  // valid action here is an affirmative tap on "Allow all cookies"; there is
  // no "Not now" or "Skip" option, so the automation would be permanently
  // stuck without this specific guard.
  //
  // Detection: the title text is unique enough to use directly; the button
  // has content-desc="Allow all cookies" so _findElem matches it reliably.
  if (
    xml.includes("Allow the use of cookies by Instagram?") ||
    xml.includes('text="Allow all cookies"') ||
    xml.includes('content-desc="Allow all cookies"')
  ) {
    const allowPos = _findElem(xml, "Allow all cookies");
    if (allowPos) {
      await _adbTap(adb, serial, allowPos.x, allowPos.y);
      await _sleep(600);
      return "Cookie consent — Allow all cookies";
    }
  }

  // Ordered by specificity — more specific labels first so we don't
  // accidentally tap a generic button on a legitimate screen.
  // NOTE: "Cancel" and "OK" are intentionally excluded from the generic list
  // — they are too generic and will dismiss legitimate compose/picker screens
  // (e.g. the Instagram story/post composer has a Cancel button that, if
  // tapped here, sends the user back to the home feed before any UI scan can
  // run). Add specific guards above for any "OK"-dismissible popup instead.
  const DISMISS_LABELS = [
    "Not now",
    "Not Now",
    "Skip",
    "Maybe Later",
    "Maybe later",
    "No thanks",
    "No Thanks",
    // "Remind me later" / "Remind Me Later" appear on the Instagram "Rate us"
    // popup as an alternative soft-dismiss alongside "No Thanks".
    "Remind me later",
    "Remind Me Later",
    "Later",
    "Dismiss",
    // "Don't Allow Access" is the exact button text on the Instagram
    // "Allow Instagram to access your contacts?" system dialog.
    // Listed before the generic "Don't Allow" so the more specific match
    // wins first (avoids relying on substring fallback).
    "Don't Allow Access",
    "Don't Allow",
    "Deny",
  ];

  for (const label of DISMISS_LABELS) {
    const pos = _findElem(xml, label);
    if (!pos) continue;

    // "Dismiss" appears both on real interstitial popups AND as the tiny ✕
    // button on each card in the "Suggested for you" section of a profile page.
    // Guard against the card icon by checking the element width before tapping:
    //   • Card ✕ icons:              ~17–30 px wide  (e.g. bounds [279,277][296,294])
    //   • Real popup dismiss buttons: 200–500+ px wide
    // A 100 px threshold gives a wide margin between the two.  If bounds can't
    // be parsed (shouldn't happen with normal UIAutomator output), skip rather
    // than risk a wrong tap.
    if (label === "Dismiss") {
      const boundsRe = /(?:text|content-desc)="Dismiss"[^>]*bounds="\[(\d+),\d+\]\[(\d+),\d+\]"/i;
      const bm = xml.match(boundsRe);
      if (!bm || (Number(bm[2]) - Number(bm[1])) < 100) continue;
      // Skip if the "Dismiss" belongs to a suggestion shelf — tapping it opens
      // a "Hide" snackbar instead of clearing a real popup.
      const isSuggestionShelf =
        xml.includes("Suggested for you") ||
        xml.includes("People you may know") ||
        xml.includes("Suggested Reels") ||
        xml.includes("Suggested reels") ||
        xml.includes('"suggested_users"') ||
        xml.includes("suggestion_unit");
      if (isSuggestionShelf) continue;
    }

    await _adbTap(adb, serial, pos.x, pos.y);
    await _sleep(600);
    return label;
  }
  return null;
}

export async function stopInstagram(serial: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  spawnSync(adb, ["-s", serial, "shell", "am", "force-stop", "com.instagram.android"], { encoding: "utf8", timeout: 5000 });
}

export async function clearInstagramData(serial: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  spawnSync(adb, ["-s", serial, "shell", "pm", "clear", "com.instagram.android"], { encoding: "utf8", timeout: 10000 });
}

/**
 * Nuclear deep reset: clears Instagram + Google Play Services + GSF.
 * Resets: Instagram data, GAID, GSF ID (device registration), cached Google tokens.
 * After this the user must re-sign into their Google account in BlueStacks.
 * Returns a list of steps performed.
 */
export async function deepResetDevice(serial: string): Promise<{ steps: string[] }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];

  const run = (args: string[], label: string, timeout = 15000) => {
    const r = spawnSync(adb, ["-s", serial, ...args], { encoding: "utf8", timeout });
    steps.push(r.status === 0 ? `✓ ${label}` : `⚠ ${label} (exit ${r.status})`);
  };

  // 1. Stop Instagram
  run(["shell", "am", "force-stop", "com.instagram.android"], "Stop Instagram");
  // 2. Clear Instagram data
  run(["shell", "pm", "clear", "com.instagram.android"], "Clear Instagram data");
  // 3. Stop Google Play Services
  run(["shell", "am", "force-stop", "com.google.android.gms"], "Stop Google Play Services");
  // 4. Clear GMS data — resets GSF ID + GAID + all device Google registration
  run(["shell", "pm", "clear", "com.google.android.gms"], "Clear Google Play Services (resets GSF ID + GAID)", 30000);
  // 5. Clear GSF package separately (present on some BlueStacks builds)
  run(["shell", "pm", "clear", "com.google.android.gsf"], "Clear Google Services Framework");
  // 6. Clear Play Store too (it caches device credentials)
  run(["shell", "pm", "clear", "com.android.vending"], "Clear Play Store cache");

  steps.push("✓ All Google identifiers cleared — new GSF ID will be assigned on next GMS start");
  console.log(`[androidManager] deep reset complete for ${serial}:`, steps);
  return { steps };
}

/**
 * Reset the Google Advertising ID (GAID) on the device.
 * GAID survives pm clear and Android ID changes — Instagram reads it at signup.
 * We try three approaches in order, returning which one worked.
 */
export function resetAdvertisingId(serial: string): { ok: boolean; method: string } {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const newUuid = randomUUID();

  // Approach 1: direct settings write (works on many BlueStacks / Android 9 builds)
  const r1 = spawnSync(adb, ["-s", serial, "shell", "settings", "put", "secure", "advertising_id", newUuid], { encoding: "utf8", timeout: 5000 });
  const verify1 = spawnSync(adb, ["-s", serial, "shell", "settings", "get", "secure", "advertising_id"], { encoding: "utf8", timeout: 4000 });
  if ((verify1.stdout ?? "").trim() === newUuid) {
    console.log(`[androidManager] GAID reset via settings put (${newUuid})`);
    return { ok: true, method: "settings" };
  }
  void r1;

  // Approach 2: overwrite the adid_settings.xml inside Google Play Services shared_prefs
  // (works when adb has shell-level access to /data/data — common on BlueStacks)
  const xmlContent = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <string name="adid_key">${newUuid}</string>\n    <boolean name="limit_ad_tracking" value="false" />\n</map>`;
  const tmpPath = "/sdcard/adid_settings.xml";
  const destPath = "/data/data/com.google.android.gms/shared_prefs/adid_settings.xml";
  spawnSync(adb, ["-s", serial, "shell", `echo '${xmlContent.replace(/'/g, "'\\''")}' > ${tmpPath}`], { encoding: "utf8", timeout: 5000 });
  const mv = spawnSync(adb, ["-s", serial, "shell", `run-as com.google.android.gms cp ${tmpPath} ${destPath} 2>/dev/null || true`], { encoding: "utf8", timeout: 5000 });
  void mv;

  // Approach 3: restart GMS to force it to re-read (best effort)
  spawnSync(adb, ["-s", serial, "shell", "am", "force-stop", "com.google.android.gms"], { encoding: "utf8", timeout: 5000 });

  console.log(`[androidManager] GAID reset attempted (xml write), new UUID: ${newUuid}`);
  return { ok: false, method: "manual-required" };
}

function randomUUID(): string {
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, "0");
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${(Math.floor(Math.random() * 4) + 8).toString(16)}${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

function getUiAutomatorKey(key: string): string | number {
  const normalized = key.trim().toUpperCase();
  const named: Record<string, string> = {
    KEYCODE_BACK: "back",
    KEYCODE_HOME: "home",
    KEYCODE_DPAD_LEFT: "left",
    KEYCODE_DPAD_RIGHT: "right",
    KEYCODE_DPAD_UP: "up",
    KEYCODE_DPAD_DOWN: "down",
    KEYCODE_DPAD_CENTER: "center",
    KEYCODE_ENTER: "enter",
    KEYCODE_DEL: "delete",
    KEYCODE_BACKSPACE: "delete",
    KEYCODE_MENU: "menu",
    KEYCODE_SEARCH: "search",
    KEYCODE_APP_SWITCH: "recent",
    KEYCODE_VOLUME_UP: "volume_up",
    KEYCODE_VOLUME_DOWN: "volume_down",
    KEYCODE_POWER: "power",
    KEYCODE_WAKEUP: "224",
    KEYCODE_SLEEP: "223",
    KEYCODE_SELECT_ALL: "169",
    KEYCODE_COPY: "278",
    KEYCODE_CUT: "277",
    KEYCODE_PASTE: "279",
    KEYCODE_FORWARD_DEL: "112",
  };
  if (named[normalized]) return named[normalized];
  if (normalized === "KEYCODE_MOVE_END") return 123;
  if (normalized.startsWith("KEYCODE_")) return normalized.slice("KEYCODE_".length).toLowerCase();
  return /^\d+$/.test(normalized) ? Number(normalized) : normalized.toLowerCase();
}

function getUiAutomatorAction(
  args: string[],
  label: string,
): Record<string, unknown> & { action: string } {
  const operation = args[0]?.toLowerCase();
  if (operation === "tap" && args.length >= 3) {
    return { action: "tap", x: Number(args[1]), y: Number(args[2]) };
  }
  if (operation === "swipe" && args.length >= 5) {
    return {
      action: "swipe",
      x1: Number(args[1]),
      y1: Number(args[2]),
      x2: Number(args[3]),
      y2: Number(args[4]),
      durationMs: Number(args[5] ?? 300),
    };
  }
  if (operation === "touchscreen" && args[1]?.toLowerCase() === "swipe" && args.length >= 6) {
    return {
      action: "swipe",
      x1: Number(args[2]),
      y1: Number(args[3]),
      x2: Number(args[4]),
      y2: Number(args[5]),
      durationMs: Number(args[6] ?? 300),
    };
  }
  if (operation === "keyevent" && args.length >= 2) {
    const keys = args.slice(1).map(getUiAutomatorKey);
    return keys.length === 1
      ? { action: "press", key: keys[0] }
      : { action: "press_sequence", keys };
  }
  if (operation === "keycombination" && args.length >= 3) {
    const [modifier, key] = args.slice(1);
    const keyCodes: Record<string, number> = {
      KEYCODE_A: 29,
      KEYCODE_V: 50,
    };
    if (modifier.toUpperCase() === "KEYCODE_CTRL_LEFT" && keyCodes[key.toUpperCase()]) {
      return { action: "press_combination", keyCode: keyCodes[key.toUpperCase()], meta: 0x1000 };
    }
  }
  throw new Error(`Unsupported Android input command for UiAutomator2: ${label}`);
}

// Route the shared Android input primitive through openatx. Device discovery,
// screen capture, package operations, and other non-input ADB calls remain
// available through the existing transport layer.
async function runInputShell(serial: string, args: string[], label: string, tapId?: string): Promise<void> {
  const queuedAt = Date.now();
  return runWithDeviceInputGate(serial, async () => {
    const inputStartedAt = Date.now();
    const gateWaitMs = inputStartedAt - queuedAt;
    const tapIdSuffix = tapId ? ` tapId=${tapId}` : "";
    logger.info(
      { serial, label, tapId, startedAt: inputStartedAt, gateWaitMs },
      `[mobile-input] UiAutomator2 input begin${tapIdSuffix} gateWaitMs=${gateWaitMs}`,
    );
    if (gateWaitMs > 2_000) {
      // A queued gesture lands against a screen that has already moved on, which
      // looks like "the tap did not register" in the device log. Report the
      // queue time next to the tap so that case is distinguishable.
      logger.warn(
        { serial, label, tapId, gateWaitMs },
        `[mobile-input] input waited ${gateWaitMs}ms for the device input gate${tapIdSuffix}`,
      );
    }
    try {
      await runUiautomator2Input(serial, getUiAutomatorAction(args, label));
      logger.info(
        { serial, label, args, tapId, elapsedMs: Date.now() - inputStartedAt },
        `[mobile-input] UiAutomator2 input end${tapIdSuffix}`,
      );
    } catch (e: any) {
      if (isAndroidDeviceUnavailableError(e)) {
        if (tapId) {
          logger.error(
            { serial, label, tapId, elapsedMs: Date.now() - inputStartedAt },
            `[mobile-input] tap failed id=${tapId} device-unavailable`,
          );
        }
        throw new AndroidDeviceUnavailableError(serial, `input ${label}`);
      }
      const detail = e.message || "unknown error";
      if (tapId) {
        logger.error(
          { serial, label, tapId, elapsedMs: Date.now() - inputStartedAt, error: detail },
          `[mobile-input] tap failed id=${tapId} error=${JSON.stringify(detail)}`,
        );
      }
      throw new Error(
        `UiAutomator2 ${label} failed${detail ? `: ${detail}` : ""}`,
      );
    }
  });
}

type CalibratedTapBatchItem = { x: number; y: number; pauseMs: number; key: string };
// One item is one calibrated key tap; chunk boundaries add no key events or spaces.
const MAX_CALIBRATED_TAPS_PER_BATCH = 80;

async function runCalibratedTapBatch(
  serial: string,
  taps: CalibratedTapBatchItem[],
  measureTapTimings = false,
): Promise<{
  totalMs: number;
  gateWaitMs: number;
  driverMs: number;
  configuredPauseMs: number;
  tapTimings: Array<{ key: string; elapsedMs: number }>;
}> {
  if (taps.length === 0) {
    return { totalMs: 0, gateWaitMs: 0, driverMs: 0, configuredPauseMs: 0, tapTimings: [] };
  }
  const totalStartedAt = Date.now();
  let gateWaitMs = 0;
  let driverMs = 0;
  const configuredPauseMs = taps.reduce(
    (total, tap) => total + Math.max(0, Math.round(tap.pauseMs)),
    0,
  );
  let inputGateEntered = false;
  let tapTimings: Array<{ key: string; elapsedMs: number }> = [];
  try {
    await runWithDeviceInputGate(serial, async () => {
      inputGateEntered = true;
      gateWaitMs = Date.now() - totalStartedAt;
      const driverStartedAt = Date.now();
      const result = await runUiautomator2Input(
        serial,
        {
          action: "tap_batch",
          measureTapTimings,
          taps: taps.map(tap => ({
            x: Math.round(tap.x),
            y: Math.round(tap.y),
            pauseMs: Math.max(0, Math.round(tap.pauseMs)),
            key: tap.key,
          })),
        },
        5 * 60_000,
      );
      driverMs = Date.now() - driverStartedAt;
      if (measureTapTimings && Array.isArray(result?.tapTimings)) {
        tapTimings = result.tapTimings;
      }
    });
  } catch (error: any) {
    throw new Error(
      `UiAutomator2 calibrated tap batch failed ` +
      `(stage=${inputGateEntered ? "driver" : "input-gate"}, ` +
      `elapsedMs=${Date.now() - totalStartedAt}, gateWaitMs=${gateWaitMs}, ` +
      `driverMs=${driverMs}, tapCount=${taps.length}, ` +
      `configuredPauseMs=${configuredPauseMs}, error=${JSON.stringify(error?.message || "unknown error")})`,
    );
  }
  return {
    totalMs: Date.now() - totalStartedAt,
    gateWaitMs,
    driverMs,
    configuredPauseMs,
    tapTimings,
  };
}

export async function inputText(serial: string, text: string): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "send_keys", text }, 5 * 60_000),
  );
}

/**
 * Type text through the UiAutomator2 helper with a humanized pause between
 * characters. Bulk inputText() remains available when pacing is not needed.
 */
export async function inputTextHumanized(
  serial: string,
  text: string,
  timing?: { delayMinMs?: number; delayMaxMs?: number },
): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(
      serial,
      {
        action: "send_keys_humanized",
        text,
        delayMinMs: Math.max(0, Math.round(timing?.delayMinMs ?? 150)),
        delayMaxMs: Math.max(
          Math.max(0, Math.round(timing?.delayMinMs ?? 150)),
          Math.round(timing?.delayMaxMs ?? 1500),
        ),
      },
      5 * 60_000,
    ),
  );
}

/** Set the Android device clipboard from the backend for a subsequent paste. */
export async function setClipboard(serial: string, text: string): Promise<boolean> {
  try {
    await runWithDeviceInputGate(serial, () =>
      runUiautomator2Input(serial, { action: "set_clipboard", text }),
    );
    const probe = await probeClipboard(serial, text);
    if (probe.status === "mismatch") {
      throw new Error("UiAutomator2 clipboard verification failed");
    }
    return probe.status === "confirmed";
  } catch (e: any) {
    throw new Error(`UiAutomator2 clipboard set failed: ${e.message || "unknown error"}`);
  }
}

type ClipboardProbe = {
  status: "confirmed" | "mismatch" | "unavailable";
  observedLength: number | null;
};

/**
 * Android's clipboard service is not readable on every OS/build. When it is
 * available, use it only as a private equality check; never put clipboard
 * contents into the action log.
 */
async function probeClipboard(serial: string, expected: string): Promise<ClipboardProbe> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  try {
    const { stdout, stderr } = await execFileP(
      adb,
      ["-s", serial, "shell", "cmd", "clipboard", "get"],
      { encoding: "utf8", timeout: 5000 } as any,
    );
    const output = `${stdout ?? ""}`.replace(/\r\n/g, "\n").replace(/\n$/, "");
    const errorOutput = `${stderr ?? ""}`.trim();
    if (/unknown command|not found|permission denied|error|exception/i.test(`${output}\n${errorOutput}`)) {
      return { status: "unavailable", observedLength: null };
    }
    return {
      status: output === expected || output.includes(expected) ? "confirmed" : "mismatch",
      observedLength: output.length,
    };
  } catch {
    return { status: "unavailable", observedLength: null };
  }
}

/** Paste the current Android clipboard into the focused field. */
export async function pasteClipboard(
  serial: string,
  method: "ctrl-v" | "paste-key" = "ctrl-v",
): Promise<void> {
  try {
    await runWithDeviceInputGate(serial, () =>
      runUiautomator2Input(serial, { action: "paste_clipboard", method }),
    );
  } catch (e: any) {
    throw new Error(`UiAutomator2 clipboard paste failed: ${e.message || "unknown error"}`);
  }
}

/**
 * Select and clear the currently focused Android text field.
 *
 * This is intentionally separate from typing: replacing a field must clear
 * only the currently focused text field.
 */
export async function clearFocusedTextField(serial: string, onLog?: (msg: string) => void): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "clear_text" }),
  );
  onLog?.("[android-input] focused field cleared through UiAutomator2");
}

/**
 * Keep repeated automated touch points from landing on the identical pixel
 * forever. This is deliberately tiny because this fallback does not receive
 * the confirmed target bounds; target-aware callers should choose a point
 * inside their confirmed rectangle before calling it.
 */
function applySmallTapOffset(x: number, y: number): { x: number; y: number; jitterPx: number } {
  const jitterPx = 2;
  const jitter = () => Math.round((Math.random() * 2 - 1) * jitterPx);
  return {
    x: Math.max(0, Math.round(x) + jitter()),
    y: Math.max(0, Math.round(y) + jitter()),
    jitterPx,
  };
}

let tapTraceSequence = 0;

function getTapCaller(): string {
  const frames = new Error().stack?.split("\n").slice(1) ?? [];
  const frame = frames.find(line =>
    !/androidManager\.(?:ts|js|mjs)/.test(line) &&
    !line.includes("node:internal"),
  );
  return (frame ?? "unknown caller").trim().replace(/^at\s+/, "").replace(/\s+/g, " ").slice(0, 240);
}

function normalizeTapTraceText(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 240);
}

export async function tap(
  serial: string,
  x: number,
  y: number,
  source?: "manual" | "bot",
  reason?: string,
  origin?: "operator" | "automation",
  options?: { exact?: boolean },
): Promise<void> {
  const tapSource = source ?? "bot";
  const tapOrigin = origin ?? (tapSource === "manual" ? "operator" : "automation");
  const exact = options?.exact === true;
  const tapMode = tapSource === "bot" && !exact ? "jittered" : "exact";
  const requestedX = Math.round(x);
  const requestedY = Math.round(y);
  const dispatched = tapSource === "bot" && !exact
    ? applySmallTapOffset(x, y)
    : { x: requestedX, y: requestedY, jitterPx: 0 };
  const tapId = `${process.pid.toString(36)}-${Date.now().toString(36)}-${(++tapTraceSequence).toString(36)}`;
  const tapReason = normalizeTapTraceText(
    reason ?? (tapOrigin === "operator" ? "operator input" : "reason not supplied by caller"),
  );
  const caller = getTapCaller();
  const logMessage =
    `[mobile-input] tap dispatched id=${tapId} origin=${tapOrigin} mode=${tapMode} ` +
    `requested=(${requestedX},${requestedY}) actual=(${dispatched.x},${dispatched.y}) ` +
    `jitterPx=${dispatched.jitterPx} reason=${JSON.stringify(tapReason)} caller=${JSON.stringify(caller)}`;
  logger.info(
    {
      serial,
      tapId,
      requestedX,
      requestedY,
      x: dispatched.x,
      y: dispatched.y,
      jitterPx: dispatched.jitterPx,
      source: tapSource,
      origin: tapOrigin,
      mode: tapMode,
      reason: tapReason,
      caller,
    },
    logMessage,
  );
  recorder.addTap(serial, dispatched.x, dispatched.y, undefined, tapSource, {
    tapId,
    origin: tapOrigin,
    mode: tapMode,
    requestedX,
    requestedY,
    reason: tapReason,
    caller,
  });
  await runInputShell(serial, ["tap", String(dispatched.x), String(dispatched.y)], "tap", tapId);
}

/**
 * Instagram's like gesture needs two taps close enough together to be
 * recognised as a double-tap (its GestureDetector double-tap window is a
 * Both taps are dispatched as one UiAutomator2 action so host process startup
 * latency cannot widen the inter-tap gap.
 */
export async function doubleTap(
  serial: string,
  x: number,
  y: number,
  onLog?: (msg: string) => void,
  targetBounds?: { x1: number; y1: number; x2: number; y2: number },
): Promise<void> {
  await runWithDeviceInputGate(serial, async () => {
  // Choose one offset for the whole gesture, not a separate offset per tap.
  // Both taps must land together closely enough for Android/Instagram to
  // recognize a double-tap. Keep the offset inside the logical display.
  const screen = await getScreenSizeAsync(serial);
  const offset = () => Math.floor(Math.random() * 51) - 25;
  const offsetX = offset();
  const offsetY = offset();
  const displayClampX = (value: number) => Math.max(0, Math.min(screen.w - 1, value));
  const displayClampY = (value: number) => Math.max(0, Math.min(screen.h - 1, value));
  const dispatchedX = targetBounds
    ? Math.max(Math.round(targetBounds.x1), Math.min(Math.round(targetBounds.x2), Math.round(x) + offsetX))
    : displayClampX(Math.round(x) + offsetX);
  const dispatchedY = targetBounds
    ? Math.max(Math.round(targetBounds.y1), Math.min(Math.round(targetBounds.y2), Math.round(y) + offsetY))
    : displayClampY(Math.round(y) + offsetY);
  const interTapDelayMs = 35 + Math.floor(Math.random() * 86);
  logger.info(
    {
      serial,
      requestedX: Math.round(x),
      requestedY: Math.round(y),
      dispatchedX,
      dispatchedY,
      offsetX: dispatchedX - Math.round(x),
      offsetY: dispatchedY - Math.round(y),
      maxOffsetPx: 25,
      targetBounds: targetBounds ?? null,
      interTapDelayMs,
    },
    "[android-input] double-tap",
  );
  onLog?.(
    `Double-tap requested=(${Math.round(x)},${Math.round(y)}) ` +
    `dispatched=(${dispatchedX},${dispatchedY}) offset=(${dispatchedX - Math.round(x)},${dispatchedY - Math.round(y)}) ` +
    `— inter-tap delay ${interTapDelayMs}ms`,
  );
  try {
    await runUiautomator2Input(
      serial,
      { action: "double_tap", x: dispatchedX, y: dispatchedY, interTapDelayMs },
    );
  } catch (error: any) {
    throw new Error(`UiAutomator2 double-tap failed: ${error?.message ?? "input failed"}`);
  }
  });
}

export async function swipe(
  serial: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  durationMs: number = 300,
  applyLegacyJitter = true,
): Promise<void> {
  // Keep every automation gesture inside the app-safe region.  This is
  // centralized here because Feed, Reels, Explore, Stories, and device-profile
  // swipes all eventually use this helper.  A swipe that starts or ends in the
  // Android edge zones can invoke launcher/Recents/floating-window navigation
  // instead of staying inside Instagram.
  const { w: screenW, h: screenH } = await getScreenSizeAsync(serial);
  const safeX = Math.max(1, Math.round(screenW * 0.04));
  // Keep a larger exclusion zone around Android's system gesture areas. On
  // 720x1600 devices this keeps endpoints at least 192px from the bottom and
  // 192px from the top instead of allowing a swipe within ~128px of an edge.
  const safeTop = Math.max(1, Math.round(screenH * 0.12));
  const safeBottom = Math.min(screenH - 1, Math.round(screenH * 0.85));
  const clampX = (value: number) => Math.min(screenW - safeX, Math.max(safeX, Math.round(value)));
  const clampY = (value: number) => Math.min(safeBottom, Math.max(safeTop, Math.round(value)));
  const boundedX1 = clampX(x1);
  const boundedY1 = clampY(y1);
  const boundedX2 = clampX(x2);
  const boundedY2 = clampY(y2);

  // ── Coordinate jitter ────────────────────────────────────────────────────
  // Vertical feed-scrolls always use the same centre X, so every swipe lands
  // on the exact same pixel — on a soft keyboard this types the same letter
  // every time (looks robotic).  We add a tiny random X offset to break that.
  //
  // Rules to avoid breaking other gestures:
  //   1. Long-press (x1==x2 && y1==y2, duration ≥ 1 s): NO jitter at all —
  //      splitting start/end would turn the stationary hold into a micro-swipe.
  //   2. Vertical swipe (x1==x2, y1≠y2): apply ONE shared X offset to both
  //      endpoints so the line stays perfectly straight, just shifted ±0.5–1 %.
  //   3. All other swipes: no jitter — targets are precise (card dismissals,
  //      user-defined mirror gestures, etc.).
  let jx1 = boundedX1, jy1 = boundedY1, jx2 = boundedX2, jy2 = boundedY2;
  const isLongPress = (boundedX1 === boundedX2 && boundedY1 === boundedY2);
  const isVertical  = (boundedX1 === boundedX2 && boundedY1 !== boundedY2);
  if (applyLegacyJitter && !isLongPress && isVertical) {
    const pct = (Math.random() * 0.005 + 0.005) * (Math.random() < 0.5 ? 1 : -1);
    const xOff = Math.round(boundedX1 * pct);
    jx1 = clampX(boundedX1 + xOff);
    jx2 = clampX(boundedX2 + xOff);
  }

  logger.info(
    {
      serial,
      requestedFrom: [x1, y1],
      requestedTo: [x2, y2],
      dispatchedFrom: [jx1, jy1],
      dispatchedTo: [jx2, jy2],
      durationMs: Math.max(1, Math.round(durationMs)),
      legacyJitter: applyLegacyJitter && !isLongPress && isVertical,
    },
    "[mobile-input] swipe dispatched",
  );
  await runInputShell(
    serial,
    ["swipe", String(jx1), String(jy1), String(jx2), String(jy2), String(Math.max(1, Math.round(durationMs)))],
    "swipe",
  );
  logger.info({
    serial,
    executedFrom: [jx1, jy1],
    executedTo: [jx2, jy2],
    durationMs: Math.max(1, Math.round(durationMs)),
    completed: true,
  }, "[mobile-execution] swipe command completed");
}

/**
 * Dispatch a stationary hold to a validated fixed-control coordinate through
 * UiAutomator2's native long-press operation.
 */
export async function longPressAtPoint(
  serial: string,
  x: number,
  y: number,
  durationMs: number,
): Promise<void> {
  const dispatchedX = Math.round(x);
  const dispatchedY = Math.round(y);
  const duration = Math.max(1, Math.round(durationMs));
  logger.info({
    serial,
    requestedAt: [x, y],
    dispatchedAt: [dispatchedX, dispatchedY],
    durationMs: duration,
  }, "[mobile-input] fixed-control long-press dispatch");
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, {
      action: "long_press",
      x: dispatchedX,
      y: dispatchedY,
      durationMs: duration,
    }),
  );
}

export async function keyevent(serial: string, code: string | number): Promise<void> {
  const normalized = String(code).trim().toUpperCase();
  if (normalized === "67" || normalized === "112" ||
      normalized === "KEYCODE_DEL" || normalized === "KEYCODE_BACKSPACE" ||
      normalized === "KEYCODE_FORWARD_DEL" || normalized === "BACKSPACE" ||
      normalized === "DELETE" || normalized === "FORWARD_DELETE") {
    throw new Error(`Denied destructive key event: ${code}`);
  }
  await runInputShell(serial, ["keyevent", String(code)], "keyevent");
}

/**
 * Typing-only correction primitive. The general keyevent helper deliberately
 * rejects destructive keys so unrelated automation cannot erase user content.
 * Human typo correction is the one narrowly-scoped exception: it must delete
 * exactly the injected character and then continue the same typing session.
 */
export async function deleteOneCharacterForTyping(serial: string): Promise<void> {
  await runInputShell(serial, ["keyevent", "67"], "typing-correction-delete");
}

// ── Automation-cycle lifecycle steps ────────────────────────────────────────
// Real button/gesture actions used to bookend each automation cycle — the
// phone should look like a person picked it up, used Instagram, closed the app,
// and locked it again, not like a script silently force-stopping a process in
// the background.

export function getScreenSize(serial: string): { w: number; h: number } {
  let w = 1080, h = 2400;
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    const wm = spawnSync(adb, ["-s", serial, "shell", "wm", "size"], { encoding: "utf8", timeout: 3000 });
    const out = `${wm.stdout ?? ""}\n${wm.stderr ?? ""}`;
    if ((wm.status ?? 0) !== 0 && isAndroidDeviceUnavailableError({ message: out })) {
      throw new AndroidDeviceUnavailableError(serial, "screen-size probe");
    }
    // UiAutomator2 actions and accessibility-tree coordinates both use the
    // display's OVERRIDE (logical) coordinate space, not the physical pixel space.
    // `wm size` on Xiaomi / OEM devices often prints:
    //   Physical size: 1080x2400
    //   Override size: 720x1280
    // A naïve /(\d+)x(\d+)/ grabs the FIRST match — the physical size — so
    // centerY ends up as 1200 instead of 640, causing _findCentermostLikeNode to
    // pick the wrong Like node (one near physical-center y≈1200 in logical space
    // rather than the real action bar).  Always prefer Override size when present.
    const mOverride = out.match(/Override\s+size:\s*(\d+)x(\d+)/i);
    const mAny = out.match(/(\d+)x(\d+)/);
    const m = mOverride ?? mAny;
    if (m) {
      w = parseInt(m[1]);
      h = parseInt(m[2]);
      screenSizeCache.set(serial, { value: { w, h }, checkedAt: Date.now() });
    }
  } catch (error) {
    if (error instanceof AndroidDeviceUnavailableError) throw error;
    /* fall back to defaults above for non-device-specific probe failures */
  }
  return { w, h };
}

/**
 * Return the complete display-size picture used when diagnosing coordinate
 * mismatches. The swipe profile editor historically used Physical size while
 * runtime input prefers Override size, so logging only the selected WxH hides
 * the distinction that matters.
 */
export async function getScreenSizeDiagnostics(serial: string): Promise<{
  raw: string;
  physical: { w: number; h: number } | null;
  override: { w: number; h: number } | null;
  selected: { w: number; h: number } | null;
  selectedSource: "override" | "physical" | "first-match" | "unavailable";
}> {
  const unavailable = {
    raw: "",
    physical: null,
    override: null,
    selected: null,
    selectedSource: "unavailable" as const,
  };
  try {
    const tools = await detectToolsetAsync();
    const adb = tools.adb.path;
    if (!adb) return unavailable;
    const result = await execFileP(adb, ["-s", serial, "shell", "wm", "size"], {
      encoding: "utf8",
      timeout: 3000,
    } as any);
    const raw = String(result.stdout ?? "").trim();
    const physicalMatch = raw.match(/Physical\s+size:\s*(\d+)x(\d+)/i);
    const overrideMatch = raw.match(/Override\s+size:\s*(\d+)x(\d+)/i);
    const firstMatch = raw.match(/(\d+)x(\d+)/);
    const physical = physicalMatch ? { w: Number(physicalMatch[1]), h: Number(physicalMatch[2]) } : null;
    const override = overrideMatch ? { w: Number(overrideMatch[1]), h: Number(overrideMatch[2]) } : null;
    const selected = override ?? physical ?? (firstMatch ? { w: Number(firstMatch[1]), h: Number(firstMatch[2]) } : null);
    return {
      raw,
      physical,
      override,
      selected,
      selectedSource: override ? "override" : physical ? "physical" : firstMatch ? "first-match" : "unavailable",
    };
  } catch {
    return unavailable;
  }
}

/**
 * Async counterpart for the hot gesture path. A synchronous `wm size` probe
 * before every swipe can pause the API process while the device is busy.
 * Display dimensions are stable during a session, so cache them briefly and
 * coalesce concurrent probes per device. Probe failures stay explicit: gesture
 * callers must not silently tap using a guessed coordinate space.
 */
export async function getScreenSizeAsync(serial: string): Promise<{ w: number; h: number }> {
  const cached = screenSizeCache.get(serial);
  if (cached && Date.now() - cached.checkedAt < 30_000) return cached.value;
  const existing = screenSizeInFlight.get(serial);
  if (existing) return existing;

  const job = (async () => {
    const tools = await detectToolsetAsync();
    const adb = requireTool(tools.adb, "adb");
    let wm: { stdout?: unknown; stderr?: unknown };
    try {
      wm = await execFileP(adb, ["-s", serial, "shell", "wm", "size"], {
        encoding: "utf8",
        timeout: 3000,
      } as any);
    } catch (error: any) {
      if (isAndroidDeviceUnavailableError(error)) {
        throw new AndroidDeviceUnavailableError(serial, "screen-size probe");
      }
      throw error;
    }
    const out = String(wm.stdout ?? "");
    const override = out.match(/Override\s+size:\s*(\d+)x(\d+)/i);
    const anySize = out.match(/(\d+)x(\d+)/);
    const match = override ?? anySize;
    if (!match) throw new Error(`Could not read screen size for ${serial}`);
    const value = { w: Number(match[1]), h: Number(match[2]) };
    screenSizeCache.set(serial, { value, checkedAt: Date.now() });
    return value;
  })();
  screenSizeInFlight.set(serial, job);
  try {
    return await job;
  } finally {
    if (screenSizeInFlight.get(serial) === job) screenSizeInFlight.delete(serial);
  }
}

/**
 * Center of Instagram's leftmost bottom-navigation Home cell.
 *
 * This is intentionally coordinate-only. The Reels viewer does not reliably
 * expose Instagram's bottom navigation through accessibility, so requiring a
 * UIAutomator node makes the exit action fail even when the icon is visibly
 * present. Keep this as a blind tap target by design.
 */
export async function getBottomLeftHomeFallback(serial: string): Promise<{ x: number; y: number }> {
  const { w, h } = getScreenSize(serial);
  return {
    x: Math.round(w * 0.10),
    y: Math.round(h * 0.94),
  };
}

// Use UiAutomator2's explicit screen methods so wake/sleep never relies on an
// ADB-injected input event.
export async function wakeScreen(serial: string): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "screen_on" }),
  );
}

export type VerifiedWakeResult = {
  /** true = display confirmed on, false = confirmed still off, null = unreadable */
  screenOn: boolean | null;
  /** true when KEYCODE_WAKEUP was ignored and the power-key fallback woke the panel */
  powerFallbackUsed: boolean;
};

export type VerifiedWakeOptions = {
  /** A fresh display-state read the caller already performed. */
  screenOnBefore?: boolean | null;
  /** Verify the display while the UiAutomator2 wake request is still completing. */
  verifyWhileWakeRequestRuns?: boolean;
};

async function waitForScreenOn(serial: string, timeoutMs: number): Promise<boolean | null> {
  const deadline = Date.now() + timeoutMs;
  let last: boolean | null = null;
  do {
    last = await isScreenOn(serial);
    if (last === true || last === null) return last; // null = can't tell, don't keep polling
    await new Promise(resolve => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  return last;
}

/**
 * Wake the display AND confirm the panel actually came on.
 *
 * KEYCODE_WAKEUP alone is not proof: Xiaomi/MIUI builds (confirmed live on two
 * farm devices) silently ignore it after the phone has been idle for hours, so
 * the cycle then ran blind behind a dark, locked screen — Snapchat launched
 * underneath the keyguard and its account check timed out 20 s later, so the
 * slot's account was never switched until the user manually intervened.
 *
 * The power key below is only pressed when `isScreenOn` reported the display
 * OFF immediately before it and the wake left it off again, so a live screen
 * can never be toggled dark by this fallback.
 */
export async function wakeScreenVerified(
  serial: string,
  options: VerifiedWakeOptions = {},
): Promise<VerifiedWakeResult> {
  const alreadyOn = options.screenOnBefore === true
    ? true
    : options.screenOnBefore === false
      ? false
      : await isScreenOn(serial);
  if (alreadyOn === true) return { screenOn: true, powerFallbackUsed: false };

  let wakeRequestError: unknown;
  let screenOn: boolean | null;
  if (options.verifyWhileWakeRequestRuns) {
    let wakeRequestSettled = false;
    const wakeRequest = wakeScreen(serial).then(
      () => {
        wakeRequestSettled = true;
        return { ok: true as const };
      },
      error => {
        wakeRequestSettled = true;
        wakeRequestError = error;
        return { ok: false as const };
      },
    );
    const readinessDeadline = Date.now() + 7_000;
    do {
      screenOn = await isScreenOn(serial);
      if (screenOn === true) {
        // The screen is already verified on. Don't hold mirror startup on a
        // UiAutomator2 response that may arrive after the panel has lit.
        void wakeRequest.then(result => {
          if (!result.ok) {
            logger.warn(
              { serial, error: wakeRequestError instanceof Error ? wakeRequestError.message : String(wakeRequestError) },
              "[mobile-screen-state] screen_on request failed after the display was confirmed on",
            );
          }
        });
        return { screenOn, powerFallbackUsed: false };
      }
      if (screenOn === null || wakeRequestSettled) break;
      await new Promise(resolve => setTimeout(resolve, 150));
    } while (Date.now() < readinessDeadline);

    const wakeResult = await wakeRequest;
    if (!wakeResult.ok) {
      const screenOnAfterError = await isScreenOn(serial);
      if (screenOnAfterError === true) {
        return { screenOn: true, powerFallbackUsed: false };
      }
      throw wakeRequestError;
    }
    // Re-read after the request completes so a slow poll or a slow screen
    // transition cannot trigger a power-key press against a live display.
    screenOn = await isScreenOn(serial);
  } else {
    await wakeScreen(serial);
    screenOn = await waitForScreenOn(serial, 2500);
  }
  if (screenOn !== false) return { screenOn, powerFallbackUsed: false };

  const stillOff = await isScreenOn(serial);
  if (stillOff !== false) return { screenOn: stillOff, powerFallbackUsed: false };

  logger.warn({ serial }, "[mobile-screen-state] KEYCODE_WAKEUP left the display off; retrying with the power key");
  await keyevent(serial, 26); // KEYCODE_POWER — display confirmed off, so this turns it on
  screenOn = await waitForScreenOn(serial, 2500);
  return { screenOn, powerFallbackUsed: true };
}

export type MirrorTapWakeResult = {
  wakeOnly: boolean;
  screenOn: boolean | null;
  powerKeySent: boolean;
};

/**
 * A tap on a dark mirror is a wake gesture, not a coordinate tap. Send the
 * power key directly over the selected ADB transport so a cold UiAutomator2
 * connection does not delay the physical screen. The fresh off-state read
 * prevents the power key from toggling an already-lit display off.
 */
export async function wakeScreenFromMirrorTap(serial: string): Promise<MirrorTapWakeResult> {
  const screenOnBefore = await isScreenOn(serial);
  if (screenOnBefore !== false) {
    return { wakeOnly: false, screenOn: screenOnBefore, powerKeySent: false };
  }

  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  await execFileP(
    adb,
    ["-s", serial, "shell", "input", "keyevent", "26"],
    { encoding: "utf8", timeout: 1500 } as any,
  );
  logger.info({
    serial,
    screenOnBefore,
    key: "KEYCODE_POWER",
    verifiedAfter: false,
  }, "[mobile-screen-state] mirror tap sent USB power wake");
  return { wakeOnly: true, screenOn: null, powerKeySent: true };
}

export type ScreenTimeoutLease = {
  previousTimeoutMs: string;
  changed: boolean;
  verified: boolean;
  effectiveTimeoutMs: string | null;
  observedTimeoutMs: string | null;
  reasserted: boolean;
  leaseId: string;
};

type ActiveScreenTimeoutLease = {
  previousTimeoutMs: string;
  changed: boolean;
  verified: boolean;
  effectiveTimeoutMs: string | null;
  leaseIds: Set<string>;
};

const activeScreenTimeoutLeases = new Map<string, ActiveScreenTimeoutLease>();
const screenTimeoutLeaseLocks = new Map<string, Promise<void>>();
let nextScreenTimeoutLeaseId = 0;

async function withScreenTimeoutLeaseLock<T>(
  serial: string,
  work: () => Promise<T>,
): Promise<T> {
  const previous = screenTimeoutLeaseLocks.get(serial) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  screenTimeoutLeaseLocks.set(serial, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (screenTimeoutLeaseLocks.get(serial) === current) {
      screenTimeoutLeaseLocks.delete(serial);
    }
  }
}

/**
 * Keep a physical display alive while an automation cycle is starting.
 *
 * Some OEMs can leave a very short screen_off_timeout behind. In that case
 * KEYCODE_WAKEUP can succeed, but the display may go dark again while the
 * following unlock swipe is still waiting for its screen-size probe and input
 * gate. The lease is intentionally scoped to the cycle and restored by
 * the caller.
 */
export async function beginScreenTimeoutLease(
  serial: string,
  restoreTimeoutMs?: string,
): Promise<ScreenTimeoutLease> {
  return withScreenTimeoutLeaseLock(serial, async () => {
    const leaseId = `${serial}:${++nextScreenTimeoutLeaseId}`;
    const active = activeScreenTimeoutLeases.get(serial);
    if (active) {
      const tools = await detectToolsetAsync();
      const adb = requireTool(tools.adb, "adb");
      const refreshed = await revalidateActiveScreenTimeoutLease(
        SCREEN_TIMEOUT_LEASE_TARGET_MS,
        async () => {
          const result = await execFileP(
            adb,
            ["-s", serial, "shell", "settings", "get", "system", "screen_off_timeout"],
            { encoding: "utf8", timeout: 3000 } as any,
          );
          const value = String(result.stdout ?? "").trim();
          return /^\d+$/.test(value) ? value : null;
        },
        async timeoutMs => {
          await execFileP(
            adb,
            ["-s", serial, "shell", "settings", "put", "system", "screen_off_timeout", timeoutMs],
            { encoding: "utf8", timeout: 5000 } as any,
          );
        },
      );
      active.verified = refreshed.verified;
      active.effectiveTimeoutMs = refreshed.effectiveTimeoutMs;
      active.leaseIds.add(leaseId);
      if (refreshed.reasserted) {
        logger.warn({
          serial,
          previousTimeoutMs: active.previousTimeoutMs,
          observedTimeoutMs: refreshed.observedTimeoutMs,
          requestedTimeoutMs: SCREEN_TIMEOUT_LEASE_TARGET_MS,
          effectiveTimeoutMs: refreshed.effectiveTimeoutMs,
          verified: refreshed.verified,
          leaseReferences: active.leaseIds.size,
        }, "[mobile-screen-state] active screen timeout lease drifted; reassertion attempted");
      }
      return {
        previousTimeoutMs: active.previousTimeoutMs,
        changed: active.changed,
        verified: active.verified,
        effectiveTimeoutMs: active.effectiveTimeoutMs,
        observedTimeoutMs: refreshed.observedTimeoutMs,
        reasserted: refreshed.reasserted,
        leaseId,
      };
    }

    const tools = await detectToolsetAsync();
    const adb = requireTool(tools.adb, "adb");
    const requestedTimeoutMs = SCREEN_TIMEOUT_LEASE_TARGET_MS;
    let observedTimeoutMs: string | null = null;
    try {
      const result = await execFileP(
        adb,
        ["-s", serial, "shell", "settings", "get", "system", "screen_off_timeout"],
        { encoding: "utf8", timeout: 3000 } as any,
      );
      const value = String(result.stdout ?? "").trim();
      if (/^\d+$/.test(value)) observedTimeoutMs = value;
    } catch {
      // Keep the existing fallback for devices whose original value is unreadable.
    }

    const previousTimeoutMs =
      restoreTimeoutMs && /^\d+$/.test(restoreTimeoutMs)
        ? restoreTimeoutMs
        : observedTimeoutMs ?? "30000";
    const changed = previousTimeoutMs !== requestedTimeoutMs;
    if (observedTimeoutMs !== requestedTimeoutMs) {
      try {
        await execFileP(
          adb,
          ["-s", serial, "shell", "settings", "put", "system", "screen_off_timeout", requestedTimeoutMs],
          { encoding: "utf8", timeout: 5000 } as any,
        );
      } catch {
        // A read-back below distinguishes a rejected setting from an effective lease.
      }
    }

    let effectiveTimeoutMs: string | null = null;
    try {
      const result = await execFileP(
        adb,
        ["-s", serial, "shell", "settings", "get", "system", "screen_off_timeout"],
        { encoding: "utf8", timeout: 3000 } as any,
      );
      const value = String(result.stdout ?? "").trim();
      if (/^\d+$/.test(value)) effectiveTimeoutMs = value;
    } catch {
      // Leave the value unreadable so the caller can report that the lease is unverified.
    }

    const verified = effectiveTimeoutMs === requestedTimeoutMs;
    const leaseState: ActiveScreenTimeoutLease = {
      previousTimeoutMs,
      changed,
      verified,
      effectiveTimeoutMs,
      leaseIds: new Set([leaseId]),
    };
    activeScreenTimeoutLeases.set(serial, leaseState);
    logger.info({
      serial,
      previousTimeoutMs,
      observedTimeoutMs,
      requestedTimeoutMs,
      effectiveTimeoutMs,
      changed,
      verified,
      leaseReferences: 1,
    }, "[mobile-screen-state] screen timeout lease acquired");
    if (!verified) {
      logger.warn({
        serial,
        requestedTimeoutMs,
        effectiveTimeoutMs,
      }, "[mobile-screen-state] screen timeout lease could not be verified");
    }

    return {
      previousTimeoutMs,
      changed,
      verified,
      effectiveTimeoutMs,
      observedTimeoutMs,
      reasserted: false,
      leaseId,
    };
  });
}

export async function restoreScreenTimeoutValue(
  serial: string,
  timeoutMs: string,
): Promise<void> {
  if (!/^\d+$/.test(timeoutMs)) {
    throw new Error("Invalid screen timeout restore value");
  }
  await withScreenTimeoutLeaseLock(serial, async () => {
    if (activeScreenTimeoutLeases.has(serial)) {
      throw new Error("Cannot restore screen timeout while an active lease exists");
    }
    const tools = await detectToolsetAsync();
    const adb = requireTool(tools.adb, "adb");
    await execFileP(
      adb,
      ["-s", serial, "shell", "settings", "put", "system", "screen_off_timeout", timeoutMs],
      { encoding: "utf8", timeout: 5000 } as any,
    );
    const result = await execFileP(
      adb,
      ["-s", serial, "shell", "settings", "get", "system", "screen_off_timeout"],
      { encoding: "utf8", timeout: 3000 } as any,
    );
    const effectiveTimeoutMs = String(result.stdout ?? "").trim();
    if (effectiveTimeoutMs !== timeoutMs) {
      throw new Error(
        `Screen timeout restore was not verified (expected ${timeoutMs}, got ${effectiveTimeoutMs || "unreadable"})`,
      );
    }
    logger.info(
      `[mobile-screen-state] persisted screen timeout restored serial=${serial} timeoutMs=${timeoutMs} verified=true`,
    );
  });
}

export async function restoreScreenTimeoutLease(
  serial: string,
  lease: ScreenTimeoutLease,
): Promise<boolean> {
  return withScreenTimeoutLeaseLock(serial, async () => {
    const active = activeScreenTimeoutLeases.get(serial);
    if (!active || !active.leaseIds.delete(lease.leaseId)) return true;
    if (active.leaseIds.size > 0) {
      logger.info({
        serial,
        leaseReferences: active.leaseIds.size,
        verified: active.verified,
      }, "[mobile-screen-state] screen timeout lease released; another owner remains");
      return false;
    }

    activeScreenTimeoutLeases.delete(serial);
    if (!active.changed) return true;

    const tools = await detectToolsetAsync();
    const adb = requireTool(tools.adb, "adb");
    await execFileP(
      adb,
      ["-s", serial, "shell", "settings", "put", "system", "screen_off_timeout", active.previousTimeoutMs],
      { encoding: "utf8", timeout: 5000 } as any,
    );
    const result = await execFileP(
      adb,
      ["-s", serial, "shell", "settings", "get", "system", "screen_off_timeout"],
      { encoding: "utf8", timeout: 3000 } as any,
    );
    const restoredTimeoutMs = String(result.stdout ?? "").trim();
    if (restoredTimeoutMs !== active.previousTimeoutMs) {
      logger.warn({
        serial,
        expectedTimeoutMs: active.previousTimeoutMs,
        restoredTimeoutMs,
      }, "[mobile-screen-state] screen timeout restore did not match the saved value");
      return false;
    } else {
      logger.info({
        serial,
        restoredTimeoutMs,
      }, "[mobile-screen-state] screen timeout lease restored");
      return true;
    }
  });
}

export type MirrorUsbStayAwakeLease = {
  previousValue: string;
  effectiveValue: string;
  verified: boolean;
  changed: boolean;
  leaseId: string;
};

type ActiveMirrorUsbStayAwakeLease = {
  previousValue: string;
  effectiveValue: string;
  verified: boolean;
  leaseIds: Set<string>;
};

const activeMirrorUsbStayAwakeLeases = new Map<string, ActiveMirrorUsbStayAwakeLease>();
const mirrorUsbStayAwakeLocks = new Map<string, Promise<void>>();
let nextMirrorUsbStayAwakeLeaseId = 0;

async function withMirrorUsbStayAwakeLock<T>(
  serial: string,
  work: () => Promise<T>,
): Promise<T> {
  const previous = mirrorUsbStayAwakeLocks.get(serial) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  mirrorUsbStayAwakeLocks.set(serial, current);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (mirrorUsbStayAwakeLocks.get(serial) === current) {
      mirrorUsbStayAwakeLocks.delete(serial);
    }
  }
}

/**
 * Keep a USB-connected phone's display awake while a manual mirror is open.
 * Android's "stay awake while plugged in" policy remains active while the
 * mirror streams, then restores the user's prior global value on final close.
 */
export async function beginMirrorUsbStayAwakeLease(
  serial: string,
): Promise<MirrorUsbStayAwakeLease> {
  return withMirrorUsbStayAwakeLock(serial, async () => {
    const tools = await detectToolsetAsync();
    const adb = requireTool(tools.adb, "adb");
    const readValue = async (): Promise<string | null> => {
      const result = await execFileP(
        adb,
        ["-s", serial, "shell", "settings", "get", "global", "stay_on_while_plugged_in"],
        { encoding: "utf8", timeout: 3000 } as any,
      );
      const value = String(result.stdout ?? "").trim();
      return /^\d+$/.test(value) ? value : null;
    };
    const writeValue = async (value: string): Promise<void> => {
      await execFileP(
        adb,
        ["-s", serial, "shell", "settings", "put", "global", "stay_on_while_plugged_in", value],
        { encoding: "utf8", timeout: 5000 } as any,
      );
    };

    const leaseId = `${serial}:mirror-usb-awake:${++nextMirrorUsbStayAwakeLeaseId}`;
    const active = activeMirrorUsbStayAwakeLeases.get(serial);
    if (active) {
      const refreshed = await revalidateActiveScreenTimeoutLease(
        active.effectiveValue,
        readValue,
        writeValue,
      );
      active.effectiveValue = refreshed.effectiveTimeoutMs ?? active.effectiveValue;
      active.verified = refreshed.verified;
      active.leaseIds.add(leaseId);
      logger.info({
        serial,
        observedValue: refreshed.observedTimeoutMs,
        effectiveValue: refreshed.effectiveTimeoutMs,
        reasserted: refreshed.reasserted,
        verified: refreshed.verified,
        leaseReferences: active.leaseIds.size,
      }, "[mobile-screen-state] mirror USB stay-awake lease refreshed");
      return {
        previousValue: active.previousValue,
        effectiveValue: active.effectiveValue,
        verified: active.verified,
        changed: active.previousValue !== active.effectiveValue,
        leaseId,
      };
    }

    const previousValue = await readValue();
    if (previousValue === null) {
      throw new Error("Cannot preserve the current stay-awake setting because Android did not return a numeric value.");
    }
    const targetValue = addUsbStayAwakeBit(previousValue);
    if (targetValue === null) {
      throw new Error("Android returned an invalid stay-awake setting.");
    }
    if (targetValue !== previousValue) {
      try {
        await writeValue(targetValue);
      } catch {
        // The read-back below determines whether Android applied the policy.
      }
    }
    const effectiveValue = await readValue();
    const verified = effectiveValue === targetValue;
    if (!verified) {
      if (targetValue !== previousValue) {
        await writeValue(previousValue).catch(() => {});
      }
      throw new Error(
        `USB stay-awake policy was not verified (expected ${targetValue}, got ${effectiveValue ?? "unreadable"}).`,
      );
    }

    activeMirrorUsbStayAwakeLeases.set(serial, {
      previousValue,
      effectiveValue: targetValue,
      verified,
      leaseIds: new Set([leaseId]),
    });
    logger.info({
      serial,
      previousValue,
      effectiveValue: targetValue,
      changed: previousValue !== targetValue,
      verified,
      leaseReferences: 1,
    }, "[mobile-screen-state] mirror USB stay-awake lease acquired");
    return {
      previousValue,
      effectiveValue: targetValue,
      verified,
      changed: previousValue !== targetValue,
      leaseId,
    };
  });
}

export async function restoreMirrorUsbStayAwakeLease(
  serial: string,
  lease: MirrorUsbStayAwakeLease,
): Promise<boolean> {
  return withMirrorUsbStayAwakeLock(serial, async () => {
    const active = activeMirrorUsbStayAwakeLeases.get(serial);
    if (!active || !active.leaseIds.delete(lease.leaseId)) return true;
    if (active.leaseIds.size > 0) {
      logger.info({
        serial,
        leaseReferences: active.leaseIds.size,
        verified: active.verified,
      }, "[mobile-screen-state] mirror USB stay-awake lease released; another mirror remains");
      return false;
    }

    activeMirrorUsbStayAwakeLeases.delete(serial);
    if (active.previousValue === active.effectiveValue) return true;

    const tools = await detectToolsetAsync();
    const adb = requireTool(tools.adb, "adb");
    await execFileP(
      adb,
      ["-s", serial, "shell", "settings", "put", "global", "stay_on_while_plugged_in", active.previousValue],
      { encoding: "utf8", timeout: 5000 } as any,
    );
    const result = await execFileP(
      adb,
      ["-s", serial, "shell", "settings", "get", "global", "stay_on_while_plugged_in"],
      { encoding: "utf8", timeout: 3000 } as any,
    );
    const restoredValue = String(result.stdout ?? "").trim();
    if (restoredValue !== active.previousValue) {
      logger.warn({
        serial,
        expectedValue: active.previousValue,
        restoredValue,
      }, "[mobile-screen-state] mirror USB stay-awake restore did not match the saved value");
      return false;
    }
    logger.info({
      serial,
      restoredValue,
    }, "[mobile-screen-state] mirror USB stay-awake lease restored");
    return true;
  });
}

export async function sleepScreen(serial: string): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "screen_off" }),
  );
}

export type KeyguardState = {
  showing: boolean | null;
  signals: string[];
};

/**
 * Read the lockscreen state without treating an ADB command's exit code as
 * proof that the screen was unlocked. OEM Android builds expose different
 * names, so retain every recognized signal for the debug log.
 */
export async function getKeyguardState(serial: string): Promise<KeyguardState> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  const result = await execFileP(
    adb,
    ["-s", serial, "shell", "dumpsys", "window", "policy"],
    { encoding: "utf8", timeout: 3000 } as any,
  );
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const signals: string[] = [];
  const values: boolean[] = [];
  const patterns: Array<[RegExp, string]> = [
    [/\bisStatusBarKeyguard=(true|false)\b/i, "isStatusBarKeyguard"],
    [/\bmShowingLockscreen=(true|false)\b/i, "mShowingLockscreen"],
    [/\bmKeyguardShowing=(true|false)\b/i, "mKeyguardShowing"],
    [/\bmShowingKeyguard=(true|false)\b/i, "mShowingKeyguard"],
  ];

  for (const [pattern, name] of patterns) {
    const match = output.match(pattern);
    if (!match) continue;
    const value = match[1].toLowerCase() === "true";
    signals.push(`${name}=${value}`);
    values.push(value);
  }

  if (values.length === 0) return { showing: null, signals };
  return {
    // Any positive keyguard signal means the lockscreen is still showing.
    showing: values.some(Boolean),
    signals,
  };
}

export function rebootDevice(serial: string): void {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const result = spawnSync(adb, ["-s", serial, "reboot"], { encoding: "utf8", timeout: 5000 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(`adb reboot failed${detail ? `: ${detail}` : ` (exit ${result.status ?? "unknown"})`}`);
  }
}

export function setBrightness(serial: string, percent: number): void {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  // Disable auto-brightness so the manual value actually sticks.
  spawnSync(adb, ["-s", serial, "shell", "settings", "put", "system", "screen_brightness_mode", "0"], { encoding: "utf8", timeout: 3000 });
  // Android brightness scale is 0–255; 50 % ≈ 128.
  const value = Math.round((Math.max(0, Math.min(100, percent)) / 100) * 255);
  spawnSync(adb, ["-s", serial, "shell", "settings", "put", "system", "screen_brightness", String(value)], { encoding: "utf8", timeout: 3000 });
}

export function getBrightness(serial: string): number {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const result = spawnSync(adb, ["-s", serial, "shell", "settings", "get", "system", "screen_brightness"], { encoding: "utf8", timeout: 3000 });
  const raw = parseInt(result.stdout?.trim() ?? "", 10);
  if (isNaN(raw)) return 50; // default if unreadable
  // Convert Android 0–255 scale back to 0–100 percent
  return Math.round((Math.max(0, Math.min(255, raw)) / 255) * 100);
}

// ── Device profile lookup table ────────────────────────────────────────────
// Maps ro.product.model → the behavioral flags that differ between OEM
// launchers. Only covers the Android system-shell surface; Instagram's own UI
// is consistent across devices and needs no profile.
//
// Adding a new device: one entry per model string (as returned by
// `adb shell getprop ro.product.model`). Two devices with the same dismiss
// direction share the same profile entry — you write it once and both work.
//
// dismissDirection: how the recents/floating-windows card strip dismisses an
//   app. 'left' = drag card off the left edge (MIUI/HyperOS floating-window
//   carousel default). 'up' = standard Android swipe-up dismiss.
const DEVICE_PROFILES: Record<string, { dismissDirection: "left" | "up" }> = {
  "Redmi 12":  { dismissDirection: "left" },
  "Redmi A5":  { dismissDirection: "up" },
};

/**
 * Returns the dismiss direction for a given model string.
 * First tries an exact key match against DEVICE_PROFILES, then falls back to
 * case-insensitive partial matching so that OEM firmware variants that report
 * a hardware code (e.g. "23097RA8S") instead of a marketing name still resolve
 * correctly. Falls back to 'left' (MIUI floating-window carousel behaviour)
 * for any model not matched — preserves existing behaviour for unknown devices.
 */
export function getModelDismissDirection(model: string): "left" | "up" {
  // Exact match first — fastest path for confirmed model strings.
  if (DEVICE_PROFILES[model]) return DEVICE_PROFILES[model].dismissDirection;
  // Case-insensitive partial match for known device families whose
  // ro.product.model may differ from the marketing name on some firmware.
  const m = model.toLowerCase();
  if (m.includes("redmi a5")) return "up";
  // Redmi A5 hardware model codes (23097RA8S = international, 23116PN5BI = India)
  if (/^2309[0-9]ra/i.test(model) || /^2311[0-9]pn/i.test(model)) return "up";
  return "left";
}

/**
 * Reads ro.product.model from the device (single synchronous getprop call).
 * Used at automation-cycle call sites where the full DeviceProps have not
 * already been fetched.
 */
export function getDeviceModel(serial: string): string {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const r = spawnSync(adb, ["-s", serial, "shell", "getprop", "ro.product.model"], { encoding: "utf8", timeout: 4000 });
  return (r.stdout || "").trim().replace(/^\[|\]$/g, "") || "Unknown";
}

export async function getDeviceModelAsync(serial: string): Promise<string> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  const result = await execFileP(
    adb,
    ["-s", serial, "shell", "getprop", "ro.product.model"],
    { encoding: "utf8", timeout: 4000 },
  );
  return String(result.stdout ?? "").trim().replace(/^\[|\]$/g, "") || "Unknown";
}

export async function openRecentApps(serial: string): Promise<void> {
  await keyevent(serial, 187); // KEYCODE_APP_SWITCH
}

/**
 * Parses distinct text/content-desc labels in the card-title band. Complete
 * node attributes are inspected so attribute order cannot hide a label. The
 * Xiaomi floating-windows carousel shows up to two card labels side by side;
 * the returned x-sorted list is both the visible count and the safe swipe
 * bound. A fresh list is required after every dismissal before another swipe.
 */
function _findLabelsInBand(
  xml: string,
  refY: number,
  bandPx: number,
  screenWidth: number,
): Array<{ x: number; y: number; swipeY: number | null; label: string }> {
  const labels: Array<{ x: number; y: number; swipeY: number | null; label: string }> = [];
  const cardBounds: Array<{ left: number; top: number; right: number; bottom: number }> = [];
  const nodeRe = /<node\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const resourceId = attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    if (resourceId.toLowerCase().includes("task_view_thumbnail")) {
      cardBounds.push({
        left: Number(bounds[1]),
        top: Number(bounds[2]),
        right: Number(bounds[3]),
        bottom: Number(bounds[4]),
      });
    }
    const text = attrs.match(/\btext="([^"]*)"/i)?.[1]?.trim() ?? "";
    const desc = attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1]?.trim() ?? "";
    const label = text || desc;
    if (!label) continue;
    const x = Math.floor((Number(bounds[1]) + Number(bounds[3])) / 2);
    const y = Math.floor((Number(bounds[2]) + Number(bounds[4])) / 2);
    if (Math.abs(y - refY) > bandPx) continue;

    // A card title can be repeated by nested accessibility nodes. Collapse
    // labels with nearly identical x centers so one card counts only once.
    const duplicateX = Math.max(24, Math.round(screenWidth * 0.06));
    const existing = labels.find(item => Math.abs(item.x - x) <= duplicateX);
    if (existing) {
      if (label.length < existing.label.length) existing.label = label;
      continue;
    }
    const card = cardBounds.find(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
    labels.push({
      x,
      y,
      swipeY: card ? Math.floor((card.top + card.bottom) / 2) : null,
      label,
    });
  }
  return labels.sort((a, b) => a.x - b.x);
}

/**
 * Closes Instagram the way a person would: open the recent-apps switcher,
 * then drag its card from the thumbnail center off the LEFT edge to dismiss it —
 * deliberately a real gesture rather than `am force-stop`, per user
 * instruction, so the automation cycle behaves like someone actually using
 * the phone rather than a script killing a process in the background.
 *
 * Root-cause fix (Jul 2026): this device's recents screen is a Xiaomi
 * "floating windows" card carousel (confirmed via screenshot), NOT stock
 * Android recents. The previous implementation swiped the Instagram card
 * UPWARD, which is the stock-Android dismiss gesture and does nothing on
 * this launcher — Instagram stayed running every time and the code always
 * fell through to a force-stop. The user's own description of the real
 * gesture: with a single app open, tap-hold-drag it left from centre; with
 * more than one app open, the strip shows two cards at a time and you keep
 * dragging the LEFT-MOST card further left until each is gone in turn.
 */
type RecordedAppCloseGestureMacro = {
  swipes: Array<{ x1: number; y1: number; x2: number; y2: number; durationMs: number }>;
};

async function replayRecordedAppCloseGestureMacro(
  serial: string,
  macro?: RecordedAppCloseGestureMacro,
): Promise<number> {
  const swipes = Array.isArray(macro?.swipes) ? macro.swipes.slice(0, 2) : [];
  if (swipes.length === 0) return 0;
  const { w, h } = getScreenSize(serial);
  const pixel = (value: number, size: number) =>
    Math.max(0, Math.min(size - 1, Math.round(value * (size - 1))));
  for (let index = 0; index < swipes.length; index++) {
    const step = swipes[index];
    const durationMs = Math.max(1, Math.min(30_000, Math.round(step.durationMs)));
    try {
      // Gesture duration is how long the finger moves, not how long the
      // UiAutomator2 RPC may take to return. Keep the standard request deadline
      // instead of killing a valid gesture after the old 5-second minimum.
      await runWithDeviceInputGate(serial, () =>
        runUiautomator2Input(serial, {
          action: "swipe",
          x1: pixel(step.x1, w),
          y1: pixel(step.y1, h),
          x2: pixel(step.x2, w),
          y2: pixel(step.y2, h),
          durationMs,
        }),
      );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Recorded app-close swipe ${index + 1}/${swipes.length} failed ` +
        `(serial=${serial}, gesture=${durationMs}ms): ${detail}`,
      );
    }
    if (index < swipes.length - 1) await _sleep(650);
  }
  return swipes.length;
}

export async function closeInstagramViaRecents(
  serial: string,
  dismissDirection: "left" | "up" | "custom" = "left",
  onLog?: (msg: string) => void,
  swipeGesture?: {
    x1: number; y1: number; x2: number; y2: number;
    durationMinMs: number; durationMaxMs: number;
    jitterX: number; jitterY: number;
    startJitterMinY?: number; startJitterMaxY?: number;
    pauseMinMs?: number; pauseMaxMs?: number;
    settleMinMs?: number; settleMaxMs?: number;
  },
  appPackage = "com.instagram.android",
  appLabel = "Instagram",
  customGestureMacro?: RecordedAppCloseGestureMacro,
): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { w, h } = getScreenSize(serial);
  const log = (m: string) => { onLog?.(m); console.log(`[androidManager] ${m}`); };
  const profileHorizontalDismiss = async (cardX: number, cardY: number): Promise<{ toX: number; durationMs: number }> => {
    if (!swipeGesture) throw new Error("Swipe Gesture Profile is required for horizontal app close");
    const profileTravel = Math.max(1, Math.abs(swipeGesture.y2 - swipeGesture.y1));
    const minDuration = Math.max(1, Math.min(swipeGesture.durationMinMs, swipeGesture.durationMaxMs));
    const maxDuration = Math.max(minDuration, Math.max(swipeGesture.durationMinMs, swipeGesture.durationMaxMs));
    const durationMs = Math.round(minDuration + Math.random() * (maxDuration - minDuration));
    const jitterX = Math.round((Math.random() * 2 - 1) * (Number.isFinite(swipeGesture.jitterY) ? swipeGesture.jitterY : 0));
    const startJitter = Math.round(
      (swipeGesture.startJitterMinY ?? 0) +
      Math.random() * Math.max(0, (swipeGesture.startJitterMaxY ?? 0) - (swipeGesture.startJitterMinY ?? 0)),
    );
    const startX = Math.max(0, Math.min(w - 1, Math.round(cardX + jitterX)));
    const startY = Math.max(0, Math.min(h - 1, Math.round(cardY + startJitter)));
    const toX = Math.max(0, Math.min(w - 1, Math.round(startX - profileTravel)));
    const pauseMin = Math.max(0, Math.min(swipeGesture.pauseMinMs ?? 0, swipeGesture.pauseMaxMs ?? 0));
    const pauseMax = Math.max(pauseMin, swipeGesture.pauseMaxMs ?? pauseMin);
    const settleMin = Math.max(0, Math.min(swipeGesture.settleMinMs ?? 0, swipeGesture.settleMaxMs ?? 0));
    const settleMax = Math.max(settleMin, swipeGesture.settleMaxMs ?? settleMin);
    if (pauseMax > 0) await new Promise(resolve => setTimeout(resolve, Math.round(pauseMin + Math.random() * (pauseMax - pauseMin))));
    await swipe(serial, startX, startY, toX, startY, durationMs, false);
    if (settleMax > 0) await new Promise(resolve => setTimeout(resolve, Math.round(settleMin + Math.random() * (settleMax - settleMin))));
    return { toX, durationMs };
  };
  const profileVerticalDismiss = async (): Promise<{ from: [number, number]; to: [number, number]; durationMs: number }> => {
    if (!swipeGesture) throw new Error("Swipe Gesture Profile is required for vertical app close");
    const clamp = (value: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(value)));
    const minDuration = Math.max(1, Math.min(swipeGesture.durationMinMs, swipeGesture.durationMaxMs));
    const maxDuration = Math.max(minDuration, Math.max(swipeGesture.durationMinMs, swipeGesture.durationMaxMs));
    const durationMs = Math.round(minDuration + Math.random() * (maxDuration - minDuration));
    const dx = Math.round((Math.random() * 2 - 1) * (Number.isFinite(swipeGesture.jitterX) ? swipeGesture.jitterX : 0));
    const startJitterMin = swipeGesture.startJitterMinY ?? 0;
    const startJitterMax = Math.max(startJitterMin, swipeGesture.startJitterMaxY ?? startJitterMin);
    const startJitter = Math.round(startJitterMin + Math.random() * (startJitterMax - startJitterMin));
    const endJitter = Math.round((Math.random() * 2 - 1) * (Number.isFinite(swipeGesture.jitterY) ? swipeGesture.jitterY : 0));
    const from: [number, number] = [
      clamp(swipeGesture.x1 + dx, w),
      clamp(swipeGesture.y1 + startJitter, h),
    ];
    const to: [number, number] = [
      clamp(swipeGesture.x2 + dx, w),
      clamp(swipeGesture.y2 + endJitter, h),
    ];
    const pauseMin = Math.max(0, Math.min(swipeGesture.pauseMinMs ?? 0, swipeGesture.pauseMaxMs ?? 0));
    const pauseMax = Math.max(pauseMin, swipeGesture.pauseMaxMs ?? pauseMin);
    const settleMin = Math.max(0, Math.min(swipeGesture.settleMinMs ?? 0, swipeGesture.settleMaxMs ?? 0));
    const settleMax = Math.max(settleMin, swipeGesture.settleMaxMs ?? settleMin);
    if (pauseMax > 0) await new Promise(resolve => setTimeout(resolve, Math.round(pauseMin + Math.random() * (pauseMax - pauseMin))));
    await swipe(serial, from[0], from[1], to[0], to[1], durationMs, false);
    if (settleMax > 0) await new Promise(resolve => setTimeout(resolve, Math.round(settleMin + Math.random() * (settleMax - settleMin))));
    return { from, to, durationMs };
  };
  const pidof = () => {
    const r = spawnSync(adb, ["-s", serial, "shell", "pidof", appPackage], { encoding: "utf8", timeout: 3000 });
    return (r.stdout ?? "").trim().length > 0;
  };

  await openRecentApps(serial);
  await new Promise(r => setTimeout(r, 1200)); // wait for MIUI/OEM overview animation to settle

  const readVisibleCards = async () => {
    const xml = await _uiDump(adb, serial);
    const appCard = xml ? _findElem(xml, appLabel) : null;
    const labels = appCard ? _findLabelsInBand(xml, appCard.y, 120, w) : [];
    const targetVisible = labels.some(item => item.label.toLowerCase().includes(appLabel.toLowerCase()));
    return { labels, targetVisible };
  };

  let method = "no recents gesture attempted";
  let attemptsRun = 0;
  let cardState = dismissDirection === "custom"
    ? { labels: [] as Awaited<ReturnType<typeof readVisibleCards>>["labels"], targetVisible: false }
    : await readVisibleCards();
  // Never use pidof as a proxy for visible recents cards: Android can keep an
  // app process alive after its card is dismissed. Built-in directional
  // gestures require a live target-card label; a custom macro is an explicit
  // user-recorded path and replays its saved swipes without label detection.
  if (!pidof()) {
    method = `${appLabel} already gone before recents swipe`;
  } else if (dismissDirection === "custom") {
    attemptsRun = await replayRecordedAppCloseGestureMacro(serial, customGestureMacro);
    method = attemptsRun > 0
      ? `replayed ${attemptsRun} recorded app-close swipe(s)`
      : "custom gesture selected but no recorded swipes are saved";
    if (attemptsRun > 0) {
      await new Promise(r => setTimeout(r, 700));
      cardState = await readVisibleCards();
    }
  } else if (!cardState.targetVisible || cardState.labels.length === 0) {
    method = `no accessible ${appLabel} card/count found (${cardState.labels.length} visible card labels); skipped recents swipes`;
  } else {
    const initialVisibleCardCount = cardState.labels.length;
    let previousCount = initialVisibleCardCount;
    method = `${initialVisibleCardCount} visible recents card label(s) detected`;
    for (let attempt = 1; attempt <= initialVisibleCardCount; attempt++) {
      if (!cardState.targetVisible || cardState.labels.length === 0) break;
      const card = cardState.labels[0];
      attemptsRun = attempt;
      if (dismissDirection === "up") {
        const vertical = await profileVerticalDismiss();
        method = `attempt ${attempt}/${initialVisibleCardCount}: swiped visible card from (${vertical.from[0]},${vertical.from[1]}) to (${vertical.to[0]},${vertical.to[1]})`;
      } else {
        if (card.swipeY == null) {
          method = `attempt ${attempt}/${initialVisibleCardCount}: could not locate the thumbnail center for leftmost card "${card.label}"; skipped gesture`;
          break;
        }
        const horizontal = await profileHorizontalDismiss(card.x, card.swipeY);
        method = `attempt ${attempt}/${initialVisibleCardCount}: swiped leftmost visible card "${card.label}" from its thumbnail center (${card.x},${card.swipeY}) to (${horizontal.toX},${card.swipeY})`;
      }

      await new Promise(r => setTimeout(r, 700));
      const nextState = await readVisibleCards();
      cardState = nextState;
      if (!nextState.targetVisible) {
        method += ` — ${appLabel} card no longer visible`;
        break;
      }
      if (nextState.labels.length >= previousCount) {
        method += ` — visible card count did not decrease (${previousCount} → ${nextState.labels.length}); stopped`;
        break;
      }
      previousCount = nextState.labels.length;
    }
  }

  const runningNow = pidof();
  log(`[close-${appLabel.toLowerCase()}] observed ${cardState.labels.length} card label(s); ${attemptsRun} swipe(s): ${method} — ${appLabel} ${runningNow ? "still running" : "closed ✓"}`);

  // Card-dismiss gestures aren't consistent across OEM launchers/Android
  // versions — a "closed completely" requirement can't rely on the gesture
  // alone landing right every time. Verify Instagram is no longer a running
  // process and, if every drag attempt missed, fall back to a clean
  // force-stop so the app is guaranteed closed before the cycle moves on.
  if (runningNow) {
    log(`[close-${appLabel.toLowerCase()}] still running after all recents-drag attempts — falling back to force-stop`);
    spawnSync(adb, ["-s", serial, "shell", "am", "force-stop", appPackage], {
      encoding: "utf8",
      timeout: 5000,
    });
  } else {
    log(`[close-${appLabel.toLowerCase()}] confirmed closed`);
  }
}

/**
 * Toggles airplane mode via the connectivity service directly rather than
 * tapping a quick-settings tile — tile position varies by device/OEM and
 * Android version, so a blind coordinate tap isn't reliable across the
 * range of phones this tool targets.
 *
 * A zero exit status from `cmd connectivity` is not proof that the phone
 * changed state: some OEM builds accept the command but leave the global
 * setting untouched. Always verify the setting, then apply the legacy
 * settings+broadcast fallback when necessary. The caller only gets success
 * after the device reports the requested state.
 */
export async function setAirplaneMode(serial: string, enable: boolean): Promise<void> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  const expected = enable;
  const want = enable ? "enable" : "disable";

  const readState = async (): Promise<boolean | null> => {
    try {
      const result = await execFileP(
        adb,
        ["-s", serial, "shell", "settings", "get", "global", "airplane_mode_on"],
        { encoding: "utf8", timeout: 3000 } as any,
      );
      const value = String(result.stdout ?? "").trim().toLowerCase();
      if (value === "1" || value === "true") return true;
      if (value === "0" || value === "false") return false;
    } catch {
      // A transient ADB read failure is retried by waitForState.
    }
    return null;
  };

  const waitForState = async (timeoutMs = 3000): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await readState() === expected) return true;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return (await readState()) === expected;
  };

  const command = spawnSync(
    adb,
    ["-s", serial, "shell", "cmd", "connectivity", "airplane-mode", want],
    { encoding: "utf8", timeout: 5000 },
  );
  const commandOutput = `${command.stdout ?? ""}${command.stderr ?? ""}`;
  const commandAccepted =
    command.status === 0 && !/error|exception|unknown command/i.test(commandOutput);
  if (commandAccepted && await waitForState()) return;

  // Fallback for older Android builds and OEM builds where cmd connectivity
  // exits successfully without changing the global airplane-mode state.
  const setting = spawnSync(
    adb,
    ["-s", serial, "shell", "settings", "put", "global", "airplane_mode_on", enable ? "1" : "0"],
    { encoding: "utf8", timeout: 5000 },
  );
  const broadcast = spawnSync(
    adb,
    [
      "-s", serial, "shell", "am", "broadcast",
      "-a", "android.intent.action.AIRPLANE_MODE",
      "--ez", "state", enable ? "true" : "false",
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  const fallbackOutput = `${setting.stdout ?? ""}${setting.stderr ?? ""}${broadcast.stdout ?? ""}${broadcast.stderr ?? ""}`;
  if (setting.status !== 0 || broadcast.status !== 0 || /error|exception|unknown command/i.test(fallbackOutput)) {
    logger.warn(
      { serial, enable, commandStatus: command.status, settingStatus: setting.status, broadcastStatus: broadcast.status, commandOutput, fallbackOutput },
      "[android-network] airplane-mode command reported an error",
    );
  }

  if (!(await waitForState())) {
    const actual = await readState();
    throw new Error(
      `Airplane mode ${enable ? "enable" : "disable"} was not verified ` +
      `(reported=${actual === null ? "unknown" : actual ? "on" : "off"})`,
    );
  }
}

export async function swipeUpFromBottom(serial: string): Promise<void> {
  const { w, h } = getScreenSize(serial);
  const x = Math.round(w / 2);
  const y1 = Math.round(h * 0.90);
  const y2 = Math.round(h * 0.50);
  const durationMs = 50 + Math.round(Math.random() * 50);
  logger.info({
    serial,
    requestedFrom: [x, y1],
    requestedTo: [x, y2],
    dispatchedFrom: [x, y1],
    dispatchedTo: [x, y2],
    durationMs,
    path: "unlock-fast-bottom-to-middle",
  }, "[mobile-input] unlock swipe dispatched");
  await runInputShell(
    serial,
    ["swipe", String(x), String(y1), String(x), String(y2), String(durationMs)],
    "unlock swipe",
  );
  logger.info({
    serial,
    executedFrom: [x, y1],
    executedTo: [x, y2],
    durationMs,
    completed: true,
    path: "unlock-fast-bottom-to-middle",
  }, "[mobile-execution] unlock swipe command completed");
}

/**
 * Dispatch the device's configured My Device swipe profile against Android's
 * keyguard after an explicit wake. The caller resolves the profile path and
 * timing; this function keeps touchscreen dispatch and keyguard diagnostics.
 */
export async function unlockScreen(
  serial: string,
  gesture: { x1: number; y1: number; x2: number; y2: number; durationMs: number },
): Promise<void> {
  const values = [gesture.x1, gesture.y1, gesture.x2, gesture.y2, gesture.durationMs];
  if (!values.every(Number.isFinite) || gesture.durationMs <= 0) {
    throw new Error("My Device Swipe Gesture Profile has an invalid unlock path");
  }
  const x1 = Math.round(gesture.x1);
  const y1 = Math.round(gesture.y1);
  const x2 = Math.round(gesture.x2);
  const y2 = Math.round(gesture.y2);
  const durationMs = Math.max(1, Math.round(gesture.durationMs));

  const keyguardBefore = await getKeyguardState(serial).catch(() => null);
  logger.info({
    serial,
    keyguardBefore,
    requestedFrom: [gesture.x1, gesture.y1],
    requestedTo: [gesture.x2, gesture.y2],
    dispatchedFrom: [x1, y1],
    dispatchedTo: [x2, y2],
    durationMs,
    source: "touchscreen",
    path: "my-device-swipe-profile",
  }, "[mobile-input] keyguard unlock swipe dispatched");

  await runInputShell(
    serial,
    [
      "touchscreen",
      "swipe",
      String(x1),
      String(y1),
      String(x2),
      String(y2),
      String(durationMs),
    ],
    "keyguard unlock swipe",
  );

  const keyguardAfter = await getKeyguardState(serial).catch(() => null);
  logger.info({
    serial,
    keyguardBefore,
    keyguardAfter,
    executedFrom: [x1, y1],
    executedTo: [x2, y2],
    durationMs,
    completed: true,
    path: "my-device-swipe-profile",
  }, `[mobile-execution] keyguard unlock swipe command completed serial=${serial} keyguardBefore=${JSON.stringify(keyguardBefore)} keyguardAfter=${JSON.stringify(keyguardAfter)} durationMs=${durationMs}`);
}

/** Dismiss an Instagram story/highlight viewer with the inverse gesture. */
export async function swipeDownToCloseStory(serial: string): Promise<void> {
  const { w, h } = getScreenSize(serial);
  const x = Math.round(w / 2);
  await swipe(serial, x, Math.round(h * 0.35), x, Math.round(h * 0.92), 300);
}

export function startScrcpy(serial: string, opts: { windowTitle?: string; maxSize?: number } = {}): { pid: number } {
  const tools = detectToolset();
  const scrcpy = requireTool(tools.scrcpy, "scrcpy");
  if (runningScrcpy.has(serial)) {
    return { pid: runningScrcpy.get(serial)!.pid ?? 0 };
  }
  const args = ["-s", serial, "--always-on-top"];
  if (opts.windowTitle) args.push("--window-title", opts.windowTitle);
  if (opts.maxSize) args.push("--max-size", String(opts.maxSize));
  const child = spawn(scrcpy, args, { detached: false, stdio: ["ignore", "pipe", "pipe"] });
  child.on("exit", () => runningScrcpy.delete(serial));
  runningScrcpy.set(serial, child);
  return { pid: child.pid ?? 0 };
}

export function stopScrcpy(serial: string): void {
  const child = runningScrcpy.get(serial);
  if (child) { try { child.kill(); } catch { /* ignore */ } runningScrcpy.delete(serial); }
}

/** Presses the hardware/virtual BACK key — used to recover when a scripted
 * tap accidentally navigated out of the app it was supposed to stay in. */
export async function pressBack(serial: string): Promise<void> {
  await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "back");
}

/**
 * Small, cheap foreground snapshot for correlating automation inputs with
 * unexpected app/launcher transitions. This deliberately records only window
 * identity and screen power state, not the full dumpsys payload.
 */
export async function getForegroundSnapshot(serial: string): Promise<InstagramForegroundSnapshot> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  try {
    const [windowResult, powerResult, activityResult] = await Promise.all([
      execFileP(adb, ["-s", serial, "shell", "dumpsys", "window", "windows"], {
        encoding: "utf8",
        timeout: 3000,
      } as any),
      execFileP(adb, ["-s", serial, "shell", "dumpsys", "power"], {
        encoding: "utf8",
        timeout: 3000,
      } as any),
      // MIUI/Android builds can omit mCurrentFocus and mFocusedApp from the
      // window dump even while dumpsys activity still exposes the resumed
      // activity. Keep this as a separate fallback source rather than
      // inferring foreground state from a stale window record.
      execFileP(adb, ["-s", serial, "shell", "dumpsys", "activity", "activities"], {
        encoding: "utf8",
        timeout: 3000,
      } as any),
    ]);
    const windowText = `${windowResult.stdout ?? ""}\n${windowResult.stderr ?? ""}`;
    const powerText = `${powerResult.stdout ?? ""}\n${powerResult.stderr ?? ""}`;
    const activityText = `${activityResult.stdout ?? ""}\n${activityResult.stderr ?? ""}`;
    const firstMatch = (patterns: RegExp[]): string | null => {
      for (const pattern of patterns) {
        const match = windowText.match(pattern);
        if (match?.[1]) return match[1].trim();
      }
      return null;
    };
    const lineMatching = (text: string, pattern: RegExp): string => (
      text.split(/\r?\n/).find(line => pattern.test(line)) ?? ""
    );
    const componentFromLine = (line: string): string | null => {
      // Handles both `u0 com.instagram.android/.activity.Main` and
      // `com.instagram.android/.activity.Main` forms used by Android/MIUI.
      const match = line.match(/\b(?:u\d+\s+)?([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+\/[^\s}\]]+)/);
      return match?.[1]?.trim() ?? null;
    };
    const packageFromLine = (line: string): string | null => {
      const component = componentFromLine(line);
      return component?.split("/", 1)[0] ?? null;
    };
    const currentFocusLine = lineMatching(windowText, /mCurrentFocus\s*=/i);
    const focusedAppLine = lineMatching(windowText, /mFocusedApp\s*=/i);
    const resumedActivityLine = lineMatching(
      activityText,
      /(?:topResumedActivity|mResumedActivity|ResumedActivity)\s*[:=]/i,
    );
    const resumedLine = resumedActivityLine || lineMatching(activityText, /ActivityRecord\{/i);
    const focusedWindowFallback = componentFromLine(currentFocusLine);
    const focusedAppFallback = packageFromLine(focusedAppLine) ?? packageFromLine(resumedLine);
    const topResumedFallback = componentFromLine(resumedLine);
    const snapshot = {
      focusedWindow: firstMatch([
        /mCurrentFocus=Window\{[^}]*\s([^}\s]+)\}/,
        /mCurrentFocus=([^\n]+)/,
      ]) ?? focusedWindowFallback,
      focusedApp: firstMatch([
        /mFocusedApp=ActivityRecord\{[^}]*\s([^}\s]+)\}/,
        /mFocusedApp=([^\n]+)/,
      ]) ?? focusedAppFallback,
      topResumedActivity: firstMatch([
        /topResumedActivity=ActivityRecord\{[^}]*\s([^}\s]+)\}/,
        /mResumedActivity: ActivityRecord\{[^}]*\s([^}\s]+)\}/,
      ]) ?? topResumedFallback,
      screenOn: /Display Power: state=ON|mScreenOn=true|DisplayPowerController.*state=ON|mWakefulness=(?:Awake|Dreaming)/i.test(powerText)
        ? true
        : /Display Power: state=OFF|mScreenOn=false|DisplayPowerController.*state=OFF|mWakefulness=(?:Asleep|Dozing)/i.test(powerText)
          ? false
          : null,
    };
    logger.info({ serial, ...snapshot }, "[mobile-screen] foreground snapshot");
    return snapshot;
  } catch (error: any) {
    logger.warn({ serial, error: error?.message ?? String(error) }, "[mobile-screen] foreground snapshot failed");
    return { focusedWindow: null, focusedApp: null, topResumedActivity: null, screenOn: null };
  }
}

/**
 * Reports whether the soft keyboard (IME) is currently visible. Used as a
 * safety net after tapping a pixel-detected icon (e.g. story Like/Share):
 * a coordinate that lands on the reply/comment text field instead of the
 * intended icon opens the keyboard, which is an unambiguous, cheap-to-check
 * signal that the tap hit the wrong control — even when we can't otherwise
 * tell icon glyphs apart from nearby placeholder text pixels. Checks two
 * dumpsys fields across Android versions (`mInputShown` on most builds,
 * `mIsInputViewShown` on some OEM skins) so it doesn't silently miss on
 * either.
 */
export async function isKeyboardShown(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  try {
    const { stdout } = await execFileP(
      adb,
      ["-s", serial, "shell", "dumpsys", "input_method"],
      { encoding: "utf8", timeout: 4000, maxBuffer: 2 * 1024 * 1024 } as any,
    );
    const out = String(stdout ?? "");
    return /mInputShown=true/.test(out) || /mIsInputViewShown=true/.test(out);
  } catch {
    return false;
  }
}

export async function getInstagramSignupHint(serial: string): Promise<{ currentActivity: string | null }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const r = spawnSync(adb, ["-s", serial, "shell", "dumpsys", "activity", "activities"], { encoding: "utf8", timeout: 5000 });
  const m = (r.stdout || "").match(/mResumedActivity:.*?\{[^}]*\s([^/]+\/[^\s}]+)/);
  return { currentActivity: m ? m[1] : null };
}

/**
 * Returns the package name currently in the foreground (e.g.
 * "com.instagram.android", "com.android.chrome"), or null if it can't be
 * determined. Used to detect when an automated tap accidentally navigated
 * away from Instagram — e.g. a double-tap-to-like landing on a sponsored
 * post's CTA button ("Shop Now" / "Install Now"), which opens a browser or
 * the Play Store and leaves every subsequent scripted tap hitting the wrong
 * app for the rest of the cycle.
 */
export async function getForegroundPackage(serial: string): Promise<string | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const r = spawnSync(adb, ["-s", serial, "shell", "dumpsys", "activity", "activities"], { encoding: "utf8", timeout: 5000 });
  const output = r.stdout || "";
  // dumpsys activity output contains several ActivityRecord lines on modern
  // Android/MIUI builds. The old greedy expression could start matching in
  // one record and finish in mLastPausedActivity, returning garbage such as
  // `t103} mLastPausedActivity: ActivityRecord{... com.instagram.android`.
  // Only accept the package token immediately after the user id in the
  // resumed/top-resumed activity record, and validate it as a package name.
  const packagePattern = /(?:mResumedActivity|topResumedActivity):[\s\S]*?\bu\d+\s+([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)\//;
  const m = output.match(packagePattern);
  const pkg = m?.[1] ?? null;
  return pkg && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(pkg) ? pkg : null;
}

/**
 * Returns true if the device display is currently on, false if off/asleep,
 * or null if it can't be determined. Used to explain (and fix) the "first
 * video connect lags ~5s, retry is instant" symptom: if the display is
 * still off when the mirror starts, screenrecord can't grab a frame until
 * the physical panel/compositor actually powers on, which is where the
 * delay comes from — not from a stale process.
 */
export async function isScreenOn(serial: string): Promise<boolean | null> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  let stdout = "";
  try {
    const result = await execFileP(adb, ["-s", serial, "shell", "dumpsys", "power"], {
      encoding: "utf8",
      timeout: 5000,
    } as any);
    stdout = String(result.stdout ?? "");
  } catch (error: any) {
    // spawnSync used to expose stdout even when dumpsys exited unsuccessfully;
    // retain that behavior while keeping the request path non-blocking.
    stdout = String(error?.stdout ?? "");
  }
  const m = stdout.match(/mWakefulness=(\w+)/) || stdout.match(/mScreenOn=(\w+)/) || stdout.match(/Display Power: state=(\w+)/i);
  if (!m) return null;
  const v = m[1].toLowerCase();
  if (v === "awake" || v === "true" || v === "on") return true;
  if (v === "asleep" || v === "false" || v === "off" || v === "dozing") return false;
  return null;
}

/**
 * Wakes the display and blocks (polling, up to `timeoutMs`) until
 * `isScreenOn` reports true, so a caller can be certain a fresh
 * screenrecord invocation will actually have frames to encode instead of
 * racing the panel/compositor power-on. No-op (returns immediately) if the
 * screen is already on.
 */
const ensureScreenOnInFlight = new Map<string, Promise<void>>();

export async function ensureScreenOn(serial: string, timeoutMs = 2500): Promise<void> {
  let inFlight = ensureScreenOnInFlight.get(serial);
  if (!inFlight) {
    inFlight = (async () => {
      const already = await isScreenOn(serial);
      if (already === true) return;
      await wakeScreen(serial);
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const on = await isScreenOn(serial);
        if (on === true || on === null) return; // null = can't tell, don't block forever
        await new Promise(r => setTimeout(r, 150));
      }
    })();
    ensureScreenOnInFlight.set(serial, inFlight);
  }
  try {
    await inFlight;
  } finally {
    if (ensureScreenOnInFlight.get(serial) === inFlight) {
      ensureScreenOnInFlight.delete(serial);
    }
  }
}

/**
 * Finds Instagram's Like button for the post currently on screen via the
 * accessibility tree (uiautomator dump) and returns its real on-screen
 * centre point, or null if no such button is visible right now (e.g. the
 * feed item under the cursor is a Reel/ad card that doesn't expose a
 * standard Like control, or the dump caught a mid-scroll transition).
 *
 * This replaces guessing "roughly where the post's like target should be"
 * from a fixed vertical offset — feed items vary in height (single photo
 * vs. carousel vs. embedded Reel suggestion vs. ad), so a fixed-offset
 * double-tap was landing on whatever happened to be there, including a
 * Reel thumbnail or an ad's CTA, instead of the like button.
 */
export async function findLikeButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial);
  if (!xml) return null;
  const like = _findCentermostLikeNode(xml);
  return like ? { x: like.x, y: like.y } : null;
}

/**
 * Android's RecyclerView-backed feed keeps the adapter rows immediately
 * above/below the visible viewport alive in the view hierarchy (for smooth
 * scroll recycling), so `uiautomator dump` can legitimately contain MORE
 * THAN ONE `content-desc="Like"` node at once — one for the post that's
 * mostly scrolled past, one for the post the user is actually looking at,
 * sometimes a third for a card only a few px into view. Taking the FIRST
 * regex match (old behaviour) picked whichever happened to appear first in
 * document order, which is not necessarily the post on screen — a comment
 * card, a Reel's reply/reaction bar, or another unrelated post could then
 * get swept into that wrong Like button's "same row" scan (see
 * findFeedActionIcons) and get tapped instead of Like. Selecting the Like
 * node whose Y is closest to the screen's vertical centre reliably picks
 * the post the user (and any human-like jitter tap) is actually looking
 * at, since that's what's centred in the viewport after a scroll settles.
 */
function _findCentermostLikeNode(xml: string, screenH: number): { x: number; y: number } | null {
  // Primary: resource-id lookup — handles builds where content-desc="Like"
  // is absent (stripped by the device/IG build). No MAX_DIST filter is
  // applied here because resource-id "row_feed_button_like" is unique: there
  // is exactly one Like button per feed post and the rid never appears on
  // any other element, so the first match is always the correct node
  // regardless of its y-position in the a11y layout space.
  const ridLike = _findByResId(xml, ":id/row_feed_button_like");
  if (ridLike) return ridLike;

  // Fallback: content-desc="Like" closest to screen centre + MAX_DIST guard.
  // Exact, whole-word "Like" only — content-desc="Unlike" (already-liked
  // posts) must never match, or a jitter tap could accidentally unlike.
  const re = /content-desc="Like"[^>]*bounds="(\[\d+,\d+\]\[\d+,\d+\])"/g;
  // Use the caller-supplied real screen height (from adb wm size) rather than
  // _getScreenSize(xml), which falls back to h=900 when the XML root bounds
  // don't match [0,0][W,H].  With h=900, centerY=450 — a Like node near the
  // top of the screen (y≈276) wins over the real action bar (y≈1900) because
  // 276 is only 174px from 450 while 1900 is 1450px away.  The correct center
  // for a 2460px tall device is 1230; from there the real bar at y≈975+ is
  // always 255px or less away while any header element at y≈276 is 954px away,
  // so the correct node wins without needing an additional hard floor.
  // NOTE: no hard y floor is applied here.  The first post's action bar can
  // legitimately sit at y < 40% of screen height when the post image is small
  // (landscape/news post) — a fixed floor at 40% falsely rejects it.
  const centerY = screenH / 2;
  // If the closest Like node is more than 38 % of screen height from centre,
  // no real feed-post action bar is in the visible viewport — the node belongs
  // to a post recycled above/below the screen.  Return null so callers skip
  // all actions rather than tapping an off-screen node blind.
  const MAX_DIST = screenH * 0.38;
  let best: { x: number; y: number } | null = null;
  let bestDist = Infinity;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const c = _parseCenter(m[1]);
    if (!c) continue;
    const dist = Math.abs(c.y - centerY);
    if (dist < bestDist) { bestDist = dist; best = c; }
  }
  return bestDist <= MAX_DIST ? best : null;
}

export interface FeedActionIcons {
  like: { x: number; y: number };
  comment: { x: number; y: number } | null;
  shareFeed: { x: number; y: number } | null; // repost / share-to-feed (double-arrow icon)
  shareDm: { x: number; y: number } | null;   // send / share-via-DM (paper-plane icon)
  save: { x: number; y: number } | null;       // bookmark / ribbon (row_feed_button_save)
  /** True when the Like button resolved to "Unlike" — post is already liked.
   *  Callers must skip the like tap to avoid accidental unlike, but MUST still
   *  continue with ShareFeed/ShareDM actions — the icon row is fully present. */
  alreadyLiked?: boolean;
}

export interface FeedActionScanOptions {
  strictViewFeed?: boolean;
  /** Reuse a caller's complete live dump when it already has one. */
  uiXml?: string;
}

function _isSponsoredViewFeedXml(xml: string): boolean {
  // Match exact accessibility values so normal words such as "Add" or
  // "Adidas" do not get treated as ads.
  const explicitAdMarker =
    xml.includes('text="Ad"') || xml.includes('content-desc="Ad"') ||
    xml.includes('text="Sponsored"') || xml.includes('content-desc="Sponsored"') ||
    xml.includes('text="Advert"') || xml.includes('content-desc="Advert"');
  if (explicitAdMarker) return true;

  // Sponsored cards commonly expose a CTA Button even when the explicit
  // "Sponsored" label is omitted from the accessibility dump. Parse each
  // node segment so attribute ordering cannot make this check miss the CTA.
  for (const segment of xml.split("<node ")) {
    const className = (segment.match(/class="([^"]*)"/i) || [])[1] ?? "";
    if (className !== "android.widget.Button") continue;
    const text = (segment.match(/\b(?:text|content-desc)="([^"]*)"/i) || [])[1] ?? "";
    if (/\b(?:shop|install|learn more|visit|sign up|get offer|contact us|download|book now|apply now|become a partner)\b/i.test(text)) {
      return true;
    }
  }
  return false;
}

type LiveActionNode = {
  x: number;
  y: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  resourceId: string;
  contentDesc: string;
  text: string;
  className: string;
  width: number;
  height: number;
  clickable: boolean;
  enabled: boolean;
  /** Index into the parsed UIAutomator tree; -1 denotes the XML root. */
  parentIndex: number;
  /** A semantic icon can be non-clickable while this ancestor owns its action. */
  actionOwnerIndex: number | null;
};

/**
 * Parse one UIAutomator dump once, retaining parent relationships rather than
 * treating every `<node>` as an unrelated regex match. Instagram commonly puts
 * an id/label on an ImageView but exposes clickable=true only on its wrapping
 * FrameLayout. Callers must resolve identity from the labelled child and action
 * eligibility from that child or an ancestor; requiring both properties on the
 * same XML element silently drops real controls on several IG builds.
 */
function _liveActionNodes(xml: string): LiveActionNode[] {
  const nodes: LiveActionNode[] = [];
  const openAncestors: number[] = [];
  const nodeRe = /<(\/?)node\b([^>]*?)(\/?)>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    if (match[1] === "/") {
      openAncestors.pop();
      continue;
    }
    const attrs = match[2];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    if (x2 <= x1 || y2 <= y1) continue;
    nodes.push({
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
      x1, y1, x2, y2,
      resourceId: attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "",
      contentDesc: attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "",
      text: attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      className: attrs.match(/\bclass="([^"]*)"/i)?.[1] ?? "",
      width: x2 - x1,
      height: y2 - y1,
      clickable: /\bclickable="true"/i.test(attrs),
      enabled: !/\benabled="false"/i.test(attrs),
      parentIndex: openAncestors.length ? openAncestors[openAncestors.length - 1] : -1,
      actionOwnerIndex: null,
    });
    // UIAutomator normally self-closes every node. Keep a stack nevertheless:
    // vendor dumps with paired node tags retain exactly the same relationships.
    if (match[3] !== "/") openAncestors.push(nodes.length - 1);
  }

  for (let index = 0; index < nodes.length; index++) {
    let current = index;
    while (current >= 0) {
      const candidate = nodes[current];
      // clickable is UIAutomator's exposed ACTION_CLICK capability. Do not
      // infer an action from focusability, bounds, image shape, or position.
      if (candidate.clickable && candidate.enabled) {
        nodes[index].actionOwnerIndex = current;
        break;
      }
      current = candidate.parentIndex;
    }
  }
  return nodes;
}

function _findUniqueLiveActionNode(
  xml: string,
  resourceIdSuffixes: string[],
  contentDescriptions: string[],
  onLog?: (message: string) => void,
  options?: {
    allowDescriptionFallback?: boolean;
    /** Restrict a control to the action row selected from the live Like node. */
    preferredRowY?: number;
    preferredRowTolerance?: number;
    /** Resolve duplicate identities only when this live node was selected safely. */
    preferredMatch?: LiveActionNode | null;
  },
  parsedNodes?: LiveActionNode[],
): { x: number; y: number } | null {
  const nodes = parsedNodes ?? _liveActionNodes(xml);
  // A label/resource match is not enough: Instagram also exposes count
  // nodes and row-sized containers near the action icons. Keep the compact
  // control-size guard, but do NOT require the matched node itself to be
  // clickable. Instagram frequently exposes the icon/ImageView as
  // clickable="false" while its parent container owns the click action.
  // Requiring clickable on this exact node caused visible controls to be
  // discarded before their reliable resource-id/content-desc was examined.
  const compact = nodes.filter(node =>
    node.width > 0 && node.height > 0 &&
    node.width <= 180 && node.height <= 180 &&
    !/^\s*[\d,.]+[KMB]?\s*$/i.test(node.text),
  );
  const resolve = (matches: LiveActionNode[], source: string): { x: number; y: number } | null => {
    if (options?.preferredRowY != null) {
      const tolerance = options.preferredRowTolerance ?? 84;
      matches = matches.filter(match => Math.abs(match.y - options.preferredRowY!) <= tolerance);
    }
    if (matches.length > 1 && options?.preferredMatch) {
      const preferred = matches.filter(match => match === options.preferredMatch);
      if (preferred.length === 1) matches = preferred;
    }
    if (matches.length > 1) {
      onLog?.(`[live-action] rejected ${source}: ambiguous identity (${matches.length} matches)`);
      return null;
    }
    if (matches.length === 0) return null;
    const match = matches[0];
    if (!match.enabled) {
      onLog?.(`[live-action] rejected ${source}: identified node is disabled`);
      return null;
    }
    let ownerIndex = match.actionOwnerIndex;
    let ownerResolution: "ancestor" | "geometric-ancestor" | "self" = "ancestor";
    if (ownerIndex == null) {
      // The inspector and some vendor UIAutomator dumps expose the semantic
      // child and its clickable ViewGroup as separate flat records even when
      // the XML nesting is missing or malformed. The attached Redmi dump is
      // exactly this shape:
      //   row_feed_button_like [33,747][99,874]  (semantic child)
      //   ViewGroup             [33,747][110,874] (clickable owner)
      // Keep the child as the tap point, but recover the owner by geometry.
      // Choose the smallest enabled clickable node containing the child's
      // centre; this avoids promoting a full-screen clickable media overlay.
      const geometricOwners = nodes
        .map((node, index) => ({ node, index }))
        .filter(({ node, index }) =>
          index !== nodes.indexOf(match) &&
          node.clickable &&
          node.enabled &&
          match.x >= node.x1 && match.x <= node.x2 &&
          match.y >= node.y1 && match.y <= node.y2 &&
          node.width <= 220 &&
          node.height <= 220,
        )
        .sort((a, b) => (a.node.width * a.node.height) - (b.node.width * b.node.height));
      if (geometricOwners.length > 0) {
        ownerIndex = geometricOwners[0].index;
        ownerResolution = "geometric-ancestor";
      }
    }
    if (ownerIndex == null) {
      onLog?.(
        `[live-action] rejected ${source}: identified node has no enabled clickable ancestor ` +
        `(child-clickable=${match.clickable})`,
      );
      return null;
    }
    const owner = nodes[ownerIndex];
    if (ownerIndex === nodes.indexOf(match)) ownerResolution = "self";
    // Keep the exact semantic child's centre as the tap point. It lies inside
    // the owning clickable ancestor and avoids turning a confirmed icon action
    // into a broad row/container tap; the ancestor is used only to prove the
    // accessibility ACTION_CLICK is available.
    onLog?.(
      `[live-action] resolved ${source}: child=(${match.x},${match.y}) ` +
      `owner=(${owner.x},${owner.y}) ${ownerResolution}`,
    );
    return { x: match.x, y: match.y };
  };
  const byResource = compact.filter(node =>
    resourceIdSuffixes.some(suffix => node.resourceId === suffix || node.resourceId.endsWith(suffix)),
  );
  const resourceResolved = resolve(byResource, `resource-id [${resourceIdSuffixes.join(", ")}]`);
  if (byResource.length > 0) return resourceResolved;

  if (options?.allowDescriptionFallback === false) {
    onLog?.(
      `[live-action] rejected: no verified resource-id match for [${resourceIdSuffixes.join(", ")}] ` +
      `(content-desc fallback disabled)`,
    );
    return null;
  }

  const byDescription = compact.filter(node =>
    contentDescriptions.some(description => node.contentDesc.trim().toLowerCase() === description.toLowerCase()),
  );
  const descriptionResolved = resolve(byDescription, `content-desc [${contentDescriptions.join(", ")}]`);
  if (byDescription.length > 0) return descriptionResolved;
  onLog?.(`[live-action] rejected: no compact identity match for resource-id [${resourceIdSuffixes.join(", ")}] or content-desc [${contentDescriptions.join(", ")}]`);
  return null;
}

/**
 * Feed RecyclerViews keep neighbouring posts in the accessibility tree. When
 * more than one Like identity is present, choose one only if it has a unique
 * visible media row nearest the viewport centre. This avoids both failure
 * modes: blindly using a recycled post, and rejecting the centered post just
 * because another row is still mounted.
 */
function _pickCenteredFeedLikeNode(
  xml: string,
  nodes: LiveActionNode[],
  onLog?: (message: string) => void,
): LiveActionNode | null {
  const candidates = nodes.filter(node =>
    node.width > 0 &&
    node.height > 0 &&
    node.width <= 180 &&
    node.height <= 180 &&
    (node.resourceId === "com.instagram.android:id/row_feed_button_like" ||
      node.resourceId.endsWith(":id/row_feed_button_like")),
  );
  if (candidates.length <= 1) return candidates[0] ?? null;

  const { w, h } = _getScreenSize(xml);
  const mediaNodes = nodes.filter(node =>
    /(?:carousel_)?media_group/.test(node.resourceId) &&
    node.x2 > node.x1 &&
    node.y2 > node.y1 &&
    node.y1 < h &&
    node.y2 <= h,
  );
  const scored = candidates
    .map(candidate => {
      const media = mediaNodes
        .filter(node =>
          node.y1 < candidate.y &&
          node.x2 > candidate.x1 &&
          node.x1 < candidate.x2 &&
          candidate.y - node.y2 <= h * 0.18,
        )
        .sort((a, b) =>
          Math.abs(candidate.y - a.y2) - Math.abs(candidate.y - b.y2),
        )[0];
      if (!media) return null;
      const mediaCenterY = (media.y1 + media.y2) / 2;
      const mediaCenterX = (media.x1 + media.x2) / 2;
      return {
        candidate,
        score: Math.abs(mediaCenterY - h / 2) +
          Math.abs(mediaCenterX - w / 2) * 0.08,
        gap: candidate.y - media.y2,
      };
    })
    .filter((entry): entry is {
      candidate: LiveActionNode;
      score: number;
      gap: number;
    } => entry != null)
    .sort((a, b) => a.score - b.score);

  if (!scored.length) {
    onLog?.("[feed-icons] Like identities found, but none has an adjacent visible media row");
    return null;
  }
  const best = scored[0];
  const second = scored[1];
  // A small score gap means two mounted posts are equally plausible. Keep the
  // fail-closed behaviour in that case instead of guessing between them.
  const minSeparation = Math.max(36, h * 0.025);
  if (second && second.score - best.score < minSeparation) {
    onLog?.(
      `[feed-icons] Like identities remain ambiguous after centered-row scoring ` +
      `(best=${Math.round(best.score)}, second=${Math.round(second.score)})`,
    );
    return null;
  }
  onLog?.(
    `[feed-icons] selected centered Like row at (${best.candidate.x},${best.candidate.y}) ` +
    `(media gap=${Math.round(best.gap)}px, score=${Math.round(best.score)})`,
  );
  return best.candidate;
}

/**
 * Locates Instagram's feed post action-bar icons (Like, Comment, Repost,
 * Send) for whatever post is on screen right now, instead of assuming
 * they always sit at fixed screen-width percentages.
 *
 * Why this exists: shareFeedIconX/shareDmIconX used to be hardcoded at
 * 48.1%/66.0% of screen width, measured once from a single screenshot
 * where all four icons (Like, Comment, Repost, Send) were present. But
 * page/profile owners can disable comments and/or shares independently
 * per post, which removes those icons from the bar entirely and shifts
 * everything after the gap left-ward — the fixed 48.1%/66.0% X positions
 * then land on whatever actually occupies that slot instead, including
 * the Comment button (confirmed from a user's screen-layout-scan after
 * "Share to Feed"/"Share via DM" opened a comment/reply compose box
 * instead). There is no reliable way to guess how many icons are missing
 * from screen % alone, so this reads the real accessibility tree for
 * this exact post instead.
 *
 * Approach: find the confirmed Like button (existing, reliable
 * content-desc="Like" match), then collect every OTHER clickable node on
 * the same row (same Y, small tolerance), excluding the far-right
 * bookmark/save icon (identified by content-desc when Instagram labels
 * it, and by a >80%-of-width position heuristic when it doesn't). What's
 * left, left to right, can only be some subset of {Comment, Repost,
 * Send} — Instagram never reorders them, it only omits whichever are
 * disabled. That means:
 *   - Exactly 3 remaining → all three present, order is forced by
 *     elimination: [Comment, Repost, Send]. No guessing involved.
 *   - Comment positively identified by content-desc → its position is
 *     certain; if exactly 2 icons remain after removing it, those must
 *     be [Repost, Send], again forced by elimination.
 *   - Anything else (0, 1, or 2 unlabeled remaining icons with Comment
 *     not identified) is genuinely ambiguous — could be any subset of
 *     the three — and is left as `null` rather than guessed. Guessing
 *     wrong here is exactly the bug this replaces.
 * Callers must treat a `null` field as "skip this action for this post",
 * never fall back to a fixed coordinate.
 */
export async function findFeedActionIcons(
  serial: string,
  onLog?: (msg: string) => void,
  options?: FeedActionScanOptions,
): Promise<FeedActionIcons | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = options?.uiXml ?? await _uiDump(adb, serial);
  if (!xml) return null;
  if (options?.strictViewFeed && _isSponsoredViewFeedXml(xml)) {
    onLog?.("[feed-icons] View Feed sponsored/ad card detected — skipping all post actions");
    return null;
  }

  // Parse the live tree once. Re-parsing the full XML for each of the five
  // controls was needlessly expensive on large Instagram trees and made the
  // action-bar scan look like an ADB timeout.
  const liveNodes = _liveActionNodes(xml);
  const preferredLike = options?.strictViewFeed
    ? _pickCenteredFeedLikeNode(xml, liveNodes, onLog)
    : null;
  const liveLike = _findUniqueLiveActionNode(
    xml,
    [":id/row_feed_button_like"],
    ["Like", "Unlike"],
    onLog,
    { preferredMatch: preferredLike },
    liveNodes,
  );
  if (!liveLike) {
    const inventory = liveNodes
      .filter(node =>
        node.y >= 0 &&
        node.width <= 220 &&
        node.height <= 220 &&
        (node.resourceId.includes("row_feed_") ||
          node.resourceId.includes("reposts_ufi") ||
          /^(?:like|unlike|comment|repost|send|direct|message|add to saved|remove from saved)$/i.test(node.contentDesc.trim())),
      )
      .map(node =>
        `(${node.x},${node.y}) rid="${node.resourceId}" desc="${node.contentDesc}" ` +
        `text="${node.text}" clickable=${node.clickable} owner=${node.actionOwnerIndex != null}`,
      )
      .join(" | ");
    onLog?.(`[feed-icons] semantic action inventory before Like rejection: ${inventory || "(none)"}`);
    onLog?.("[feed-icons] live row_feed_button_like node not found or ambiguous — skipping post actions");
    return null;
  }
  const liveComment = _findUniqueLiveActionNode(
    xml,
    [":id/row_feed_button_comment"],
    ["Comment"],
    onLog,
    { preferredRowY: liveLike.y },
    liveNodes,
  );
  const liveShareFeed = _findUniqueLiveActionNode(
    xml,
    [":id/reposts_ufi_icon"],
    ["Repost"],
    onLog,
    { preferredRowY: liveLike.y },
    liveNodes,
  );
  const liveShareDm = _findUniqueLiveActionNode(
    xml,
    [":id/row_feed_button_share"],
    ["Send", "Direct", "Message"],
    onLog,
    { preferredRowY: liveLike.y },
    liveNodes,
  );
  const liveSave = _findUniqueLiveActionNode(
    xml,
    [":id/row_feed_button_save"],
    ["Add to Saved", "Remove from Saved"],
    onLog,
    { preferredRowY: liveLike.y },
    liveNodes,
  );
  const liveAlreadyLiked = liveNodes.some(node =>
    (node.resourceId === "com.instagram.android:id/row_feed_button_like" ||
      node.resourceId.endsWith(":id/row_feed_button_like")) &&
    node.contentDesc.trim().toLowerCase() === "unlike",
  );
  onLog?.(
    `[feed-icons] live nodes — like:(${liveLike.x},${liveLike.y}) ` +
    `comment:${liveComment ? `(${liveComment.x},${liveComment.y})` : "null"} ` +
    `shareFeed:${liveShareFeed ? `(${liveShareFeed.x},${liveShareFeed.y})` : "null"} ` +
    `shareDm:${liveShareDm ? `(${liveShareDm.x},${liveShareDm.y})` : "null"} ` +
    `save:${liveSave ? `(${liveSave.x},${liveSave.y})` : "null"}`,
  );
  return { like: liveLike, comment: liveComment, shareFeed: liveShareFeed, shareDm: liveShareDm, save: liveSave, alreadyLiked: liveAlreadyLiked };





}

export interface ReelActionIcons {
  like: { x: number; y: number };
  comment: { x: number; y: number } | null;
  shareFeed: { x: number; y: number } | null; // repost / share-to-feed
  shareDm: { x: number; y: number } | null;   // send / share-via-DM
  save: { x: number; y: number } | null;      // bookmark / save ribbon
  /** True when the Like button resolved to "Unlike" — reel is already liked. */
  alreadyLiked?: boolean;
  /** True when the Save button resolved to "Saved" — reel is already saved. */
  alreadySaved: boolean;
}

export interface ReelRepostAction {
  x: number;
  y: number;
  label: string;
  alreadyReposted: boolean;
}

export interface ReelSaveAction {
  x: number;
  y: number;
  alreadySaved: boolean;
}

/**
 * Resolve the Reel's Repost control independently from Like. Prefer a verified
 * Repost resource ID. Some Instagram builds omit that ID, so an exact Repost
 * state label is accepted only when it is a unique clickable node in the live
 * right-side action column, vertically anchored between other verified action
 * controls. A screen-wide label, icon order, or guessed coordinate is never a
 * fallback.
 */
export async function findReelRepostAction(
  serial: string,
  onLog?: (msg: string) => void,
  options?: { uiXml?: string },
): Promise<ReelRepostAction | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = options?.uiXml ?? await _uiDump(adb, serial);
  if (!xml) {
    onLog?.("[reel-repost] UI dump unavailable — skipping Repost");
    return null;
  }
  const sponsoredSignal = getSponsoredReelSignal(xml);
  if (sponsoredSignal) {
    onLog?.(`[reel-repost] sponsored Reel signal "${sponsoredSignal}" — skipping Repost`);
    return null;
  }

  const repostResourceIds = [":id/repost_button", ":id/reposts_ufi_icon", ":id/repost_icon"];
  const nodes = _liveActionNodes(xml);
  const { w: screenW, h: screenH } = getScreenSize(serial);
  const inRightColumn = (node: LiveActionNode) =>
    node.x >= screenW * 0.68 &&
    node.x < screenW * 0.98 &&
    node.y >= screenH * 0.12 &&
    node.y < screenH * 0.86 &&
    node.width > 0 &&
    node.height > 0 &&
    node.width <= 220 &&
    node.height <= 220;
  const rightColumnInventory = nodes
    .filter(inRightColumn)
    .sort((a, b) => a.y - b.y);
  onLog?.(
    `[reel-repost] right-column inventory: ${
      rightColumnInventory.map(node =>
        `(${node.x},${node.y}) rid="${node.resourceId}" desc="${node.contentDesc}" ` +
        `text="${node.text}" size=${node.width}x${node.height} ` +
        `clickable=${node.clickable} owner=${node.actionOwnerIndex != null}`,
      ).join(" | ") || "(none)"
    }`,
  );

  let point = _findUniqueLiveActionNode(
    xml,
    repostResourceIds,
    [],
    onLog,
    { allowDescriptionFallback: false },
    nodes,
  );
  let repostNode = point
    ? nodes.find(node =>
        node.x === point!.x &&
        node.y === point!.y &&
        repostResourceIds.some(suffix => node.resourceId === suffix || node.resourceId.endsWith(suffix)),
      ) ?? null
    : null;
  if (!point || !repostNode) {
    const exactRepostStates = new Set(["repost", "reposted", "remove repost", "undo repost", "unrepost"]);
    const labelledCandidates = nodes.filter(node =>
      inRightColumn(node) &&
      node.enabled &&
      node.actionOwnerIndex != null &&
      node.width <= 220 &&
      node.height <= 220 &&
      [node.contentDesc, node.text].some(value => exactRepostStates.has(value.trim().toLowerCase())),
    );
    if (labelledCandidates.length !== 1) {
      onLog?.(
        `[reel-repost] exact right-column Repost-label fallback rejected: ` +
        `expected one clickable candidate, found ${labelledCandidates.length}`,
      );
      return null;
    }

    const uniqueAnchor = (resourceIdSuffix: string): LiveActionNode | null => {
      const matches = nodes.filter(node =>
        inRightColumn(node) &&
        node.enabled &&
        node.actionOwnerIndex != null &&
        (node.resourceId === resourceIdSuffix || node.resourceId.endsWith(resourceIdSuffix)),
      );
      return matches.length === 1 ? matches[0] : null;
    };
    const upperAnchor =
      uniqueAnchor(":id/comment_button") ??
      uniqueAnchor(":id/like_button");
    const lowerAnchor =
      uniqueAnchor(":id/direct_share_button") ??
      uniqueAnchor(":id/save_button");
    const candidate = labelledCandidates[0];
    const columnXTolerance = Math.max(40, screenW * 0.08);
    if (
      !upperAnchor ||
      !lowerAnchor ||
      upperAnchor.y + 24 >= candidate.y ||
      candidate.y + 24 >= lowerAnchor.y ||
      Math.abs(candidate.x - upperAnchor.x) > columnXTolerance ||
      Math.abs(candidate.x - lowerAnchor.x) > columnXTolerance
    ) {
      onLog?.(
        `[reel-repost] exact label "${candidate.contentDesc || candidate.text}" rejected: ` +
        "it is not uniquely between verified right-column action anchors",
      );
      return null;
    }
    point = { x: candidate.x, y: candidate.y };
    repostNode = candidate;
    onLog?.(
      `[reel-repost] resolved exact Repost label at (${point.x},${point.y}) ` +
      `between verified right-column anchors (${upperAnchor.x},${upperAnchor.y}) ` +
      `and (${lowerAnchor.x},${lowerAnchor.y})`,
    );
  }
  if (!repostNode) {
    onLog?.("[reel-repost] rejected resolved point: matching live action node disappeared");
    return null;
  }
  if (!inRightColumn(repostNode)) {
    onLog?.(
      `[reel-repost] rejected Repost at (${point.x},${point.y}): outside the live right-side action column`,
    );
    return null;
  }

  const pointInside = (node: LiveActionNode) =>
    point.x >= node.x1 && point.x <= node.x2 && point.y >= node.y1 && point.y <= node.y2;
  const competingAction = nodes.find(node => {
    if (node === repostNode || node.actionOwnerIndex == null) return false;
    const id = node.resourceId.toLowerCase();
    const label = node.contentDesc.trim() || node.text.trim();
    const knownActionId =
      [":id/like_button", ":id/comment_button", ":id/direct_share_button", ":id/save_button"]
        .some(suffix => id === suffix || id.endsWith(suffix));
    const knownActionLabel =
      /^(?:like|unlike|comment|share|send|direct|message|add to saved|remove from saved)$/i.test(label);
    return (knownActionId || knownActionLabel) && pointInside(node);
  });
  if (competingAction) {
    onLog?.(
      `[reel-repost] rejected Repost at (${point.x},${point.y}): point overlaps another live action ` +
      `(rid="${competingAction.resourceId}" desc="${competingAction.contentDesc}")`,
    );
    return null;
  }

  const owner = repostNode.actionOwnerIndex == null ? null : nodes[repostNode.actionOwnerIndex];
  const label =
    [repostNode.contentDesc, repostNode.text, owner?.contentDesc, owner?.text]
      .map(value => value?.trim() ?? "")
      .find(Boolean) ?? "";
  const alreadyReposted = /^(?:remove repost|reposted|undo repost|unrepost)\b/i.test(label);
  onLog?.(
    `[reel-repost] resolved verified Repost at (${point.x},${point.y}) ` +
    `label="${label || "(none)"}" alreadyReposted=${alreadyReposted}`,
  );
  return { ...point, label, alreadyReposted };
}

/**
 * Returns the exact sponsored/ad signal exposed by the current Reel surface,
 * or null when the surface does not identify itself as an ad.
 *
 * A Reel can omit Save or Share because the owner disabled that action. That
 * is different from an ad: a non-ad with one missing action may still safely
 * use the other independently validated controls. Sponsored CTA text such as
 * "Learn more" is the important signal because ad Reels can omit the generic
 * "Ad"/"Sponsored" label from the accessibility tree.
 */
export function getSponsoredReelSignal(xml: string): string | null {
  const exactLabels = new Set([
    "ad",
    "sponsored",
    "advert",
    "promoted",
    "paid partnership",
  ]);
  const ctaLabels = new Set([
    "learn more",
    "visit site",
    "shop now",
    "install now",
    "sign up",
    "get offer",
    "apply now",
    "book now",
    "download",
    "contact us",
    "play game",
    "not interested",
    "interested",
  ]);
  const labelRe = /(?:text|content-desc)="([^"]*)"/gi;
  let match: RegExpExecArray | null;
  while ((match = labelRe.exec(xml)) !== null) {
    const label = match[1].trim().toLowerCase();
    if (exactLabels.has(label)) return match[1].trim();
    if (ctaLabels.has(label)) return match[1].trim();
  }
  return null;
}

/**
 * Resolve the Reel's Save ribbon independently from Like, Repost, and DM.
 * Standalone Repost needs to save even when one of those other controls is
 * missing, while retaining the same live-node and cross-action geometry guards.
 */
export async function findReelSaveAction(
  serial: string,
  onLog?: (msg: string) => void,
  options?: { uiXml?: string },
): Promise<ReelSaveAction | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = options?.uiXml || await _uiDump(adb, serial);
  if (!xml) {
    onLog?.("[reel-save] UI dump unavailable — skipping Save");
    return null;
  }
  const sponsoredSignal = getSponsoredReelSignal(xml);
  if (sponsoredSignal) {
    onLog?.(`[reel-save] sponsored Reel signal "${sponsoredSignal}" — skipping Save`);
    return null;
  }

  const nodes = _liveActionNodes(xml);
  const { w: screenW, h: screenH } = getScreenSize(serial);
  const pointInside = (point: { x: number; y: number }, node: LiveActionNode) =>
    point.x >= node.x1 && point.x <= node.x2 && point.y >= node.y1 && point.y <= node.y2;
  const savePoint = _findUniqueLiveActionNode(
    xml,
    [":id/save_button"],
    ["Add to Saved", "Remove from Saved", "Saved"],
    onLog,
    undefined,
    nodes,
  );
  if (!savePoint) {
    onLog?.("[reel-save] unique clickable Save ribbon was not found — skipping Save");
    return null;
  }
  if (
    savePoint.x < screenW * 0.68 ||
    savePoint.x >= screenW * 0.98 ||
    savePoint.y < screenH * 0.12 ||
    savePoint.y >= screenH * 0.86
  ) {
    onLog?.(
      `[reel-save] rejected Save at (${savePoint.x},${savePoint.y}): outside the live right-side Reel action column`,
    );
    return null;
  }

  const directShareNodes = nodes.filter(node =>
    node.resourceId === ":id/direct_share_button" ||
    node.resourceId.endsWith(":id/direct_share_button"),
  );
  if (directShareNodes.some(node => pointInside(savePoint, node))) {
    onLog?.(
      `[reel-save] rejected Save at (${savePoint.x},${savePoint.y}): overlaps live Direct Share bounds`,
    );
    return null;
  }

  const saveNodes = nodes.filter(node =>
    node.resourceId === ":id/save_button" ||
    node.resourceId.endsWith(":id/save_button"),
  );
  let liveShareDm = _findUniqueLiveActionNode(
    xml,
    [":id/direct_share_button"],
    ["Share", "Send", "Direct", "Message"],
    onLog,
    undefined,
    nodes,
  );
  if (liveShareDm && saveNodes.some(node => pointInside(liveShareDm!, node))) {
    onLog?.("[reel-save] Share-via-DM point overlaps Save bounds — excluding it from spacing checks");
    liveShareDm = null;
  }
  if (liveShareDm) {
    const separation = Math.hypot(savePoint.x - liveShareDm.x, savePoint.y - liveShareDm.y);
    if (separation < 80 || savePoint.y <= liveShareDm.y + 24) {
      onLog?.(
        `[reel-save] rejected Save at (${savePoint.x},${savePoint.y}): not safely below/distinct ` +
        `from Direct Share (${liveShareDm.x},${liveShareDm.y}); separation=${separation.toFixed(1)}`,
      );
      return null;
    }
  }

  const matchingNodes = nodes.filter(node => node.x === savePoint.x && node.y === savePoint.y);
  const saveLabels = matchingNodes.flatMap(node => {
    const owner = node.actionOwnerIndex == null ? null : nodes[node.actionOwnerIndex];
    return [node.contentDesc, node.text, owner?.contentDesc ?? "", owner?.text ?? ""];
  });
  const alreadySaved = saveLabels.some(label => /^(?:saved|remove from saved)$/i.test(label.trim()));
  onLog?.(
    `[reel-save] resolved verified right-column Save at (${savePoint.x},${savePoint.y}) ` +
    `alreadySaved=${alreadySaved}`,
  );
  return { ...savePoint, alreadySaved };
}

/**
 * Locates Instagram's Reels viewer action-icon COLUMN (Like, Comment,
 * Repost/Share, Send) — for Reels these render VERTICALLY down the right
 * edge of the screen, unlike a normal feed post's horizontal bottom action
 * bar (see findFeedActionIcons). Real-device logs confirm that these controls
 * are vertically arranged on the right and that Instagram may omit the
 * Repost resource ID. Repost resolution therefore goes through the strict
 * right-column resolver above; other controls retain their live-ID/state
 * checks. No feed-bottom-bar coordinates are used.
 */
export async function findReelActionIcons(
  serial: string,
  onLog?: (msg: string) => void,
  options?: { uiXml?: string },
): Promise<ReelActionIcons | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  // View Reels already captures a complete dump while waiting for the
  // player. Reuse it instead of paying for a second dump of the same frame;
  // fall back to a fresh dump for external callers.
  const xml = options?.uiXml || await _uiDump(adb, serial);
  if (!xml) return null;
  const sponsoredSignal = getSponsoredReelSignal(xml);
  if (sponsoredSignal) {
    onLog?.(`[reel-icons] sponsored Reel signal "${sponsoredSignal}" — skipping every action`);
    return null;
  }
  const { w: screenW, h: screenH } = getScreenSize(serial);
  const rightColumnInventory = _liveActionNodes(xml)
    .filter(node =>
      node.x >= screenW * 0.68 &&
      node.y >= screenH * 0.12 &&
      node.y < screenH * 0.86 &&
      node.width <= 220 &&
      node.height <= 220,
    )
    .sort((a, b) => a.y - b.y);
  onLog?.(
    `[reel-icons] right-column inventory: ${
      rightColumnInventory.map(node =>
        `(${node.x},${node.y}) rid="${node.resourceId || ""}" ` +
        `desc="${node.contentDesc || ""}" text="${node.text || ""}" ` +
        `clickable=${node.clickable} owner=${node.actionOwnerIndex != null}`,
      ).join(" | ") || "(none)"
    }`,
  );

  let liveLike = _findUniqueLiveActionNode(xml, [":id/like_button"], ["Like", "Unlike"], onLog);
  if (liveLike) {
    const liveLikeNodes = _liveActionNodes(xml);
    const pointInside = (point: { x: number; y: number }, node: LiveActionNode): boolean =>
      point.x >= node.x1 && point.x <= node.x2 && point.y >= node.y1 && point.y <= node.y2;
    const commentNodes = liveLikeNodes.filter(node =>
      /(?:comment|comments|row_feed_button_comment)/i.test(node.resourceId) ||
      /^(?:comment|comments)$/i.test(node.contentDesc.trim()) ||
      /^(?:comment|comments)$/i.test(node.text.trim()),
    );
    const insideComment = commentNodes.find(node => pointInside(liveLike!, node));
    const outsideRightColumn =
      liveLike.x < screenW * 0.68 ||
      liveLike.x > screenW * 0.98 ||
      liveLike.y < screenH * 0.12 ||
      liveLike.y >= screenH * 0.86;
    if (insideComment) {
      onLog?.(
        `[reel-icons] rejected Like: resolved point (${liveLike.x},${liveLike.y}) ` +
        `falls inside Comments bounds (${insideComment.x1},${insideComment.y1})-` +
        `(${insideComment.x2},${insideComment.y2}); skipping Like`,
      );
      liveLike = null;
    } else if (outsideRightColumn) {
      onLog?.(
        `[reel-icons] rejected Like: resolved point (${liveLike.x},${liveLike.y}) ` +
        `is outside the live right-side action column; skipping Like`,
      );
      liveLike = null;
    }
  }
  if (!liveLike) {
    onLog?.("[reel-icons] live like_button node not found or ambiguous — skipping reel actions");
    return null;
  }
  // Prefer the verified Repost resource ID, with the same strict, right-column
  // anchored exact-label fallback used by the standalone Repost tool. Never
  // accept a screen-wide "Repost" label or the Reel's generic "Share" control.
  const repostAction = await findReelRepostAction(serial, onLog, { uiXml: xml }).catch(() => null);
  const liveShareFeed = repostAction && !repostAction.alreadyReposted
    ? { x: repostAction.x, y: repostAction.y }
    : null;
  if (repostAction?.alreadyReposted) {
    onLog?.("[reel-icons] Reel is already reposted — leaving its Repost state unchanged");
  }
  const liveShareDm = _findUniqueLiveActionNode(xml, [":id/direct_share_button"], ["Share", "Send", "Direct", "Message"], onLog);
  // Resolve Save from the same live accessibility action node used for Like.
  // Do not require a screenshot asset: the current Reel dump already exposes
  // the action's resource id and state label.
  const liveSave = _findUniqueLiveActionNode(
    xml,
    [":id/save_button"],
    ["Add to Saved", "Remove from Saved"],
    onLog,
  );
  // Instagram can occasionally return a stale/reused resource-id whose
  // semantic child centre is actually inside a different action's bounds.
  // This is especially dangerous for Save: a false Save coordinate can open
  // the DM share sheet. Treat cross-action geometry as an identity conflict
  // and skip only the conflicting action rather than tapping it.
  const actionNodes = _liveActionNodes(xml);
  const pointInside = (point: { x: number; y: number }, node: LiveActionNode): boolean =>
    point.x >= node.x1 && point.x <= node.x2 && point.y >= node.y1 && point.y <= node.y2;
  const directShareNodes = actionNodes.filter(node =>
    node.resourceId === ":id/direct_share_button" ||
    node.resourceId.endsWith(":id/direct_share_button"),
  );
  const saveNodes = actionNodes.filter(node =>
    node.resourceId === ":id/save_button" ||
    node.resourceId.endsWith(":id/save_button"),
  );
  let safeSave = liveSave;
  let safeShareDm = liveShareDm;
  if (safeSave && directShareNodes.some(node => pointInside(safeSave!, node))) {
    onLog?.(
      `[reel-icons] rejected Save: resolved point (${safeSave.x},${safeSave.y}) ` +
      `falls inside direct-share bounds — unsafe identity conflict; skipping Save only`,
    );
    safeSave = null;
  }
  if (safeShareDm && saveNodes.some(node => pointInside(safeShareDm!, node))) {
    onLog?.(
      `[reel-icons] rejected Share-via-DM: resolved point (${safeShareDm.x},${safeShareDm.y}) ` +
      `falls inside Save bounds — unsafe identity conflict; skipping Share-via-DM only`,
    );
    safeShareDm = null;
  }
  if (safeSave && safeShareDm) {
    const separation = Math.hypot(safeSave.x - safeShareDm.x, safeSave.y - safeShareDm.y);
    const saveIsBelowDm = safeSave.y > safeShareDm.y + 24;
    if (separation < 80 || !saveIsBelowDm) {
      onLog?.(
        `[reel-icons] rejected Save: resolved point (${safeSave.x},${safeSave.y}) ` +
        `is not safely below/distinct from Share-via-DM (${safeShareDm.x},${safeShareDm.y}); ` +
        `separation=${separation.toFixed(1)} — skipping Save only`,
      );
      safeSave = null;
    }
  }
  // Save is intentionally accessibility-only on Reels. The visual bookmark
  // matcher can correlate with the Likes/statistics area when the Save control
  // is absent, which risks tapping the wrong action. A missing live Save node
  // must skip Save and nothing else.
  const liveAlreadyLiked = _liveActionNodes(xml).some(node =>
    node.resourceId.endsWith(":id/like_button") &&
    node.contentDesc.trim().toLowerCase() === "unlike",
  );
  const liveAlreadySaved = _liveActionNodes(xml).some(node =>
    node.resourceId.endsWith(":id/save_button") &&
    /^(?:saved|remove from saved)$/i.test(node.contentDesc.trim()),
  );
  onLog?.(
    `[reel-icons] available actions — like:(${liveLike.x},${liveLike.y}) ` +
    `shareFeed:${liveShareFeed ? `(${liveShareFeed.x},${liveShareFeed.y})` : "null"} ` +
    `shareDm:${safeShareDm ? `(${safeShareDm.x},${safeShareDm.y})` : "null"} ` +
    `save:${safeSave ? `(${safeSave.x},${safeSave.y})` : "null"}` +
    `${safeSave ? "" : " (Save not exposed or identity-conflicted — skip Save only; other validated actions may continue)"}` +
    `${liveShareFeed ? "" : " (Share-to-Feed not exposed — skip that action)"}` +
    `${safeShareDm ? "" : " (Share-via-DM not exposed or identity-conflicted — skip that action)"}`,
  );
  return {
    like: liveLike,
    comment: null,
    shareFeed: liveShareFeed,
    shareDm: safeShareDm,
    save: safeSave,
    alreadyLiked: liveAlreadyLiked,
    alreadySaved: liveAlreadySaved,
  };
}

/**
 * Minimal, dependency-free PNG decoder for `adb exec-out screencap -p`
 * output. Android's screencap always emits 8-bit RGBA (colorType 6); plain
 * RGB (colorType 2) and grayscale (colorType 0) are also handled
 * defensively. Pure Buffer + built-in zlib — no image library needed.
 */
export function decodePngPixels(buf: Buffer): { width: number; height: number; channels: number; pixels: Buffer } {
  let offset = 8; // skip PNG signature
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idatChunks: Buffer[] = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data.readUInt8(8);
      colorType = data.readUInt8(9);
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + len; // length(4) + type(4) + data(len) + crc(4)
  }
  if (!width || !height) throw new Error("PNG decode: could not read IHDR");
  if (bitDepth !== 8) throw new Error(`PNG decode: unsupported bit depth ${bitDepth}`);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : -1;
  if (channels === -1) throw new Error(`PNG decode: unsupported color type ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  let rawOffset = 0;
  let prevLine = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filterType = raw[rawOffset]; rawOffset += 1;
    const line = raw.subarray(rawOffset, rawOffset + stride); rawOffset += stride;
    const outLine = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? outLine[x - channels] : 0;
      const b = prevLine[x];
      const c = x >= channels ? prevLine[x - channels] : 0;
      let val = line[x];
      switch (filterType) {
        case 0: break;
        case 1: val = (val + a) & 0xff; break;
        case 2: val = (val + b) & 0xff; break;
        case 3: val = (val + ((a + b) >> 1)) & 0xff; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          val = (val + pr) & 0xff;
          break;
        }
        default: throw new Error(`PNG decode: unsupported filter type ${filterType}`);
      }
      outLine[x] = val;
    }
    outLine.copy(pixels, y * stride);
    prevLine = outLine;
  }
  return { width, height, channels, pixels };
}

/**
 * Captures the current screen as a raw pixel buffer via
 * `adb exec-out screencap -p`. Returns null on any failure (missing tool,
 * timeout, corrupt PNG) so callers can skip an unverified visual action
 * safely — this must never throw and break an automation cycle.
 */
async function _captureScreenPixels(
  serial: string,
  timeoutMs = 8_000,
): Promise<{ width: number; height: number; channels: number; pixels: Buffer } | null> {
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    const { stdout } = await execFileP(adb, ["-s", serial, "exec-out", "screencap", "-p"], {
      encoding: "buffer",
      timeout: Math.max(250, Math.round(timeoutMs)),
      maxBuffer: 20 * 1024 * 1024,
    } as any);
    const buf = stdout as unknown as Buffer;
    if (!buf || buf.length < 100) return null;
    return decodePngPixels(buf);
  } catch {
    return null;
  }
}

export type ScreenPixels = { width: number; height: number; channels: number; pixels: Buffer };

/** In-memory device screenshot for focused visual control detection. */
export async function captureScreenPixels(serial: string, timeoutMs = 8_000): Promise<ScreenPixels | null> {
  return _captureScreenPixels(serial, timeoutMs);
}

/**
 * Finds the system keyboard's emoji key from the live screenshot.
 *
 * The keyboard is an Android system surface, so its keys are not present in
 * Instagram's UIAutomator tree.  Do not use a screen-percentage fallback here:
 * the old bottom-left coordinate landed on the navigation bar on the Redmi A5
 * and the subsequent swipes were interpreted as keyboard typing gestures.
 *
 * The keyboard's bottom row has a distinctive visual structure:
 *   [smaller key] [emoji key] [wide space bar] [smaller key] [enter]
 *
 * We locate the keyboard region (light OR dark theme), scan its bottom row for
 * key rectangles, select the widest rectangle as the space bar, and return the
 * centre of the adjacent rectangle on its left.  Returning null is safer than
 * tapping an unverified keyboard coordinate.
 *
 * Detection is tried for light-theme keyboards first, then dark-theme keyboards,
 * because both are common depending on the device's system theme and the app.
 */
export function findKeyboardEmojiButtonFromPixels(img: ScreenPixels): { x: number; y: number } | null {
  return _findKeyboardEmojiButtonForTheme(img, "light")  ??
         _findKeyboardEmojiButtonForTheme(img, "tinted") ??
         _findKeyboardEmojiButtonForTheme(img, "silver") ??
         _findKeyboardEmojiButtonForTheme(img, "gray")   ??
         _findKeyboardEmojiButtonForTheme(img, "dark");
}

function _findKeyboardEmojiButtonForTheme(
  img: ScreenPixels,
  theme: "light" | "tinted" | "silver" | "gray" | "dark",
): { x: number; y: number } | null {
  const { width, height, channels, pixels } = img;
  if (!width || !height || channels < 3) return null;

  /**
   * Returns true when pixel (x, y) matches the keyboard background for this theme.
   *
   * Light keyboard: nearly white / light-neutral (Gboard default light).
   *   min(r,g,b) >= 190 and low saturation (max−min ≤ 42).
   *
   * Tinted-light keyboard: Gboard color themes (mint, sage, rose, sky, lavender…).
   *   Key surfaces are pastel — medium-high brightness with a colour cast.
   *   The gray theme's `max ≤ 180` cap rejects these (max can reach 200–240),
   *   so a separate profile is required.  min ≥ 120 excludes near-black story
   *   content; max-min ≤ 80 allows a mild hue while rejecting neon/oversaturated
   *   surfaces.  The row-fraction gate (≥ 42 % of pixels matching across the
   *   keyboard band) provides the additional safety net against colourful story
   *   backgrounds that happen to match individual pixel checks.
   *
   * Silver keyboard: mid-light gray — Xiaomi MIUI default light keyboard.
   *   Key surfaces sit around RGB 185–225 and inter-key gaps around RGB 155–185.
   *   This fills the gap between "light" (needs mn ≥ 232 for key interior) and
   *   "gray" (requires mx ≤ 180, too low for MIUI's light variant).  The
   *   saturation cap (mx−mn ≤ 42) rejects skin-tone story backgrounds which
   *   have high red−blue spread, and the coherent-run gate (≥ 24 rows) stops
   *   brief neutral patches in story content from matching.
   *
   * Gray keyboard: medium gray — the Gboard "gray" / system-default theme.
   *   Key surfaces sit around RGB 90–115 and key gaps/shadows around RGB 40–70.
   *   Story content above the keyboard is very dark (near 0), so requiring
   *   min ≥ 60 cleanly excludes it while including all keyboard background pixels.
   *
   * Dark keyboard: dark neutral (Gboard dark / follows system dark mode).
   *   Key surfaces ~55–90 RGB.  The story content is also near-zero, so we
   *   require min ≥ 30 to separate the two; dark inter-key gaps (~15–35) may
   *   sit right on the boundary but the row-fraction threshold compensates.
   */
  const isKeyboardBg = (x: number, y: number): boolean => {
    const idx = y * width * channels + x * channels;
    const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    if (theme === "light")  return mn >= 190 && mx - mn <= 42;
    if (theme === "tinted") return mn >= 120 && mx <= 240 && mx - mn <= 80;
    if (theme === "silver") return mn >= 155 && mx <= 230 && mx - mn <= 42;
    if (theme === "gray")   return mn >= 60  && mx <= 180 && mx - mn <= 40;
    /* dark */              return mn >= 30  && mx <= 130 && mx - mn <= 40;
  };

  /**
   * Returns true when an individual pixel looks like the interior of a keyboard
   * key (as opposed to a gap / shadow between keys).
   *
   * Light:   nearly white — key background is light gray/white; text labels are
   *   dark and break the run, leaving left/right key-surface strips.
   *
   * Tinted:  pastel key surfaces (e.g. mint ~RGB 185–225, sage ~RGB 180–215).
   *   Inter-key gaps are a darker shade of the same hue (~RGB 100–155), so
   *   min ≥ 145 separates key surface from gap.
   *
   * Silver: mid-light gray key surface (~185–225 RGB).  Inter-key gaps are
   *   slightly darker (~155–185 RGB), so min ≥ 190 separates key from gap.
   *   Dark key labels break runs as needed.
   *
   * Gray:    medium gray key surface (~90–115 RGB).  Inter-key gaps are darker
   *   (~40–70 RGB), so min ≥ 70 separates key surface from gap cleanly.
   *   Dark key labels also fall below 70, breaking the run as needed.
   *
   * Dark:    dark-gray key surface (~55–90 RGB).  Inter-key gaps are very dark
   *   (~10–35 RGB), so min ≥ 45 is enough separation.
   */
  const isKeyInterior = (r: number, g: number, b: number): boolean => {
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    if (theme === "light")  return mn >= 232 && mx - mn <= 28;
    if (theme === "tinted") return mn >= 145 && mx <= 250 && mx - mn <= 80;
    if (theme === "silver") return mn >= 190 && mx <= 240 && mx - mn <= 38;
    if (theme === "gray")   return mn >= 70  && mx <= 200 && mx - mn <= 45;
    /* dark */              return mn >= 45  && mx <= 145 && mx - mn <= 35;
  };

  // Find the lowest coherent band whose rows are predominantly the neutral
  // keyboard background.  Scan only the bottom 35% of the screen (65%–96%)
  // because the keyboard never appears above that — starting at 50% caused
  // story content (bright/white video frames) to generate hundreds of false
  // qualifying rows and swamp the actual keyboard band.
  // Sample every 4th pixel to keep the probe cheap on large screens.
  const rowNeutralFraction = (y: number) => {
    let matches = 0;
    let samples = 0;
    for (let x = 0; x < width; x += 4) {
      samples++;
      if (isKeyboardBg(x, y)) matches++;
    }
    return samples ? matches / samples : 0;
  };
  const keyboardRows: number[] = [];
  let maxRowFraction = 0;
  for (let y = Math.floor(height * 0.65); y < Math.floor(height * 0.96); y += 2) {
    const fraction = rowNeutralFraction(y);
    if (fraction > maxRowFraction) {
      maxRowFraction = fraction;
    }
    if (fraction >= 0.42) keyboardRows.push(y);
  }
  logger.info(
    `[kbd-diag] theme=${theme} maxRowFrac=${maxRowFraction.toFixed(3)} qualifyingRows=${keyboardRows.length}`,
  );
  const diagnosticY = Math.max(0, Math.min(height - 1, Math.round(height * 0.85)));
  let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
  for (let x = 0; x < width; x += 4) {
    const idx = diagnosticY * width * channels + x * channels;
    minR = Math.min(minR, pixels[idx]);
    maxR = Math.max(maxR, pixels[idx]);
    minG = Math.min(minG, pixels[idx + 1]);
    maxG = Math.max(maxG, pixels[idx + 1]);
    minB = Math.min(minB, pixels[idx + 2]);
    maxB = Math.max(maxB, pixels[idx + 2]);
  }
  let minChannel = 255, maxChannel = 0;
  let minOfMaxChannels = 255, maxOfMaxChannels = 0;
  for (let x = 0; x < width; x += 4) {
    const idx = diagnosticY * width * channels + x * channels;
    const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
    const mn = Math.min(r, g, b);
    const mx = Math.max(r, g, b);
    minChannel = Math.min(minChannel, mn);
    maxChannel = Math.max(maxChannel, mn);
    minOfMaxChannels = Math.min(minOfMaxChannels, mx);
    maxOfMaxChannels = Math.max(maxOfMaxChannels, mx);
  }
  logger.info(
    `[kbd-diag] y=${diagnosticY} (85%) R=${minR}-${maxR} G=${minG}-${maxG} B=${minB}-${maxB} mn=${minChannel}-${maxChannel} mx=${minOfMaxChannels}-${maxOfMaxChannels}`,
  );
  if (keyboardRows.length < 12) return null;

  // Always use the LAST (lowest / bottommost) coherent keyboard-background run.
  // The keyboard is physically at the bottom of the scan range; any story
  // content that happens to match the theme's background check appears above it
  // and forms earlier runs.  Picking the last qualifying run (≥ 24 px) is
  // therefore always the actual keyboard band, regardless of how many false
  // runs appear higher up.
  let runStart = keyboardRows[0];
  let runEnd = keyboardRows[0];
  let bestStart = -1;
  let bestEnd = -1;
  for (let i = 1; i < keyboardRows.length; i++) {
    const y = keyboardRows[i];
    if (y - keyboardRows[i - 1] <= 8) {
      runEnd = y;
    } else {
      if (runEnd - runStart >= 24) {
        bestStart = runStart; // always overwrite — prefer the lower run
        bestEnd = runEnd;
      }
      runStart = runEnd = y;
    }
  }
  if (runEnd - runStart >= 24) {
    bestStart = runStart;
    bestEnd = runEnd;
  }
  if (bestEnd < 0 || bestEnd - bestStart < 24) return null;

  // Scan several rows through the lowest key row. At each row, key-interior
  // runs represent individual keys; keyboard gaps and shadows break the runs.
  // Pick the row with the strongest bottom-row signature.
  type Segment = { x1: number; x2: number; y: number };
  let bestSegments: Segment[] = [];
  for (let y = Math.max(bestStart, bestEnd - 100); y <= bestEnd - 8; y += 2) {
    const segments: Segment[] = [];
    let start = -1;
    for (let x = 0; x < width; x++) {
      const idx = y * width * channels + x * channels;
      const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
      if (isKeyInterior(r, g, b)) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        if (x - start >= Math.max(8, Math.round(width * 0.015)) &&
            x - start <= Math.round(width * 0.42)) {
          segments.push({ x1: start, x2: x - 1, y });
        }
        start = -1;
      }
    }
    if (start >= 0 && width - start >= Math.max(8, Math.round(width * 0.015))) {
      segments.push({ x1: start, x2: width - 1, y });
    }

    // A valid bottom row has several keys and one clearly wider space bar.
    const usable = segments.filter(s => s.x1 > width * 0.01 && s.x2 < width * 0.99);
    if (usable.length >= 3 && usable.length <= 10) {
      const widest = Math.max(...usable.map(s => s.x2 - s.x1));
      const wideCount = usable.filter(s => s.x2 - s.x1 >= widest * 0.65).length;
      if (wideCount === 1 && widest >= width * 0.16) {
        const currentScore = widest + usable.length * width * 0.01;
        const previousScore = bestSegments.length
          ? Math.max(...bestSegments.map(s => s.x2 - s.x1)) + bestSegments.length * width * 0.01
          : -1;
        if (currentScore > previousScore) bestSegments = usable;
      }
    }
  }

  if (bestSegments.length < 3) return null;

  // Merge immediately-adjacent segments that were split by a key's glyph.
  // When the emoji icon (😊) or any other key label is rendered over the key
  // surface, those non-key-interior pixels break the run into a left strip and
  // a right strip. Without merging, the rightmost strip — which may be only
  // ~10 px wide — becomes the "closest left candidate", landing the tap on an
  // anti-aliasing fragment rather than the centre of the real smiley key.
  // Two segments are merged when the gap between them is narrower than one
  // minimum-key-width unit (scaled to screen width so it works on all devices).
  const mergeGap = Math.max(6, Math.round(width * 0.008));
  type Segment = (typeof bestSegments)[number];
  const merged: Segment[] = [];
  for (const seg of bestSegments) {
    const prev = merged[merged.length - 1];
    if (prev && seg.x1 - prev.x2 <= mergeGap) {
      // Extend the previous segment to absorb this fragment.
      prev.x2 = seg.x2;
    } else {
      merged.push({ ...seg });
    }
  }

  const space = merged.reduce((a, b) =>
    (a.x2 - a.x1) >= (b.x2 - b.x1) ? a : b,
  );
  const leftCandidates = merged
    .filter(s => s.x2 < space.x1)
    .sort((a, b) => b.x2 - a.x2);
  if (!leftCandidates[0]) return null;

  const spaceWidth = space.x2 - space.x1;

  // Second-pass glyph-split merge.
  //
  // The first-pass merge (mergeGap ~9 px) bridges tiny letter-glyph breaks,
  // but the 😊 emoji face is much wider (~30–50 px on 1080p screens) and
  // leaves the emoji key as two separate strips:
  //   left-strip  (before the face) : x1=~206, x2=~225  →  ~19 px
  //   right-strip (after  the face) : x1=~262, x2=~284  →  ~22 px
  //
  // With only the right-strip surviving as leftCandidates[0], the old size
  // guard (emojiWidth < spaceWidth * 0.12, i.e. 22 < 57) rejects it and
  // the whole function returns null — keyboard appears but smiley never taps.
  //
  // Detection: if the two rightmost left-of-space-bar candidates have a gap
  // in the "glyph range" (> 10 px, ≤ 48 px) AND their combined span is
  // plausible for a single key (10 %–55 % of the space bar), treat them as
  // the left-strip + right-strip of one emoji key and fuse them.
  // The > 10 px lower bound is safely above any real inter-key gap (~4–8 px),
  // so this never accidentally merges two distinct keys.
  let emoji = leftCandidates[0];
  if (leftCandidates.length >= 2) {
    const rightStrip = leftCandidates[0]; // closest to space bar
    const leftStrip  = leftCandidates[1]; // second closest
    const glyphGap     = rightStrip.x1 - leftStrip.x2;
    const combinedWidth = rightStrip.x2 - leftStrip.x1;
    const glyphGapMax  = Math.max(48, Math.round(width * 0.05));
    if (
      glyphGap > 10 &&
      glyphGap <= glyphGapMax &&
      combinedWidth >= spaceWidth * 0.10 &&
      combinedWidth <= spaceWidth * 0.55
    ) {
      // Fuse the two strips into the full emoji key bounding box.
      emoji = { x1: leftStrip.x1, x2: rightStrip.x2, y: rightStrip.y };
      logger.info(
        `[kbd-diag] glyph-split merge: strips [${leftStrip.x1},${leftStrip.x2}]+[${rightStrip.x1},${rightStrip.x2}]` +
        ` → [${emoji.x1},${emoji.x2}] (glyphGap=${glyphGap} combinedW=${combinedWidth} spaceW=${spaceWidth})`,
      );
    }
  }

  const gap = space.x1 - emoji.x2;
  const emojiWidth = emoji.x2 - emoji.x1;

  // Adjacency check: the emoji key must be immediately next to the space bar.
  // A generous gap handles rounded key corners while rejecting a missing row.
  if (gap > Math.max(32, emojiWidth * 0.75)) return null;

  // Key-size check: reject any candidate that is still implausibly narrow
  // after both merge passes.  The smiley key is always at least ~10 % of the
  // space-bar width on every device size (lowered from 12 % to give headroom
  // when the glyph-split fuse only partially reconstructs the key bounds).
  if (emojiWidth < spaceWidth * 0.10) return null;

  return {
    x: Math.round((emoji.x1 + emoji.x2) / 2),
    y: emoji.y,
  };
}

/**
 * Captures the current keyboard frame and locates the emoji key visually.
 * The caller should skip the emoji action when this returns null.
 */
export async function findKeyboardEmojiButton(
  serial: string,
): Promise<{ x: number; y: number } | null> {
  const img = await _captureScreenPixels(serial);
  return img ? findKeyboardEmojiButtonFromPixels(img) : null;
}

/**
 * Locates Instagram's story action icons (like / comment / share) by
 * reading actual on-screen pixels instead of guessing fixed coordinates.
 *
 * Why this exists: a `screen-layout-scan` on a real device story viewer
 * (Jul 2026) found only ONE opaque, unlabeled container for the entire
 * reply-bar region — Instagram draws it on a canvas with no accessible
 * child elements, so there is no content-desc/text/resource-id to search
 * for. Worse, that bar's on-screen position AND icon count both change
 * depending on content type (a plain story vs. a reposted Reel, which
 * uses a visually different, higher action bar) and per-story privacy
 * settings (the owner can disable likes, comments, or shares
 * individually, which removes icons and re-centers the rest). A single
 * hardcoded (x%, y%) pair can't track all of that — it was landing on
 * the reply text field or the story background instead of the icons,
 * which is exactly the bug this replaces.
 *
 * Approach: scan the bottom ~30% of the screen (where Instagram always
 * places these icons, under its own dark gradient scrim so they stay
 * legible over any background) for rows that are both (a) dark on
 * average — confirming the scrim is present — and (b) contain 1-4
 * compact bright clusters — the icon glyphs, always white/light against
 * that scrim regardless of the content behind it. Clusters are returned
 * left to right. Instagram always keeps the Like icon leftmost and the
 * Share/Send icon rightmost in these bars regardless of how many icons
 * sit between them, so callers can safely use the first/last cluster
 * without needing to identify every icon by shape. Callers should treat
 * a single cluster as ambiguous (can't tell Like from Share) and zero
 * clusters as "nothing to tap" — and skip the action rather than risk
 * tapping the wrong control.
 */
export async function findStoryActionIcons(serial: string): Promise<{ x: number; y: number }[] | null> {
  const img = await _captureScreenPixels(serial);
  if (!img) return null;
  const { width, height, channels, pixels } = img;
  if (!width || !height) return null;

  // Widened from 0.70–0.97 (Jul 2026): that band was calibrated against one
  // specific device's screenshot (1080×2226). This automation farm runs
  // several different phone models with different screen aspect ratios, and
  // the story reply-bar's relative Y position shifts with aspect ratio (and
  // with gesture-nav vs 3-button-nav bar height) — on a device where the bar
  // sits above 70% of height, the icon row fell entirely outside the old
  // band and the scan always returned 0 candidates, logging a false
  // "sharing disabled" even when the paper-plane was visibly on screen.
  // Widening the band costs a little scan time but doesn't add false
  // positives: the icon-sized/uniform-width/gap-isolation filters below
  // already reject anything that isn't a tight row of same-size glyphs.
  const bandTop = Math.round(height * 0.55);
  const bandBottom = Math.round(height * 0.99);
  const rowStep = 3;
  const brightThreshold = 165; // icon glyph luminance (white/light on dark scrim)
  const darkRowThreshold = 70; // row must average this dark to confirm the scrim is present

  const lumAt = (x: number, y: number) => {
    const idx = y * width * channels + x * channels;
    return (pixels[idx] + pixels[idx + 1] + pixels[idx + 2]) / 3;
  };

  type Row = { y: number; clusters: { x1: number; x2: number }[]; avgLum: number };
  const candidateRows: Row[] = [];

  for (let y = bandTop; y < bandBottom; y += rowStep) {
    let sum = 0;
    const brightMask = new Array<boolean>(width);
    for (let x = 0; x < width; x++) {
      const l = lumAt(x, y);
      sum += l;
      brightMask[x] = l > brightThreshold;
    }
    const avgLum = sum / width;
    if (avgLum > darkRowThreshold) continue; // bright content row, not the scrim — skip

    const clusters: { x1: number; x2: number }[] = [];
    let runStart = -1;
    for (let x = 0; x < width; x++) {
      if (brightMask[x]) {
        if (runStart === -1) runStart = x;
      } else if (runStart !== -1) {
        clusters.push({ x1: runStart, x2: x - 1 });
        runStart = -1;
      }
    }
    if (runStart !== -1) clusters.push({ x1: runStart, x2: width - 1 });

    // Keep only icon-sized clusters — not a stray bright caption/banner.
    const iconSized = clusters.filter(c => (c.x2 - c.x1) >= 6 && (c.x2 - c.x1) <= Math.round(width * 0.12));
    if (iconSized.length >= 1 && iconSized.length <= 4) {
      // Real icon glyphs (heart, paper-plane, speech-bubble) are all drawn
      // at the same fixed size, so their cluster widths land within a
      // narrow range of each other. The reply-box placeholder text ("Send
      // message") sits in this same band and, once split into per-word
      // bright runs, can pass the checks above too — but its "words" have
      // very uneven widths (e.g. "Send" vs "message"). This was observed
      // outranking a real single-icon row (only Like enabled) because the
      // placeholder text produced MORE clusters than the lone heart,
      // winning the cluster-count tie-break below and causing a tap into
      // the text field — which opens the keyboard instead of liking/
      // sharing. Reject rows whose cluster widths vary too much to be a
      // uniform icon set.
      const widths = iconSized.map(c => c.x2 - c.x1);
      const maxW = Math.max(...widths), minW = Math.min(...widths);
      if (maxW / minW <= 1.6) {
        // Second defense, added after a real-world miss: the reply-box
        // placeholder text ("Send message") sits to the LEFT of the real
        // icon group in Instagram's actual layout (text field, then heart,
        // then paper-plane, left to right) — a stray word/fragment from it
        // can survive the width-uniformity check above and still get
        // treated as "the leftmost icon" (assumed = Like), which is how a
        // tap meant for Like landed in the message field, and a tap meant
        // for Share landed on the real heart one slot to its right instead
        // (both real icons shifted one index right by the fake entry).
        // The real icon group is always packed tightly together (heart and
        // share/paper-plane sit right next to each other); a text fragment
        // is isolated from that group by a much bigger gap than the icons'
        // own spacing. Drop anything left of an outsized gap so only the
        // tightly-packed real icon group remains.
        let group = iconSized;
        if (group.length >= 2) {
          const gaps: number[] = [];
          for (let i = 1; i < group.length; i++) gaps.push(group[i].x1 - group[i - 1].x2);
          const maxGap = Math.max(...gaps);
          const maxGapIdx = gaps.indexOf(maxGap);
          const otherGaps = gaps.filter((_, i) => i !== maxGapIdx);
          const avgOtherGap = otherGaps.length ? otherGaps.reduce((a, b) => a + b, 0) / otherGaps.length : maxGap;
          const isolated = otherGaps.length > 0 ? maxGap > avgOtherGap * 2.2 : maxGap > maxW * 2.5;
          if (isolated) group = group.slice(maxGapIdx + 1);
        }
        if (group.length >= 1) candidateRows.push({ y, clusters: group, avgLum });
      }
    }
  }

  if (candidateRows.length === 0) return [];

  // Root-cause fix (12 Jul 2026, user-reported): this used to rank
  // candidates by cluster count first (most distinct clusters wins, ties
  // broken by darkness). That let a coincidental content match — a poll,
  // mention chip, or link sticker rendered on a dark background somewhere
  // in the middle of the frame, which can easily produce 2-4 bright
  // uniform-ish clusters — outrank the REAL reply bar whenever the real
  // bar happened to only show fewer/dimmer clusters that story (e.g. only
  // 2 icons visible, or a lighter scrim over a bright background). Two
  // real-device captures in the same session picked rows at 65% and 88%
  // of screen height for what should be the same physical control —
  // confirming the ranking was landing on unrelated content, not just a
  // slightly-off calibration.
  //
  // The reply bar is a system-anchored control: on every device in this
  // farm it sits at the LOWEST position in the frame that still shows a
  // qualifying dark+icon row (there is nothing below it but the nav-bar
  // inset). Any false content match is virtually always positioned higher
  // up the screen than that, since Instagram deliberately avoids drawing
  // captions/stickers into the reply-bar's own footprint. Prefer the
  // bottom-most (largest y) qualifying row; only fall back to
  // cluster-count/darkness to break an exact tie.
  candidateRows.sort((a, b) => b.y - a.y || b.clusters.length - a.clusters.length || a.avgLum - b.avgLum);
  const best = candidateRows[0];

  return best.clusters
    .map(c => ({ x: Math.round((c.x1 + c.x2) / 2), y: best.y }))
    .sort((a, b) => a.x - b.x);
}

/**
 * Attempts to locate Instagram's story share (paper-plane) button via the
 * UIAutomator accessibility tree BEFORE falling back to the pixel-scan in
 * `findStoryActionIcons`.
 *
 * CONFIRMED (device log, 15 Jul 2026): Instagram DOES expose the paper-plane
 * icon as a proper accessible element on this device/build:
 *
 *   class=android.widget.ImageView
 *   rid=com.instagram.android:id/toolbar_reshare_button
 *   cd=Share
 *   bounds=[948,2122][1058,2226]   (1080×2460 device)
 *
 * Strategy 1 (primary): find by resource-id `toolbar_reshare_button` and
 * return its bounds-centre.  The resource-id is stable across screen sizes
 * and does not require any arithmetic, percentage estimates, or coordinate
 * guessing — it directly addresses the real element.
 *
 * Strategy 2 (fallback): label probe — known content-desc strings the
 * paper-plane has been labelled with on some Instagram builds.  Must pass
 * a sanity check: x > 60 % of screen width AND y in the lower 40 % of
 * screen height to reject accidental matches elsewhere in the tree.
 *
 * REMOVED (v1.1.581): positional probe — found the text-input field.
 * REMOVED (v1.1.582): text-field anchor — was a coordinate estimate (75 %
 *   of the remaining icon zone), not a true a11y lookup.  Replaced by the
 *   resource-id lookup above, which addresses the button directly.
 *
 * Comprehensive diagnostic logging of every node in the lower 35 % of the
 * screen is written via `onLog` on every call so a single Log-tab run shows
 * the full a11y tree at the moment of each share attempt.
 */
export async function findStoryShareButtonViaA11y(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const share = _findUniqueLiveActionNode(
    xml,
    [":id/toolbar_reshare_button"],
    ["Share"],
    onLog,
  );
  if (!share) onLog?.("[story-share] live toolbar_reshare_button node not found or ambiguous — skipping share");
  return share;

  // ── Diagnostic: emit every node whose vertical centre sits in the lower
  //    35 % of the screen (the story reply-bar zone).  class, resource-id,
  //    content-desc, text, bounds, and clickability are all included so a
  //    single Log-tab output is enough to identify the real a11y signal on
  //    any device / Instagram build.
  const diagYMin = Math.round(h * 0.65);
  {
    const nodeRe2 = /<node\s([^>]+?)\s*\/?>/g;
    let nm: RegExpExecArray | null;
    const diagLines: string[] = [];
    while ((nm = nodeRe2.exec(xml)) !== null) {
      const a = nm[1];
      const bm = a.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bm) continue;
      const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
      if (cy < diagYMin) continue;
      const cls = (a.match(/\bclass="([^"]*)"/)    ?? [])[1] ?? "";
      const rid = (a.match(/resource-id="([^"]*)"/) ?? [])[1] ?? "";
      const cd  = (a.match(/content-desc="([^"]*)"/) ?? [])[1] ?? "";
      const txt = (a.match(/\btext="([^"]*)"/)     ?? [])[1] ?? "";
      const clk = /clickable="true"/.test(a) ? "clickable" : "non-clickable";
      diagLines.push(
        `  [a11y-diag] ${clk} | class=${cls} | rid=${rid}` +
        ` | cd=${cd} | text=${txt} | bounds=[${bm[1]},${bm[2]}][${bm[3]},${bm[4]}]`,
      );
    }
    if (diagLines.length === 0) {
      onLog?.(`  [a11y-diag] no nodes in lower 35% (y>${diagYMin}, screen ${w}x${h})`);
    } else {
      onLog?.(`  [a11y-diag] ${diagLines.length} node(s) in lower 35% (y>${diagYMin}, screen ${w}x${h}):`);
      diagLines.forEach(l => onLog?.(l));
    }
  }

  // ── Strategy 1: resource-id lookup (primary).
  //    toolbar_reshare_button is the paper-plane icon — confirmed present
  //    and clickable on this device build with cd="Share".  Finding it by
  //    resource-id requires no coordinate arithmetic at all.
  {
    const RID = "com.instagram.android:id/toolbar_reshare_button";
    const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
    let m: RegExpExecArray | null;
    while ((m = nodeRe.exec(xml)) !== null) {
      const a = m[1];
      if (!a.includes(RID)) continue;
      const bm = a.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bm) continue;
      const cx = Math.round((Number(bm[1]) + Number(bm[3])) / 2);
      const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
      // Sanity: must be in the lower half of the screen (not a header icon
      // from some other screen that happens to share the resource-id).
      if (cy < h * 0.50) continue;
      onLog?.(
        `  [a11y-diag] Strategy 1 (resource-id): found toolbar_reshare_button` +
        ` at (${cx},${cy}) from bounds=[${bm[1]},${bm[2]}][${bm[3]},${bm[4]}]`,
      );
      return { x: cx, y: cy };
    }
    onLog?.("  [a11y-diag] Strategy 1: toolbar_reshare_button not in tree — trying label probe");
  }

  // ── Strategy 2: label probe fallback.
  //    Rare, but some Instagram builds label the icon with a content-desc.
  const labelCandidates = [
    "Share to Direct", "Send to Direct", "Direct", "Share to",
    "story_share", "direct_share",
  ];
  for (const label of labelCandidates) {
    const found = _findElem(xml, label);
    // Paper-plane must be right of 60 % of screen width AND in lower 40 %
    // of height.  Anything left of centre is a false match elsewhere.
    if (found && found.x > w * 0.60 && found.y > h * 0.60) {
      onLog?.(
        `  [a11y-diag] Strategy 2 (label): matched "${label}" at (${found.x},${found.y})`,
      );
      return found;
    } else if (found) {
      onLog?.(
        `  [a11y-diag] Strategy 2 (label): matched "${label}" at (${found.x},${found.y})` +
        ` but failed sanity check (need x>${Math.round(w * 0.60)}, y>${Math.round(h * 0.60)}) — rejected`,
      );
    }
  }

  onLog?.("  [a11y-diag] no usable a11y signal — falling back to pixel scan");
  return null;
}

/**
 * Locates Instagram's story Like button via the UIAutomator accessibility
 * tree, using the confirmed resource-id on this device/build:
 *
 *   class=android.widget.ImageView
 *   rid=com.instagram.android:id/toolbar_like_button
 *   cd=Like Story
 *   bounds=[838,2122][948,2226]   (1080×2460 device, confirmed 15 Jul 2026)
 *
 * Using the a11y element replaces the previous double-tap at a fixed
 * percentage of screen centre (w*0.50, h*0.44), which violated the
 * project rule against hardcoded coordinates and was not reliably
 * registering as a like on this farm's devices.
 *
 * Prefer an explicit Like/Unlike Story semantic label, but do not require it:
 * some builds expose only the live toolbar resource ID. Because a build can
 * misreport that ID on the adjacent Comment control, the ID is cross-checked
 * against the live Comment node and the left-to-right action-row geometry.
 */
export async function findStoryLikeButtonViaA11y(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const nodes = _liveActionNodes(xml);
  const { h } = getScreenSize(serial);
  const semanticLabels = new Set(["like story", "unlike story", "like", "unlike"]);
  const isCompactAction = (node: LiveActionNode) =>
    node.y > h * 0.50 &&
    node.width <= 180 &&
    node.height <= 180 &&
    node.actionOwnerIndex != null &&
    node.enabled &&
    !/^\s*[\d,.]+[KMB]?\s*$/i.test(node.text);
  const lowerActions = nodes.filter(isCompactAction);
  const semanticCandidates = lowerActions.filter(node =>
    semanticLabels.has(node.contentDesc.trim().toLowerCase()),
  );

  if (semanticCandidates.length === 1) {
    const like = semanticCandidates[0];
    const owner = nodes[like.actionOwnerIndex!];
    onLog?.(
      `[story-like] semantic node: desc="${like.contentDesc}" ` +
      `rid="${like.resourceId || ""}" child=(${like.x},${like.y}) ` +
      `owner=(${owner.x},${owner.y})`,
    );
    return { x: like.x, y: like.y };
  }

  const resourceCandidates = lowerActions.filter(node =>
    node.resourceId.endsWith(":id/toolbar_like_button"),
  );
  const commentCandidates = lowerActions.filter(node =>
    /comment|reply/i.test(`${node.resourceId} ${node.contentDesc} ${node.text}`),
  );
  const resourceLike = resourceCandidates.length === 1 ? resourceCandidates[0] : null;
  const overlappingComment = resourceLike
    ? commentCandidates.find(comment =>
      Math.abs(comment.y - resourceLike.y) <= 32 &&
      Math.abs(comment.x - resourceLike.x) <= 32,
    ) ?? null
    : null;

  if (resourceLike && !overlappingComment) {
    const owner = nodes[resourceLike.actionOwnerIndex!];
    onLog?.(
      `[story-like] resource node accepted without semantic label: ` +
      `rid="${resourceLike.resourceId}" child=(${resourceLike.x},${resourceLike.y}) ` +
      `owner=(${owner.x},${owner.y})`,
    );
    return { x: resourceLike.x, y: resourceLike.y };
  }

  // If the resource-id lands on the Comment control, use the nearest compact
  // action immediately to its left only when the row supplies exactly one
  // plausible predecessor. This preserves a real Like tap without guessing
  // from screen percentages or blindly trusting the mislabeled ID.
  if (resourceLike && overlappingComment) {
    const predecessorPositions = lowerActions
      .filter(node =>
        node.x < overlappingComment.x - 24 &&
        Math.abs(node.y - overlappingComment.y) <= Math.max(80, Math.round(h * 0.04)) &&
        /(?:ImageView|Button)$/i.test(node.className) &&
        !/comment|reply|composer|message|send/i.test(
          `${node.resourceId} ${node.contentDesc} ${node.text}`,
        ),
      )
      .sort((a, b) => b.x - a.x)
      .filter((node, index, all) =>
        index === 0 ||
        Math.abs(node.x - all[index - 1].x) > 20 ||
        Math.abs(node.y - all[index - 1].y) > 20,
      );
    const like = predecessorPositions[0] ?? null;
    const horizontalGap = like ? overlappingComment.x - like.x : Number.POSITIVE_INFINITY;
    if (like && horizontalGap >= 40 && horizontalGap <= 220) {
      onLog?.(
        `[story-like] toolbar_like_button overlapped Comment at ` +
        `(${resourceLike.x},${resourceLike.y}); using sole left action ` +
        `(${like.x},${like.y}) as Like (gap=${horizontalGap})`,
      );
      return { x: like.x, y: like.y };
    }
    onLog?.(
      `[story-like] skipped: toolbar_like_button overlaps Comment and ` +
      `no plausible left-adjacent heart was found`,
    );
    return null;
  }

  onLog?.(
    `[story-like] skipped: no unique semantic Like node or safe live resource ` +
    `candidate (semantic=${semanticCandidates.length}, resource=${resourceCandidates.length})`,
  );
  return null;
}

/**
 * Locate the story reply composer before opening the keyboard.
 *
 * Instagram has shipped several story-viewer layouts where the visible
 * "Send message" bar is present but `message_composer_container` is absent
 * from the accessibility tree. Keep this locator tied to the current story
 * viewer's lower bar rather than requiring one resource-id from one build.
 */
export async function findStoryReplyComposerViaA11y(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { w, h } = getScreenSize(serial);

  type Candidate = {
    x: number;
    y: number;
    width: number;
    score: number;
    reason: string;
    bounds: string;
  };
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) {
    onLog?.("[story-composer] UI dump unavailable");
    return null;
  }

  const candidates: Candidate[] = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  let lowerNodeCount = 0;

  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const boundsMatch = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!boundsMatch) continue;

    const x1 = Number(boundsMatch[1]);
    const y1 = Number(boundsMatch[2]);
    const x2 = Number(boundsMatch[3]);
    const y2 = Number(boundsMatch[4]);
    const width = x2 - x1;
    const height = y2 - y1;
    const x = Math.round((x1 + x2) / 2);
    const y = Math.round((y1 + y2) / 2);
    if (y < h * 0.65 || y > h * 0.95) continue;
    lowerNodeCount++;
    if (width < w * 0.12 || height <= 0 || height > h * 0.18) continue;

    const resourceId = attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    const text = attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "";
    const contentDesc = attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "";
    const hint = attrs.match(/\bhint="([^"]*)"/i)?.[1] ?? "";
    const className = attrs.match(/\bclass="([^"]*)"/i)?.[1] ?? "";
    const searchable = `${resourceId} ${text} ${contentDesc} ${hint}`.replace(/\s+/g, " ").trim();
    const lowerSearchable = searchable.toLowerCase();

    // Never mistake the bottom navigation or a known story action icon for
    // the reply bar. The composer is a wide lower-screen control.
    if (/(?:feed_tab|home_tab|clips_tab|reels_tab|profile_tab|toolbar_like|reshare|send_button|back|home|profile)/i.test(resourceId)) {
      continue;
    }

    let score = 0;
    let reason = "";
    if (/message_composer_container/i.test(resourceId)) {
      score += 100;
      reason = "message_composer_container";
    }
    if (/(?:composer_text|story_reply|reply_composer|thread_composer)/i.test(resourceId)) {
      score += 90;
      reason ||= "composer resource-id";
    }
    if (/(?:send message|message or reaction|reply to|reply)/i.test(lowerSearchable)) {
      score += 80;
      reason ||= `reply label "${searchable}"`;
    }
    if (/android\.widget\.EditText/i.test(className)) {
      score += 65;
      reason ||= "lower EditText";
    }
    // Do not accept a merely wide/clickable lower-screen node as the
    // composer. When Story replies are disabled, Instagram can still expose
    // an unrelated lower control (or the canvas-backed reply area) in this
    // zone. Treating geometry alone as proof caused the emoji-comment path to
    // tap a visible "Send message" area even though replies were disabled.
    // A semantic composer resource-id, label, or EditText is required.
    if (score === 0) continue;

    candidates.push({
      x,
      y,
      width,
      score,
      reason,
      bounds: `[${x1},${y1}][${x2},${y2}]`,
    });
  }

  candidates.sort((a, b) => b.score - a.score || b.width - a.width);
  const best = candidates[0];
  if (best) {
    onLog?.(
      `[story-composer] matched ${best.reason} at (${best.x},${best.y}) ` +
      `bounds=${best.bounds} score=${best.score} candidates=${candidates.length} ` +
      `lowerNodes=${lowerNodeCount}`,
    );
    return { x: best.x, y: best.y };
  }

  onLog?.(
    `[story-composer] no candidate (lowerNodes=${lowerNodeCount}, ` +
    `screen=${w}x${h})`,
  );
  return null;
}

/**
 * Fast, screenshot-based "is the story viewer still on screen?" check.
 *
 * Why this exists: the story per-slide loop in `runViewStoriesFromFeedLoop`
 * calls a "still in story viewer?" gate before every tap (like, share-start,
 * post-share-tap, pre-Send, advance) to avoid blind-tapping the home feed
 * once a story auto-advances/exits mid-sequence. That gate used to be
 * `findHomeTab`, which requires a full `uiautomator dump` + `adb pull` —
 * measured at ~3-4s per call on this farm's devices. Calling it up to 5-6
 * times inside a single ~5-6s story slide was consuming the ENTIRE slide
 * timer on safety checks alone, before any scheduled like/share even fired
 * — the real cause of "everything stalls, nothing is instant" even after
 * the deliberate pre-action watch delay was removed (v1.1.485): removing a
 * 250ms delay does nothing when the very next line blocks for 3-4s anyway.
 *
 * `adb exec-out screencap -p` (already used by `findStoryActionIcons`) is
 * ~10x+ faster (~100-300ms). This scans a thin band near the top of the
 * screen for Instagram's segmented story progress bar — 2+ bright,
 * near-equal-width, evenly-spaced capsule segments spanning most of the
 * screen width. That signature only ever appears in the story viewer;
 * the feed header, Reels, and DM inbox never draw it.
 *
 * Deliberately asymmetric return contract: only ever returns `true`
 * (confidently "still in the story viewer") or `null` ("can't tell from
 * pixels alone"). It NEVER returns a confident `false`, because a wrong
 * "still open" is dangerous (causes a blind tap on the real feed
 * underneath — the exact bug this whole check exists to prevent), while a
 * missed "still open" is merely conservative. Single-story trays (no
 * multi-segment bar to detect) and any other ambiguous screenshot fall
 * through as `null` on purpose — callers MUST fall back to the slower but
 * proven `findHomeTab`-based check whenever this returns `null`, not treat
 * `null` as "closed".
 */
export async function isStoryViewerOpenFast(serial: string): Promise<boolean | null> {
  const img = await _captureScreenPixels(serial);
  if (!img) {
    // Root-cause fix (12 Jul 2026): this used to fail SILENTLY. If a
    // device's screencap PNG ever fails to capture or decode (timeout,
    // unsupported bit depth/color type, truncated buffer), _captureScreenPixels
    // swallows the error and returns null — which means every single call
    // on that device falls straight through to the slow uiautomator-dump
    // path, permanently, with zero visibility that the "fast" check was
    // never actually running. Logging here is the only way to tell "fast
    // check is failing to even capture" apart from "fast check ran but the
    // bar pattern wasn't detected" from the server log.
    logger.warn({ serial }, "[isStoryViewerOpenFast] screenshot capture/decode failed — always falling back to slow check on this device/frame");
    return null;
  }
  const { width, height, channels, pixels } = img;
  if (!width || !height) return null;

  const lumAt = (x: number, y: number) => {
    const idx = y * width * channels + x * channels;
    return (pixels[idx] + pixels[idx + 1] + pixels[idx + 2]) / 3;
  };

  // Progress-bar segments sit in a thin strip just under the status bar /
  // camera cutout. Scan several rows in that region to tolerate devices
  // with different status-bar heights or notch designs.
  //
  // Widened + relaxed (12 Jul 2026): the original band (1.5%-6% height,
  // threshold 150, uniform-width ratio 1.8, coverage 55%) was tuned against
  // one reference capture and, per user report, was essentially NEVER
  // matching on a real 1080×2460 device in the field — every check fell
  // back to the ~3-4s uiautomator dump, which fully explains why likes/
  // shares still weren't landing quickly despite the fast-path fix. Widened
  // the search band and relaxed every threshold so more real devices/
  // status-bar heights/lighting conditions are covered; the multi-segment,
  // near-uniform-width, wide-spanning pattern this looks for is still
  // distinctive enough that it won't false-positive on ordinary UI chrome.
  const bandTop = Math.round(height * 0.008);
  const bandBottom = Math.round(height * 0.10);
  const brightThreshold = 110; // segments are near-white even when "unwatched"/dimmed, but can read dimmer over dark gradients than first assumed

  let bestClusterCount = 0;
  let rowsScanned = 0;

  for (let y = bandTop; y <= bandBottom; y += 2) {
    rowsScanned++;
    const clusters: { x1: number; x2: number }[] = [];
    let runStart = -1;
    for (let x = 0; x < width; x++) {
      const bright = lumAt(x, y) > brightThreshold;
      if (bright) {
        if (runStart === -1) runStart = x;
      } else if (runStart !== -1) {
        clusters.push({ x1: runStart, x2: x - 1 });
        runStart = -1;
      }
    }
    if (runStart !== -1) clusters.push({ x1: runStart, x2: width - 1 });

    // The progress bar divides the width into several near-equal segments
    // with small gaps. Reject rows that don't look like that pattern —
    // a single edge-to-edge bright run is a header/banner, not a bar.
    if (clusters.length < 2) continue;
    const widths = clusters.map(c => c.x2 - c.x1);
    const maxW = Math.max(...widths), minW = Math.min(...widths);
    if (maxW / minW > 2.6) continue; // segments must be roughly-uniform width (relaxed from 1.8)
    const covered = widths.reduce((a, b) => a + b, 0);
    if (covered < width * 0.42) continue; // segments must span most of the width (relaxed from 55%)

    if (clusters.length > bestClusterCount) bestClusterCount = clusters.length;
  }

  if (bestClusterCount < 2) {
    logger.debug({ serial, rowsScanned, bestClusterCount, width, height }, "[isStoryViewerOpenFast] no progress-bar pattern found — falling back to slow check");
    return null;
  }
  return true;
}

/**
 * Read the current Story progress from the transient in-memory screencap.
 * Returns null when the progress row cannot be identified.
 */
export async function readStoryProgress(serial: string): Promise<number | null> {
  const img = await _captureScreenPixels(serial);
  if (!img) return null;
  const { width, height, channels, pixels } = img;
  const lum = (x: number, y: number) => {
    const i = (y * width + x) * channels;
    return (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
  };
  for (let y = Math.round(height * 0.008); y <= Math.round(height * 0.10); y += 2) {
    const bright: Array<{ x1: number; x2: number }> = [];
    let start = -1;
    for (let x = 0; x < width; x++) {
      if (lum(x, y) > 110) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        if (x - start >= Math.max(3, width * 0.01)) bright.push({ x1: start, x2: x - 1 });
        start = -1;
      }
    }
    if (start >= 0) bright.push({ x1: start, x2: width - 1 });
    if (bright.length < 2) continue;
    const widths = bright.map(c => c.x2 - c.x1 + 1);
    const max = Math.max(...widths), min = Math.min(...widths);
    if (max / Math.max(1, min) > 2.6) continue;
    const total = bright.reduce((sum, c) => sum + c.x2 - c.x1 + 1, 0);
    if (total < width * 0.42) continue;
    // The active segment is the right-most bright segment; use its relative
    // width as a conservative progress estimate within the visible row.
    const segmentWidth = Math.max(...widths);
    const activeWidth = bright[bright.length - 1].x2 - bright[bright.length - 1].x1 + 1;
    return Math.min(1, Math.max(0, (bright.length - 1 + activeWidth / segmentWidth) / bright.length));
  }
  return null;
}

/**
 * Locate Instagram's bottom-nav Home tab (the house icon, leftmost of the
 * 5 nav items) via the real accessibility tree instead of a guessed screen
 * percentage. Percentage-based taps drift depending on device screen
 * ratio/software chrome and were landing on a feed post instead of the nav
 * bar. Instagram exposes this control with content-desc "Home" (selected
 * state is sometimes "Home, selected" — matched as a prefix, not exact, to
 * catch both). Falls back to null if not found so the caller can decide on
 * a fixed-percentage fallback.
 */
/**
 * Find any clickable element whose text or content-desc exactly matches
 * `label` (case-sensitive). Used to locate dynamic share-sheet buttons
 * ("Repost", "Close") that appear at unpredictable positions.
 */
export async function findButtonByLabel(serial: string, label: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  return _findElem(xml, label);
}

/**
 * Find Instagram's Edit profile control using the exact locator that the
 * working Update Profile Picture flow used: desc="Edit profile" and bounds on
 * that same live UIAutomator node, regardless of attribute order.
 */
export function findEditProfileButtonInUiXml(
  xml: string,
): { x: number; y: number; matchedBy: string } | null {
  const match =
    xml.match(/desc="Edit profile"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) ||
    xml.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]*desc="Edit profile"/);
  if (!match) return null;
  return {
    x: Math.round((Number(match[1]) + Number(match[3])) / 2),
    y: Math.round((Number(match[2]) + Number(match[4])) / 2),
    matchedBy: 'avatar flow: desc="Edit profile" with same-node bounds',
  };
}

/**
 * Locate the post-picker Next control from the live UIAutomator tree.
 * Instagram has builds where the top-bar control is rendered without text or
 * content-desc, so this deliberately uses the node's current bounds and
 * clickability rather than a fixed screen coordinate.
 */
export async function findPostNextButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { w, h } = getScreenSize(serial);
  const fallback = { x: Math.round(w * 0.90), y: Math.round(h * 0.055) };
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;

  const labelled = _findElem(xml, "Next", "Continue");
  if (labelled) return labelled;

  const byResource = _findByResId(xml, ":id/next_button", ":id/next");
  if (byResource) return byResource;

  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  const candidates: { x: number; y: number; area: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
    const bw = x2 - x1, bh = y2 - y1;
    if (bw <= 0 || bh <= 0) continue;
    const centerX = (x1 + x2) / 2, centerY = (y1 + y2) / 2;
    if (centerY > h * 0.14 || centerX < w * 0.72) continue;
    if (bw > w * 0.28 || bh > h * 0.10) continue;
    const text = (attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "").toLowerCase();
    const desc = (attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "").toLowerCase();
    const rid = (attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "").toLowerCase();
    if (/close|cancel|back|dismiss|x\b/.test(`${text} ${desc} ${rid}`)) continue;
    candidates.push({ x: Math.floor(centerX), y: Math.floor(centerY), area: bw * bh });
  }
  candidates.sort((a, b) => a.area - b.area);
  if (candidates[0]) return { x: candidates[0].x, y: candidates[0].y };

  // Do not guess a coordinate when Instagram has not exposed a visible Next
  // control. The caller must wait for the live label to appear instead.
  return null;
}

/**
 * Locate Instagram's location-picker search field. This is deliberately
 * resource-id based: the field's visible hint/text varies by build, while
 * row_search_edit_text is present in the live location-picker dump.
 */
export async function findLocationSearchField(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  return _findByResId(xml, ":id/row_search_edit_text");
}

/**
 * Locate the optional Add button in Instagram's location Map preview sheet.
 * This must not use findButtonByLabel("Add"): that lookup is intentionally
 * substring-based and can match the final post screen's "Add audio" row.
 */
export async function findLocationMapPreviewAdd(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml || !/Map preview/i.test(xml)) return null;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const labelMatch =
      attrs.match(/text="Add"[^>]*bounds="([^"]+)"/i) ??
      attrs.match(/content-desc="Add"[^>]*bounds="([^"]+)"/i);
    if (!labelMatch) continue;
    const center = _parseCenter(labelMatch[1]);
    if (center) return center;
  }
  return null;
}

/**
 * Finds the DM-share Send button on the share sheet after a recipient has been
 * selected.  Tries resource-ids first (direct_send_button_multi_select and
 * send_button are the two known ids) before falling back to the label "Send".
 * More reliable than findButtonByLabel("Send") which can miss the button when
 * IG uses a custom view with no text/content-desc attribute.
 */
export async function findDmSendButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  return (
    _findByResId(xml, ":id/direct_send_button_multi_select", ":id/send_button") ??
    _findElem(xml, "Send")
  );
}

/**
 * Clear the Instagram search bar before typing a new username.
 *
 * The previous approach sent `KEYCODE_CTRL_A` via `adb shell input keyevent`
 * expecting a "select all" then typed over the selection — but that command
 * cannot send modifier+key chords on Android.  `KEYCODE_CTRL_A` is silently
 * ignored (or does something unrelated), so old search text is never cleared
 * and the new username gets appended after it instead of replacing it.
 *
 * Fix strategy (node-first, belt-and-suspenders):
 *  1. Dump UI and look for Instagram's search-bar clear button by resource-id
 *     or label.  Tap it if found (best-effort — catches most builds), and wait
 *     for that tap to finish before sending any key event.
 *  2. ALWAYS follow up with KEYCODE_MOVE_END + 60 × KEYCODE_DEL regardless of
 *     whether the X button was found or tapped.  Instagram's EditText `text`
 *     attribute frequently reports "" in the UIAutomator dump even when the
 *     field has visible text, so reading text-length and bailing on 0 silently
 *     leaves stale text in place.  60 backspaces on an already-empty field are
 *     harmless; on a field with text they always clear it. The sweep is sent
 *     as one ADB invocation rather than 60 separate child processes.
 *
 * The key-event commands are awaited deliberately.  Starting them without
 * awaiting lets the caller tap another surface while the field-clear command
 * is still in flight; that can send a tap and key events to different screens.
 */
export async function clearInstagramSearchBar(
  serial: string,
  onLog?: (msg: string) => void,
  options?: { skipNodeLookup?: boolean },
): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  if (!options?.skipNodeLookup) {
    const xml = await _uiDump(adb, serial).catch(() => "");
    if (!xml) return;

    // Strategy 1 — node-based clear button (best-effort, no coordinates needed)
    const clearBtn =
      _findByResId(xml,
        ":id/search_bar_delete_icon",
        ":id/search_bar_clear_button",
        ":id/clear_search_button",
        ":id/clear_button",
        ":id/action_clear_text",
        ":id/search_close_btn",
        ":id/query_refinement",
      ) ??
      _findElem(xml, "Clear search", "Clear text", "Clear");

    if (clearBtn) {
      onLog?.(`Follow: tapping search bar clear button at (${clearBtn.x},${clearBtn.y})`);
      await runInputShell(
        serial,
        ["tap", String(clearBtn.x), String(clearBtn.y)],
        "search clear button",
      );
      await _sleep(300);
    }
  } else {
    onLog?.("Follow: search bar already focused — clearing with key events without another UI dump");
  }

  // Strategy 2 — unconditional KEYCODE_MOVE_END + backspace sweep.
  // The focused-field path deliberately avoids a second UIAutomator dump:
  // the caller has just validated and tapped the live Search node, so another
  // dump can block for the full device-specific UIAutomator timeout.
  onLog?.(`Follow: sending KEYCODE_MOVE_END + 60× KEYCODE_DEL to ensure search bar is clear`);
  await runInputShell(serial, ["keyevent", "123"], "keyevent"); // KEYCODE_MOVE_END → cursor to end
  await _sleep(80);
  await runInputShell(
    serial,
    ["keyevent", ...Array.from({ length: 60 }, () => "67")],
    "keyevent sweep",
  ); // KEYCODE_DEL (backspace)
  await _sleep(200);
}

type SearchFieldVisualMatch = { x: number; y: number; template: string };
type SearchFieldReference = { name: string; width: number; height: number; gray: Buffer };

/**
 * Match Instagram's actual search-field artwork rather than depending on the
 * accessibility tree.  Instagram has two themes/copy variants and three
 * states (normal, tapped-empty, target-present); all six references are tried.
 * Matching uses normalized luminance, so light/dark colour inversion does not
 * change the result.  Size is a search dimension, never a fixed coordinate.
 */
const followSearchMatchesInFlight = new Map<string, Promise<SearchFieldVisualMatch | null>>();
let followSearchReferences: SearchFieldReference[] | null = null;

async function findInstagramSearchFieldByPixelsInternal(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<SearchFieldVisualMatch | null> {
  const screen = await _captureScreenPixels(serial);
  if (!screen || screen.channels < 3) return null;
  if (!followSearchReferences) {
    const names = [
      // This lookup happens before the field is tapped. Only compare the two
      // normal, untouched reference images; tapped/target states can match
      // unrelated text or grid content more strongly.
      "V1_1787004021661.jpg", "V2_1787004021661.jpg",
    ];
    const referenceRoots = [
      path.resolve(process.cwd(), "attached_assets"),
      // Packaged Electron build: build.mjs ships these beside the API bundle.
      path.resolve(path.dirname(path.resolve(process.argv[1] ?? __filename)), "search-field-refs"),
    ];
    const refs: SearchFieldReference[] = [];
    for (const name of names) {
      for (const root of referenceRoots) {
        try {
          const { data, info } = await sharp(path.join(root, name))
            .greyscale().raw().toBuffer({ resolveWithObject: true });
          refs.push({ name, width: info.width, height: info.height, gray: data });
          break;
        } catch {
          // Try the next known runtime asset root.
        }
      }
    }
    followSearchReferences = refs;
  }
  const refs = followSearchReferences;
  if (!refs.length) return null;

  // Convert the captured image once. The previous implementation recomputed
  // the RGB buffer offset and read three channels for every template sample.
  const screenGray = new Uint8Array(screen.width * screen.height);
  for (let i = 0, p = 0; i < screenGray.length; i++, p += screen.channels) {
    screenGray[i] = Math.round((screen.pixels[p] + screen.pixels[p + 1] + screen.pixels[p + 2]) / 3);
  }
  let best: (SearchFieldVisualMatch & { distance: number }) | null = null;
  // Match the reference directly by absolute grayscale pixel distance. The
  // field is always in the top 15%; limiting the search to that strip prevents
  // the feed from becoming a competing match.
  const scales = [0.5, 0.65, 0.8, 1, 1.25, 1.5, 1.8, 2.2, 2.7];
  const distanceAt = (
    refIndex: number,
    scale: number,
    x: number,
    y: number,
    sampleStep: number,
  ): number => {
    const ref = refs[refIndex];
    const tw = Math.round(ref.width * scale);
    const th = Math.round(ref.height * scale);
    let total = 0;
    let count = 0;
    for (let ty = 0; ty < ref.height; ty += sampleStep) {
      const sy = y + Math.min(th - 1, Math.round(ty * scale));
      for (let tx = 0; tx < ref.width; tx += sampleStep) {
        const sx = x + Math.min(tw - 1, Math.round(tx * scale));
        total += Math.abs(screenGray[sy * screen.width + sx] - ref.gray[ty * ref.width + tx]);
        count++;
      }
    }
    return total / Math.max(1, count);
  };
  const consider = (refIndex: number, scale: number, x: number, y: number) => {
    const ref = refs[refIndex];
    const tw = Math.round(ref.width * scale), th = Math.round(ref.height * scale);
    if (x < 0 || y < 0 || x + tw > screen.width || y + th > screen.height) return;
    const distance = distanceAt(refIndex, scale, x, y, 3);
    if (!best || distance < best.distance) {
      best = { x: Math.round(x + tw / 2), y: Math.round(y + th / 2), distance, template: ref.name };
    }
  };

  // Scan the top 15% at the reference's native scale first, then the known
  // device scale variants. Four-pixel movement is enough to locate the bar;
  // the returned point is always the matched rectangle's centre.
  for (let refIndex = 0; refIndex < refs.length; refIndex++) {
    const ref = refs[refIndex];
    for (const scale of scales) {
      const tw = Math.round(ref.width * scale), th = Math.round(ref.height * scale);
      if (tw < 100 || th < 25 || tw > screen.width || th >= Math.round(screen.height * 0.45)) continue;
      const topLimit = Math.round(screen.height * 0.15);
      for (let y = 0; y <= topLimit - th; y += 4) {
        for (let x = 0; x <= screen.width - tw; x += 4) {
          consider(refIndex, scale, x, y);
        }
        await new Promise<void>(resolve => setImmediate(resolve));
      }
    }
  }
  if (best) {
    onLog?.(`Follow: reference search field matched ${best.template} — tapping centre at (${best.x}, ${best.y})`);
    return best;
  }
  onLog?.("Follow: no visual search-field candidate was available");
  return null;
}

async function findInstagramSearchFieldByPixels(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<SearchFieldVisualMatch | null> {
  const existing = followSearchMatchesInFlight.get(serial);
  if (existing) return existing;

  const current = findInstagramSearchFieldByPixelsInternal(serial, onLog);
  followSearchMatchesInFlight.set(serial, current);
  try {
    return await current;
  } finally {
    if (followSearchMatchesInFlight.get(serial) === current) {
      followSearchMatchesInFlight.delete(serial);
    }
  }
}

async function findFeedRepostIconByPixels(
  serial: string,
  rowY: number,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const screen = await _captureScreenPixels(serial);
  if (!screen) return null;
  try {
    const refPath = path.resolve(process.cwd(), "attached_assets/Untitled-1_1787002318765.png");
    const { data, info } = await sharp(refPath).greyscale().raw().toBuffer({ resolveWithObject: true });
    const luminance = (x: number, y: number) => {
      const i = (y * screen.width + x) * screen.channels;
      return (screen.pixels[i] + screen.pixels[i + 1] + screen.pixels[i + 2]) / 3;
    };
    let best: { x: number; y: number; score: number } | null = null;
    // The reference is a small crop of the glyph. Search several scales
    // around the current action row; no absolute size or icon ordering is used.
    for (const scale of [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3]) {
      const tw = Math.max(8, Math.round(info.width * scale));
      const th = Math.max(8, Math.round(info.height * scale));
      const y0 = Math.max(0, Math.round(rowY - th * 2));
      const y1 = Math.min(screen.height - th, Math.round(rowY + th * 2));
      for (let y = y0; y <= y1; y += 3) {
        for (let x = 0; x <= screen.width - tw; x += 3) {
          let score = 0, count = 0;
          for (let ty = 0; ty < info.height; ty += 2) {
            for (let tx = 0; tx < info.width; tx += 2) {
              const sx = x + Math.min(tw - 1, Math.round(tx * scale));
              const sy = y + Math.min(th - 1, Math.round(ty * scale));
              const tv = data[ty * info.width + tx];
              const sv = luminance(sx, sy);
              // Compare contrast polarity-insensitively so black/white icons
              // both match against Instagram's light/dark surfaces.
              score += Math.abs(Math.abs(sv - 128) - Math.abs(tv - 128));
              count++;
            }
          }
          const confidence = 1 - score / Math.max(1, count * 128);
          if (confidence > (best?.score ?? 0.84)) {
            best = { x: Math.round(x + tw / 2), y: Math.round(y + th / 2), score: confidence };
          }
        }
      }
    }
    if (!best) {
      onLog?.(`[feed-icons] Repost visual reference not matched near action row y=${rowY}`);
      return null;
    }
    onLog?.(`[feed-icons] Repost visual reference matched at (${best.x},${best.y}) score=${best.score.toFixed(3)}`);
    return { x: best.x, y: best.y };
  } catch {
    onLog?.("[feed-icons] Repost visual reference unavailable — skipping Share to Feed");
    return null;
  }
}

/**
 * Finds the feed Like heart from the supplied clean crop. The crop is
 * deliberately compared by normalized local contrast rather than raw colour
 * or pixel dimensions, because MIUI/Instagram themes invert the glyph and
 * device densities change its size.
 */
type LikeReference = {
  data: Buffer;
  width: number;
  height: number;
  source: string;
  bytes: number;
  /** Foreground-only samples for hollow/transparent Reel hearts. */
  outlineSamples: Array<{
    x: number;
    y: number;
    weight: number;
    gradientX: number;
    gradientY: number;
  }>;
};

let likeReferenceCache: LikeReference | null = null;

type VisualSearchRange = { yMin: number; yMax: number; normalized?: boolean };

/**
 * Finds the Like heart from the live screenshot using the packaged reference
 * as the only target anchor.
 *
 * The old implementation evaluated every RGB pixel at every 3px position for
 * nine scales. On a 1080x2400 capture that was hundreds of millions of JS
 * operations, which made "scanning action bar" look hung for roughly 20s.
 * This keeps the same polarity-invariant correlation, but converts the screen
 * once, does a coarse search, then refines only the strongest candidates.
 */
async function findFeedLikeIconByPixels(
  serial: string,
  rowY: number,
  onLog?: (msg: string) => void,
  searchRegion: "feed-row" | "top-right" | "reel-right" = "feed-row",
  searchRange?: VisualSearchRange,
): Promise<{ x: number; y: number } | null> {
  const screen = await _captureScreenPixels(serial);
  if (!screen || screen.channels < 3) return null;

  try {
    const refCandidates = [
      path.resolve(process.cwd(), "attached_assets/like-reference-reels.png"),
      path.resolve(process.cwd(), "../../attached_assets/like-reference-reels.png"),
      path.resolve(__dirname, "../../../attached_assets/like-reference-reels.png"),
      // Electron packages the API under resources/app/dist/server, where
      // build.mjs copies the reference to this directory.
      path.resolve(__dirname, "like-icon-refs/like-reference-reels.png"),
      path.resolve(__dirname, "../like-icon-refs/like-reference-reels.png"),
    ];
    const refPath = refCandidates.find(candidate => fs.existsSync(candidate));
    if (!refPath) {
      onLog?.(`[feed-icons] Like visual reference unavailable — checked ${refCandidates.join(" | ")}`);
      return null;
    }

    if (!likeReferenceCache || likeReferenceCache.source !== refPath) {
      try {
        const loaded = await sharp(refPath).greyscale().raw().toBuffer({ resolveWithObject: true });
        const outlineSamples: LikeReference["outlineSamples"] = [];
        for (let y = 1; y < loaded.info.height - 1; y++) {
          for (let x = 1; x < loaded.info.width - 1; x++) {
            const value = loaded.data[y * loaded.info.width + x];
            const gradientX = loaded.data[y * loaded.info.width + x + 1] -
              loaded.data[y * loaded.info.width + x - 1];
            const gradientY = loaded.data[(y + 1) * loaded.info.width + x] -
              loaded.data[(y - 1) * loaded.info.width + x];
            const gradientMagnitude = Math.hypot(gradientX, gradientY);
            // The shipped reference has a near-white background and a dark
            // heart outline. Keep only the outline; the Reel's transparent
            // heart interior must be allowed to contain arbitrary video
            // content instead of being treated as background to match.
            // Also keep only actual edge pixels. This gives the live matcher
            // a contour orientation to compare, rather than accepting any
            // textured patch with enough local brightness changes.
            if (value < 245 && gradientMagnitude >= 30) {
              outlineSamples.push({
                x,
                y,
                weight: Math.max(0.25, (255 - value) / 255),
                gradientX: gradientX / gradientMagnitude,
                gradientY: gradientY / gradientMagnitude,
              });
            }
          }
        }
        likeReferenceCache = {
          data: loaded.data,
          width: loaded.info.width,
          height: loaded.info.height,
          source: refPath,
          bytes: fs.statSync(refPath).size,
          outlineSamples,
        };
      } catch (error: any) {
        onLog?.(`[feed-icons] Like visual reference read/decode failed at ${refPath}: ${error?.message ?? String(error)}`);
        return null;
      }
    }

    const reference = likeReferenceCache;
    onLog?.(
      `[feed-icons] Like reference resolved path="${reference.source}" ` +
      `bytes=${reference.bytes} decodeSuccess=true dimensions=${reference.width}x${reference.height} ` +
      `outlineSamples=${reference.outlineSamples.length}`,
    );

    // Convert the capture once. The previous matcher repeatedly calculated
    // RGB offsets inside its innermost template loop.
    const screenGray = new Uint8Array(screen.width * screen.height);
    for (let i = 0, p = 0; i < screenGray.length; i++, p += screen.channels) {
      screenGray[i] = Math.round((screen.pixels[p] + screen.pixels[p + 1] + screen.pixels[p + 2]) / 3);
    }

    const scales = [0.65, 0.8, 1, 1.25, 1.5, 1.8, 2.2, 2.7];
    const coarseScanStep = 6;
    const coarseSampleStep = 4;
    const exactSampleStep = 2;
    const candidates: Array<{ x: number; y: number; scale: number; score: number }> = [];
    const keepCandidate = (candidate: { x: number; y: number; scale: number; score: number }) => {
      candidates.push(candidate);
      candidates.sort((a, b) => b.score - a.score);
      if (candidates.length > 12) candidates.length = 12;
    };

    const defaultRange: VisualSearchRange = searchRegion === "top-right"
      ? { yMin: 0, yMax: screen.height * 0.22 }
      : searchRegion === "reel-right"
        ? { yMin: screen.height * 0.15, yMax: screen.height * 0.82 }
        // Do not anchor the feed search to screenH / 2. The actual action row
        // is commonly in the lower portion of the viewport after a scroll.
        : { yMin: screen.height * 0.18, yMax: screen.height * 0.94 };
    const range = searchRange ?? defaultRange;
    const rangeYMin = range.normalized ? range.yMin * screen.height : range.yMin;
    const rangeYMax = range.normalized ? range.yMax * screen.height : range.yMax;
    const xMin = searchRegion === "top-right" || searchRegion === "reel-right"
      ? Math.round(screen.width * 0.72)
      : 0;

    const scoreAt = (
      scale: number,
      x: number,
      y: number,
      sampleStep: number,
    ): number => {
      const tw = Math.max(10, Math.round(reference.width * scale));
      const th = Math.max(10, Math.round(reference.height * scale));
      if (x < 0 || y < 0 || x + tw > screen.width || y + th > screen.height) return 0;

        if (searchRegion === "reel-right") {
          // A Reel Like is a hollow white outline over moving video. Compare
          // only the reference outline and measure local edge contrast, which
          // is polarity-invariant and ignores whatever is inside the heart.
          let weightedSignal = 0;
          let totalWeight = 0;
          let strongSamples = 0;
          let sampledSamples = 0;
          const radius = Math.max(1, Math.round(scale * 1.5));
          for (const sample of reference.outlineSamples) {
            if (sample.x % sampleStep !== 0 || sample.y % sampleStep !== 0) continue;
            sampledSamples++;
            const sx = x + Math.min(tw - 1, Math.round(sample.x * scale));
            const sy = y + Math.min(th - 1, Math.round(sample.y * scale));
            const left = screenGray[sy * screen.width + Math.max(0, sx - radius)];
            const right = screenGray[sy * screen.width + Math.min(screen.width - 1, sx + radius)];
            const top = screenGray[Math.max(0, sy - radius) * screen.width + sx];
            const bottom = screenGray[Math.min(screen.height - 1, sy + radius) * screen.width + sx];
            const screenGradientX = right - left;
            const screenGradientY = bottom - top;
            const screenGradientMagnitude = Math.hypot(screenGradientX, screenGradientY);
            const orientation = screenGradientMagnitude < 1
              ? 0
              : Math.abs(
                (screenGradientX * sample.gradientX + screenGradientY * sample.gradientY) /
                screenGradientMagnitude,
              );
            const edgeSignal = Math.min(1, screenGradientMagnitude / 80);
            // The Reels glyph is a white outline. Use brightness as the
            // primary signal and contour orientation as a guard against
            // arbitrary bright pixels in the video. The center of the heart
            // is never sampled, so its contents remain irrelevant.
            const whiteSignal = Math.max(0, Math.min(1, (center - 105) / 130));
            const contourSignal = edgeSignal * orientation;
            const signal = whiteSignal * 0.55 + contourSignal * 0.45;
            weightedSignal += signal * sample.weight;
            totalWeight += sample.weight;
            if (signal >= 0.55) strongSamples++;
          }
          if (!totalWeight || reference.outlineSamples.length < 24) return 0;
          const coverage = strongSamples / Math.max(1, sampledSamples);
          const averageSignal = weightedSignal / totalWeight;
          // Require both broad contour coverage and usable edge contrast.
          // Textured video can produce isolated bright edges, but not usually
          // the complete two-lobed heart contour.
          return 0.5 + Math.min(1, averageSignal * 0.7 + coverage * 0.3) * 0.5;
        }

      let screenSum = 0, screenSum2 = 0, refSum = 0, refSum2 = 0, cross = 0, count = 0;
      for (let ty = 0; ty < reference.height; ty += sampleStep) {
        const sy = y + Math.min(th - 1, Math.round(ty * scale));
        for (let tx = 0; tx < reference.width; tx += sampleStep) {
          const sx = x + Math.min(tw - 1, Math.round(tx * scale));
          const screenValue = screenGray[sy * screen.width + sx];
          const refValue = reference.data[ty * reference.width + tx];
          screenSum += screenValue;
          screenSum2 += screenValue * screenValue;
          refSum += refValue;
          refSum2 += refValue * refValue;
          cross += screenValue * refValue;
          count++;
        }
      }
      if (count < 64) return 0;
      const screenMean = screenSum / count;
      const refMean = refSum / count;
      const screenVariance = Math.max(1, screenSum2 / count - screenMean * screenMean);
      const refVariance = Math.max(1, refSum2 / count - refMean * refMean);
      const covariance = cross / count - screenMean * refMean;
      // Absolute correlation accepts light and dark theme variants.
      return 0.5 + Math.abs(covariance / Math.sqrt(screenVariance * refVariance)) * 0.5;
    };

    for (const scale of scales) {
      const tw = Math.max(10, Math.round(reference.width * scale));
      const th = Math.max(10, Math.round(reference.height * scale));
      if (tw >= screen.width || th >= screen.height) continue;
      const yMin = Math.max(0, Math.round(rangeYMin));
      const yMax = Math.min(screen.height - th, Math.round(rangeYMax) - th);
      const xMax = screen.width - tw;
      if (yMax < yMin || xMax < xMin) continue;

      for (let y = yMin; y <= yMax; y += coarseScanStep) {
        for (let x = xMin; x <= xMax; x += coarseScanStep) {
          keepCandidate({ x, y, scale, score: scoreAt(scale, x, y, coarseSampleStep) });
        }
        // Yield between scan lines so a slow visual lookup cannot starve the
        // API request loop or device cancellation/status polling.
        if ((y - yMin) % 60 === 0) {
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
    }

    let best: { x: number; y: number; score: number } | null = null;
    for (const candidate of candidates) {
      const tw = Math.max(10, Math.round(reference.width * candidate.scale));
      const th = Math.max(10, Math.round(reference.height * candidate.scale));
      // Refine the coarse top-left around each strong candidate. This removes
      // the small positional error introduced by the 6px coarse scan.
      for (let dy = -coarseScanStep; dy <= coarseScanStep; dy += 2) {
        for (let dx = -coarseScanStep; dx <= coarseScanStep; dx += 2) {
          const x = candidate.x + dx;
          const y = candidate.y + dy;
          const score = scoreAt(candidate.scale, x, y, exactSampleStep);
          if (score > (best?.score ?? -Infinity)) {
            best = { x: Math.round(x + tw / 2), y: Math.round(y + th / 2), score };
          }
        }
      }
    }

    const prefix = searchRegion === "top-right"
      ? "[notifications]"
      : searchRegion === "reel-right"
        ? "[reel-pixels]"
        : "[feed-icons]";
    if (!best) {
      onLog?.(
        searchRegion === "top-right"
          ? "[notifications] heart visual reference not matched in top-right header"
          : searchRegion === "reel-right"
            ? "[reel-pixels] Like outline not matched in right action column"
          : `[feed-icons] Like visual reference not matched near row y=${rowY}`,
      );
      return null;
    }
    const minimumScore = searchRegion === "reel-right" ? 0.78 : 0.72;
    if (best.score < minimumScore) {
      onLog?.(`${prefix} Like visual match rejected as weak at (${best.x},${best.y}) score=${best.score.toFixed(3)}`);
      return null;
    }
    onLog?.(
      `${prefix} Like visual reference matched at (${best.x},${best.y}) ` +
      `score=${best.score.toFixed(3)} screenshot=${screen.width}x${screen.height}`,
    );
    return { x: best.x, y: best.y };
  } catch (error: any) {
    onLog?.(`[feed-icons] Like visual matcher failed: ${error?.message ?? String(error)}`);
    return null;
  }
}

/**
 * Finds the visible Instagram top-left back arrow from the supplied reference
 * image. This intentionally follows the same normalized, polarity-invariant
 * pixel correlation as the Feed Like matcher: no accessibility label, node
 * order, fixed coordinate, or screen-relative fallback is allowed.
 */
export async function findBackHeaderIconByPixels(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const screen = await _captureScreenPixels(serial);
  if (!screen) return null;
  try {
     const refCandidates = [
       path.resolve(process.cwd(), "attached_assets/fdsfs_1787258338907.jpg"),
       path.resolve(process.cwd(), "../../attached_assets/fdsfs_1787258338907.jpg"),
       path.resolve(__dirname, "../../../attached_assets/fdsfs_1787258338907.jpg"),
       path.resolve(__dirname, "../back-icon-refs/back-icon-reference.svg"),
     ];
     const refPath = refCandidates.find(candidate => fs.existsSync(candidate));
     if (!refPath) {
       onLog?.("[back-icon] visual reference unavailable — refusing fallback tap");
       return null;
     }
    const { data, info } = await sharp(refPath).greyscale().raw().toBuffer({ resolveWithObject: true });
    const sample = (x: number, y: number): number => {
      const i = (y * screen.width + x) * screen.channels;
      return (screen.pixels[i] + screen.pixels[i + 1] + screen.pixels[i + 2]) / 3;
    };
    let best: { x: number; y: number; score: number } | null = null;
    // Instagram's header Back arrow is always in the upper-left corner.
    // Keep this window deliberately narrow: matching elsewhere can select a
    // visually similar chevron from Settings content or an overlay and turn
    // the correct visual detector into the wrong tap target.
    const xLimit = Math.round(screen.width * 0.30);
    const yMin = 0;
    const yMax = Math.round(screen.height * 0.15);
    // Keep the Like matcher’s scale set and traversal cadence exactly. The
    // only intentional difference is the top-left search window.
    for (const scale of [0.5, 0.65, 0.8, 1, 1.25, 1.5, 1.8, 2.2, 2.7]) {
      const tw = Math.max(10, Math.round(info.width * scale));
      const th = Math.max(10, Math.round(info.height * scale));
      if (tw >= screen.width || th >= screen.height) continue;
      for (let y = yMin; y <= yMax - th; y += 3) {
        for (let x = 0; x <= xLimit - tw; x += 3) {
          let screenSum = 0, screenSum2 = 0, refSum = 0, refSum2 = 0, cross = 0, count = 0;
          for (let ty = 0; ty < info.height; ty += 2) {
            for (let tx = 0; tx < info.width; tx += 2) {
              const sx = x + Math.min(tw - 1, Math.round(tx * scale));
              const sy = y + Math.min(th - 1, Math.round(ty * scale));
              const screenValue = sample(sx, sy);
              const refValue = data[ty * info.width + tx];
              screenSum += screenValue;
              screenSum2 += screenValue * screenValue;
              refSum += refValue;
              refSum2 += refValue * refValue;
              cross += screenValue * refValue;
              count++;
            }
          }
          if (count < 100) continue;
          const screenMean = screenSum / count;
          const refMean = refSum / count;
          const screenVariance = Math.max(1, screenSum2 / count - screenMean * screenMean);
          const refVariance = Math.max(1, refSum2 / count - refMean * refMean);
          const covariance = cross / count - screenMean * refMean;
          const score = 0.5 + Math.abs(covariance / Math.sqrt(screenVariance * refVariance)) * 0.5;
          if (score > (best?.score ?? 0.86)) {
            best = { x: Math.round(x + tw / 2), y: Math.round(y + th / 2), score };
          }
        }
      }
    }
    if (!best) {
      onLog?.("[back-icon] visual reference not matched in top-left region");
      return null;
    }
    if (best.score < 0.72) {
      onLog?.(`[back-icon] visual match rejected as weak at (${best.x},${best.y}) score=${best.score.toFixed(3)}`);
      return null;
    }
    onLog?.(`[back-icon] visual reference matched at (${best.x},${best.y}) score=${best.score.toFixed(3)}`);
    return { x: best.x, y: best.y };
  } catch {
    onLog?.("[back-icon] visual matcher unavailable — refusing fallback tap");
    return null;
  }
}

/**
 * Finds the Share footer button on Instagram's "New post" caption screen.
 *
 * Uses resource-id as the primary signal (confirmed from real-device dump,
 * Jul 2026):
 *   - share_footer_button  (the Share button itself, desc="Share")
 *   - footer_button_container  (its parent ViewGroup — taller tap area)
 * Falls back to content-desc/text "Share" via _findElem for future IG builds
 * that might rename the resource-id.
 *
 * Dedicated function because findButtonByLabel("Share") risks matching other
 * "Share" nodes on unrelated screens (story share bar, DM share sheet, etc.)
 * and the share_footer_button sits in an extremely narrow strip at the very
 * bottom of the screen where an imprecise coordinate is unreliable.
 */
export async function findShareFooterButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  // Prefer share_footer_button (the actual button); footer_button_container
  // is its taller parent and gives a larger tap target if the button itself
  // isn't returned as a separate node on some builds.
  return (
    _findByResId(xml, ":id/share_footer_button") ??
    _findByResId(xml, ":id/footer_button_container") ??
    _findElem(xml, "Share")
  );
}

/**
 * Returns true if Instagram's post-success notification is visible in the
 * accessibility tree. After a post submits, IG overlays "Posted! All set."
 * (or equivalent) while the caption screen tears down — the share_footer_button
 * / "Share" text nodes from the caption screen stay in the tree during this
 * window. Checking for the success signal FIRST lets the poll loop exit
 * immediately instead of mis-detecting the lingering Share node as a failure.
 *
 * Also catches the case where the retry tap lands on the "Want to send it to
 * friends?" prompt that IG shows on success, opening a DM share sheet whose
 * own "Share" element would otherwise keep the poll loop spinning.
 */
export async function findMakeAPostSuccessSignal(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;
  return (
    xml.includes("Posted! All set.") ||
    xml.includes("Post shared") ||
    xml.includes("Video shared") ||
    xml.includes("Reel shared") ||
    xml.includes("Your post is now shared")
  );
}

/**
 * Single-dump post-upload state check — replaces calling findMakeAPostSuccessSignal
 * and findShareFooterButton back-to-back (two dumps, ~8-10 s per poll round).
 *
 * Does ONE _uiDump and returns three flags so the poll loop can act on any of:
 *   successSignal — explicit "Posted!" / "Post shared" / etc. overlay is visible.
 *   shareGone     — share_footer_button is no longer in the tree at all.
 *   shareDisabled — share_footer_button is present but clickable="false" —
 *                   Instagram disables the button the moment it accepts the
 *                   upload (upload in progress). This fires ~8 s BEFORE the
 *                   success overlay appears and was completely missed before.
 *
 * Returns null on a dump failure so callers can treat it as "nothing known yet".
 */
export async function checkMakeAPostUploadState(
  serial: string,
): Promise<{ successSignal: boolean; shareGone: boolean; shareDisabled: boolean } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;

  const successSignal =
    xml.includes("Posted! All set.") ||
    xml.includes("Post shared") ||
    xml.includes("Video shared") ||
    xml.includes("Reel shared") ||
    xml.includes("Your post is now shared");

  // Check for the share footer button — present OR absent.
  // Prefer the share_footer_button resource-id; fall back to the container
  // and then the generic "Share" text node (same priority as findShareFooterButton).
  const shareNodeMatch =
    xml.includes(':id/share_footer_button') ||
    xml.includes(':id/footer_button_container') ||
    (xml.includes('>Share<') || xml.includes('"Share"'));
  const shareGone = !shareNodeMatch;

  // Detect disabled state: the share_footer_button (or container) node exists
  // but has clickable="false" — Instagram sets this during upload.
  let shareDisabled = false;
  if (!shareGone) {
    // Extract the XML fragment containing the share footer button and check
    // whether its clickable attribute is "false".
    const shareResIds = [':id/share_footer_button', ':id/footer_button_container'];
    for (const rid of shareResIds) {
      const idx = xml.indexOf(rid);
      if (idx === -1) continue;
      // Walk back to the opening < of this node to read its attributes.
      const nodeStart = xml.lastIndexOf('<', idx);
      const nodeEnd   = xml.indexOf('>', idx);
      if (nodeStart !== -1 && nodeEnd !== -1) {
        const nodeStr = xml.slice(nodeStart, nodeEnd + 1);
        if (nodeStr.includes('clickable="false"')) {
          shareDisabled = true;
        }
        break;
      }
    }
  }

  return { successSignal, shareGone, shareDisabled };
}

/**
 * Scans the accessibility tree for tappable recipient items inside Instagram's
 * DM share sheet.
 *
 * The share sheet opens as a bottom sheet and presents a grid/list of suggested
 * contacts. Each contact row/bubble is a clickable node whose text or
 * content-desc is the user's display name or username.
 *
 * The function returns ALL candidate tap targets so the caller can pick one
 * at random. It never throws — callers fall back to coordinate tapping if the
 * list is empty.
 *
 * Filters applied:
 * - Node must be clickable="true"
 * - Node's vertical centre must be in the 30–90 % zone of the screen
 *   (the sheet always occupies the lower portion; Send is at ~99 %)
 * - Node width must be ≤ 80 % of screen width (full-width rows like Send /
 *   Search bar are excluded; only compact avatar bubbles or short name rows pass)
 * - Node must carry a non-empty text or content-desc label
 * - Label must not match obvious UI chrome: Send / Search / Write a message /
 *   Direct / Share / To / Message / Cancel / OK / Close
 * - Label must not match a known share-DESTINATION shortcut rather than a
 *   person: "Your Story" / "Close Friends" / "Add to story". Instagram's
 *   Send-to sheet renders these as pill buttons in the SAME y-zone and under
 *   the SAME width cap as real recipient rows (confirmed 14 Jul 2026 from a
 *   live run where the previous filter let "Your Story" or "Close Friends"
 *   through, got randomly picked as the "recipient", and navigated into the
 *   add-to-story compose screen instead of DMing anyone) — they must be
 *   excluded explicitly, position/width alone doesn't tell them apart from a
 *   contact row.
 * - Label must be ≤ 50 characters (display names, not article titles)
 */
export async function findShareSheetRecipients(serial: string, onLog?: (line: string) => void): Promise<{ x: number; y: number; name?: string }[]> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return [];
  return _extractShareSheetRecipients(xml, serial, onLog);
}

/** Shared xml-parsing core of findShareSheetRecipients — see that function's
 * docs for the filter rules. Split out so confirmAndScanShareSheet can reuse
 * a single dump for both the Send-button confirmation and the recipient
 * scan instead of paying for two separate ~9s uiautomator dumps. */
function _extractShareSheetRecipients(
  xml: string,
  serial: string,
  onLog?: (line: string) => void,
  options?: { strictContactParents?: boolean },
): { x: number; y: number; name?: string }[] {
  const { w, h } = getScreenSize(serial);
  const strictContactParents = options?.strictContactParents === true;
  const minY = Math.round(h * 0.20);
  const maxY = Math.round(h * 0.95);
  const dump: string[] = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;

  // In the Reel share sheet, Instagram reuses the contact-avatar resource-id
  // for the WhatsApp/Share shortcut row. A character-count lookback can then
  // borrow the previous contact's content-desc and label the shortcut as a
  // real person. Build the actual nearest ancestor map for the strict Reel
  // path instead of guessing from nearby XML text.
  const ancestorDescByNodeIndex = new Map<number, string>();
  if (strictContactParents) {
    const tagRe = /<\/?node\b[^>]*>/g;
    const ancestors: string[] = [];
    let tag: RegExpExecArray | null;
    while ((tag = tagRe.exec(xml)) !== null) {
      const rawTag = tag[0];
      if (rawTag.startsWith("</")) {
        ancestors.pop();
        continue;
      }
      const attrs = rawTag.slice(5, rawTag.endsWith("/>") ? -2 : -1);
      const ancestorDesc = [...ancestors]
        .reverse()
        .map(attrsText => attrsText.match(/content-desc="([^"]*)"/)?.[1] ?? "")
        .find(Boolean) ?? "";
      ancestorDescByNodeIndex.set(tag.index, ancestorDesc);
      if (!rawTag.endsWith("/>")) ancestors.push(attrs);
    }
  }

  // ── Strategy 1 (primary): resource-id lookup.
  //
  // CONFIRMED (device log, 15 Jul 2026): Instagram's DM share-sheet recipient
  // avatar buttons have:
  //   rid=com.instagram.android:id/grid_view_pog_avatar_view
  //   class=android.widget.Button   (clickable, but NO content-desc or text)
  //
  // The parent ViewGroup DOES carry the human-readable content-desc
  // ("Instagram Verified Chat not selected") but is NOT clickable.
  // The Button IS clickable but has NO label — so the old label-based filter
  // returned 0 results for every recipient, fell through to the hardcoded-
  // coordinate slot fallback, and the slot tap frequently missed, meaning
  // Send fired with no recipient selected and no DM was actually sent.
  //
  // Fix: find avatar buttons by resource-id; return all of them.  The caller
  // picks one at random from this list.  No label or width filter is needed
  // because the resource-id uniquely identifies these elements.
  const RID_AVATAR = "com.instagram.android:id/grid_view_pog_avatar_view";
  // Instagram uses the SAME resource-id (grid_view_pog_avatar_view) for BOTH
  // real DM contact avatars AND the "Your Story" / "Close Friends" share
  // destination circles. The clickable Button child has NO content-desc or
  // text itself — only the wrapping ViewGroup carries the human-readable label.
  // Filter: look back up to 600 chars in the XML from each avatar button node
  // for the last content-desc seen there; if it contains a story-destination
  // phrase it belongs to "Your Story" / "Close Friends" / etc., not a contact.
  const STORY_DEST_RE = /your story|close friends|add to story|add to your story/i;
  const avatarResults: {
    x: number;
    y: number;
    name?: string;
    preSelected?: boolean;
    resourceId?: string;
    className?: string;
    bounds?: string;
    text?: string;
    contentDesc?: string;
  }[] = [];

  {
    const re2 = /<node\s([^>]+?)\s*\/?>/g;
    let m2: RegExpExecArray | null;
    while ((m2 = re2.exec(xml)) !== null) {
      const a = m2[1];
      if (!a.includes(RID_AVATAR)) continue;
      const bm = a.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bm) continue;
      const x1 = Number(bm[1]), y1 = Number(bm[2]), x2 = Number(bm[3]), y2 = Number(bm[4]);
      const cx = Math.round((x1 + x2) / 2);
      const cy = Math.round((y1 + y2) / 2);
      if (cy < minY || cy > maxY) continue;
      // Skip nodes that are too short — real avatar buttons are square (~230px);
      // partially-clipped contacts at the sheet's bottom edge can appear as tiny
      // slivers (e.g. 28px tall). Tapping their centre is unreliable and they
      // are never fully visible to the user, so exclude them.
      const nodeH = y2 - y1;
      if (nodeH < 80) {
        onLog?.(`[share-sheet] Strategy 1: skipped avatar at (${cx},${cy}) — height ${nodeH}px too small (clipped at sheet edge)`);
        continue;
      }
      // Check the XML immediately before this node for the parent's
      // content-desc ("Your Story", "Close Friends", etc.) — take the LAST
      // content-desc attr in the lookback window, which is the closest parent.
      const lookback = xml.slice(Math.max(0, m2.index - 600), m2.index);
      const parentCdMatches = [...lookback.matchAll(/content-desc="([^"]*)"/g)];
      const parentCd = strictContactParents
        ? ancestorDescByNodeIndex.get(m2.index) ?? ""
        : parentCdMatches.length > 0 ? parentCdMatches[parentCdMatches.length - 1][1] : "";
      const NON_CONTACT_DEST_RE = /your story|close friends|add to story|add to your story|whatsapp|copy link|(?:^|\b)share(?:\b|$)|notes/i;
      if (STORY_DEST_RE.test(parentCd) || NON_CONTACT_DEST_RE.test(parentCd)) {
        onLog?.(`[share-sheet] Strategy 1: excluded avatar at (${cx},${cy}) — parent content-desc "${parentCd}" is a story destination, not a DM contact`);
        continue;
      }
      // Real DM avatar parents on the Reel sheet expose a Chat marker, e.g.
      // "athayogahtx Chat not selected". Requiring that positive marker keeps
      // external-share shortcuts out even when their resource-id is identical.
      if (strictContactParents && !/\bchat\b/i.test(parentCd)) {
        onLog?.(`[share-sheet] Reel strict filter: excluded avatar at (${cx},${cy}) — parent content-desc "${parentCd}" is not a Chat recipient`);
        continue;
      }
      // Detect pre-selected state: Instagram marks already-selected recipients
      // with "selected" (without "not") in the parent ViewGroup's content-desc,
      // e.g. "Zainab Patanwala Verified Chat selected" vs the normal
      // "Zainab Patanwala Verified Chat not selected".
      // A pre-selected recipient from a prior failed run will STILL be selected
      // when the sheet reopens. If we pick a SECOND person on top of them the
      // DM sheet now has two recipients → Instagram creates a group DM instead.
      // Flag these so the caller can deselect them before picking a fresh target.
      const alreadySelected = /\bselected\b/i.test(parentCd) && !/\bnot selected\b/i.test(parentCd);
      if (alreadySelected) {
        onLog?.(`[share-sheet] Strategy 1: pre-selected recipient at (${cx},${cy}) — "${parentCd}" — will deselect first`);
      }
      avatarResults.push({
        x: cx,
        y: cy,
        name: parentCd || undefined,
        preSelected: alreadySelected,
        resourceId: (a.match(/resource-id="([^"]*)"/) ?? [])[1] || undefined,
        className: (a.match(/class="([^"]*)"/) ?? [])[1] || undefined,
        bounds: bm[0],
        text: (a.match(/\btext="([^"]*)"/) ?? [])[1] || undefined,
        contentDesc: (a.match(/content-desc="([^"]*)"/) ?? [])[1] || undefined,
      });
    }
  }

  if (avatarResults.length > 0) {
    const preSelCount = avatarResults.filter(r => (r as any).preSelected).length;
    onLog?.(`[share-sheet] Strategy 1 (resource-id): ${avatarResults.length} DM contact avatar(s) found (${preSelCount} pre-selected) — ${avatarResults.map(r => `(${r.x},${r.y})`).join(", ")}`);
    return avatarResults;
  }
  if (strictContactParents) {
    // The generic label scan remains available to legacy callers, but it is
    // unsafe for Reel Viewer: when the avatar nodes are absent, underlying
    // feed/action-row labels can be mistaken for recipients. Return no
    // candidates rather than guessing.
    onLog?.("[share-sheet] Reel strict filter: no validated Chat avatar nodes — refusing generic label fallback");
    return [];
  }
  onLog?.("[share-sheet] Strategy 1: no non-story grid_view_pog_avatar_view nodes found — falling back to label scan");

  // ── Strategy 2 (fallback): label scan — used on Instagram builds that
  //    expose recipient rows as labelled clickable nodes rather than un-labelled
  //    Button children.
  const maxWidth = Math.round(w * 0.80);
  const UI_CHROME = /^(send|search|write a message|direct|share|to|message|cancel|ok|close|suggested|more)$/i;
  const SHARE_DESTINATIONS = /^(your story|close friends|add to story|add to your story|story|notes)$/i;
  const results: { x: number; y: number }[] = [];

  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
    if (!bm) continue;
    const x1 = Number(bm[2]), y1 = Number(bm[3]), x2 = Number(bm[4]), y2 = Number(bm[5]);
    const cx = Math.round((x1 + x2) / 2);
    const cy = Math.round((y1 + y2) / 2);
    if (cy < minY || cy > maxY) continue;
    const width = x2 - x1;
    const textM = attrs.match(/\btext="([^"]*)"/);
    const cdM   = attrs.match(/content-desc="([^"]*)"/);
    const ridM  = attrs.match(/resource-id="([^"]*)"/);
    const clsM  = attrs.match(/\bclass="([^"]*)"/);
    const label = (textM?.[1] || cdM?.[1] || "").trim();
    dump.push(`x=${cx} y=${cy} w=${width} cd="${cdM?.[1] ?? ""}" rid="${ridM?.[1] ?? ""}" cls="${clsM?.[1] ?? ""}" txt="${textM?.[1] ?? ""}"`);
    if (width > maxWidth) continue;
    if (!label || label.length > 50) continue;
    if (UI_CHROME.test(label)) continue;
    if (SHARE_DESTINATIONS.test(label.trim())) continue;
    // Exclude count labels from the feed action bar that sit BENEATH the
    // share sheet and still appear in the a11y tree: plain digits/commas
    // ("38" comments, "203" reposts, "9,077" likes) AND abbreviated counts
    // with a K/M/B suffix ("12.1K" likes, "1.2M" likes). The abbreviated
    // form was NOT excluded by the old pure-digit regex — confirmed live
    // (15 Jul 2026) where a "12.1K" like-count node at the same y-row as
    // the real recipient buttons slipped through, got randomly picked as
    // the "recipient", and no DM was actually sent to anyone.
    // A real DM recipient username/display name never matches this shape.
    if (/^[\d,.\s]+$/.test(label)) continue;
    if (/^[\d,.]+\s*[KMB]$/i.test(label)) continue;
    // Exclude hashtag caption chips (e.g. #foryou, #gymrat) — these are the
    // post's own caption tags surfaced as clickable Button nodes at the same
    // y-row as the real DM recipient name buttons.  Tapping one focuses the
    // message compose area (keyboard appears) instead of selecting a recipient.
    // A valid DM recipient username NEVER starts with '#'.
    if (label.startsWith('#')) continue;
    // Exclude the feed's own Save/bookmark button ("Add to Saved" / "Remove
    // from saved") — another action-bar node from the underlying post that
    // can appear in this same y-row scan when the sheet fails to actually
    // open (confirmed live, 15 Jul 2026: after the numeric/hashtag
    // exclusions above removed every other candidate, this was the one
    // label left over and got tapped instead of a real recipient). Same
    // leak class as the numeric/hashtag exclusions — an underlying
    // feed-post node bleeding through, not a real DM recipient.
    if (/^(add to saved|remove from saved)$/i.test(label)) continue;
    if (ridM?.[1] === "com.instagram.android:id/row_feed_button_save") continue;
    results.push({ x: cx, y: cy });
  }
  if (dump.length) onLog?.(`[share-sheet] Strategy 2 label-scan node dump: ${dump.join(" | ")}`);
  return results;
}

/**
 * Confirms the DM share sheet is open AND scans for recipient avatars in a
 * SINGLE uiautomator dump, instead of the two sequential dumps the caller
 * used to take (one via findButtonByLabel("Send") to confirm, one via
 * findShareSheetRecipients to pick).
 *
 * Root cause (device logs, 15 Jul 2026): each uiautomator dump on this class
 * of device takes ~9s. Confirm-then-scan as two separate dumps left the
 * sheet sitting untouched for ~18s+ between the tap and the recipient tap.
 * A live run showed the recipient-scan dump returning the SAME feed action-
 * bar nodes (row_feed_button_save, media_group) seen in the pre-tap scan —
 * i.e. the sheet had already closed and we were back on the underlying post
 * by the time the second dump ran. Cutting this to one dump removes half of
 * that idle window outright.
 *
 * `direct_private_share` is the DM sheet's sticky search-box resource-id
 * (see sendShareSheet's isDmSheetOpen) — its presence in the SAME dump used
 * for the recipient scan lets the caller tell "sheet closed, 0 recipients
 * because we're not even looking at it" apart from "sheet open, 0
 * recipients because none were found" — the current dump's Strategy-2 node
 * list already leaks this exact signal (feed-only ids/labels) whenever the
 * sheet has gone away underneath us.
 */
export function isInstagramShareSheetXml(xml: string): boolean {
  return Boolean(xml) && (
    xml.includes("direct_private_share") ||
    xml.includes("grid_view_pog_avatar_view") ||
    xml.includes("Copy link") ||
    xml.includes("Add to story") ||
    xml.includes("android.widget.EditText")
  );
}

/**
 * Instagram's Reel overflow sheet is a different surface from the DM share
 * sheet.  Its live node tree contains these feedback/action labels while the
 * Reel action column remains behind the sheet.  Keep this detection semantic
 * so a mis-targeted Save tap can be recovered through the sheet's own Save
 * node instead of being counted as a successful save.
 */
export function isInstagramMoreActionsSheetXml(xml: string): boolean {
  if (!xml) return false;
  const hasFeedbackRow =
    xml.includes("Why you're seeing this post") ||
    xml.includes("Why you’re seeing this post");
  const hasDismissiveActions =
    xml.includes('text="Not interested"') ||
    xml.includes('content-desc="Not interested"') ||
    xml.includes('text="Report"') ||
    xml.includes('content-desc="Report"');
  return hasFeedbackRow && hasDismissiveActions;
}

/**
 * Resolve the Save action from the already-open Reel overflow sheet.
 *
 * This is intentionally node-only.  It is a recovery path for builds where
 * the underlying Reel action node reports a stale coordinate.  The exact
 * "Save" node in the sheet is outside the right-side Reel action column and
 * must have a live click owner.
 */
export async function findInstagramMoreActionsSaveButton(
  serial: string,
  onLog?: (message: string) => void,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!isInstagramMoreActionsSheetXml(xml)) return null;

  const { w } = getScreenSize(serial);
  const candidates = _liveActionNodes(xml)
    .filter(node => {
      const label = `${node.contentDesc} ${node.text}`.trim();
      return /^save$/i.test(label) &&
        node.x < w * 0.80 &&
        node.width <= w * 0.55 &&
        node.height <= 240 &&
        node.actionOwnerIndex != null;
    })
    .sort((a, b) => a.y - b.y);
  const candidate = candidates[0];
  if (!candidate) {
    onLog?.("[reel-save] overflow sheet is open but its Save node was not resolved");
    return null;
  }
  onLog?.(`[reel-save] overflow-sheet Save node resolved at (${candidate.x},${candidate.y})`);
  return { x: candidate.x, y: candidate.y };
}

export async function confirmAndScanShareSheet(
  serial: string,
  onLog?: (line: string) => void,
  options?: { strictContactParents?: boolean },
): Promise<{ sheetOpen: boolean; sendBtn: { x: number; y: number } | null; recipients: { x: number; y: number; name?: string }[]; preSelectedRecipients: { x: number; y: number; name?: string }[] }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return { sheetOpen: false, sendBtn: null, recipients: [] };
  // Check sheet presence FIRST — before calling _findElem or
  // _extractShareSheetRecipients — because when the sheet is NOT open the
  // underlying feed post is visible instead, and:
  //   • the feed's own paper-plane icon carries content-desc/resource-id that
  //     matches _findElem(xml,"Send"), returning the icon's coordinate as
  //     `sendBtn` even though the sheet never appeared
  //   • feed post nodes (username buttons, "more", captions) pass Strategy-2's
  //     label filters and appear as fake recipients
  // Both together produce a false-positive "DM sent" log with nothing actually
  // sent.  When neither sheet marker is present we must return null/empty.
  //
  // Multiple markers are tried because Instagram uses different share-sheet
  // layouts depending on post type and where the post was opened from:
  //
  //   direct_private_share      — sticky search-box rid in the narrow DM sheet
  //                               (home-feed posts, standard DM picker)
  //   grid_view_pog_avatar_view — recipient avatar button rid, present in
  //                               both the narrow sheet and the wider grid
  //                               picker; absent from raw feed view
  //   "Copy link"               — pill button always present in the full share
  //                               sheet (Reels, profile-grid posts, any post
  //                               where the wider share sheet opens instead of
  //                               the narrow DM-only picker); never appears on
  //                               the plain feed or inside a post viewer
  //   "Add to story"            — same sheet, always alongside "Copy link";
  //                               second signal to reduce false-positive risk
  //
  // Diagnostic: emit every unique resource-id and content-desc found in the
  // dump so we can see exactly which signals are available on this device/build
  // without needing a manual XML paste.
  const rids = [...new Set((xml.match(/resource-id="([^"]+)"/g) ?? []).map(m => m.replace('resource-id="','').replace('"','')))].filter(Boolean);
  const cds  = [...new Set((xml.match(/content-desc="([^"]{1,60})"/g) ?? []).map(m => m.replace('content-desc="','').replace('"','')))].filter(Boolean);
  onLog?.(`[share-sheet] dump signals — rids: ${rids.slice(0,20).join(', ')} | cds: ${cds.slice(0,20).join(', ')}`);

  // ANY single marker is sufficient — the sheet is open if at least one fires.
  //   direct_private_share      — search-box rid in the narrow DM sheet
  //   grid_view_pog_avatar_view — recipient avatar rid, narrow + wide picker
  //   "Copy link"               — pill button in the wider share sheet
  //   "Add to story"            — same wider sheet
  //   android.widget.EditText   — the sheet's search box class; always
  //                               present in every share-sheet variant,
  //                               never present on a plain post/Reel view
  const sheetOpen = isInstagramShareSheetXml(xml);
  if (!sheetOpen) {
    onLog?.("[share-sheet] no share-sheet marker found — sheet not open");
    return { sheetOpen: false, sendBtn: null, recipients: [], preSelectedRecipients: [] };
  }
  const sendBtn = _findElem(xml, "Send");
  const allRecipients = _extractShareSheetRecipients(xml, serial, onLog, options);
  // Split into already-selected (from a prior failed run) vs fresh candidates.
  // Pre-selected ones must be tapped to deselect before picking a new target,
  // otherwise Instagram accumulates multiple recipients and creates a group DM.
  const preSelectedRecipients = allRecipients.filter(r => (r as any).preSelected);
  const recipients = allRecipients.filter(r => !(r as any).preSelected);
  onLog?.(`[share-sheet] sheet confirmed open — sendBtn: ${sendBtn ? `(${sendBtn.x},${sendBtn.y})` : "null (will re-scan after recipient tap)"} | available: ${recipients.length} | pre-selected (will deselect): ${preSelectedRecipients.length}`);
  return { sheetOpen, sendBtn, recipients, preSelectedRecipients };
}

/**
 * Returns the content-desc of whichever node's bounds-center sits within
 * `tolerance` px of (x, y), or null if nothing is there.
 *
 * Used to tell apart two visually-similar outcomes after tapping an
 * action-bar icon like Repost: (1) a real confirmation sheet appears
 * elsewhere on screen — a genuinely separate button — vs (2) the SAME
 * icon, at the SAME position, simply changes its own label in place
 * (e.g. "Repost" -> "Remove repost" / "Reposted") because this account's
 * Instagram build completes the repost instantly on a single tap with no
 * sheet at all. Both cases produce a "Repost"-matching node at the same
 * coordinates under `findButtonByLabel`'s substring match, which made
 * them indistinguishable from "the sheet never opened" — confirmed via a
 * live device run where the repost actually succeeded (single tap) but
 * was logged as failed and triggered an incorrect recovery `pressBack`.
 * Comparing the label captured here before vs. after the tap reveals
 * which case actually happened.
 */
export async function getContentDescNear(serial: string, x: number, y: number, tolerance = 15): Promise<string | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let best: { cd: string; dist: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
    if (!bm) continue;
    const c = _parseCenter(bm[1]);
    if (!c) continue;
    const dist = Math.hypot(c.x - x, c.y - y);
    if (dist > tolerance) continue;
    const cdM = attrs.match(/content-desc="([^"]*)"/);
    const cd = cdM ? cdM[1] : "";
    if (!cd) continue;
    if (!best || dist < best.dist) best = { cd, dist };
  }
  return best ? best.cd : null;
}

/**
 * Detects Instagram's "feedback on suggested content" card — the one that
 * says "Thanks for your feedback" with an "Undo" link, plus "Snooze all
 * suggested sets of reels in feed for 30 days" / "Manage content
 * preferences". Instagram swaps this in to REPLACE a post entirely
 * (usually after its own "not interested" flow fires on a suggested
 * post/Reel/ad), so it exposes none of the normal Like/Share/Send controls.
 *
 * This matters because share-to-feed and share-via-DM tap fixed on-screen
 * coordinates that assume a normal post action bar is there. If this card
 * has taken the post's place, those coordinates land on "Undo" or "Manage
 * content preferences" instead — an accidental, unintended tap that then
 * cascades into the rest of the cycle misbehaving. Detected from on-screen
 * text so it's caught regardless of where the card lands after a scroll.
 */
export async function isFeedbackOrSurveyCard(serial: string): Promise<string | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;
  const MARKERS = [
    "Thanks for your feedback",
    "Snooze all suggested",
    "Manage content preferences",
    "See fewer posts like this",
    "See more posts like this",
    "Why am I seeing this",
    "Rate this ad",
    "How relevant was this ad",
    // Embedded Reels suggestion card — "Watch more reels" / "Watch Again"
    // buttons appear when Instagram injects a Reels card into the home feed.
    // Tapping Like on this card opens the Reel full-screen viewer.
    "Watch more reels",
    "Watch Again",
  ];
  const matched = MARKERS.find(m => xml.includes(m));
  return matched ?? null;
}

/**
 * Find Instagram's "+" compose icon (opens the create-post sheet). Strategy,
 * tried in order:
 *  1. content-desc / resource-id guesses covering BOTH layouts Instagram has
 *     shown on real devices in this project: a top-header icon ("New post",
 *     :id/action_bar_add_button, :id/camera_icon_button) and a bottom-nav
 *     tab (:id/creation_tab, :id/creation_tab_icon, :id/new_post_button,
 *     :id/action_new_post — see v1.1.527 fix history).
 *  2. Positional fallback: the bottom-nav "New post" tab, dead-centre of the
 *     bottom navigation bar (x≈50%, y≈94%).
 *
 * IMPORTANT — the compose icon's real position on this account/device
 * (Xiaomi 23076RN8DY, IG account "lisaberry2001"/"upgrds", 13 Jul 2026) is
 * confirmed BY THE USER, looking at the live phone mirror, to be a single
 * icon at the TOP-LEFT of the header bar, immediately left of the
 * "Instagram" wordmark — NOT the top-right icon cluster, and NOT a
 * bottom-nav tab (this build's bottom nav is home / reels / shop / search /
 * profile with no create tab at all). Both of those were tried and
 * CONFIRMED WRONG:
 *   - v1.1.536–542: blind top-RIGHT-cluster scan → hit the Notifications icon.
 *   - v1.1.543: bottom-nav-centre fallback → hit Direct/Messages instead
 *     (this device's bottom nav has no create tab; x≈50% landed on an
 *     unrelated middle tab).
 * Do not reintroduce either of those as the positional fallback. The
 * top-left search below is scoped to the header bar ONLY (y < 7% of screen
 * height) specifically so it can never match the stories-tray "Add" circle
 * (content-desc="Add", y ≈ 9–15%) that caused the ORIGINAL top-left mistake
 * back in v1.1.526 — that bug was the stories tray, not this header icon.
 */
export async function findComposeButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial);
  if (!xml) return null;

  // "Add" is intentionally excluded: Instagram's story circle "+" button in
  // the stories tray carries content-desc="Add" and appears first in the
  // accessibility tree.  Matching it taps the story button, which opens the
  // "Add to story" picker instead of the post compose sheet — confirmed on
  // real device (Xiaomi, 1080×2226, Jul 2026).
  const byLabel = _findElem(xml, "New post", "Create", "New Post");
  if (byLabel) return byLabel;
  const byResId = _findByResId(
    xml,
    ":id/action_bar_add_button", ":id/camera_icon_button",
    ":id/creation_tab", ":id/creation_tab_icon", ":id/new_post_button", ":id/action_new_post",
  );
  if (byResId) return byResId;

  return findComposeTopLeftHeaderIcon(serial, xml);
}

/**
 * Positional fallback confirmed correct by the user visually inspecting the
 * live phone mirror (13 Jul 2026): the compose "+" sits at the TOP-LEFT of
 * the header bar, left of the "Instagram" wordmark.
 *
 * Two bugs found and fixed here on 13 Jul 2026 after a real-device dump
 * (`screen-layout-scan`) showed the true header icon at bounds
 * [0,104][132,258] — centre y ≈ 8.1% of screen height — which the original
 * y < 7% cutoff rejected outright, explaining the "not found — skipping"
 * result on the v1.1.544 build even though a plausible candidate existed
 * in the dump:
 *   1. Screen dimensions are now read from the dump's OWN root node bounds
 *      (`bounds="[0,0][W,H]"`), not a separate `adb shell wm size` call.
 *      `wm size` can report a "Physical size" and an "Override size" that
 *      differ when a display-size override is active, and the two are NOT
 *      interchangeable — a mismatch there would silently skew every
 *      percentage threshold computed against it.
 *   2. The header band is widened from y < 7% to y < 12% of screen height
 *      to actually include that real icon.
 * Widening the band reopens the ORIGINAL v1.1.526 risk of matching the
 * stories-tray "Add" circle instead (that tray sits around y ≈ 9–15% and
 * overlaps this range) — two defenses guard against that:
 *   - Any candidate whose text/content-desc mentions "add" or "story" is
 *     excluded outright, positional match or not.
 *   - Any candidate that has 2+ same-sized siblings at a similar y (a
 *     "row" of icons — how a tray of story avatars looks, but a lone
 *     header icon never does) is excluded as a likely tray, not a button.
 */
export function findComposeTopLeftHeaderIcon(serial: string, xml: string): { x: number; y: number } | null {
  const rootM = xml.match(/bounds="\[0,0\]\[(\d+),(\d+)\]"/);
  const { w, h } = rootM
    ? { w: Number(rootM[1]), h: Number(rootM[2]) }
    : getScreenSize(serial); // fallback only if the dump has no root bounds at all
  const maxY = Math.round(h * 0.12);
  const maxX = Math.round(w * 0.25);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  interface Cand { x: number; y: number; y1: number; bw: number; bh: number }
  const candidates: Cand[] = [];
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
    if (!bm) continue;
    const x1 = Number(bm[2]), y1 = Number(bm[3]), x2 = Number(bm[4]), y2 = Number(bm[5]);
    const bw = x2 - x1, bh = y2 - y1;
    // Icon-sized only — rejects the full-width "Instagram" wordmark TextView
    // and any large layout containers.
    if (bw > w * 0.18 || bh > h * 0.10 || bw === 0 || bh === 0) continue;
    const c = _parseCenter(bm[1]);
    if (!c) continue;
    if (c.y > maxY || c.x > maxX) continue;
    // Exclude anything labelled as the story tray's "Add" circle (or any
    // other story-related control) regardless of position — a positional
    // match alone isn't enough evidence once the band is this wide.
    const get = (attr: string) => { const a = attrs.match(new RegExp(`${attr}="([^"]*)"`, "i")); return a ? a[1] : ""; };
    const label = `${get("content-desc")} ${get("text")}`.toLowerCase();
    if (/add|story|stories/.test(label)) continue;
    candidates.push({ x: c.x, y: c.y, y1, bw, bh });
  }
  // Drop any candidate that has 2+ similarly-sized siblings at a similar
  // y — that pattern is a row of tray icons, not a single header button.
  const solo = candidates.filter(a => {
    const siblings = candidates.filter(b =>
      b !== a && Math.abs(b.y1 - a.y1) < 30 && Math.abs(b.bw - a.bw) < 20 && Math.abs(b.bh - a.bh) < 20,
    );
    return siblings.length === 0;
  });
  const pool = solo.length > 0 ? solo : candidates;
  let best: { x: number; y: number } | null = null;
  for (const c of pool) {
    if (!best || c.x < best.x) best = { x: c.x, y: c.y };
  }
  return best;
}

/**
 * Returns true if the current screen is Instagram's Notifications ("Your
 * activity" bell icon) or Direct inbox page — both are full-screen
 * destinations with an action-bar title and back button, and both are wrong
 * targets that a mis-aimed compose-icon tap can land on.
 *
 * Used as a guard in the Make-a-Post flow immediately after tapping the
 * compose icon: if this returns true, the tap landed on the wrong header
 * icon, not the post composer.
 */
export function isOnNotificationsOrDirectScreen(xml: string): boolean {
  return /text="Notifications"/.test(xml) || /text="Direct"/.test(xml);
}

/**
 * Same as {@link isOnNotificationsOrDirectScreen} but pulls a fresh UI dump
 * itself — convenience wrapper for call sites that don't already have the
 * XML in hand (mirrors the {@link isOnStoryCreator} pattern).
 */
export async function isOnNotificationsOrDirectScreenLive(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;
  return isOnNotificationsOrDirectScreen(xml);
}

/**
 * Returns true if the current screen is Instagram's Story Creator (the
 * camera/media-select interface that opens when the story "+" add button is
 * tapped), as opposed to the post/feed compose picker.
 *
 * Used as a guard in the Make-a-Post flow to bail early when
 * findComposeButton mistakenly taps the story "+" instead of the post "+".
 *
 * Detects by looking for labels that are unique to the story creator and
 * never appear on the post picker:
 *   • "Your story" / "Close Friends" — the share-destination buttons at the
 *     bottom of the story creator
 *   • resource-id overflow_button — the "Show more tools" button in the
 *     story creator's right-side toolbar (Text / Stickers / Music / Effects)
 */
export async function isOnStoryCreator(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;
  return (
    /text="Your story"/.test(xml) ||
    /text="Close Friends"/.test(xml) ||
    /:id\/overflow_button"/.test(xml)
  );
}

/**
 * Finds the small "expand" (two-arrow / resize) toggle that sits in the
 * bottom-left corner of the photo preview on Instagram's New Post
 * photo-select screen. Tapping it switches the crop from IG's default
 * centre-cropped square frame to the full original photo. It carries no
 * visible text, so this relies on a content-desc/resource-id label match
 * first, falling back to a positional heuristic.
 *
 * BUG (found 2026-07-13 via real-device log + screenshot): the previous
 * positional fallback searched a FIXED screen-percentage band (y 30-58%,
 * x<22%) with no exclusion for camera/tab/grid elements. On the real
 * device that band did not contain the actual icon (the live preview
 * container's own bounds run to ~59.8% of screen height, past the old 58%
 * cutoff — the exact same "cutoff excludes the real element" mistake as
 * the compose-button fix) and instead matched the "open camera" grid tile,
 * which IS small, square, and unlabelled just like the real icon. Tapping
 * it opened the phone's live camera, exactly as reported.
 *
 * FIX: stop guessing a fixed screen fraction. Anchor the search to the
 * preview container's OWN bounds from the live dump (rid contains
 * "preview_container", "crop_image_view", or "draft_image_view" — all
 * confirmed present on this screen from real-device dumps), and only
 * accept candidates whose bounds fall inside that container's bottom-left
 * quadrant. This makes it geometrically impossible to match anything in
 * the camera tab, the tab strip, or the Recents grid below, since those
 * sit entirely outside the container's rectangle. A camera/gallery/tab
 * label exclusion is kept as a second, independent safety net in case the
 * container can't be found on some build and the old fixed-percentage
 * fallback has to be used.
 */
export async function findExpandPhotoButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { w, h } = getScreenSize(serial);
  const fallback = { x: Math.round(w * 0.08), y: Math.round(h * 0.50) };
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return fallback;

  // "Change crop" / "croptype_toggle_button" is the desc/id confirmed from real-device dump (Jul 2026).
  const byLabel = _findElem(xml, "Change crop", "Expand", "Zoom out", "Photo size", "Original size", "Toggle photo size");
  if (byLabel) return byLabel;
  const byResId = _findByResId(xml, ":id/croptype_toggle_button", ":id/expand_photo_button", ":id/original_media_full_size_toggle_button", ":id/media_size_toggle");
  if (byResId) return byResId;

  // The expand toggle is always inside the PHOTO PREVIEW area, which ends
  // before the Recents grid starts (~57% of screen height on this device).
  // Camera icon in the grid sits at ~y=63-70% — cap both search paths at
  // h*0.57 so it can never be mistaken for the expand toggle.
  const EXPAND_MAX_Y = Math.round(h * 0.57);
  const isExcluded = (label: string) =>
    /camera|shutter|gallery|tab|story|reel|live|post_tab|recents|grid|thumbnail|picker/i.test(label);

  const container = _findBoundsByResId(xml, "preview_container", "crop_image_view", "draft_image_view");
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let best: { x: number; y: number } | null = null;
  let bestArea = Infinity;
  let m: RegExpExecArray | null;

  if (container) {
    // Search strictly inside the preview container's own rectangle, bottom-left
    // quadrant only (the icon overlays the image near its bottom-left corner).
    const cw = container.x2 - container.x1, ch = container.y2 - container.y1;
    const bandMinX = container.x1;
    const bandMaxX = container.x1 + Math.round(cw * 0.30);
    const bandMinY = container.y1 + Math.round(ch * 0.55);
    // Cap bandMaxY at EXPAND_MAX_Y — if the container's reported bounds extend
    // into or past the Recents grid (a known issue on some IG builds where the
    // container node includes grid children), the camera tile at y≈65%+ would
    // otherwise pass the in-container check and get tapped as the expand toggle.
    const bandMaxY = Math.min(container.y2 + Math.round(ch * 0.05), EXPAND_MAX_Y);
    while ((m = nodeRe.exec(xml)) !== null) {
      const attrs = m[1];
      const textM = attrs.match(/\btext="([^"]*)"/);
      const cdM = attrs.match(/content-desc="([^"]*)"/);
      const ridM = attrs.match(/resource-id="([^"]*)"/);
      if ((textM?.[1] || "").trim() || (cdM?.[1] || "").trim()) continue; // icon-only, no visible label
      const label = `${textM?.[1] || ""} ${cdM?.[1] || ""} ${ridM?.[1] || ""}`;
      if (isExcluded(label)) continue; // resource-id alone can still flag camera/tab/grid nodes
      const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
      if (!bm) continue;
      const x1 = Number(bm[2]), y1 = Number(bm[3]), x2 = Number(bm[4]), y2 = Number(bm[5]);
      const bw = x2 - x1, bh = y2 - y1;
      const c = _parseCenter(bm[1]);
      if (!c) continue;
      if (c.x < bandMinX || c.x > bandMaxX || c.y < bandMinY || c.y > bandMaxY) continue;
      if (bw <= 0 || bh <= 0 || bw > w * 0.15 || bh > h * 0.10) continue; // must be icon-sized
      const area = bw * bh;
      if (area < bestArea) { best = c; bestArea = area; }
    }
    if (best) return best;
    // The control is visibly present even when Instagram omits its node.
    // Fall through to the unconditional screen-relative tap below.
  }

  // Container not found in this dump (older/different build) — last-resort
  // fixed-percentage band. maxY capped at EXPAND_MAX_Y (h*0.57) — same cap
  // as the container path — so the camera tile at y≈63-70% is always excluded.
  const minY = Math.round(h * 0.30);
  const maxY = EXPAND_MAX_Y; // h*0.57 — preview area ends well before the grid
  const maxX = Math.round(w * 0.22);
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const textM = attrs.match(/\btext="([^"]*)"/);
    const cdM = attrs.match(/content-desc="([^"]*)"/);
    const ridM = attrs.match(/resource-id="([^"]*)"/);
    const label = `${textM?.[1] || ""} ${cdM?.[1] || ""} ${ridM?.[1] || ""}`;
    if ((textM?.[1] || "").trim() || (cdM?.[1] || "").trim()) continue; // icon-only, no visible label
    if (isExcluded(label)) continue;
    const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
    if (!bm) continue;
    const x1 = Number(bm[2]), y1 = Number(bm[3]), x2 = Number(bm[4]), y2 = Number(bm[5]);
    const bw = x2 - x1, bh = y2 - y1;
    const c = _parseCenter(bm[1]);
    if (!c) continue;
    if (c.y < minY || c.y > maxY || c.x > maxX) continue;
    if (bw <= 0 || bh <= 0 || bw > w * 0.15 || bh > h * 0.10) continue; // must be icon-sized, not a full row
    const area = bw * bh;
    if (area < bestArea) { best = c; bestArea = area; }
  }
  // The resize control is always the lower-left overlay on the photo preview.
  // Never suppress the tap just because this Instagram build omitted the
  // accessibility node or used an unknown resource ID.
  return best ?? fallback;
}

/**
 * Finds the first real photo thumbnail in the Recents grid on Instagram's
 * New Post photo-select screen — i.e. the most recently added item,
 * EXCLUDING the "open camera" shutter tile.
 *
 * Root cause (confirmed via real-device testing, 2026-07-13): the earlier
 * assumption that Instagram auto-selects the newest photo the instant the
 * picker opens only holds for a genuine finger tap on "+". When the "+" is
 * tapped via UI Automator (this automation), the grid comes up with
 * NOTHING highlighted — no default selection happens. So the flow must
 * explicitly tap a thumbnail itself rather than relying on a default that
 * doesn't occur under automation.
 *
 * The grid's first cell is Instagram's camera-shutter tile, not a photo —
 * tapping it blind was the original v1.1.522 bug (opens the camera instead
 * of selecting anything). This scans the grid band for clickable, roughly
 * square, tile-sized nodes, skips any whose content-desc/resource-id
 * mentions "camera", and returns the topmost-leftmost survivor — since the
 * grid sorts newest-first and we just pushed the target file, that survivor
 * is our file.
 *
 * NOTE (v1.1.526): The function now accepts BOTH clickable and non-clickable
 * tile-shaped nodes. On some devices/Android versions the RecyclerView
 * parent handles all touches while individual grid cells have
 * clickable="false" — requiring clickable="true" caused the scan to return
 * null even when the thumbnails were clearly visible (confirmed via
 * real-device screenshot 2026-07-13). Clickable nodes are still preferred
 * (sorted first); non-clickable tile-sized nodes serve as the fallback.
 * When even that fails, the caller should use
 * postGalleryThumbnailPositionalFallback().
 */
export async function findFirstGalleryThumbnail(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;

  const { w, h } = getScreenSize(serial);
  // The preview + expand-toggle band occupies roughly the top 58% of the
  // screen (see findExpandPhotoButton); the Recents grid sits below that,
  // down to just above the bottom nav/caption bar.
  const minY = Math.round(h * 0.58);
  const maxY = Math.round(h * 0.97);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  const candidates: { x: number; y: number; y1: number; isCamera: boolean; clickable: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    // Accept both clickable and non-clickable nodes — some devices expose
    // the RecyclerView as clickable but mark individual cells as non-clickable.
    const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
    if (!bm) continue;
    const x1 = Number(bm[2]), y1 = Number(bm[3]), x2 = Number(bm[4]), y2 = Number(bm[5]);
    const bw = x2 - x1, bh = y2 - y1;
    if (bw <= 0 || bh <= 0) continue;
    const c = _parseCenter(bm[1]);
    if (!c) continue;
    if (c.y < minY || c.y > maxY) continue;
    // Grid tiles are roughly square (within a 3-4 column layout) — reject
    // full-width rows (e.g. a "Recents ▾" dropdown header) and slivers.
    if (bw < w * 0.15 || bw > w * 0.40) continue;
    if (Math.abs(bw - bh) > bh * 0.5) continue;
    const textM = attrs.match(/\btext="([^"]*)"/);
    const cdM = attrs.match(/content-desc="([^"]*)"/);
    const rid = attrs.match(/resource-id="([^"]*)"/);
    const label = `${textM?.[1] || ""} ${cdM?.[1] || ""} ${rid?.[1] || ""}`.toLowerCase();
    const isCamera = label.includes("camera");
    const clickable = /clickable="true"/.test(attrs);
    candidates.push({ x: c.x, y: c.y, y1, isCamera, clickable });
  }
  if (!candidates.length) return null;
  // Sort: clickable nodes first (more reliable), then top-left (newest in
  // grid) within each clickability tier.
  candidates.sort((a, b) => {
    if (a.clickable !== b.clickable) return a.clickable ? -1 : 1;
    return Math.abs(a.y1 - b.y1) > 20 ? a.y1 - b.y1 : a.x - b.x;
  });
  const real = candidates.find(c => !c.isCamera);
  return real ? { x: real.x, y: real.y } : null;
}

/**
 * Positional fallback for the first non-camera photo thumbnail in Instagram's
 * Recents grid on the New Post picker screen.
 *
 * Used when findFirstGalleryThumbnail() returns null (e.g. the accessibility
 * tree exposes neither clickable nor non-clickable tile nodes that pass the
 * size/shape filters). On a typical Instagram layout the Recents grid starts
 * at ~65% of screen height. The camera tile occupies the first column; the
 * first PHOTO tile is in the second column. With a 3-4 column grid on a
 * 1080 px wide device each tile is ~270 px wide, putting the second column
 * centre at roughly x=38%, y=69%.
 *
 * Caller MUST proceed regardless of whether this tap hits a real thumbnail —
 * it is a best-effort blind coordinate tap. Post-tap behaviour (the picker
 * preview updating with the selected photo) confirms success.
 */
/**
 * Positional fallback for Instagram's "New post" bottom-nav tab.
 * Used when `findComposeButton` tapped the wrong button and we need to
 * retry by tapping the geometric centre of the bottom-nav "New post" slot
 * directly (x ≈ 50%, y ≈ 94%).
 */
export function postComposeCentreNavFallback(serial: string): { x: number; y: number } {
  const { w, h } = getScreenSize(serial);
  return { x: Math.round(w * 0.50), y: Math.round(h * 0.94) };
}

export function postGalleryThumbnailPositionalFallback(serial: string): { x: number; y: number } {
  const { w, h } = getScreenSize(serial);
  // Second column centre (x ≈ 38%) in the first tile row (y ≈ 69%).
  return { x: Math.round(w * 0.38), y: Math.round(h * 0.69) };
}

// ── Story post helpers ────────────────────────────────────────────────────────

/**
 * Finds the gallery icon on the Instagram story camera screen.
 * resource-id="gallery_preview_button", desc="Gallery" — bottom-left of screen.
 */
export async function findStoryGalleryButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "";
    const desc = attrs.match(/content-desc="([^"]*)"/)?.[1] ?? "";
    if (rid.includes("gallery_preview_button") || desc.toLowerCase() === "gallery") {
      const bm = attrs.match(/bounds="([^"]+)"/);
      if (bm) { const c = _parseCenter(bm[1]); if (c) return c; }
    }
  }
  return null;
}

/**
 * Finds the first non-camera photo thumbnail in the Instagram story gallery picker
 * ("Add to story"). Uses resource-id="gallery_grid_item_thumbnail" with a broad
 * Y search range — the story gallery sits higher on screen than the post gallery.
 */
export async function findFirstStoryGalleryThumbnail(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const { w } = getScreenSize(serial);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  const candidates: { x: number; y: number; y1: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "";
    const desc = attrs.match(/content-desc="([^"]*)"/)?.[1] ?? "";
    if (!rid.includes("gallery_grid_item_thumbnail")) continue;
    if (desc.toLowerCase().includes("camera")) continue;
    const bm = attrs.match(/bounds="(\[(\d+),(\d+)\]\[(\d+),(\d+)\])"/);
    if (!bm) continue;
    const x1 = Number(bm[2]), y1 = Number(bm[3]), x2 = Number(bm[4]), y2 = Number(bm[5]);
    const bw = x2 - x1;
    if (bw < w * 0.15 || bw > w * 0.50) continue;
    const c = _parseCenter(bm[1]);
    if (c) candidates.push({ x: c.x, y: c.y, y1 });
  }
  if (!candidates.length) return null;
  // Top-left first = newest photo
  candidates.sort((a, b) => Math.abs(a.y1 - b.y1) > 20 ? a.y1 - b.y1 : a.x - b.x);
  return { x: candidates[0].x, y: candidates[0].y };
}

/**
 * Finds the forward/share node in the Instagram story editor bottom bar.
 *
 * Instagram uses more than one layout for this screen. Some builds expose
 * the blue chevron as `next_button`, while others expose that same control as
 * `share_story_button` (the latter submits directly without a separate Share
 * screen). The old implementation guessed with the generic
 * `igds_media_button` id, which could not distinguish the destination pills
 * ("Your story"/"Close Friends") from the chevron.
 *
 * The `directShare` flag is deliberately returned with the node so the caller
 * does not tap the same share action a second time after a combined editor /
 * share screen.
 */
export async function findStoryNextArrowButton(
  serial: string,
): Promise<{ x: number; y: number; directShare?: boolean } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  const candidates: { x: number; y: number; priority: number; directShare: boolean }[] = [];
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "";
    const text = attrs.match(/\btext="([^"]*)"/)?.[1] ?? "";
    const desc = attrs.match(/content-desc="([^"]*)"/)?.[1] ?? "";
    const ridName = rid.split("/").pop()?.toLowerCase() ?? "";
    const label = `${text} ${desc}`.toLowerCase().trim();

    // These are the actual accessibility identifiers for the forward/share
    // control across the observed Instagram layouts. Do not use color,
    // screen position, or a generic media-button id here.
    const isDirectShare = ridName.includes("share_story_button");
    const isNextResource = ridName.includes("next_button") ||
      ridName.includes("button_next") ||
      ridName.includes("action_next");
    const isNextLabel = /^(next|next button|continue|share to)$/.test(desc.trim().toLowerCase()) ||
      /^(next|next button|continue|share to)$/.test(text.trim().toLowerCase());
    if (!isDirectShare && !isNextResource && !isNextLabel) continue;

    // Destination pills can contain "story" / "friends" in their labels.
    // Keep this guard even when a future build reuses a resource id.
    if (label.includes("your story") || label.includes("close friends") || label.includes("add to story")) continue;
    const bm = attrs.match(/bounds="([^"]+)"/);
    if (bm) {
      const c = _parseCenter(bm[1]);
      if (c) {
        const priority = isDirectShare ? 1 : isNextResource ? 2 : 3;
        candidates.push({ x: c.x, y: c.y, priority, directShare: isDirectShare });
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.priority - b.priority);
  const match = candidates[0];
  return { x: match.x, y: match.y, ...(match.directShare ? { directShare: true } : {}) };
}

/**
 * Finds the blue "Share" button on the story share destination screen.
 * resource-id="share_story_button", desc="Share".
 */
export async function findStoryShareButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "";
    const desc = attrs.match(/content-desc="([^"]*)"/)?.[1] ?? "";
    if (rid.includes("share_story_button") || desc === "Share") {
      const bm = attrs.match(/bounds="([^"]+)"/);
      if (bm) { const c = _parseCenter(bm[1]); if (c) return c; }
    }
  }
  return null;
}

/**
 * Finds the "Finished" button on the "Also share to" screen after a story is shared.
 * resource-id="send_button", desc="Finished".
 */
export async function findStoryFinishedButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "";
    const desc = attrs.match(/content-desc="([^"]*)"/)?.[1] ?? "";
    const text = attrs.match(/\btext="([^"]*)"/)?.[1] ?? "";
    if (rid.includes("send_button") && (desc.toLowerCase().includes("finished") || text.toLowerCase().includes("finished"))) {
      const bm = attrs.match(/bounds="([^"]+)"/);
      if (bm) { const c = _parseCenter(bm[1]); if (c) return c; }
    }
  }
  return null;
}

/**
 * Dismisses the Instagram "Stories archive" informational popup that can appear
 * immediately after a story is shared. Taps the "OK" primary button.
 * Returns true if the popup was found and dismissed.
 */
export async function dismissStoriesArchivePopup(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;
  if (!xml.includes("Stories archive")) return false;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]*)"/)?.[1] ?? "";
    const text = attrs.match(/\btext="([^"]*)"/)?.[1] ?? "";
    if (rid.includes("primary_button") && text === "OK") {
      const bm = attrs.match(/bounds="([^"]+)"/);
      if (bm) {
        const c = _parseCenter(bm[1]);
        if (c) { await _adbTap(adb, serial, c.x, c.y); await _sleep(400); return true; }
      }
    }
  }
  return false;
}

/**
 * Dumps every node in the current UI as human-readable lines so Make-a-Post
 * can log exactly what's on screen at each step.
 *
 * Each line format:
 *   [class] bounds=[x1,y1][x2,y2]  text="…"  cd="…"  rid="…"  click=T/F  focus=T/F
 *
 * Returns an empty array if the dump fails.
 */
export async function dumpAllNodes(serial: string): Promise<string[]> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return ["[dumpAllNodes] uiDump returned empty"];
  const lines: string[] = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const cls   = (attrs.match(/class="([^"]*)"/))?.[1]?.split(".").pop() ?? "?";
    const bounds= (attrs.match(/bounds="([^"]*)"/))?.[1] ?? "?";
    const text  = (attrs.match(/\btext="([^"]*)"/))?.[1] ?? "";
    const cd    = (attrs.match(/content-desc="([^"]*)"/))?.[1] ?? "";
    const rid   = (attrs.match(/resource-id="([^"]*)"/))?.[1]?.split("/").pop() ?? "";
    const click = /clickable="true"/.test(attrs) ? "T" : "F";
    const focus = /focusable="true"/.test(attrs) ? "T" : "F";
    // skip totally empty, unlabelled, non-interactive nodes — they're layout containers
    if (!text && !cd && !rid && click === "F" && focus === "F") continue;
    lines.push(`[${cls}] ${bounds}  text="${text}"  cd="${cd}"  rid="${rid}"  click=${click}  focus=${focus}`);
  }
  if (!lines.length) lines.push("[dumpAllNodes] no labelled/interactive nodes found in tree");
  return lines;
}

/**
 * Drop-in screen dump for any mobile automation flow.
 *
 * Usage — one line anywhere you need to see what's on screen:
 *
 *   await logScreenLayout(serial, "Make a Post: after '+' tap", onLog);
 *
 * Rules:
 *   • Call it AT MOST ONCE per critical moment — each call takes ~3 s.
 *   • Place it as the VERY FIRST thing after a sleep, before any other
 *     UIAutomator call, so the screen state is as fresh as possible.
 *   • Never call it in a loop or more than once in rapid succession — the
 *     cumulative delay will close time-sensitive screens.
 *   • It never throws — failures are logged inline, never propagated.
 */
export async function logScreenLayout(
  serial: string,
  label: string,
  onLog: ((msg: string) => void) | undefined,
): Promise<void> {
  onLog?.(`[screen-dump] ${label} — starting…`);
  try {
    const lines = await dumpAllNodes(serial);
    onLog?.(`[screen-dump] ${label} — ${lines.length} node(s):`);
    lines.forEach(l => onLog?.(`  ${l}`));
  } catch (e: any) {
    onLog?.(`[screen-dump] ${label} — ERROR: ${e?.message ?? e}`);
  }
  onLog?.(`[screen-dump] ${label} — end`);
}

/**
 * Automatic self-diagnostic evidence capture. Saves a full screenshot PNG
 * and the raw accessibility-tree XML dump to disk, on THIS machine, without
 * any user action.
 *
 * Why this exists (13 Jul 2026): every "Make a Post" tap-mismatch bug fixed
 * in this codebase so far has depended on the user manually pulling a
 * device log and a screenshot at the exact moment of failure and pasting
 * them into chat — after already burning ~30 min on a rebuild. That is a
 * broken debugging loop, not a broken button: fixes are always guesses
 * made from a stale, user-supplied snapshot, with no way to verify them
 * before shipping. This function removes the user from that loop — call it
 * around every risky tap in a flow, and the evidence is already sitting on
 * disk the next time something goes wrong, with zero effort from the user.
 *
 * Files are written to `debug-captures/SLOT-<n>-<model>/<timestamp>_<label>/`:
 *   - `screen.png`  — raw screencap at the moment of capture
 *   - `dump.xml`    — full uiautomator accessibility-tree dump
 * Never throws — a failed capture (missing tool, device disconnected) logs
 * and returns null so it can never break the automation flow it's
 * instrumenting.
 */
export async function captureDebugEvidence(
  serial: string,
  label: string,
  xmlSnapshot?: string | { before: string; after: string },
): Promise<string | null> {
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    const safeLabel = label.replace(/[^a-zA-Z0-9_.\-]+/g, "_").slice(0, 80);
    const dir = path.join(process.cwd(), "debug-captures", getDebugScreenshotFolderName(serial), `${Date.now()}_${safeLabel}`);
    fs.mkdirSync(dir, { recursive: true });
    const [pngResult, xml] = await Promise.all([
      execFileP(adb, ["-s", serial, "exec-out", "screencap", "-p"], {
        encoding: "buffer", timeout: 8000, maxBuffer: 20 * 1024 * 1024,
      } as any).then(
        result => ({ stdout: (result as unknown as { stdout: Buffer }).stdout, error: null }),
        error => ({ stdout: Buffer.alloc(0), error: error instanceof Error ? error.message : String(error) }),
      ),
      xmlSnapshot === undefined ? _uiDump(adb, serial).catch(() => "") : Promise.resolve(xmlSnapshot),
    ]);
    const pngBuf = pngResult.stdout;
    if (pngBuf && (pngBuf as unknown as Buffer).length > 100) {
      fs.writeFileSync(path.join(dir, "screen.png"), pngBuf as unknown as Buffer);
    }
    if (typeof xml === "string") {
      fs.writeFileSync(path.join(dir, "dump.xml"), xml || "[dump failed]");
    } else {
      fs.writeFileSync(path.join(dir, "dump-before.xml"), xml.before || "[dump unavailable]");
      fs.writeFileSync(path.join(dir, "dump-after.xml"), xml.after || "[dump unavailable]");
    }
    fs.writeFileSync(path.join(dir, "label.txt"), label);
    if (!pngBuf || pngBuf.length <= 100) {
      logger.warn?.(`[captureDebugEvidence] screenshot unavailable for "${label}": ${pngResult.error ?? "empty screencap"}`);
    }

    if (safeLabel.startsWith("snapchat-unread-open-")) {
      const captureRoot = path.dirname(dir);
      const retained = fs.readdirSync(captureRoot)
        .filter(name => name.includes("_snapchat-unread-open-"))
        .sort()
        .reverse();
      for (const oldCapture of retained.slice(10)) {
        fs.rmSync(path.join(captureRoot, oldCapture), { recursive: true, force: true });
      }
    }
    return dir;
  } catch (e: any) {
    logger.warn?.(`[captureDebugEvidence] failed for "${label}": ${e?.message ?? e}`);
    return null;
  }
}

/** Remove the prior per-device screenshot run before a new recording starts. */
export function resetDebugCaptures(serial: string): void {
  const debugRoot = path.join(process.cwd(), "debug-captures");
  const root = path.join(debugRoot, getDebugScreenshotFolderName(serial));
  const legacyRoot = path.join(debugRoot, serial.replace(/[^a-zA-Z0-9_.\-]+/g, "_"));
  try {
    fs.rmSync(root, { recursive: true, force: true });
    // Session Recorder used serial-named roots before the Phone Farm slot
    // naming was introduced. Remove that exact legacy root at reset time so
    // old device-ID folders do not remain beside the new ordered folder.
    if (legacyRoot !== root) fs.rmSync(legacyRoot, { recursive: true, force: true });
  } catch (e: any) {
    logger.warn?.(`[resetDebugCaptures] failed for ${serial}: ${e?.message ?? e}`);
  }
}

/** Fast PNG-only capture used by the session recorder. It intentionally omits
 * UIAutomator dumps so screenshots stay close to the corresponding log time. */
export async function captureDebugScreenshot(serial: string, ts: number, label: string): Promise<string | null> {
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    const safeLabel = label.replace(/[^a-zA-Z0-9_.\-]+/g, "_").slice(0, 80);
    const dir = path.join(process.cwd(), "debug-captures", getDebugScreenshotFolderName(serial), `${ts}_${safeLabel}`);
    fs.mkdirSync(dir, { recursive: true });
    const result = await execFileP(adb, ["-s", serial, "exec-out", "screencap", "-p"], {
      encoding: "buffer", timeout: 3000, maxBuffer: 20 * 1024 * 1024,
    } as any) as unknown as { stdout: Buffer };
    if (!result.stdout || result.stdout.length < 100) return null;
    const file = path.join(dir, "screen.png");
    fs.writeFileSync(file, result.stdout);
    return file;
  } catch (e: any) {
    logger.debug?.(`[captureDebugScreenshot] failed for "${label}": ${e?.message ?? e}`);
    return null;
  }
}

/**
 * Pushes a local file (server-side path — same machine as the phone in the
 * real packaged app, per repl-setup) onto the device's DCIM/Camera folder,
 * then triggers a media-scanner broadcast so it immediately shows up in
 * Instagram's post-composer gallery/picker without a reboot.
 *
 * Returns the on-device path so the caller can log it / clean it up later.
 */
export async function pushFileToDevice(
  serial: string,
  localPath: string,
  fileName: string,
  scan = true,
  cleanupPartialOnFailure = false,
  strictMediaScan = false,
  onDiagnostic?: (stage: string, details?: Record<string, unknown>) => void,
): Promise<string> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const requestedExt = path.extname(fileName).toLowerCase();
  const imageExtensions = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".avif", ".bmp"]);
  const videoExtensions = new Set([".mp4", ".mov", ".m4v", ".3gp", ".3g2", ".webm", ".mkv"]);
  const isVideo = videoExtensions.has(requestedExt);
  const safeExt = imageExtensions.has(requestedExt) || isVideo ? requestedExt : ".jpg";
  // Never preserve the PC source basename on the phone. Source names can
  // contain provider/folder markers (for example "wavespeed") that become
  // visible to gallery/media-picker consumers. The extension is retained
  // only so Android can identify the media type. Use Android's conventional
  // video prefix so media apps classify the staged file consistently.
  const deviceFileName = `${isVideo ? "VID" : "IMG"}_${randomBytes(12).toString("hex")}${safeExt}`;
  const devicePath = `/sdcard/DCIM/Camera/${deviceFileName}`;
  const report = (stage: string, details: Record<string, unknown> = {}) => {
    try { onDiagnostic?.(stage, details); } catch { /* diagnostics must not affect transfers */ }
  };
  const safeError = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return message.replaceAll(localPath, "<source>");
  };
  const safeAdbOutput = (output: string) =>
    output.trim().replaceAll(localPath, "<source>").slice(0, 500);
  const checkDeviceFile = async (afterScan: boolean, expectedBytes: number) => {
    const eventPrefix = afterScan ? "post-scan-device-file" : "device-file";
    report(`${eventPrefix}-check-started`, { devicePath, sourceBytes: expectedBytes });
    try {
      const sizeOutput = await runAdbStrict(
        adb,
        ["-s", serial, "shell", "wc", "-c", devicePath],
        3_000,
      );
      const sizeMatch = sizeOutput.trim().match(/^(\d+)(?:\s|$)/);
      if (sizeMatch) {
        const deviceBytes = Number(sizeMatch[1]);
        const byteCountMatches = deviceBytes === expectedBytes;
        report(
          byteCountMatches
            ? `${eventPrefix}-size-matches`
            : `${eventPrefix}-size-mismatch`,
          {
            devicePath,
            sourceBytes: expectedBytes,
            deviceBytes,
            byteCountMatches,
          },
        );
      } else {
        report(`${eventPrefix}-check-unreadable`, {
          devicePath,
          output: safeAdbOutput(sizeOutput) || "(no output)",
        });
      }
    } catch (error) {
      report(`${eventPrefix}-check-failed`, {
        devicePath,
        error: safeError(error),
      });
    }
  };
  try {
    const fileSize = (await fs.promises.stat(localPath)).size;
    // Videos can take longer than the old fixed 20-second image-transfer
    // timeout. Allow transfer time to scale with file size, capped at 10 min.
    const transferTimeoutMs = Math.min(
      10 * 60_000,
      Math.max(20_000, 20_000 + Math.ceil(fileSize / (2 * 1024 * 1024)) * 1000),
    );
    report("adb-push-started", {
      serial,
      fileName,
      sourceBytes: fileSize,
      devicePath,
      timeoutMs: transferTimeoutMs,
    });
    const pushStartedAt = Date.now();
    let pushOutput = "";
    try {
      pushOutput = await runAdbStrict(adb, ["-s", serial, "push", localPath, devicePath], transferTimeoutMs);
      report("adb-push-succeeded", {
        elapsedMs: Date.now() - pushStartedAt,
        output: safeAdbOutput(pushOutput) || "(no output)",
      });
    } catch (error) {
      report("adb-push-failed", {
        elapsedMs: Date.now() - pushStartedAt,
        error: safeError(error),
      });
      throw error;
    }

    if (onDiagnostic) {
      await checkDeviceFile(false, fileSize);
    }

    if (scan) {
      report("media-scan-request-started", { devicePath });
      await scanMediaFile(serial, devicePath, strictMediaScan, (result) => {
        if (result.ok) {
          report("media-scan-request-accepted", {
            devicePath,
            output: safeAdbOutput(result.output ?? "") || "(no output)",
            stderr: safeAdbOutput(result.stderr ?? "") || "(no stderr)",
            exitCode: result.exitCode ?? 0,
          });
        } else {
          report("media-scan-request-failed", {
            devicePath,
            stdout: safeAdbOutput(result.output ?? "") || "(no output)",
            stderr: safeAdbOutput(result.stderr ?? "") || "(no stderr)",
            exitCode: result.exitCode ?? -1,
            error: result.error ?? "unknown error",
          });
        }
      });
    } else {
      report("media-scan-skipped", { devicePath });
    }
    if (onDiagnostic && scan) {
      await checkDeviceFile(true, fileSize);
      const mediaIndexDiagnosticStartedAt = Date.now();
      const scheduleMediaIndexRecheck = (checkNumber: number, delayMs: number) => {
        const timer = setTimeout(() => {
          const checkStartedAt = Date.now();
          report("media-index-recheck-started", {
            devicePath,
            checkNumber,
            checkAfterMs: Date.now() - mediaIndexDiagnosticStartedAt,
          });
          void queryMediaStoreFileOnce(serial, devicePath)
            .then(result => {
              if (result.found) {
                report("media-index-row-found", {
                  devicePath,
                  uri: result.uri,
                  checkNumber,
                  checkAfterMs: Date.now() - mediaIndexDiagnosticStartedAt,
                  output: safeAdbOutput(result.output) || "(no output)",
                  stderr: safeAdbOutput(result.stderr) || "(no stderr)",
                  exitCode: result.exitCode,
                });
                return;
              }
              report("media-index-still-empty", {
                devicePath,
                uri: result.uri,
                checkNumber,
                checkAfterMs: Date.now() - mediaIndexDiagnosticStartedAt,
                queryDurationMs: Date.now() - checkStartedAt,
                output: safeAdbOutput(result.output) || "(no output)",
                stderr: safeAdbOutput(result.stderr) || "(no stderr)",
                exitCode: result.exitCode,
              });
              if (checkNumber === 1) scheduleMediaIndexRecheck(2, 20_000);
            })
            .catch(error => {
              report("media-index-recheck-failed", {
                devicePath,
                checkNumber,
                checkAfterMs: Date.now() - mediaIndexDiagnosticStartedAt,
                queryDurationMs: Date.now() - checkStartedAt,
                error: safeError(error),
              });
              if (checkNumber === 1) scheduleMediaIndexRecheck(2, 20_000);
            });
        }, delayMs);
        timer.unref?.();
      };
      report("media-index-query-started", { devicePath, phase: "before-repair" });
      let mediaStoreRowFound = false;
      try {
        const result = await queryMediaStoreFileOnce(serial, devicePath);
        mediaStoreRowFound = result.found;
        report(result.found
          ? "media-index-row-found"
          : result.output.trim()
            ? "media-index-row-not-found"
            : "media-index-query-empty-output", {
          devicePath,
          uri: result.uri,
          output: safeAdbOutput(result.output) || "(no output)",
          stderr: safeAdbOutput(result.stderr) || "(no stderr)",
          exitCode: result.exitCode,
          queryDurationMs: Date.now() - mediaIndexDiagnosticStartedAt,
        });
      } catch (error) {
        report("media-index-query-failed", {
          devicePath,
          phase: "before-repair",
          queryDurationMs: Date.now() - mediaIndexDiagnosticStartedAt,
          error: safeError(error),
        });
      }

      // Some Android builds acknowledge MEDIA_SCANNER_SCAN_FILE but never
      // create a MediaStore row. Try registering the existing file through
      // MediaProvider when the first lookup confirms the scanner left it out.
      // Provider permission/schema differences are logged, not treated as a
      // failed byte transfer.
      if (!mediaStoreRowFound) {
        report("media-index-repair-started", { devicePath, method: "content-provider-insert" });
        try {
          const insertResult = await insertExistingFileIntoMediaStore(serial, devicePath);
          report(insertResult.exitCode === 0
            ? "media-index-repair-insert-completed"
            : "media-index-repair-insert-failed", {
            devicePath,
            stdout: safeAdbOutput(insertResult.stdout) || "(no output)",
            stderr: safeAdbOutput(insertResult.stderr) || "(no stderr)",
            exitCode: insertResult.exitCode,
            durationMs: Date.now() - mediaIndexDiagnosticStartedAt,
          });
          const verified = await queryMediaStoreFileOnce(serial, devicePath);
          mediaStoreRowFound = verified.found;
          report(verified.found ? "media-index-repair-verified" : "media-index-repair-row-not-found", {
            devicePath,
            uri: verified.uri,
            stdout: safeAdbOutput(verified.output) || "(no output)",
            stderr: safeAdbOutput(verified.stderr) || "(no stderr)",
            exitCode: verified.exitCode,
            durationMs: Date.now() - mediaIndexDiagnosticStartedAt,
          });
        } catch (error) {
          report("media-index-repair-failed", {
            devicePath,
            durationMs: Date.now() - mediaIndexDiagnosticStartedAt,
            error: safeError(error),
          });
        }
      }

      if (!mediaStoreRowFound) scheduleMediaIndexRecheck(1, 8_000);
      const markerCheck = queryNoMediaMarkersOnce(serial)
        .then(result => {
          report("media-scan-exclusion-check-complete", {
            devicePath,
            presentPaths: result.presentPaths,
            absentPaths: result.absentPaths,
            output: safeAdbOutput(result.output) || "(no output)",
          });
        })
        .catch(error => {
          report("media-scan-exclusion-check-failed", {
            devicePath,
            error: safeError(error),
          });
        });
      void markerCheck;
    }
    return devicePath;
  } catch (error) {
    if (!cleanupPartialOnFailure) throw error;
    // Make a Post must not leave a partial phone copy if adb fails after
    // creating the generated destination. Other upload flows retain their
    // existing cleanup ownership unless they opt in explicitly.
    let cleanupError: unknown;
    try {
      await removeDeviceFileStrict(serial, devicePath);
    } catch (error) {
      cleanupError = error;
    }
    const pushError = new Error(error instanceof Error ? error.message : String(error));
    (pushError as any).cause = error;
    (pushError as any).partialDevicePath = devicePath;
    if (cleanupError) {
      (pushError as any).deviceCleanupError = cleanupError instanceof Error
        ? cleanupError.message
        : String(cleanupError);
    }
    throw pushError;
  }
}

/** Pulls a device media copy to a temporary host path for byte-level diagnostics. */
export async function pullFileFromDevice(serial: string, devicePath: string): Promise<string> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "android-media-audit-"));
  const localPath = path.join(tempDir, path.basename(devicePath) || "media.bin");
  try {
    await runAdbStrict(adb, ["-s", serial, "pull", devicePath, localPath], 20000);
    return localPath;
  } catch (error) {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Tells Android's media scanner about a newly-pushed file so it appears in
 * the gallery/media-picker immediately. `adb push` alone only writes bytes
 * to the filesystem — apps that read via MediaStore (Instagram's composer
 * included) won't see the file until the scanner indexes it.
 */
export async function scanMediaFile(
  serial: string,
  devicePath: string,
  strict = false,
  onDiagnostic?: (result: {
    ok: boolean;
    output?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
  }) => void,
): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const scanPath = devicePath.replace(/^\/sdcard(?=\/)/, "/storage/emulated/0");
  const args = [
    "-s", serial, "shell", "am", "broadcast",
    "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
    "-d", `file://${scanPath}`,
  ];
  if (strict) {
    // Make a Post must know whether ADB accepted the scan request. The
    // best-effort runner silently converts scanner errors/timeouts to empty
    // output; the later exact MediaStore audit remains the authority on
    // whether Android actually indexed the file.
    const result = await runAdbCaptured(adb, args, 15000);
    try {
      onDiagnostic?.({
        ok: result.exitCode === 0,
        output: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
      });
    } catch { /* diagnostics must not affect transfers */ }
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || result.stdout.trim() || `media scan broadcast exited ${result.exitCode}`);
    }
  } else if (onDiagnostic) {
    // Preserve best-effort behavior while exposing the scanner's actual result
    // to the manual-transfer log. This never turns a scan failure into a
    // transfer failure.
    const result = await runAdbCaptured(adb, args, 6000);
    try {
      onDiagnostic({
        ok: result.exitCode === 0,
        output: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        ...(result.exitCode !== 0
          ? { error: result.stderr.trim() || result.stdout.trim() || `media scan broadcast exited ${result.exitCode}` }
          : {}),
      });
    } catch { /* diagnostics must not affect transfers */ }
  } else {
    await runAdb(adb, args, 6000);
  }
}

/** Best-effort MediaStore registration for a file already copied to shared storage. */
async function insertExistingFileIntoMediaStore(
  serial: string,
  devicePath: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const extension = path.extname(devicePath).toLowerCase();
  const mimeTypes: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".heif": "image/heif",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".m4v": "video/mp4",
    ".3gp": "video/3gpp",
    ".3g2": "video/3gpp2",
    ".webm": "video/webm",
    ".mkv": "video/x-matroska",
  };
  const mimeType = mimeTypes[extension];
  if (!mimeType) throw new Error(`Unsupported MediaStore MIME type for ${extension || "unknown extension"}`);

  const uri = mimeType.startsWith("video/")
    ? "content://media/external/video/media"
    : "content://media/external/images/media";
  const canonicalPath = devicePath.replace(/^\/sdcard(?=\/)/, "/storage/emulated/0");
  const baseName = path.basename(devicePath);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const bindings = [
    `_data:s:${canonicalPath}`,
    `_display_name:s:${baseName}`,
    `title:s:${path.parse(baseName).name}`,
    `mime_type:s:${mimeType}`,
    `date_added:i:${nowSeconds}`,
    `date_modified:i:${nowSeconds}`,
  ];
  const quoteShellArg = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  const remoteCommand = [
    "content", "insert", "--uri", uri,
    ...bindings.flatMap(binding => ["--bind", binding]),
  ].map(quoteShellArg).join(" ");
  return runAdbCaptured(adb, ["-s", serial, "shell", remoteCommand], 5_000);
}

/**
 * Checks whether a manually transferred file reached MediaStore. When it did
 * not, the caller can attempt a best-effort provider insert before returning.
 */
async function queryMediaStoreFileOnce(
  serial: string,
  devicePath: string,
): Promise<{ found: boolean; uri: string; output: string; stderr: string; exitCode: number }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const extension = path.extname(devicePath).toLowerCase();
  const videoExtensions = new Set([".mp4", ".mov", ".m4v", ".3gp", ".3g2", ".webm", ".mkv"]);
  const uri = videoExtensions.has(extension)
    ? "content://media/external/video/media"
    : "content://media/external/images/media";
  const displayName = path.basename(devicePath);
  const projection = "_id:_display_name:_data:mime_type:size";
  const where = `_display_name='${displayName.replace(/'/g, "''")}'`;
  const quoteShellArg = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  const remoteCommand = [
    "content",
    "query",
    "--uri",
    uri,
    "--projection",
    projection,
    "--where",
    where,
  ].map(quoteShellArg).join(" ");
  const result = await runAdbCaptured(
    adb,
    ["-s", serial, "shell", remoteCommand],
    3_000,
  );
  const found = result.stdout.split(/\r?\n/).some(line =>
    line.trim().startsWith("Row:") && line.includes(`_display_name=${displayName}`),
  );
  return { found, uri, output: result.stdout.trim(), stderr: result.stderr.trim(), exitCode: result.exitCode };
}

/** Checks read-only whether Android's scanner is excluded from the photo path. */
async function queryNoMediaMarkersOnce(
  serial: string,
): Promise<{ presentPaths: string[]; absentPaths: string[]; output: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const paths = [
    "/sdcard/.nomedia",
    "/sdcard/DCIM/.nomedia",
    "/sdcard/DCIM/Camera/.nomedia",
  ];
  const remoteCommand =
    'for path in /sdcard/.nomedia /sdcard/DCIM/.nomedia /sdcard/DCIM/Camera/.nomedia; do ' +
    'if [ -f "$path" ]; then echo "present:$path"; else echo "absent:$path"; fi; done';
  const output = await runAdbStrict(adb, ["-s", serial, "shell", remoteCommand], 3_000);
  const presentPaths: string[] = [];
  const absentPaths: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("present:")) presentPaths.push(trimmed.slice("present:".length));
    if (trimmed.startsWith("absent:")) absentPaths.push(trimmed.slice("absent:".length));
  }
  return {
    presentPaths: presentPaths.filter(value => paths.includes(value)),
    absentPaths: absentPaths.filter(value => paths.includes(value)),
    output: output.trim(),
  };
}

/** Reads the MediaStore row created by the media scanner for a device file. */
export async function queryMediaStoreFile(serial: string, devicePath: string): Promise<{
  found: boolean;
  raw: string;
  fields: Record<string, string>;
}> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const quoteShellArg = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  // Keep to columns supported across older Android MediaStore providers.
  // relative_path is not available on pre-Android-10 devices and caused the
  // entire content query to fail even when the image row existed.
  const projection = "_id:_data:_display_name:mime_type:size:width:height:date_taken:date_added:date_modified:orientation";
  const displayName = path.basename(devicePath);
  const escapedPath = devicePath.replace(/'/g, "''");
  const escapedDisplayName = displayName.replace(/'/g, "''");
  // `/sdcard` is commonly exposed to MediaStore as
  // `/storage/emulated/0`, and Android versions differ on whether `_data`
  // filtering is allowed on the images provider. Query the generated
  // filename too; it is unique for this staging operation and survives both
  // path representations.
  const wheres = [
    `_data='${escapedPath}'`,
    `_display_name='${escapedDisplayName}'`,
    `_data LIKE '%/${escapedDisplayName}'`,
  ];
  const candidates = [
    "content://media/external_primary/images/media",
    "content://media/external/images/media",
    "content://media/external_primary/file",
    "content://media/external/file",
  ];
  const outputs: Array<{ uri: string; text: string }> = [];
  const failures: string[] = [];
  query: for (const uri of candidates) {
    for (const where of wheres) {
      try {
        // `adb shell` forwards a command string to Android's remote shell.
        // Quote each token there so the SQL selection—including its spaces
        // and embedded quotes—arrives at `content query` as one --where value.
        const remoteCommand = [
          "content",
          "query",
          "--uri",
          uri,
          "--projection",
          projection,
          "--where",
          where,
        ].map(quoteShellArg).join(" ");
        const result = await runAdbStrict(adb, ["-s", serial, "shell", remoteCommand], 8000);
        const text = result.trim();
        if (text) {
          if (/^usage:\s+adb shell content\b/im.test(text)) {
            failures.push(`[${uri}; where=${where}] content query rejected the command: ${text.slice(-240)}`);
          } else {
            outputs.push({ uri, text });
          }
        }
        const hasMatchingRow = text.split(/\r?\n/).some(line => {
          const row = line.trim();
          return row.startsWith("Row:") && (
            row.includes(`_display_name=${displayName}`) ||
            row.includes(`/${displayName}`) ||
            row.includes(`_data=${devicePath}`)
          );
        });
        if (hasMatchingRow) {
          break query;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(`[${uri}; where=${where}] ${message.slice(0, 240)}`);
      }
    }
  }
  const raw = [
    ...outputs.map(({ uri, text }) => `[${uri}] ${text}`),
    ...failures,
  ].join("\n");
  const row = outputs.flatMap(({ text }) => text.split(/\r?\n/)).find(line =>
    line.trim().startsWith("Row:") && (
      line.includes(`_display_name=${displayName}`) ||
      line.includes(`_data=${devicePath}`) ||
      line.includes(`/${displayName}`)
    ),
  ) ?? "";
  const fields: Record<string, string> = {};
  for (const match of row.matchAll(/(\w+)=([^,\s]+(?:\s[^,]*?)?)(?=,\s+\w+=|$)/g)) {
    fields[match[1]] = match[2].trim();
  }
  return { found: Boolean(row), raw: raw.trim(), fields };
}

/**
 * Removes a file previously pushed to the device (e.g. via pushFileToDevice)
 * and re-triggers the media scanner so it also disappears from Instagram's
 * gallery/media-picker and the phone's own Gallery app. Used to clean up
 * after a "Make a Post" attempt that pushed an image but then aborted
 * before actually posting it — without this, every retry leaves behind a
 * duplicate copy of the same source image in DCIM/Camera.
 */
export async function removeDeviceFile(serial: string, devicePath: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  await runAdb(adb, ["-s", serial, "shell", "rm", "-f", devicePath], 6000).catch(() => {});
  await scanMediaFile(serial, devicePath).catch(() => {});
}

/** Removes a staged file and reports an ADB removal failure to the caller. */
export async function removeDeviceFileStrict(serial: string, devicePath: string): Promise<void> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  await runAdbStrict(adb, ["-s", serial, "shell", "rm", "-f", devicePath], 6000);
  await scanMediaFile(serial, devicePath).catch(() => {});
}

/**
 * Locate Instagram's bottom-nav Home tab from the live screenshot.
 *
 * Do not use content-desc/resource-id lookup here. Instagram sometimes renders
 * this button visibly while exposing no useful Home node in UIAutomator. The
 * attached 32x32 house crop is matched against the current screen using the
 * same scale-search, normalized-correlation, and polarity-invariant rules as
 * the View Feed Like icon detector. The search is limited to the left side of
 * the bottom navigation row; there is no coordinate fallback.
 */
const homeTabMatchesInFlight = new Map<string, Promise<{ x: number; y: number } | null>>();
type HomeReference = {
  data: Buffer;
  invertedData: Buffer;
  width: number;
  height: number;
  source: string;
};
const homeReferenceCache = new Map<string, HomeReference>();

async function findHomeTabInternal(
  serial: string,
  referenceNames: string[] = ["home_1787131461428.jpg", "home-icon-reference.svg"],
): Promise<{ x: number; y: number } | null> {
  const screen = await _captureScreenPixels(serial);
  if (!screen || screen.channels < 3) {
    logger.warn({ serial }, "[home-tab] screenshot capture/decode failed");
    return null;
  }

  try {
    const runtimeDir = path.dirname(path.resolve(process.argv[1] ?? __filename));
    const referenceRoots = [
      // The API workflow runs from artifacts/api-server, while uploaded
      // references live in the workspace-level attached_assets directory.
      path.resolve(process.cwd(), "attached_assets"),
      path.resolve(process.cwd(), "..", "..", "attached_assets"),
      // Packaged Electron build: build.mjs ships this beside the API bundle.
      path.resolve(runtimeDir, "home-icon-refs"),
    ];
    let reference: HomeReference | null = null;
    for (const root of referenceRoots) {
      for (const referenceName of referenceNames) {
        try {
          const referencePath = path.join(root, referenceName);
          const cached = homeReferenceCache.get(referencePath);
          if (cached) {
            reference = cached;
            break;
          }
          const { data, info } = await sharp(referencePath)
            .greyscale()
            .raw()
            .toBuffer({ resolveWithObject: true });
          // Keep the complete screenshot crop. This is deliberately the same
          // template treatment used by the reliable View Feed heart matcher.
           const invertedData = Buffer.allocUnsafe(data.length);
           for (let i = 0; i < data.length; i++) invertedData[i] = 255 - data[i];
           reference = { data, invertedData, width: info.width, height: info.height, source: referencePath };
          homeReferenceCache.set(referencePath, reference);
          break;
        } catch {
          // Try the next known reference name or runtime asset root.
        }
      }
      if (reference) break;
    }
    if (!reference) {
      logger.warn({ serial, referenceRoots }, "[home-tab] visual reference unavailable");
      return null;
    }

    const sample = (x: number, y: number): number => {
      const i = (y * screen.width + x) * screen.channels;
      return (screen.pixels[i] + screen.pixels[i + 1] + screen.pixels[i + 2]) / 3;
    };
    let best: { x: number; y: number; score: number; scale: number; polarity: "normal" | "inverted" } | null = null;
    // Match the reference image against the complete live screen. Do not
    // assume a device resolution, navigation inset, bottom-nav percentage, or
    // fixed Home-button coordinate: the reference image is the locator.
    const scales = [0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.5, 1.8, 2.2, 2.7, 3.2, 3.8];
    const scanStep = 4;
    const sampleStep = 2;
    const minimumConfidence = 0.72;
    for (const scale of scales) {
      const tw = Math.max(10, Math.round(reference.width * scale));
      const th = Math.max(10, Math.round(reference.height * scale));
      if (tw >= screen.width || th >= screen.height) continue;

      const xMax = screen.width - tw;
      const yMin = 0;
      const yMax = screen.height - th;
      // Traverse from the bottom-left corner inward. This preserves the
      // semantic Home location without encoding a device-specific percentage
      // or coordinate. The reference image remains the only identity check.
      for (let y = yMax; y >= yMin; y -= scanStep) {
        for (let x = 0; x <= xMax; x += scanStep) {
           let bestPolarityScore = -Infinity;
           let bestPolarity: "normal" | "inverted" = "normal";
           for (const [polarity, refData] of [
             ["normal", reference.data],
             ["inverted", reference.invertedData],
           ] as const) {
             let screenSum = 0, screenSum2 = 0, refSum = 0, refSum2 = 0, cross = 0, count = 0;
             for (let ty = 0; ty < reference.height; ty += sampleStep) {
               for (let tx = 0; tx < reference.width; tx += sampleStep) {
                 const sx = x + Math.min(tw - 1, Math.round(tx * scale));
                 const sy = y + Math.min(th - 1, Math.round(ty * scale));
                 const screenValue = sample(sx, sy);
                 const refValue = refData[ty * reference.width + tx];
                 screenSum += screenValue;
                 screenSum2 += screenValue * screenValue;
                 refSum += refValue;
                 refSum2 += refValue * refValue;
                 cross += screenValue * refValue;
                 count++;
               }
             }
             if (count < 100) continue;
             const screenMean = screenSum / count;
             const refMean = refSum / count;
             const screenVariance = Math.max(1, screenSum2 / count - screenMean * screenMean);
             const refVariance = Math.max(1, refSum2 / count - refMean * refMean);
             const covariance = cross / count - screenMean * refMean;
             const score = 0.5 + Math.abs(covariance / Math.sqrt(screenVariance * refVariance)) * 0.5;
             if (score > bestPolarityScore) {
               bestPolarityScore = score;
               bestPolarity = polarity;
             }
           }
           const score = bestPolarityScore;
            // Retain the actual best visual candidate so borderline device
            // renders are diagnosable. The explicit final 0.72 gate below is
            // the safety decision; do not turn every sub-threshold result
            // into an opaque `best: null`.
           if (score > (best?.score ?? -Infinity)) {
            best = { x: Math.round(x + tw / 2), y: Math.round(y + th / 2), score, scale, polarity: bestPolarity };
          }
            if (score >= minimumConfidence) {
              return { x: Math.round(x + tw / 2), y: Math.round(y + th / 2) };
            }
        }
      }
      // Do not let a full Home-region scan monopolize the API process.
      await new Promise<void>(resolve => setImmediate(resolve));
      // Give screenshot polling, request handling, and cancellation a chance
      // to run between scale bands. The detector remains one logical lookup,
      // but never monopolizes the Node event loop for the entire scan.
      await new Promise<void>(resolve => setImmediate(resolve));
    }

    if (!best || best.score < minimumConfidence) {
      logger.warn({
        serial,
        screen: [screen.width, screen.height],
        scan: {
          x: [0, screen.width],
          y: [0, screen.height],
        },
        reference: { source: reference.source, size: [reference.width, reference.height] },
        best: best
           ? { x: best.x, y: best.y, score: Number(best.score.toFixed(3)), scale: best.scale, polarity: best.polarity }
          : null,
        minimumConfidence,
      }, "[home-tab] visual icon rejected");
      return null;
    }
    logger.debug(
      { serial, x: best.x, y: best.y, score: Number(best.score.toFixed(3)), scale: best.scale, polarity: best.polarity },
      "[home-tab] visual icon matched",
    );
    return { x: best.x, y: best.y };
  } catch (error) {
    logger.warn({ serial, error: error instanceof Error ? error.message : String(error) }, "[home-tab] visual matcher failed");
    return null;
  }
}

/**
 * Slow (UIAutomator dump) "are we still inside the Instagram story viewer?"
 * check, designed to avoid the false-negative bug in `findHomeTab`.
 *
 * WHY THIS EXISTS — the false-negative bug
 * ─────────────────────────────────────────
 * The previous slow-path in `stillInStoryViewer` (mobile.ts) used:
 *
 *   findHomeTab(serial).then(r => r === null)   // true = still in viewer
 *
 * `findHomeTab` strategy 3 is a positional fallback that returns the
 * leftmost clickable node at y > 88% of screen height when no
 * content-desc/resource-id match is found.  Inside the story viewer the
 * bottom of the screen holds the "Send message" input bar and the heart /
 * paper-plane action icons — all clickable, all at y > 88%.  Strategy 3
 * picked them up, returned a non-null result, and
 * `stillInStoryViewer()` concluded "home tab found → viewer closed."  The
 * viewer was still open; the loop stopped anyway and the follow tool
 * then tried to tap the Search icon while the phone was still inside a
 * story.
 *
 * THE FIX — positive detection first
 * ───────────────────────────────────
 * Check for presence of story-viewer-specific resource IDs BEFORE asking
 * whether the home tab is visible.  If any story-viewer marker is in the
 * dump we are definitively inside the viewer.  Only when those are absent
 * do we look for the home tab, and only via content-desc / known
 * resource-ids — the unsafe positional fallback is never used.
 *
 * Safe default: when the dump is ambiguous (neither marker nor home-tab
 * found) we return `true` (assume still in viewer).  A wrong "still open"
 * causes a harmless mis-advance; a wrong "closed" causes blind taps on
 * whatever is underneath — the exact failure this check exists to prevent.
 */
export async function isInStoryViewerSlow(
  serial: string,
  onDiagnostic?: (message: string) => void,
): Promise<boolean> {
  const report = onDiagnostic
    ? (message: string) => {
        try { onDiagnostic(message); } catch { /* diagnostics must not affect the safety check */ }
      }
    : undefined;
  const classify = (storyViewer: boolean, reason: string) => {
    report?.(`screen classification=${storyViewer ? "story-viewer" : "not-story-viewer"}; reason=${reason}`);
    return storyViewer;
  };

  let xml: string;
  try {
    const tools = detectToolset();
    const adb = requireTool(tools.adb, "adb");
    xml = await _uiDump(adb, serial, report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    report?.(`screen-state probe threw: ${detail.slice(0, 300)}`);
    report?.("screen classification=unknown; fail-closed as story-viewer-or-unknown");
    return true;
  }
  if (!xml) {
    report?.("screen classification=unknown; no complete UIAutomator XML; fail-closed as story-viewer-or-unknown");
    return true;
  }

  // ── 0. Standalone Reels player — NOT the story viewer ────────────────────
  // The Reels player (opened by tapping a Reel in the feed or the Reels tab)
  // uses the same reel_viewer_* resource IDs as the story viewer internally,
  // so the positive-marker check below produces a false positive: when the
  // story-bubble tap misses and opens a Reel instead, this function used to
  // return true ("story viewer open"), causing the automation to run the
  // whole story loop inside the Reels player.
  //
  // Distinguish the two screens:
  //   Story viewer  — no Reels tab / clips-player IDs; no "Reels" header label
  //   Reels player  — has clips_tab / reels_tab in the nav, or a "Reels"
  //                   header/title node, or clips_viewer / reels_player IDs
  //
  // If ANY of these are present we are definitively NOT in the story viewer.
  const REELS_PLAYER_MARKERS = [
    ":id/clips_tab",
    ":id/reels_tab",
    ":id/tab_clips",
    ":id/nav_clips",
    ":id/clips_viewer",
    ":id/reels_viewer",
    ":id/reels_player",
  ];
  const matchedReelsPlayerMarker = REELS_PLAYER_MARKERS.find(m => xml.includes(m));
  const hasReelsPlayerMarker = Boolean(matchedReelsPlayerMarker);
  // Also catch the "Reels" header title that appears in the top bar of the
  // standalone Reels player (content-desc or text node).
  const hasReelsHeader =
    /content-desc="Reels"/.test(xml) ||
    /text="Reels"/.test(xml);
  if (hasReelsPlayerMarker || hasReelsHeader) {
    return classify(false, matchedReelsPlayerMarker ? `Reels-player marker ${matchedReelsPlayerMarker}` : "Reels header");
  }

  // ── 1. Positive story-viewer markers ─────────────────────────────────────
  // Any of these resource-id substrings are only present when the story
  // viewer is on screen.  If found we can return immediately — no need to
  // check for the home tab.
  // NOTE: "reel_viewer" is intentionally still here — the story viewer uses
  // reel_viewer_* IDs too, and the Reels-player exclusion above already
  // filters out the standalone Reels case before we reach this check.
  const STORY_MARKERS = [
    "toolbar_like_button",   // story like button (heart) in the action toolbar
    "reel_viewer",           // covers reel_viewer_root, reel_viewer_video_player,
                             //   reel_viewer_toolbar, reel_viewer_follow_button, etc.
    "story_viewer",          // older IG builds use story_viewer_* resource IDs
    "tray_viewer",           // some builds: tray_viewer_container
  ] as const;
  const matchedStoryMarker = STORY_MARKERS.find(marker => xml.includes(marker));
  if (matchedStoryMarker) return classify(true, `Story-viewer marker ${matchedStoryMarker}`);

  // ── 1b. Newer Story viewer layout fallback ─────────────────────────────
  // Some Instagram builds expose none of the historical story/reel viewer
  // resource IDs, but do expose the visible lower reply bar and action row.
  // This is still a positive Story signal when the reply composer is paired
  // with a Story action label (Like Story/Share Story) or a lower-screen
  // Send-message control. Check this before Home detection: treating this
  // layout as Home caused the Stories tool to tap Home, scan the current
  // viewer as a tray, and sometimes focus the reply composer.
  const hasStoryReplyBar =
    /(?:text|content-desc|hint)="Send message"/i.test(xml) ||
    /(?:text|content-desc)="Send Message or Reaction"/i.test(xml) ||
    /message_composer_container|composer_text|story_reply|reply_composer/i.test(xml);
  const hasStoryActionSignal =
    /(?:content-desc|text)="(?:Like Story|Share Story|Send)"/i.test(xml) ||
    /(?:toolbar_like|story_like|story_share|story_action|reshare)/i.test(xml);
  if (hasStoryReplyBar && hasStoryActionSignal) {
    return classify(true, "Story reply bar paired with a Story action");
  }

  // ── 1a. Story-creation / media-picker screen — NOT the viewer ────────────
  // If the device accidentally opened the "Add to story" upload editor (e.g.
  // because the upload control was selected instead of a friend's story
  // bubble), neither STORY_MARKERS nor the home tab will be present, so the
  // code would fall through to the "ambiguous → assume still in viewer" default
  // and falsely report success. Detect the editor explicitly and return false
  // so the caller knows to back out.
  if (
    /text="Add to story"/i.test(xml) ||
    /content-desc="Add to story"/i.test(xml)
  ) {
    return classify(false, "Story creation editor");
  }

  // ── 2. Home-tab check — content-desc and resource-id ONLY ────────────────
  // Deliberately no positional fallback here (that's what caused the bug).
  const homeByDesc = /content-desc="Home[^"]*"/.test(xml);
  if (homeByDesc) return classify(false, "Home tab content description");
  const homeById = _findByResId(xml, ":id/feed_tab", ":id/home_tab");
  if (homeById) return classify(false, "Home tab resource ID");

  // ── 3. Ambiguous — default to "still in viewer" ───────────────────────────
  return classify(true, "ambiguous XML has neither Story nor Home markers; fail-closed");
}

/**
 * Find the Reels tab (square icon with a play triangle) in Instagram's
 * bottom navigation bar.
 *
 * Strategy (tried in order):
 *  1. Known resource-ids (clips_tab, reels_tab, …)
 *  2. Accessibility label "Reels"
 *  3. Semantic bottom-nav scan — accept a Reels/Clips resource-id or label
 *     from the bottom-nav band even when the exposed child is non-clickable.
 *  4. Positional fallback — only use index 1 when the complete five-item
 *     navigation row is present. Never guess from an incomplete scan.
 *
 * The positional fallback uses the XML-reported dimensions (not wm size) so
 * every percentage threshold stays consistent with the dump coordinates
 * (same lesson as findComposeTopLeftHeaderIcon, Jul 2026).
 */
export async function findReelsTab(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;

  // 1. Resource-id
  const byId = _findBottomReelsResource(xml);
  if (byId) return byId;

  // 2. Accessibility label
  const byLabel = _findBottomReelsLabel(xml);
  if (byLabel) return byLabel;

  // 3. Positional fallback — collect all clickable nodes in the bottom-nav
  //    band, de-duplicate overlapping bounds, sort left-to-right, pick index 1.
  const { w: xmlW, h: xmlH } = _getScreenSize(xml);
  const botMin = Math.round(xmlH * 0.88);

  // Some Instagram builds expose the icon child as non-clickable while the
  // parent navigation container owns the tap action. Semantic evidence is
  // stronger than the child's clickable flag, so accept known Reels/Clips
  // identifiers and labels directly from the bottom-nav band.
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let semanticMatch: RegExpExecArray | null;
  while ((semanticMatch = nodeRe.exec(xml)) !== null) {
    const attrs = semanticMatch[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const y1 = Number(bm[2]);
    const y2 = Number(bm[4]);
    if (y2 < botMin) continue;
    const rid = attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "";
    const desc = attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "";
    if (!/(?:clips_tab|reels_tab|tab_reels|nav_reels|bottom_tab_reels)/i.test(rid) &&
        !/^reels?$/i.test(desc) &&
        !/^clips?$/i.test(desc)) continue;
    const result = {
      x: Math.round((Number(bm[1]) + Number(bm[3])) / 2),
      y: Math.round((y1 + y2) / 2),
    };
    onLog?.(`Reels tab: semantic bottom-nav node "${rid}" "${desc}" at (${result.x},${result.y})`);
    return result;
  }

  const raw: { x: number; y: number }[] = [];
  let nm: RegExpExecArray | null;
  while ((nm = nodeRe.exec(xml)) !== null) {
    const attrs = nm[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
    if (cy < botMin) continue;
    raw.push({ x: Math.round((Number(bm[1]) + Number(bm[3])) / 2), y: cy });
  }
  // De-duplicate: two nodes within 40 px of each other count as one tap target
  const deduped = raw.filter((n, i, arr) =>
    arr.findIndex(o => Math.abs(o.x - n.x) < 40 && Math.abs(o.y - n.y) < 40) === i,
  );
  deduped.sort((a, b) => a.x - b.x);

  const { w: realW, h: realH } = getScreenSize(serial);
  onLog?.(
    `Reels tab: a11y miss — bottom-nav scan (${deduped.length} node(s) below y=${botMin}, ` +
    `xml ${xmlW}×${xmlH} real ${realW}×${realH}): ` +
    (deduped.length ? deduped.map(n => `(${n.x},${n.y})`).join(" | ") : "none"),
  );

  // An incomplete scan is unsafe: when Home/Reels are omitted, index 1 can
  // be Direct Messages (the observed regression). Require the full nav row.
  if (deduped.length >= 5) return deduped[1];
  return null;
}

/**
 * Find the inline "Follow" pill Instagram shows in the story viewer header,
 * next to the account name, when the signed-in account doesn't already
 * follow the story owner. This is a genuine uiautomator dump (~3-4s), so
 * callers should only invoke it when a follow attempt has already been
 * decided (chance roll + rate limits passed) — not on every slide.
 *
 * Returns null if no such button is present (already following, or the
 * button isn't rendered on this device/build) — callers must treat that as
 * "nothing to follow here", not an error.
 */
export async function findStoryFollowButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial);
  if (!xml) return null;
  // Word-boundary anchored so this never matches "Following" (already
  // followed — tapping that would UNfollow, the opposite of intent) or a
  // button belonging to some other on-screen element.
  const re = /content-desc="Follow"[^>]*bounds="([^"]+)"/;
  const m = xml.match(re);
  if (m) return _parseCenter(m[1]);
  return _findByResId(xml, ":id/follow_button_text", ":id/reel_viewer_follow_button");
}

/**
 * Returns the center-coordinates of every visible profile-grid post thumbnail
 * currently in the accessibility tree.
 *
 * Instagram's profile grid renders each thumbnail as a Button with
 * resource-id `com.instagram.android:id/image_button`.  The content-desc is
 * typically "Photo by X at row N, column M", "Reel by X at row N, column M",
 * "Video by X …", or sometimes blank — so we key off the resource-id, not
 * the label.
 *
 * Why this exists: the old inject-browsing code remembered fixed percentage
 * slots (w*0.17, w*0.50, w*0.83 at h*0.55) that it accumulated across scroll
 * rows, then tapped one at random.  Those coordinates are forbidden by the
 * project rules (Instagram's layout shifts by post type, account, and MIUI
 * version) and they frequently missed the actual thumbnail cells, landing on
 * the Reels-tab strip, a gap at the grid bottom, or empty whitespace —
 * triggering the "no post opened here" fallback even on profiles with
 * hundreds of visible posts.
 *
 * This function reads the live accessibility tree instead.  Only nodes whose
 * centre falls within the visible scrollable band (y ∈ [minY, maxY]) are
 * returned so we never try to tap a partially-offscreen thumbnail.
 */

/**
 * Reads the post count shown in the profile header stats row (the "482 posts"
 * figure that sits beside Followers and Following).  Returns null when the
 * count cannot be found — callers should treat null as "no cap on scrolls".
 *
 * Strategies tried in order:
 *   1. Node whose content-desc matches /^\d[\d,.]+ posts?$/i  (most specific)
 *   2. content-desc of any node that contains "N posts," (stats summary row)
 *   3. Text node whose resource-id contains "post_count" or "post_num"
 *   4. Number text-node that immediately precedes a "posts" label text-node
 *      in the XML document (last-resort proximity heuristic)
 */
export async function getProfilePostCount(serial: string): Promise<number | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;

  const parseCount = (s: string): number | null => {
    const n = parseInt(s.replace(/[,.\s]/g, ""), 10);
    return isNaN(n) || n < 0 ? null : n;
  };

  // Strategy 1: content-desc that IS the post count label, e.g. "482 posts"
  const s1 = xml.match(/content-desc="(\d[\d,.]*)\s+[Pp]osts?"[^>]*\/>/);
  if (s1) { const n = parseCount(s1[1]); if (n !== null) return n; }

  // Strategy 2: stats summary node, e.g. "482 posts, 11.1K followers, 31 following"
  const s2 = xml.match(/content-desc="(\d[\d,.]*)\s+[Pp]osts?[,\s]/);
  if (s2) { const n = parseCount(s2[1]); if (n !== null) return n; }

  // Strategy 3: resource-id containing "post_count" or "post_num"
  const s3 = xml.match(/resource-id="[^"]*(?:post_count|post_num|postcount)[^"]*"[^>]*text="(\d[\d,.]*)"/);
  if (s3) { const n = parseCount(s3[1]); if (n !== null) return n; }

  // Strategy 4: text="NNN" node that is followed within 600 chars by text="Posts" / text="posts"
  const postsLabelIdx = xml.search(/text="[Pp]osts?"[^>]*\/>/);
  if (postsLabelIdx > 0) {
    const window = xml.slice(Math.max(0, postsLabelIdx - 600), postsLabelIdx);
    const allNums = [...window.matchAll(/text="(\d[\d,.]*)"/g)];
    if (allNums.length) {
      const n = parseCount(allNums[allNums.length - 1][1]);
      if (n !== null) return n;
    }
  }

  return null;
}

export async function findProfileGridPosts(
  serial: string,
  onLog?: (line: string) => void,
): Promise<{ x: number; y: number; cd: string }[]> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return [];
  const { h } = getScreenSize(serial);
  // Ignore thumbnails whose centre is in the top 18% of the screen (nav/header
  // area) or the bottom 10% (nav bar / tab strip).
  const minY = Math.round(h * 0.18);
  const maxY = Math.round(h * 0.90);
  const RID = "com.instagram.android:id/image_button";
  const results: { x: number; y: number; cd: string }[] = [];
  let rejectedNoAction = 0;
  for (const node of _liveActionNodes(xml)) {
    if (!node.resourceId.includes("image_button")) continue;
    if (node.y < minY || node.y > maxY) continue;
    // Require a minimum size so we don't pick header/avatar image buttons.
    // Profile grid thumbnails are roughly 1/3 screen wide and square.
    if (node.width < 60 || node.height < 60) continue;
    // The thumbnail can itself be a passive ImageView. It remains a safe
    // identity target only when an enabled clickable ancestor exposes the
    // actual accessibility ACTION_CLICK.
    if (!node.enabled || node.actionOwnerIndex == null) {
      rejectedNoAction++;
      continue;
    }
    results.push({ x: node.x, y: node.y, cd: node.contentDesc });
  }
  onLog?.(
    `[profile-grid] found ${results.length} actionable image_button node(s) in visible band` +
    (rejectedNoAction ? `; rejected ${rejectedNoAction} without enabled clickable ancestor` : ""),
  );
  return results;
}

/** Resolve visible Explore grid media from the same identity/action tree used
 * by post actions. A passive image preview is valid only when its clickable
 * card ancestor owns ACTION_CLICK; no screen-position identity guessing. */
export async function findExploreGridPosts(
  serial: string,
  onLog?: (line: string) => void,
): Promise<Array<{ x: number; y: number; resourceId: string; clickable: boolean; enabled: boolean }>> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return [];
  const { h } = getScreenSize(serial);
  const results: Array<{ x: number; y: number; resourceId: string; clickable: boolean; enabled: boolean }> = [];
  let rejected = 0;
  for (const node of _liveActionNodes(xml)) {
    const isGridIdentity =
      node.resourceId.endsWith("grid_card_layout_container") ||
      node.resourceId.endsWith("layout_container") ||
      node.resourceId.endsWith("image_button") ||
      node.resourceId.endsWith("image_preview");
    if (!isGridIdentity || node.width < 150 || node.height < 150) continue;
    if (node.y <= 155 || node.y >= h - 30) continue;
    if (!node.enabled || node.actionOwnerIndex == null) {
      rejected++;
      continue;
    }
    results.push({
      x: node.x, y: node.y, resourceId: node.resourceId,
      clickable: node.clickable, enabled: node.enabled,
    });
  }
  const containers = results.filter(cell =>
    cell.resourceId.endsWith("grid_card_layout_container") ||
    cell.resourceId.endsWith("layout_container"),
  );
  const resolved = containers.length ? containers : results;
  onLog?.(
    `[explore-grid] resolved ${resolved.length} actionable cell(s)` +
    (rejected ? `; rejected ${rejected} identity node(s) without enabled clickable ancestor` : ""),
  );
  return resolved;
}

/**
 * Returns true when the device is currently showing an opened post or Reel
 * viewer (i.e. a tap from the profile grid navigated INTO a post), rather
 * than still sitting on the profile grid.
 *
 * Used by the inject-browsing scroll-recovery logic to distinguish two cases
 * that both produce findFeedActionIcons=null:
 *   A) Tap landed on blank whitespace → still on profile grid → safe to
 *      do scroll-up + retry.
 *   B) Reel (or other post) opened but icons not found by findFeedActionIcons
 *      (e.g. Reel viewer uses different label) → we're INSIDE the viewer →
 *      must press Back once to return to grid, NOT press Back + scroll + retry
 *      (which would close the viewer and potentially mis-tap something else).
 *
 * Detection: looks for resource-ids that only appear inside a post/reel
 * viewer and never on the profile-grid screen:
 *   - reel_viewer_follow_button  — Reel fullscreen viewer
 *   - row_feed_photo_profile_name — feed-post viewer (profile username row)
 *   - row_feed_button_like        — feed-post viewer (like button)
 * Any one of these present = we're inside a viewer, not on the grid.
 */
export async function isInPostViewer(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;
  return (
    xml.includes("reel_viewer_follow_button") ||
    xml.includes("row_feed_photo_profile_name") ||
    xml.includes("row_feed_button_like")
  );
}

/**
 * Best-effort extraction of the current story owner's @username from the
 * accessibility tree, for the "skip Indian users" filter only. Instagram's
 * story header renders the username as a plain TextView near the top of the
 * screen; this looks for the first TextView in that band whose text looks
 * like a username. Returns null (never guesses) when nothing plausible is
 * found — callers must treat null as "can't tell, don't filter" rather than
 * "definitely not a match".
 */
export async function getStoryOwnerUsername(serial: string): Promise<string | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial);
  if (!xml) return null;
  const { h } = _getScreenSize(xml);
  const topBandLimit = h ? Math.round(h * 0.15) : Infinity;
  const re = /class="android\.widget\.TextView"[^>]*text="([^"]+)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const [, text, , y1] = m;
    if (+y1 > topBandLimit) continue;
    const candidate = text.trim();
    if (/^[A-Za-z0-9._]{2,30}$/.test(candidate)) return candidate;
  }
  return null;
}

export type SignupRecipeStep =
  | { type: "wait"; ms: number; label?: string }
  | { type: "tap"; x: number; y: number; label?: string }
  | { type: "text"; value: string; label?: string }
  | { type: "key"; code: string | number; label?: string }
  | { type: "launchInstagram"; label?: string }
  | { type: "clearInstagramData"; label?: string };

export async function runSignupRecipe(serial: string, steps: SignupRecipeStep[], onProgress?: (i: number, total: number, step: SignupRecipeStep) => void): Promise<void> {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    onProgress?.(i, steps.length, s);
    switch (s.type) {
      case "wait": await new Promise(r => setTimeout(r, s.ms)); break;
      case "tap": await tap(serial, s.x, s.y); break;
      case "text": await inputText(serial, s.value); break;
      case "key": await keyevent(serial, s.code); break;
      case "launchInstagram": await launchInstagram(serial); break;
      case "clearInstagramData": await clearInstagramData(serial); break;
    }
  }
}

// ── Device property inspection ─────────────────────────────────────────────────

export type DeviceProps = {
  manufacturer: string;
  model: string;
  brand: string;
  androidVersion: string;
  sdkInt: string;
  density: string;
  width: string;
  height: string;
  board: string;
  deviceString: string;
  userAgent: string;
};

/** Return Android's effective density without running the full device probe. */
export async function getDeviceDensity(serial: string): Promise<number> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const output = await runAdb(adb, ["-s", serial, "shell", "wm", "density"], 4000);
  const match = output.match(/(?:Override|Physical)?\s*density:\s*(\d+)/i);
  const density = match ? Number(match[1]) : 160;
  return Number.isFinite(density) && density > 0 ? density : 160;
}

export async function getDeviceProps(serial: string): Promise<DeviceProps> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");

  function prop(key: string): string {
    const r = spawnSync(adb, ["-s", serial, "shell", "getprop", key], { encoding: "utf8", timeout: 4000 });
    return (r.stdout || "").trim().replace(/^\[|\]$/g, "") || "";
  }

  const manufacturer = prop("ro.product.manufacturer") || "Samsung";
  const model        = prop("ro.product.model") || "SM-G991B";
  const brand        = prop("ro.product.brand") || manufacturer;
  const androidVersion = prop("ro.build.version.release") || "11";
  const sdkInt       = prop("ro.build.version.sdk") || "30";
  const density      = prop("ro.sf.lcd_density") || prop("ro.screen.density") || "420";
  const board        = prop("ro.product.board") || prop("ro.board.platform") || "universal2100";

  const sizeR = spawnSync(adb, ["-s", serial, "shell", "wm", "size"], { encoding: "utf8", timeout: 4000 });
  const sizeMatch = (sizeR.stdout || "").match(/(\d+)x(\d+)/);
  const width  = sizeMatch ? sizeMatch[1] : "1080";
  const height = sizeMatch ? sizeMatch[2] : "2400";

  const deviceString = `${sdkInt}/${androidVersion}; ${density}dpi; ${width}x${height}; ${manufacturer}; ${model}; ${model}; ${board}; en_US; 746996204`;
  const userAgent    = `Instagram 427.0.0.47.73 Android (${deviceString})`;

  return { manufacturer, model, brand, androidVersion, sdkInt, density, width, height, board, deviceString, userAgent };
}

/**
 * Returns the IP address of the host machine as seen from inside Android —
 * i.e. the default gateway used by the emulator.  This is how we tell Android
 * where our local proxy relay is listening.
 * Falls back to 10.0.2.2 (the standard Android emulator / LDPlayer gateway).
 */
export async function getGatewayIp(serial: string): Promise<string> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const r = spawnSync(adb, ["-s", serial, "shell", "ip", "route", "show", "default"], { encoding: "utf8", timeout: 5000 });
  const out = (r.stdout || "").trim();
  const m = out.match(/via\s+([\d.]+)/);
  if (m?.[1]) return m[1];
  return "10.0.2.2";
}

/** Reads the http_proxy global setting currently configured on the device. */
export async function getDeviceProxySetting(serial: string): Promise<string | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const r = spawnSync(adb, ["-s", serial, "shell", "settings", "get", "global", "http_proxy"], { encoding: "utf8", timeout: 4000 });
  const val = (r.stdout || "").trim();
  return val && val !== "null" ? val : null;
}

// ── Drony VPN proxy automation ─────────────────────────────────────────────────
// Drony (org.sandrob.drony) is a free Android VPN proxy app that routes ALL
// traffic — including HTTPS — through the configured proxy at the OS network
// level. No root required. Equinox automates its configuration via ADB
// UIAutomator (ui dump → parse element bounds → tap + type).

const DRONY_PKG = "org.sandrob.drony";
const DRONY_ACTIVITY = "org.sandrob.drony/.activity.MainActivity";

/**
 * On Windows: bring the BlueStacks window to the foreground so the user
 * can see the UIAutomator automation happening in real time.
 */
function _bringBlueStacksToFront(): void {
  if (process.platform !== "win32") return;
  try {
    // Single clean PowerShell line — finds HD-Player (BlueStacks 5) and brings it to front
    const ps = `$p=Get-Process -Name HD-Player,BlueStacks -EA 0|Where-Object{$_.MainWindowHandle -ne 0}|Select -First 1;if($p){Add-Type -Name U32 -Namespace W -MemberDefinition '[DllImport("user32.dll")]public static extern bool ShowWindow(IntPtr h,int n);[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);';[W.U32]::ShowWindow($p.MainWindowHandle,9);[W.U32]::SetForegroundWindow($p.MainWindowHandle)}`;
    spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", timeout: 5000 });
  } catch { /* best-effort — never fail the whole automation */ }
}

/** Close BlueStacks on Windows (best-effort). */
export function closeBlueStacks(): void {
  if (process.platform !== "win32") return;
  try { spawnSync("taskkill", ["/F", "/IM", "HD-Player.exe"], { encoding: "utf8", timeout: 6000 }); } catch { /**/ }
  try { spawnSync("taskkill", ["/F", "/IM", "BlueStacks.exe"], { encoding: "utf8", timeout: 3000 }); } catch { /**/ }
}

function _sleep(ms: number): Promise<void> {
  if (!Number.isFinite(ms) || ms <= 0) return new Promise(r => setTimeout(r, Math.max(0, ms)));
  const low = Math.max(1, Math.ceil(ms * 0.8));
  const high = Math.max(low, Math.floor(ms * 1.2));
  const sampled = low + Math.floor(Math.random() * (high - low + 1));
  return new Promise(r => setTimeout(r, sampled));
}

/** Dump current UI to XML and return its content. */
/**
 * Public wrapper around `_uiDump` for debug tooling — guessing tap
 * coordinates from screen percentages has repeatedly landed on the wrong
 * element (Home tab, then the story tray). Exposing the raw accessibility
 * dump lets us read the actual resource-id/content-desc of an element
 * instead of guessing again.
 */
export async function dumpUi(serial: string): Promise<string> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");
  const shellXml = await _uiDump(adb, serial);
  if (!shellXml.includes("</hierarchy>")) return shellXml;
  const shellUsefulNodes = countUsefulAccessibilityNodes(shellXml);
  if (shellUsefulNodes > 0) return shellXml;

  // Some older Android/app combinations return a complete XML document that
  // contains only an empty app root and system UI. Preserve the shell result
  // for normal screens, but ask UiAutomator2 for a second view when that dump
  // has no usable app nodes. Prefer it only when it contains more real UI.
  const lastAttemptAt = lastUiDumpDriverFallbackAt.get(serial) ?? 0;
  if (!uiDumpDriverPreferred.has(serial) && Date.now() - lastAttemptAt < 3_000) {
    return shellXml;
  }
  lastUiDumpDriverFallbackAt.set(serial, Date.now());
  const driverXml = await uiautomator2DumpHierarchy(serial, 5_000);
  const driverUsefulNodes = countUsefulAccessibilityNodes(driverXml);
  if (driverXml.includes("</hierarchy>") && driverUsefulNodes > shellUsefulNodes) {
    uiDumpDriverPreferred.add(serial);
    recorder.addDump(serial, driverXml);
    logger.info({
      serial,
      shellUsefulNodes,
      driverUsefulNodes,
    }, "[mobile-dump] using richer UiAutomator2 tree after shell returned no useful app nodes");
    return driverXml;
  }
  logger.info({
    serial,
    shellUsefulNodes,
    driverUsefulNodes,
    driverDocumentComplete: driverXml.includes("</hierarchy>"),
  }, "[mobile-dump] UiAutomator2 fallback did not provide a richer accessibility tree");
  return shellXml;
}

/**
 * Like dumpUi but includes the IME (soft keyboard) window in the dump.
 * Uses `uiautomator dump --include-ime` (Android 6+). If the device doesn't
 * support the flag the output will be an error string or empty — we detect
 * that and fall back to a regular dump so the caller always gets a usable
 * tree. Used by the Inspect tool so keyboard keys appear as tappable nodes
 * when the on-screen keyboard is visible.
 */
export async function dumpUiWithIme(serial: string): Promise<{ xml: string; imeIncluded: boolean }> {
  const tools = await detectToolsetAsync();
  const adb = requireTool(tools.adb, "adb");

  // Try --include-ime first (Android 6+ / uiautomator 2.x)
  const tmpDev  = "/sdcard/equinox_ui_dump_ime.xml";
  const tmpHost = path.join(os.tmpdir(), `equinox-ui-ime-${serial.replace(/[^a-z0-9]/gi, "-")}.xml`);
  const runAdb = (
    args: string[],
    timeoutMs: number,
  ): Promise<{ exitCode: number | null; output: string; timedOut: boolean }> =>
    new Promise(resolve => {
      let settled = false;
      let output = "";
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (exitCode: number | null, timedOut: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ exitCode, output: output.slice(0, 800), timedOut });
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(adb, args, { stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        output = error instanceof Error ? error.message : String(error);
        finish(null, false);
        return;
      }
      child.stdout?.on("data", chunk => {
        if (output.length < 800) output += chunk.toString("utf8").slice(0, 800 - output.length);
      });
      child.stderr?.on("data", chunk => {
        if (output.length < 800) output += chunk.toString("utf8").slice(0, 800 - output.length);
      });
      child.once("error", error => {
        output += error.message;
        finish(null, false);
      });
      child.once("close", code => finish(code, false));
      timer = setTimeout(() => {
        try { child.kill(); } catch { /**/ }
        finish(null, true);
      }, timeoutMs);
    });

  // Both copies must be removed before capture. uiautomator may exit 0 without
  // writing a new file when it cannot reach an idle state; adb pull can also
  // leave a prior host file untouched on failure.
  try { fs.unlinkSync(tmpHost); } catch { /**/ }
  const dumpResult = await runAdb(
    ["-s", serial, "shell", `rm -f ${tmpDev} && uiautomator dump --include-ime ${tmpDev}`],
    9000,
  );
  const dumpFailed =
    dumpResult.exitCode !== 0 ||
    dumpResult.timedOut ||
    /\berror\b|could not get idle state|null root node|no such file/i.test(dumpResult.output);
  let imeXml = "";
  if (!dumpFailed) {
    try { fs.unlinkSync(tmpHost); } catch { /**/ }
    const pullResult = await runAdb(["-s", serial, "pull", tmpDev, tmpHost], 6000);
    if (pullResult.exitCode === 0 && !pullResult.timedOut) {
      try { imeXml = fs.readFileSync(tmpHost, "utf8"); } catch { /**/ }
    }
  }
  try { fs.unlinkSync(tmpHost); } catch { /**/ }

  // A valid dump always ends with </hierarchy>. If it's missing or empty the
  // flag isn't supported on this device, or the dump failed: use the validated
  // regular dump path rather than returning a stale or partial tree.
  if (imeXml && imeXml.includes("</hierarchy>")) {
    // Keep the combined dump in the same diagnostic stream as ordinary dumps.
    // This is the only dump that can explain a visible keyboard that is absent
    // from the app-only tree.
    recorder.addDump(serial, imeXml);
    return { xml: imeXml, imeIncluded: true };
  }

  if (dumpFailed || !imeXml) {
    logger.warn(
      { serial, exitCode: dumpResult.exitCode, timedOut: dumpResult.timedOut, output: dumpResult.output.slice(0, 240) },
      "[mobile-dump] include-IME Inspect dump failed; falling back to validated UI dump",
    );
  }
  const fallback = await _uiDump(adb, serial);
  return { xml: fallback, imeIncluded: false };
}

/**
 * Return the package portion of Android's active input method setting.
 *
 * Gboard's accessibility nodes are not Instagram nodes, but some Android/OEM
 * builds omit the IME package/resource-id from individual nodes. The active
 * IME setting gives us a package-level anchor without relying on a keyboard
 * label (which may be blank or localized).
 */
async function getActiveInputMethodPackage(serial: string): Promise<string> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const raw = await runAdb(adb, ["-s", serial, "shell", "settings", "get", "secure", "default_input_method"], 4000);
  const value = raw.trim().split(/\s+/)[0] ?? "";
  return value.split("/")[0] ?? "";
}

/**
 * Gboard's Emoji picker is often exposed as a different lower-window tree
 * than the normal keyboard. Use its own labels/resource ids as a lightweight
 * post-tap signal; this is only verification, never a tap target.
 */
async function isKeyboardEmojiPickerOpen(serial: string): Promise<boolean> {
  const { xml } = await dumpUiWithIme(serial);
  if (!xml) return false;
  const { h: screenH } = getScreenSize(serial);
  let emojiCells = 0;
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const y1 = Number(bounds[2]);
    const y2 = Number(bounds[4]);
    if ((y1 + y2) / 2 < Math.round(screenH * 0.42)) continue;
    const label = [
      attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bhint="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "",
    ].join(" ");
    if (
      /\p{Extended_Pictographic}/u.test(label) ||
      /(?:grinning|smiling|smile|laugh|joy|heart|face|thumb|hand|fire|sparkles|kiss|wink|angry|sad|emoji)/i.test(label)
    ) {
      emojiCells++;
      if (emojiCells >= 2) return true;
    }
  }
  return false;
}

/**
 * Detect and dismiss Instagram's account restriction screen.
 *
 * Instagram can show this surface before the feed renders or immediately after
 * an account switch. It blocks the rest of the automation flow, so do not
 * continue by guessing at underlying feed coordinates. The close control is
 * selected from the live accessibility tree and must be confirmed gone before
 * returning.
 */
export async function dismissInstagramAccountRestriction(
  serial: string,
  onLog?: (msg: string) => void,
  preloadedXml?: string,
): Promise<boolean> {
  const adbPath = findAdbPath();
  if (!adbPath) return false;
  const screen = getScreenSize(serial);
  const isRestriction = (xml: string) => {
    const lower = xml.toLowerCase();
    return lower.includes("what happened") &&
      (lower.includes("restriction") ||
        lower.includes("can't share links") ||
        lower.includes("cannot share links"));
  };
  const findClose = (xml: string): { x: number; y: number; label: string } | null => {
    const candidates: Array<{ x: number; y: number; label: string; score: number }> = [];
    const nodeRe = /<node\b([^>]*)>/gi;
    let match: RegExpExecArray | null;
    while ((match = nodeRe.exec(xml)) !== null) {
      const attrs = match[1];
      const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
      if (!bounds) continue;
      const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
      const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
      const x = Math.round((x1 + x2) / 2);
      const y = Math.round((y1 + y2) / 2);
      if (y > screen.h * 0.24 || x < screen.w * 0.68) continue;
      const label = [
        attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
        attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "",
        attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "",
      ].join(" ").trim();
      const lower = label.toLowerCase();
      let score = 0;
      if (/close|dismiss|cancel/.test(lower)) score += 100;
      if (label === "X" || label === "x" || label.includes("×")) score += 120;
      if (/clickable="true"/i.test(attrs)) score += 20;
      if (x > screen.w * 0.82) score += 20;
      if (score > 0) candidates.push({ x, y, label, score });
    }
    candidates.sort((a, b) => b.score - a.score || b.x - a.x);
    const best = candidates[0];
    return best ? { x: best.x, y: best.y, label: best.label } : null;
  };

  // Reuse the startup dump when the caller already captured the current
  // screen. A second full UIAutomator dump here can cost 5–15 seconds on
  // loaded Xiaomi devices and used to delay the account switch despite the
  // shared startup-dump optimization.
  const firstXml = preloadedXml ?? await getUiDump(serial).catch(() => "");
  if (!isRestriction(firstXml)) return false;

  onLog?.("⚠ Instagram account restriction screen detected — pausing before dismissal");
  const close = findClose(firstXml);
  if (!close) {
    onLog?.("⚠ Restriction screen detected, but its top-right X was not exposed by accessibility — pausing flow");
    return false;
  }

  onLog?.(`  ↳ Restriction close control found at (${close.x},${close.y}) label=${JSON.stringify(close.label)} — tapping`);
  await _adbTapAsync(adbPath, serial, close.x, close.y);

  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    await _sleep(500);
    const afterXml = await getUiDump(serial).catch(() => "");
    if (!isRestriction(afterXml)) {
      onLog?.("  ✓ Restriction screen closed and confirmed — continuing flow");
      return true;
    }
  }
  onLog?.("⚠ Restriction screen remained visible after tapping X — pausing flow");
  return false;
}

/**
 * Dismiss Instagram's "Get the Instagram tablet app" education dialog.
 *
 * Random Actions may safely open the top-level "Instagram for tablets" row
 * under Settings and activity. That row opens a QR-code modal whose only
 * exit is the text-labelled "Finished" control. Never tap Finished globally:
 * the dialog marker and the exact live Finished node must both be present.
 */
export async function dismissInstagramTabletAppPopup(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;

  const lower = xml.toLowerCase();
  const isTabletDialog =
    lower.includes("get the instagram tablet app") ||
    (lower.includes("instagram tablet app") && lower.includes("qr code"));
  if (!isTabletDialog) return false;

  const finished = _findElem(xml, "Finished");
  if (!finished) {
    onLog?.("Visit Settings: tablet-app popup detected, but Finished was not exposed");
    return false;
  }

  onLog?.(`Visit Settings: tablet-app popup detected — tapping Finished at (${finished.x},${finished.y})`);
  await _adbTapAsync(adb, serial, finished.x, finished.y);
  await _sleep(500);
  return true;
}

/**
 * Switches the active Instagram account to the one matching `username` by
 * triggering Instagram's built-in account switcher:
 *   1. Tap the profile tab once to open the active account profile
 *   2. UIAutomator dump the profile and tap its top username control
 *   3. UIAutomator dump the account-list sheet
 *   4. Find the node whose text matches the username
 *   5. Tap it and wait for the account to load
 *
 * Returns true if the switch was performed (or the account was already active),
 * false if the username wasn't found in the switcher.
 *
 * The account's active/already-selected state is determined from the account
 * sheet after it opens. Do not infer it from the pre-sheet profile UI: that
 * screen can contain the username for reasons unrelated to the selectable
 * account row.
 */
export async function switchToInstagramAccount(
  serial: string,
  username: string,
  onLog?: (msg: string) => void,
  preloadedXml?: string, // XML from a dump taken moments earlier; skips two redundant dumps
  swipeGesture?: {
    x1: number; y1: number; x2: number; y2: number;
    durationMinMs: number; durationMaxMs: number;
    jitterX: number; jitterY: number;
    startJitterMinY?: number; startJitterMaxY?: number;
  },
  switchMethod?: {
    useProfileTabLongPress?: boolean;
    holdDurationMs?: number;
  },
  restrictionRecoveryAttempted = false,
): Promise<boolean> {
  if (!username.trim()) return false;
  const adbPath = findAdbPath();
  if (!adbPath) { onLog?.("  ⚠ ADB not found — cannot switch account"); return false; }

  const clean = username.replace(/^@/, "").trim();
  const summarizeSwitchXml = (xml: string) => ({
    xmlLength: xml.length,
    complete: xml.includes("</hierarchy>"),
    rootBounds: xml.match(/<hierarchy[^>]*bounds="([^"]+)"/i)?.[1] ?? "",
    packages: [...new Set(Array.from(xml.matchAll(/\bpackage="([^"]+)"/gi), m => m[1]))].slice(0, 8),
    markers: [...new Set(
      (xml.match(/action_bar_username_container|bottom_nav|tab_bar|profile_tab|account|switch|chooser|dialog|bottom_sheet|modal|white|loading/gi) ?? [])
        .map(marker => marker.toLowerCase()),
    )].slice(0, 20),
  });
  const captureSwitchEvidence = async (
    label: string,
    details: Record<string, unknown> = {},
  ): Promise<void> => {
    const startedAt = Date.now();
    const evidenceDir = await captureDebugEvidence(serial, `account-switch-${label}`);
    onLog?.(
      `[account-switch-debug] ${label} ` +
      `${JSON.stringify({ ...details, evidenceDir: evidenceDir ?? "CAPTURE_FAILED", captureMs: Date.now() - startedAt })}`,
    );
  };
  const matchingAccountNodes = (xml: string) => {
    const wanted = new Set([clean.toLowerCase(), `@${clean.toLowerCase()}`]);
    const nodes: string[] = [];
    for (const match of xml.matchAll(/<node\b([^>]*)>/gi)) {
      const attrs = match[1];
      const text = attrs.match(/\btext="([^"]*)"/i)?.[1]?.trim().toLowerCase() ?? "";
      const contentDesc = attrs.match(/content-desc="([^"]*)"/i)?.[1]?.trim().toLowerCase() ?? "";
      if (!wanted.has(text) && !wanted.has(contentDesc)) continue;
      nodes.push(attrs.slice(0, 700));
      if (nodes.length >= 8) break;
    }
    return nodes;
  };

  // A restriction surface can be left over from the previous account or
  // appear while Instagram is restoring its session. Clear it before looking
  // for the Profile tab; otherwise every subsequent tap is blocked.
  // Reuse the launch-time dump when the cycle already validated this screen.
  // A second restriction dump (and its defensive follow-up) can cost several
  // seconds on a busy Xiaomi device before account switching even begins.
  const restrictionAtSwitchStart = await dismissInstagramAccountRestriction(
    serial,
    onLog,
    preloadedXml,
  );
  if (restrictionAtSwitchStart) {
    if (restrictionRecoveryAttempted) {
      onLog?.("⚠ Instagram account restriction returned after recovery — aborting account switch safely");
      return false;
    }
    // Do not continue with the profile/switcher state captured before the
    // popup was cleared. Instagram may have rebuilt the activity underneath
    // the dialog, so restart the complete operation from a fresh dump.
    onLog?.("↻ Instagram account restriction cleared — restarting account-switch flow from a fresh screen state");
    return switchToInstagramAccount(
      serial,
      username,
      onLog,
      undefined,
      swipeGesture,
      switchMethod,
      true,
    );
  }
  if (!restrictionAtSwitchStart && !preloadedXml) {
    const restrictionCheck = await getUiDump(serial).catch(() => "");
    const restrictionLower = restrictionCheck.toLowerCase();
    if (restrictionLower.includes("what happened") &&
        (restrictionLower.includes("restriction") || restrictionLower.includes("can't share links"))) {
      return false;
    }
  }

  // 1. Resolve the calibrated Profile control. Account switching is a fixed
  // control operation, so a live-tree/image/positional selector is unsafe.
  const profileTab = getCalibratedNavigationControl(serial, "profile");
  const profileTabSource = "calibrated navigation map";
  // The profile tab can appear in the accessibility tree before Instagram has
  // finished rendering the feed/navigation surface (especially when this
  // coordinate came from the launch-time preload dump).  Starting the hold at
  // that point can be consumed by the still-settling navigation view instead
  // of opening the account switcher.  Give the surface one short, bounded
  // settle window after the tab is detected; this is deliberately a wait, not
  // a second gesture or a retry.
  // The launch path already waits for the feed to render. Keep this second
  // guard short so account switching does not accumulate another 1.5–5 s
  // pause, while still allowing the navigation surface to finish its
  // animation before the hold begins.
  const PROFILE_TAB_SETTLE_MS = 500 + Math.floor(Math.random() * 1001);
  onLog?.(`  ↳ Profile tab found at (${profileTab.x},${profileTab.y}) via ${profileTabSource} — waiting ${PROFILE_TAB_SETTLE_MS}ms for Instagram to finish rendering…`);
  await _sleep(PROFILE_TAB_SETTLE_MS);

  await captureSwitchEvidence("before-profile-gesture", {
    method: switchMethod?.useProfileTabLongPress ? "profile-long-press" : "profile-tap",
    point: profileTab,
    preloaded: summarizeSwitchXml(preloadedXml || ""),
  });

  let postHeaderTapXml = "";
  if (switchMethod?.useProfileTabLongPress) {
    const holdDurationMs = Math.max(2000, Math.min(5000, Math.round(switchMethod.holdDurationMs ?? 2000)));
    onLog?.(`  ↳ Holding live Profile tab at (${profileTab.x},${profileTab.y}) for ${holdDurationMs}ms to open account sheet…`);
    await longPressAtPoint(serial, profileTab.x, profileTab.y, holdDurationMs);
    await _sleep(300 + Math.floor(Math.random() * 701));
    postHeaderTapXml = await _uiDump(adbPath, serial).catch(() => "");
    onLog?.(`  ↳ Profile-tab long-press result: xmlLength=${postHeaderTapXml.length}, hasAccountSheet=${/(?:account|switch|chooser|dialog|bottom_sheet|modal)/i.test(postHeaderTapXml)}`);
    await captureSwitchEvidence("after-profile-long-press", {
      gesturePoint: profileTab,
      xml: summarizeSwitchXml(postHeaderTapXml),
      targetNodes: matchingAccountNodes(postHeaderTapXml),
    });
  } else {
  // 2. Open the active account profile with a single tap. Instagram's newer
  // account UI no longer reliably opens the account list from a long-press.
  const profileBeforeTapXml = preloadedXml || "";
  onLog?.(`  ↳ Tapping profile tab at (${profileTab.x},${profileTab.y}) to open the active account profile…`);
  await _adbTapAsync(adbPath, serial, profileTab.x, profileTab.y);
  // The following dump is the readiness check; a long random pause here only
  // delays the switch on cold/loaded devices.
  await _sleep(400 + Math.floor(Math.random() * 401));
  const profileAfterTabTapXml = await _uiDump(adbPath, serial).catch(() => "");
  onLog?.(`  ↳ Profile-tab tap result: xmlLength=${profileAfterTabTapXml.length}, changed=${profileBeforeTapXml ? profileAfterTabTapXml !== profileBeforeTapXml : "not-comparable"}, hasProfileHeader=${/action_bar_username_container/i.test(profileAfterTabTapXml)}, hasBottomNav=${/bottom_nav|tab_bar|profile_tab/i.test(profileAfterTabTapXml)}`);
  await captureSwitchEvidence("after-profile-tab-tap-before-header", {
    gesturePoint: profileTab,
    xml: summarizeSwitchXml(profileAfterTabTapXml),
  });

  // 3. On the profile screen, tap the username in the top header. Restrict
  // the match to the header region so a username in a post or suggestion
  // cannot be mistaken for the account-switch control.
  // Do not dump the unchanged profile screen a second time. The dump above
  // already captured the header after the profile-tab tap.
  const profileXml = profileAfterTabTapXml;
  let profileHeaderUsername = _findTopProfileUsername(profileXml);
  if (!profileHeaderUsername) {
    const profileDumpDiagnostics = (() => {
      const root = profileXml.match(/<hierarchy[^>]*bounds="([^"]+)"/i)?.[1] ?? "";
      const topNodes: string[] = [];
      const nodeRe = /<node\b([^>]*)>/gi;
      let match: RegExpExecArray | null;
      while ((match = nodeRe.exec(profileXml)) !== null) {
        const attrs = match[1];
        const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
        if (!bounds || Number(bounds[2]) > 500) continue;
        const text = attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "";
        const contentDesc = attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "";
        const resourceId = attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "";
        const clickable = /clickable="true"/i.test(attrs);
        if (text || contentDesc || resourceId) {
          topNodes.push(
            `bounds="${bounds[0]}" text=${JSON.stringify(text)} ` +
            `contentDesc=${JSON.stringify(contentDesc)} resourceId=${JSON.stringify(resourceId)} ` +
            `clickable=${clickable}`,
          );
        }
      }
      return {
        xmlLength: profileXml.length,
        complete: profileXml.includes("</hierarchy>"),
        rootBounds: root,
        hasUsernameContainer: /action_bar_username_container/i.test(profileXml),
        targetLabelOccurrences: (profileXml.match(new RegExp(clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")) ?? []).length,
        topNodeCount: topNodes.length,
        topNodes: topNodes.slice(0, 40),
      };
    })();
    onLog?.(`  ↳ Profile-header selector diagnostics: ${JSON.stringify(profileDumpDiagnostics)}`);
    const screen = getScreenSize(serial);
    const fallbackHeader = {
      x: Math.round(screen.w * 0.50),
      y: Math.round(screen.h * 0.08),
    };
    onLog?.(`  ⚠ Could not find the active-account selector in the profile header — using fallback tap at (${fallbackHeader.x},${fallbackHeader.y}) and continuing`);
    profileHeaderUsername = fallbackHeader;
  }
  const headerNode = (() => {
    const boundsRe = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/;
    const nodeRe = /<node\b([^>]*)>/gi;
    let match: RegExpExecArray | null;
    while ((match = nodeRe.exec(profileXml)) !== null) {
      const attrs = match[1];
      const bounds = attrs.match(boundsRe);
      if (!bounds) continue;
      const x1 = Number(bounds[1]); const y1 = Number(bounds[2]);
      const x2 = Number(bounds[3]); const y2 = Number(bounds[4]);
      if (profileHeaderUsername.x < x1 || profileHeaderUsername.x > x2 ||
          profileHeaderUsername.y < y1 || profileHeaderUsername.y > y2) continue;
      return {
        resourceId: attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "",
        text: attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
        contentDesc: attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "",
        clickable: /clickable="true"/i.test(attrs),
        bounds: `[${x1},${y1}][${x2},${y2}]`,
      };
    }
    return null;
  })();
  onLog?.(`  ↳ Account-header tap target: (${profileHeaderUsername.x},${profileHeaderUsername.y}) node=${JSON.stringify(headerNode)}`);
  onLog?.(`  ↳ Tapping the currently displayed account selector to open the account list; destination @${clean} will be matched after the list opens…`);
  await _adbTapAsync(adbPath, serial, profileHeaderUsername.x, profileHeaderUsername.y);
  // The post-tap dump below is the account-sheet readiness check.
  await _sleep(500 + Math.floor(Math.random() * 501));
  postHeaderTapXml = await _uiDump(adbPath, serial).catch(() => "");
  const postHeaderState = {
    hasUsernameContainer: /action_bar_username_container/.test(postHeaderTapXml),
    hasEditProfile: /(?:text|content-desc)="Edit profile"/i.test(postHeaderTapXml),
    hasScrollableSheet: /scrollable="true"/i.test(postHeaderTapXml),
    accountRowLabelCount: (postHeaderTapXml.match(/(?:text|content-desc)="@?[a-z0-9._]{2,40}"/gi) ?? []).length,
    targetLabelPresent: postHeaderTapXml.toLowerCase().includes(`"${clean.toLowerCase()}"`) ||
      postHeaderTapXml.toLowerCase().includes(`"@${clean.toLowerCase()}"`),
    sheetMarkers: (postHeaderTapXml.match(/(?:account|switch|chooser|dialog|bottom_sheet|modal|action_bar_username_container)/gi) ?? []).slice(0, 20),
  };
  onLog?.(`  ↳ Account-header tap result: xmlLength=${postHeaderTapXml.length}, state=${JSON.stringify(postHeaderState)}`);
  await captureSwitchEvidence("after-profile-header-tap-before-row", {
    tapPoint: profileHeaderUsername,
    tapNode: headerNode,
    xml: summarizeSwitchXml(postHeaderTapXml),
    targetNodes: matchingAccountNodes(postHeaderTapXml),
  });
  }

  // 4. Dump the accessibility tree and look for the target username.
  //    Instagram displays each account row as a node with text="username"
  //    (no @ prefix) or content-desc="username". Try both the bare username
  //    and the @-prefixed variant since different IG versions use different
  //    attributes.
  //
  //    Poll loop (up to 5 × 1500ms = 7.5s) — the switcher sheet sometimes
  //    opens visually but takes several extra seconds to fully populate its
  //    account rows in the accessibility tree (observed on freshly launched
  //    Instagram where the first video frame was still tiny / screen dark).
  //    A single dump fired immediately after the gesture catches the shell
  //    before the rows render and returns "not found" even though the account
  //    IS logged in. Subsequent cycles (warm Instagram) succeed because the
  //    switcher populates faster. The poll exits on the first dump that
  //    contains the username — zero extra wait in the normal (warm) case.
  let xml = postHeaderTapXml;
  let coords: { x: number; y: number } | null = null;
  const switcherScreenHeight = getScreenSize(serial).h;
  const SWITCHER_POLL_MIN_MS = 1500;
  const SWITCHER_POLL_MAX_MS = 5000;
  const SWITCHER_MAX_POLL = 2;
  for (let p = 0; p < SWITCHER_MAX_POLL; p++) {
    // The header-tap result is already a fresh dump. Reuse it for the first
    // row scan instead of immediately issuing an identical second dump.
    if (!(p === 0 && xml)) {
      xml = await _uiDump(adbPath, serial).catch(() => "");
    }
    coords = _findVisibleAccountText(xml, switcherScreenHeight, clean, `@${clean}`);
    if (coords) break; // found — proceed to tap
    if (p < SWITCHER_MAX_POLL - 1) {
      const pollWaitMs = SWITCHER_POLL_MIN_MS + Math.floor(Math.random() * (SWITCHER_POLL_MAX_MS - SWITCHER_POLL_MIN_MS + 1));
      onLog?.(`  ↳ Switcher not fully populated yet — retrying in ${pollWaitMs}ms (poll ${p + 1}/${SWITCHER_MAX_POLL})`);
      await _sleep(pollWaitMs);
    }
  }

  if (!coords) {
    // The switcher is populated, but the requested account may be below the
    // current viewport. Expand the account sheet by at most two forward swipes,
    // searching after each one. Never guess a row coordinate if the username
    // is still absent after the second swipe.
    for (let swipeAttempt = 1; swipeAttempt <= 2 && !coords; swipeAttempt++) {
      onLog?.(
        `  ↳ @${clean} is not visible — expanding the account sheet (swipe ${swipeAttempt}/2) ` +
        `regardless of accessibility flags…`,
      );
      const screen = getScreenSize(serial);
      const scrollBounds = _findScrollableBounds(xml) ?? {
        x1: 0,
        y1: Math.round(screen.h * 0.24),
        x2: screen.w,
        y2: Math.round(screen.h * 0.90),
      };
      {
        const sheetW = Math.max(1, scrollBounds.x2 - scrollBounds.x1);
        const sheetH = Math.max(1, scrollBounds.y2 - scrollBounds.y1);
        const clamp = (value: number, min: number, max: number) =>
          Math.max(min, Math.min(max, Math.round(value)));
        const profile = swipeGesture;
        const normX = (value: number) => Math.max(0, Math.min(1, value / Math.max(1, screen.w - 1)));
        const normY = (value: number) => Math.max(0, Math.min(1, value / Math.max(1, screen.h - 1)));
         if (!profile) {
           throw new Error("Swipe Gesture Profile is required for account-list scrolling");
         }
         const profileX1 = scrollBounds.x1 + normX(profile.x1) * sheetW;
         const profileY1 = scrollBounds.y1 + normY(profile.y1) * sheetH;
         const profileX2 = scrollBounds.x1 + normX(profile.x2) * sheetW;
         const profileY2 = scrollBounds.y1 + normY(profile.y2) * sheetH;
         const jitterX = Math.max(0, profile.jitterX || 0) * sheetW / Math.max(1, screen.w);
         const jitterEndY = Math.max(0, profile.jitterY || 0) * sheetH / Math.max(1, screen.h);
         const startMinY = Math.max(0, Math.min(profile.startJitterMinY || 0, profile.startJitterMaxY || 0)) * sheetH / Math.max(1, screen.h);
         const startMaxY = Math.max(startMinY, profile.startJitterMaxY || startMinY) * sheetH / Math.max(1, screen.h);
        const startOffset = startMinY + Math.random() * Math.max(0, startMaxY - startMinY);
        const x1 = clamp(profileX1 + (Math.random() * 2 - 1) * jitterX, scrollBounds.x1, scrollBounds.x2);
        const y1 = clamp(profileY1 + startOffset, scrollBounds.y1, scrollBounds.y2);
        const x2 = clamp(profileX2 + (Math.random() * 2 - 1) * jitterX, scrollBounds.x1, scrollBounds.x2);
        const y2 = clamp(profileY2 + (Math.random() * 2 - 1) * jitterEndY, scrollBounds.y1, scrollBounds.y2);
        // Account-switcher scrolling is always forward/down the list. Never
        // reverse it based on a feed personality.
        const fromY = Math.max(y1, y2);
        const toY = Math.min(y1, y2);
        const midX = clamp((x1 + x2) / 2, scrollBounds.x1, scrollBounds.x2);
         if (!Number.isFinite(profile.durationMinMs) || !Number.isFinite(profile.durationMaxMs)) {
           throw new Error("Swipe Gesture Profile duration is invalid for account-list scrolling");
         }
         const durationMin = Math.min(profile.durationMinMs, profile.durationMaxMs);
         const durationMax = Math.min(500, Math.max(profile.durationMinMs, profile.durationMaxMs));
        const duration = Math.max(1, Math.round(durationMin + Math.random() * (durationMax - durationMin)));
        onLog?.(`  ↳ Account-list swipe mapped to sheet bounds: (${midX}, ${fromY}) → (${midX}, ${toY}) over ${duration}ms`);
        await runInputShell(
          serial,
          ["swipe", String(midX), String(fromY), String(midX), String(toY), String(duration)],
          "account-switcher-scroll",
        ).catch(() => {});
         await _sleep(400 + Math.floor(Math.random() * 4601));
        xml = await _uiDump(adbPath, serial).catch(() => "");
        coords = _findVisibleAccountText(xml, switcherScreenHeight, clean, `@${clean}`);
      }
    }

    if (!coords) {
      onLog?.(
        `  ⚠ "@${clean}" not found in switcher after 2 sheet swipes — ` +
        "abandoning without an account-row tap",
      );
      return false;
    }
  }

  // 5. Tap the username row to switch accounts.
  onLog?.(`  ✓ Found exact text @${clean} in switcher — account row tapped at (${coords.x},${coords.y})…`);
  await captureSwitchEvidence("before-account-row-tap", {
    tapPoint: coords,
    xml: summarizeSwitchXml(xml),
    targetNodes: matchingAccountNodes(xml),
  });
  await _adbTapAsync(adbPath, serial, coords.x, coords.y);

  // 6. The account-row tap can trigger the same blank-white Instagram surface
  // as the initial app launch. Recover it before taking the verification dump;
  // otherwise the empty/partial hierarchy is incorrectly classified as an
  // unknown account handoff.
  const postSwitchWhiteScreenCleared = await clearInstagramWhiteScreenAfterLaunch(serial, onLog);
  if (!postSwitchWhiteScreenCleared) {
    onLog?.(`⚠ @${clean} account row was tapped, but Instagram did not return to a usable screen after white-screen recovery`);
    return false;
  }

  // 7. Verify the resulting surface. A different account closes the sheet and
  // logs in naturally, so no Back is needed. When the tapped row is the
  // already-active account, Instagram can leave the account sheet open; in
  // that one case, dismiss it with exactly one Android Back. Never retry Back.
   // The row tap has already dispatched the account switch. Keep only a short
   // handoff wait for Instagram to replace the active surface; the subsequent
   // live dump is the readiness check. A 1.5–5s random dwell here, followed by
   // another final 0.7–5s dwell below, made an already-loaded account appear
   // idle for roughly 20 seconds on busy Xiaomi devices.
   await _sleep(1500 + Math.floor(Math.random() * 1001));
   await dismissInstagramAccountRestriction(serial, onLog);
  const postTapXml = await _uiDump(adbPath, serial).catch(() => "");
   await captureSwitchEvidence("after-account-row-tap", {
     tapPoint: coords,
     xml: summarizeSwitchXml(postTapXml),
   });
  if (postTapXml) {
     const homeFeedVisible =
       /content-desc="Home[^"]*"/.test(postTapXml) ||
       !!_findByResId(postTapXml, ":id/feed_tab", ":id/home_tab");
    if (!homeFeedVisible) {
      const escapedClean = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const selectedTargetRow = new RegExp(
        `<node\\b(?=[^>]*(?:text|content-desc)="@?${escapedClean}"[^>]*)(?=[^>]*(?:selected|checked|activated)="true")[^>]*>`,
        "i",
      ).test(postTapXml);
      if (!selectedTargetRow) {
        onLog?.(`  ⚠ @${clean} account row was tapped, but the post-switch surface is unknown — no second account tap will be attempted`);
        return false;
      }
      onLog?.(`  ↳ @${clean} was already active and its selected row remains open — pressing Android Back once`);
      await pressBack(serial).catch(() => {});
       await _sleep(700 + Math.floor(Math.random() * 4301));
      const afterBackXml = await _uiDump(adbPath, serial).catch(() => "");
       const homeAfterBack =
         !!afterBackXml &&
         (/content-desc="Home[^"]*"/.test(afterBackXml) ||
           !!_findByResId(afterBackXml, ":id/feed_tab", ":id/home_tab"));
       if (!homeAfterBack) {
         onLog?.(`  ⚠ Account sheet did not verify closed after the single Back — account-switch handoff is unknown`);
         return false;
       }
       onLog?.(`  ✓ @${clean} was already active; account sheet closed and Home was verified after the single Back`);
     } else {
       onLog?.(`  ✓ Account switch to @${clean} verified on Home after the account-row tap`);
    }
   } else {
     onLog?.(`  ⚠ Account row @${clean} was tapped, but the post-switch verification dump was empty — account-switch handoff is unknown`);
     return false;
  }

  // 8. The post-tap verification dump above is the readiness check. Do not
  // add another random dwell after the account is already loaded.
  return true;
}

/**
 * Dumps once and pulls the accessibility tree XML. Not exported — always go
 * through `_uiDump`, which validates the result and retries on truncation
 * (see below). A raw single-shot dump on a busy screen (deep scrollable
 * list + soft keyboard both mounted) can get killed by the timeout before
 * the on-device XML write finishes, which silently truncates the document
 * — every node written *after* the cut point (often everything below the
 * top of the screen) simply isn't there, even though it's visibly on
 * screen. That looked exactly like "0 elements" in the middle/bottom of
 * the layout scan and "0 keys mapped" for the keyboard, even with the
 * keyboard genuinely open.
 */
async function _uiDumpOnce(
  adb: string,
  serial: string,
  onDiagnostic?: (message: string) => void,
): Promise<string> {
  const tmpDev = "/sdcard/equinox_ui_dump.xml";
  const tmpHost = path.join(os.tmpdir(), `equinox-ui-${serial.replace(/[^a-z0-9]/gi, "-")}.xml`);
  const report = onDiagnostic
    ? (message: string) => {
        try { onDiagnostic(message); } catch { /* diagnostics must not affect the UI dump */ }
      }
    : undefined;
  // A failed dump is reported through both channels: the caller's optional
  // callback and the server log. Callers such as the Snapchat runtime pass no
  // callback, and without the log a failed dump is indistinguishable from "the
  // app is not on screen" in the saved device log.
  const reportFailure = (message: string) => {
    report?.(message);
    logger.warn({ serial }, `[mobile-dump] ${message}`);
  };
  // CRITICAL: use async spawn (not spawnSync) so the Node event loop stays
  // free during the UIAutomator dump. spawnSync was blocking the entire
  // event loop, preventing the video WebSocket from flushing frames to the
  // client — ws.bufferedAmount spiked, the lag watchdog fired, screenrecord
  // restarted, and the client got a 10–20 s black screen then "catch-up".
  // With async spawn the video stream keeps flowing uninterrupted.
  // Timeout raised 5000ms → 9000ms: a screen with a deep/virtualized list
  // (search "Recent" results) plus an open soft keyboard can take the
  // on-device dump noticeably longer than a simple static screen, and
  // killing it mid-write is what produced truncated XML in the first place.
  type AdbCommandResult = {
    ok: boolean;
    exitCode: number | null;
    signal: string | null;
    timedOut: boolean;
    spawnError: string | null;
    stdout: string;
    stderr: string;
  };
  const runAdbCommand = (
    phase: string,
    args: string[],
    timeoutMs: number,
  ): Promise<AdbCommandResult> => new Promise(resolve => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: Omit<AdbCommandResult, "stdout" | "stderr">) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const normalizedStdout = stdout.replace(/\s+/g, " ").trim().slice(0, 400);
      const normalizedStderr = stderr.replace(/\s+/g, " ").trim().slice(0, 400);
      const completed = { ...result, stdout: normalizedStdout, stderr: normalizedStderr };
      const output = [
        normalizedStdout ? `stdout="${normalizedStdout}"` : "",
        normalizedStderr ? `stderr="${normalizedStderr}"` : "",
      ].filter(Boolean).join(", ");
      const outputSuffix = output ? `; ${output}` : "";
      if (completed.timedOut) {
        reportFailure(`ADB ${phase} timed out after ${timeoutMs}ms${outputSuffix}`);
      } else if (completed.spawnError) {
        reportFailure(`ADB ${phase} could not start: ${completed.spawnError.slice(0, 300)}`);
      } else if (!completed.ok) {
        const signal = completed.signal ? `, signal=${completed.signal}` : "";
        reportFailure(`ADB ${phase} failed: exit=${completed.exitCode ?? "unknown"}${signal}${outputSuffix}`);
      } else {
        report?.(`ADB ${phase} completed: exit=0${outputSuffix}`);
      }
      resolve(completed);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(adb, args, {
        // Always capture output: `uiautomator dump` exits 0 while printing
        // "ERROR: could not get idle state.", and that text is the only sign
        // that no fresh document was written for this dump.
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      finish({ ok: false, exitCode: null, signal: null, timedOut: false, spawnError: detail });
      return;
    }

    child.stdout?.on("data", chunk => {
      if (stdout.length < 400) stdout += chunk.toString("utf8").slice(0, 400 - stdout.length);
    });
    child.stderr?.on("data", chunk => {
      if (stderr.length < 400) stderr += chunk.toString("utf8").slice(0, 400 - stderr.length);
    });
    child.once("error", error => {
      finish({ ok: false, exitCode: null, signal: null, timedOut: false, spawnError: error.message });
    });
    child.once("close", (code, signal) => {
      finish({
        ok: code === 0,
        exitCode: code,
        signal: signal ? String(signal) : null,
        timedOut: false,
        spawnError: null,
      });
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* timeout is still recorded below */ }
      finish({ ok: false, exitCode: null, signal: null, timedOut: true, spawnError: null });
    }, timeoutMs);
  });

  // A stale document must never be read back as this dump's result. Clear both
  // copies first: when `uiautomator dump` fails it leaves the previous on-device
  // file untouched, and when `adb pull` fails it leaves the previous HOST copy
  // untouched. Reading either one hands the caller an older screen's tree, which
  // is why a Snapchat account check could see a MIUI launcher dump (captured
  // before Snapchat opened) and report "the app never reached a known screen".
  try { fs.unlinkSync(tmpHost); } catch { /* no previous host copy is expected */ }
  const dumpResult = await runAdbCommand(
    "uiautomator dump",
    ["-s", serial, "shell", `rm -f ${tmpDev}; uiautomator dump ${tmpDev}`],
    9000,
  );
  uiDumpRuntime(serial).shellCaptures++;
  if (dumpResult.exitCode === 137) {
    // Android has explicitly killed the hierarchy process. Repeating the
    // expensive shell dump immediately only adds load to an already-busy
    // phone; temporarily fail closed and let the driver fallback have a turn.
    uiDumpShellKilledUntil.set(serial, Date.now() + 3_000);
    uiDumpRuntime(serial).androidKilledCaptures++;
  } else if (dumpResult.ok) {
    uiDumpShellKilledUntil.delete(serial);
  }
  // uiautomator exits 0 even when it wrote no document, so its output text is
  // part of the failure test.
  const dumpOutput = `${dumpResult.stdout} ${dumpResult.stderr}`;
  if (!dumpResult.ok || /\berror\b|could not get idle state|null root node|no such file/i.test(dumpOutput)) {
    reportFailure(
      `UIAutomator dump produced no fresh document ` +
      `(exit=${dumpResult.exitCode ?? "unknown"}${dumpResult.timedOut ? ", timed out" : ""}): "${dumpOutput.trim().slice(0, 240)}"`,
    );
    return "";
  }

  const pullResult = await runAdbCommand("UI XML pull", ["-s", serial, "pull", tmpDev, tmpHost], 6000);
  if (!pullResult.ok) {
    reportFailure(`UI XML pull failed (exit=${pullResult.exitCode ?? "unknown"}); no dump returned`);
    return "";
  }
  try {
    const xml = fs.readFileSync(tmpHost, "utf8");
    try { fs.unlinkSync(tmpHost); } catch { /**/ }
    report?.(`UIAutomator XML read: ${xml.length} characters`);
    return xml;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    reportFailure(`UIAutomator XML read failed: ${detail.slice(0, 300)}`);
    return "";
  }
}

async function _uiDumpUnshared(
  adb: string,
  serial: string,
  onDiagnostic?: (message: string) => void,
): Promise<string> {
  const report = onDiagnostic
    ? (message: string) => {
        try { onDiagnostic(message); } catch { /* diagnostics must not affect the UI dump */ }
      }
    : undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (Date.now() < (uiDumpShellKilledUntil.get(serial) ?? 0)) {
      uiDumpRuntime(serial).cooldownSkips++;
      report?.("Skipping repeated shell hierarchy capture after Android killed the previous dump");
      break;
    }
    const xml = await _uiDumpOnce(adb, serial, report);
    // A complete dump always closes its root element. A truncated write
    // (killed mid-dump, or a partial pull) is missing this — retry instead
    // of silently handing back a document that's only populated near the
    // top of the tree.
    if (xml && xml.includes("</hierarchy>")) {
      recorder.addDump(serial, xml);
      report?.(`Complete UIAutomator XML accepted on attempt ${attempt + 1}/3`);
      return xml;
    }
    report?.(`UIAutomator XML was ${xml ? "incomplete" : "empty"} on attempt ${attempt + 1}/3`);
    if (Date.now() < (uiDumpShellKilledUntil.get(serial) ?? 0)) break;
    if (attempt < 2) await _sleep(400);
  }
  // Last resort: the UiAutomator2 driver reads the same accessibility tree
  // without waiting for an idle screen. That is exactly the state which makes
  // the shell `uiautomator dump` fail on a continuously animating surface
  // (Snapchat's camera preview, a playing video/story). Only used when the
  // shell dump produced nothing at all, so it cannot mask a partial tree.
  // A recent driver fallback is not a substitute for a fresh tree. Callers
  // often read again immediately after the camera settles or a banner changes;
  // returning "" here made those reads look like empty screens even though the
  // UiAutomator2 driver could provide the current hierarchy.
  lastUiDumpDriverFallbackAt.set(serial, Date.now());
  uiDumpRuntime(serial).driverFallbacks++;
  const driverXml = await uiautomator2DumpHierarchy(serial);
  if (driverXml.includes("</hierarchy>")) {
    recorder.addDump(serial, driverXml);
    report?.(`Complete UIAutomator XML accepted from the UiAutomator2 driver (${driverXml.length} characters)`);
    logger.info(
      { serial },
      `[mobile-dump] shell dump produced nothing; accepted the UiAutomator2 driver hierarchy (${driverXml.length} characters)`,
    );
    return driverXml;
  }
  report?.("No complete UIAutomator XML after 3 attempts");
  // A total dump failure is never routine: it decides whether callers can see
  // the screen at all, so it belongs in the saved device log.
  logger.warn({ serial }, "[mobile-dump] no complete UIAutomator XML after 3 shell attempts and the UiAutomator2 driver");
  return "";
}

async function _uiDump(
  adb: string,
  serial: string,
  onDiagnostic?: (message: string) => void,
): Promise<string> {
  const stats = uiDumpRuntime(serial);
  stats.requests++;
  const startedAt = Date.now();
  stats.active = true;
  stats.lastStartedAt = new Date(startedAt).toISOString();
  try {
    const xml = await captureUiHierarchy(
      serial,
      () => _uiDumpUnshared(adb, serial, onDiagnostic),
      disposition => {
        if (disposition === "shared") {
          stats.coalescedRequests++;
          onDiagnostic?.("Joined a UI hierarchy capture from the same unchanged screen state");
        } else {
          stats.freshnessWaits++;
          onDiagnostic?.("Waiting for an older UI capture to finish before reading the changed screen");
        }
      },
    );
    stats.lastResult = xml.includes("</hierarchy>") ? "complete" : "empty";
    return xml;
  } finally {
    stats.active = false;
    stats.lastCompletedAt = new Date().toISOString();
    stats.lastDurationMs = Date.now() - startedAt;
  }
}

/**
 * Read the accessibility hierarchy through the UiAutomator2 driver rather than
 * the on-device `uiautomator dump` shell command. The driver does not require an
 * idle screen, so it still returns a document while Snapchat's camera preview or
 * a playing video keeps the window busy (where the shell dump prints
 * "ERROR: could not get idle state." and writes nothing). Returns "" when the
 * driver is unavailable or returned no document.
 */
export async function uiautomator2DumpHierarchy(serial: string, timeoutMs = 20_000): Promise<string> {
  try {
    const result = await runUiautomator2Input(serial, { action: "dump_hierarchy" }, timeoutMs);
    const xml = (result as { xml?: unknown } | null)?.xml;
    return typeof xml === "string" ? xml : "";
  } catch (error) {
    logger.warn(
      { serial },
      `[mobile-dump] UiAutomator2 hierarchy read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return "";
  }
}

/**
 * Read the foreground package through UiAutomator2's app_current. MIUI builds no
 * longer expose a resumed-activity package to `dumpsys activity`, so the ADB
 * based reader returns "unknown" on the farm phones. Diagnostics only: never a
 * tap target and never a gate on its own.
 */
export async function getForegroundPackageU2(serial: string): Promise<string | null> {
  try {
    const result = await runUiautomator2Input(serial, { action: "app_current" }, 10_000);
    const pkg = (result as { package?: unknown } | null)?.package;
    return typeof pkg === "string" && pkg.trim() ? pkg.trim() : null;
  } catch {
    return null;
  }
}

/** Parse "[x1,y1][x2,y2]" bounds → centre point. */
function _parseCenter(bounds: string): { x: number; y: number } | null {
  const m = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
  if (!m) return null;
  return { x: Math.floor((+m[1] + +m[3]) / 2), y: Math.floor((+m[2] + +m[4]) / 2) };
}

/**
 * Find an element by any of the given strings in text/content-desc/hint/resource-id attrs.
 * Returns the centre {x,y} of the first match, or null.
 */
function _findElem(xml: string, ...candidates: string[]): { x: number; y: number } | null {
  for (const t of candidates) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const attr of ["text", "content-desc", "hint", "resource-id"]) {
      const re = new RegExp(`${attr}="${esc}"[^>]*bounds="([^"]+)"`, "i");
      const m = xml.match(re);
      if (m) { const c = _parseCenter(m[1]); if (c) return c; }
      const re2 = new RegExp(`${attr}="[^"]*${esc}[^"]*"[^>]*bounds="([^"]+)"`, "i");
      const m2 = xml.match(re2);
      if (m2) { const c2 = _parseCenter(m2[1]); if (c2) return c2; }
    }
  }

  // UIAutomator does not guarantee attribute order. The regexes above are
  // fast for the common `text="..." bounds="..."` layout, but they miss a
  // perfectly valid node when Android serializes `bounds` before `text` or
  // `content-desc`. Parse complete nodes as a fallback so a visible label
  // cannot disappear solely because the XML attribute order changed.
  const nodeRe = /<node\b([^>]*)>/gi;
  const nodes: Array<{ attrs: string; bounds: string }> = [];
  let nodeMatch: RegExpExecArray | null;
  while ((nodeMatch = nodeRe.exec(xml)) !== null) {
    const bounds = nodeMatch[1].match(/\bbounds="([^"]+)"/i)?.[1];
    if (bounds) nodes.push({ attrs: nodeMatch[1], bounds });
  }
  for (const t of candidates) {
    const wanted = t.toLowerCase();
    for (const node of nodes) {
      for (const attr of ["text", "content-desc", "hint", "resource-id"]) {
        const value = node.attrs.match(new RegExp(`\\b${attr}="([^"]*)"`, "i"))?.[1] ?? "";
        if (!value.toLowerCase().includes(wanted)) continue;
        const center = _parseCenter(node.bounds);
        if (center) return center;
      }
    }
  }
  return null;
}

/** Find the currently displayed account selector in Instagram's top header. */
function _findTopProfileUsername(xml: string): { x: number; y: number } | null {
  // Instagram exposes the top account selector as this clickable container.
  // Prefer the container over its child TextView: tapping the child can be
  // interpreted as a scroll gesture on some builds/devices, while the parent
  // owns the account-sheet action. Bounds come from the live accessibility
  // node, so this works across device resolutions.
  const usernameContainerRe =
    /<node\b(?=[^>]*resource-id="[^"]*action_bar_username_container[^"]*")(?=[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]*)[^>]*>/i;
  const usernameContainer = xml.match(usernameContainerRe);
  if (usernameContainer) {
    const x1 = Number(usernameContainer[1]);
    const y1 = Number(usernameContainer[2]);
    const x2 = Number(usernameContainer[3]);
    const y2 = Number(usernameContainer[4]);
    if (x2 > x1 && y2 > y1) {
      return { x: Math.floor((x1 + x2) / 2), y: Math.floor((y1 + y2) / 2) };
    }
  }

  // Compatibility fallback for builds that omit the container resource ID.
  const nodeRe = /<node\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    const centerY = (y1 + y2) / 2;
    // The profile header is at the top; do not match post text or the grid.
    if (centerY > 420 || y2 <= y1 || x2 <= x1) continue;
    const labels = [
      attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
    ];
    if (labels.some(label => {
      const value = label.replace(/^@/, "").trim();
      return /^[a-z0-9._]{2,40}$/i.test(value) && !/^(home|profile|edit profile|share profile|instagram)$/i.test(value);
    })) {
      return { x: Math.floor((x1 + x2) / 2), y: Math.floor((y1 + y2) / 2) };
    }
  }
  return null;
}

/**
 * Account-switcher rows can remain in the accessibility tree after they have
 * been clipped by the bottom edge of the sheet. Their calculated centre then
 * lands on the Android navigation bar, so a normal text match falsely looks
 * tappable. Require the live account-row container to have a usable height and
 * stay above the navigation-bar region.
 */
function _findVisibleAccountRow(
  xml: string,
  screenHeight: number,
  ...candidates: Array<string | RegExp>
): { x: number; y: number } | null {
  // The physical device height can exceed the accessibility window height
  // because Android reserves navigation/system-bar space. Prefer the live
  // hierarchy boundary when deciding whether a row is clipped.
  const rootBounds = xml.match(/<hierarchy[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
  const accessibilityBottom = rootBounds ? Number(rootBounds[4]) : screenHeight;
  for (const candidate of candidates) {
    for (const attr of ["content-desc", "text"]) {
      const nodeRe = new RegExp(
        `${attr}="([^"]*)"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`,
        "gi",
      );
      let m: RegExpExecArray | null;
      while ((m = nodeRe.exec(xml)) !== null) {
        const label = m[1];
        const matches = typeof candidate === "string"
          ? label.toLowerCase() === candidate.toLowerCase()
          : (candidate.lastIndex = 0, candidate.test(label));
        if (!matches) continue;
        const x1 = Number(m[2]);
        const y1 = Number(m[3]);
        const x2 = Number(m[4]);
        const y2 = Number(m[5]);
        // A real row is ~180 px high in the supplied dump. Keep margin for
        // device scaling, but reject clipped slivers such as the 19 px node.
        if (y2 - y1 < 100 || y2 > accessibilityBottom - 19) continue;
        return { x: Math.floor((x1 + x2) / 2), y: Math.floor((y1 + y2) / 2) };
      }
    }
  }
  return null;
}

/**
 * Find an account by its exact visible text and return the centre of the
 * TextView itself. Account switching must not fall back to a row-level
 * content-desc or a broad relationship label: those bounds can cover the
 * whole sheet and make a miss-tap look like a valid account selection.
 */
function _findVisibleAccountText(
  xml: string,
  screenHeight: number,
  ...candidates: string[]
): { x: number; y: number } | null {
  const rootBounds = xml.match(/<hierarchy[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
  const accessibilityBottom = rootBounds ? Number(rootBounds[4]) : screenHeight;
  const wanted = new Set(candidates.map(value => value.replace(/^@/, "").trim().toLowerCase()));
  const nodeRe = /<node\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const text = attrs.match(/\btext="([^"]*)"/i)?.[1]?.trim() ?? "";
    if (!text || !wanted.has(text.replace(/^@/, "").toLowerCase())) continue;
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    if (x2 <= x1 || y2 <= y1 || y2 > accessibilityBottom - 19) continue;
    return { x: Math.floor((x1 + x2) / 2), y: Math.floor((y1 + y2) / 2) };
  }
  return null;
}

function _findScrollableBounds(xml: string): { x1: number; y1: number; x2: number; y2: number } | null {
  const nodeRe = /<node\b([^>]*\bscrollable="true"[^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const bounds = match[1].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    if (x2 > x1 && y2 - y1 >= 300) return { x1, y1, x2, y2 };
  }
  return null;
}

/**
 * Like _findElem but returns ALL matching centre-points sorted top-to-bottom
 * (ascending Y). Used when a search may return multiple rows for the same
 * candidate text — e.g. an Instagram "suggestion chip" row above the real
 * user profile row — so the caller can choose which to tap.
 */
function _findAllElems(xml: string, ...candidates: string[]): Array<{ x: number; y: number }> {
  const seen = new Set<string>();
  const results: Array<{ x: number; y: number }> = [];
  for (const t of candidates) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const attr of ["text", "content-desc", "hint", "resource-id"]) {
      for (const pattern of [
        new RegExp(`${attr}="${esc}"[^>]*bounds="([^"]+)"`, "gi"),
        new RegExp(`${attr}="[^"]*${esc}[^"]*"[^>]*bounds="([^"]+)"`, "gi"),
      ]) {
        let m: RegExpExecArray | null;
        while ((m = pattern.exec(xml)) !== null) {
          const c = _parseCenter(m[1]);
          if (c) {
            const key = `${c.x},${c.y}`;
            if (!seen.has(key)) { seen.add(key); results.push(c); }
          }
        }
      }
    }
  }
  return results.sort((a, b) => a.y - b.y);
}

/**
 * Serialize Home detection per device. Several safety gates can ask whether
 * Instagram is on Home at the same time; they must share one screenshot/scan
 * instead of concurrently entering the native screenshot and pixel paths.
 */
export async function findHomeTab(serial: string): Promise<{ x: number; y: number } | null> {
  const existing = homeTabMatchesInFlight.get(serial);
  if (existing) return existing;

  const current = findHomeTabInternal(serial);
  homeTabMatchesInFlight.set(serial, current);
  try {
    return await current;
  } finally {
    if (homeTabMatchesInFlight.get(serial) === current) {
      homeTabMatchesInFlight.delete(serial);
    }
  }
}

/**
 * Reels-only Home-tab detector.
 *
 * Reels can render the bottom navigation glyph with a different crop/stroke
 * from the Home icon used by the other mobile tools. Keep this reference
 * isolated so changing the Reels viewer exit check cannot alter Feed, Stories,
 * Explore, Make a Post, or profile cleanup.
 */
const reelsHomeTabMatchesInFlight = new Map<string, Promise<{ x: number; y: number } | null>>();
const REELS_HOME_REFERENCE_NAMES = ["reelshome_1787817853997.jpg"];

export async function findReelsHomeTab(serial: string): Promise<{ x: number; y: number } | null> {
  const existing = reelsHomeTabMatchesInFlight.get(serial);
  if (existing) return existing;

  const current = findHomeTabInternal(serial, REELS_HOME_REFERENCE_NAMES);
  reelsHomeTabMatchesInFlight.set(serial, current);
  try {
    return await current;
  } finally {
    if (reelsHomeTabMatchesInFlight.get(serial) === current) {
      reelsHomeTabMatchesInFlight.delete(serial);
    }
  }
}

/** Find an element by partial resource-id match (e.g. "fab", "hostname"). */
function _findByResId(xml: string, ...ids: string[]): { x: number; y: number } | null {
  for (const id of ids) {
    const esc = id.replace(/[.*+?^${}()|[]\]/g, "\$&");
    const re = new RegExp(`resource-id="[^"]*${esc}[^"]*"[^>]*bounds="([^"]+)"`, "i");
    const m = xml.match(re);
    if (m) { const c = _parseCenter(m[1]); if (c) return c; }
  }
  return null;
}

/** Attribute-order-independent resource-id lookup for live UIAutomator nodes. */
function _findLiveNodeByResId(xml: string, ...ids: string[]): { x: number; y: number } | null {
  const wanted = ids.map(id => id.replace(/^:id\//, "").toLowerCase());
  for (const node of xml.match(/<node\b[^>]*>/gi) ?? []) {
    const resourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1]?.toLowerCase() ?? "";
    if (!resourceId || !wanted.some(id => resourceId.includes(id))) continue;
    const bounds = node.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    return {
      x: Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
      y: Math.round((Number(bounds[2]) + Number(bounds[4])) / 2),
    };
  }
  return null;
}

/** Find a live node by exact resource-id and exact text/content-desc. */
function _findLiveNodeByExactResIdAndText(
  xml: string,
  resourceId: string,
  label: string,
): { x: number; y: number } | null {
  const wantedId = resourceId.toLowerCase();
  const wantedLabel = label.toLowerCase();
  for (const node of xml.match(/<node\b[^>]*>/gi) ?? []) {
    const nodeResourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1]?.toLowerCase() ?? "";
    if (!nodeResourceId.endsWith(`/id/${wantedId}`) && nodeResourceId !== wantedId) continue;
    const nodeText = node.match(/\btext="([^"]*)"/i)?.[1]?.trim().toLowerCase() ?? "";
    const nodeDesc = node.match(/\bcontent-desc="([^"]*)"/i)?.[1]?.trim().toLowerCase() ?? "";
    if (nodeText !== wantedLabel && nodeDesc !== wantedLabel) continue;
    const bounds = node.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    return {
      x: Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
      y: Math.round((Number(bounds[2]) + Number(bounds[4])) / 2),
    };
  }
  return null;
}

/**
 * Same lookup as _findByResId but returns the raw bounding box instead of
 * just the centre point — used when a caller needs to search WITHIN a
 * containers rectangle rather than tap the container itself.
 */
function _findBoundsByResId(xml: string, ...ids: string[]): { x1: number; y1: number; x2: number; y2: number } | null {
  for (const id of ids) {
    const esc = id.replace(/[.*+?^${}()|[]\]/g, "\$&");
    const re = new RegExp(`resource-id="[^"]*${esc}[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"`, "i");
    const m = xml.match(re);
    if (m) return { x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) };
  }
  return null;
}

/** Find the Nth android.widget.EditText in the XML (0-based). Robust fallback for form fields. */
function _findEditTextN(xml: string, index: number): { x: number; y: number } | null {
  const re = /class="android\.widget\.EditText"[^>]*bounds="([^"]+)"/gi;
  let n = 0, m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    if (n === index) { return _parseCenter(m[1]); }
    n++;
  }
  return null;
}

/** Get screen dimensions from the root hierarchy node bounds, e.g. "[0,0][1600,900]" → {w,h} */
function _getScreenSize(xml: string): { w: number; h: number } {
  return _getScreenSizeFromXml(xml) ?? { w: 1600, h: 900 };
}

function _getScreenSizeFromXml(xml: string): { w: number; h: number } | null {
  const m = xml.match(/bounds="\[0,0\]\[(\d+),(\d+)\]"/);
  return m ? { w: +m[1], h: +m[2] } : null;
}

// Kept under the historical call-site name; all touch input uses UiAutomator2.
async function _adbTap(_adb: string, serial: string, x: number, y: number): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "tap", x: Math.round(x), y: Math.round(y) }),
  );
}

async function _adbTapAsync(_adb: string, serial: string, x: number, y: number): Promise<void> {
  await _adbTap(_adb, serial, x, y);
}

async function _adbType(_adb: string, serial: string, text: string): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "send_keys", text }, 5 * 60_000),
  );
}

async function _clearField(_adb: string, serial: string): Promise<void> {
  await runWithDeviceInputGate(serial, () =>
    runUiautomator2Input(serial, { action: "clear_text" }),
  );
}

async function _tapField(adb: string, serial: string, pos: { x: number; y: number }, value: string): Promise<void> {
  await _adbTap(adb, serial, pos.x, pos.y);
  await _sleep(350);
  await _clearField(adb, serial);
  await _sleep(200);
  await _adbType(adb, serial, value);
  await _sleep(200);
}

export async function isDronyInstalled(serial: string): Promise<boolean> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return false;
  const r = spawnSync(tools.adb.path, ["-s", serial, "shell", "pm", "list", "packages", DRONY_PKG], { encoding: "utf8", timeout: 5000 });
  return (r.stdout || "").includes(DRONY_PKG);
}

export async function isDronyVpnActive(serial: string): Promise<boolean> {
  const tools = detectToolset();
  if (!tools.adb.found || !tools.adb.path) return false;
  // tun0 existing means an Android VPN is up (Drony uses tun)
  const r = spawnSync(tools.adb.path, ["-s", serial, "shell", "ip", "link", "show", "tun0"], { encoding: "utf8", timeout: 5000 });
  const out = (r.stdout || "") + (r.stderr || "");
  return (r.status ?? 1) === 0 && !out.includes("does not exist") && !out.includes("not found");
}

/**
 * Fully automates Drony configuration via UIAutomator:
 * 1. Opens Drony
 * 2. Navigates to proxy entry form (adds or edits)
 * 3. Fills in host / port / credentials
 * 4. Saves and activates the VPN
 *
 * Returns { ok, steps } — steps is a human-readable log of what was done.
 */
export async function configureDrony(
  serial: string,
  config: { host: string; port: number; user?: string; pass?: string; proxyType?: string },
): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];

  try {
    // 1. Bring BlueStacks window to the front so the user can see the automation
    _bringBlueStacksToFront();
    await _sleep(400);

    // Launch Drony — use `am start` (preferred) and `monkey` (guaranteed launcher hit) back-to-back.
    // Running both is harmless: if am-start works, monkey is a no-op; if am-start fails silently, monkey opens it.
    spawnSync(adb, ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.MAIN",
      "-c", "android.intent.category.LAUNCHER", "-n", DRONY_ACTIVITY], { encoding: "utf8", timeout: 6000 });
    spawnSync(adb, ["-s", serial, "shell", "monkey", "-p", DRONY_PKG,
      "-c", "android.intent.category.LAUNCHER", "1"], { encoding: "utf8", timeout: 6000 });
    await _sleep(4000); // Give BlueStacks time to fully switch to the app

    let xml = await _uiDump(adb, serial);
    // Retry once if the dump came back empty/tiny (screen was still loading)
    if (!xml || xml.length < 200) {
      await _sleep(2500);
      xml = await _uiDump(adb, serial);
    }
    // Check that Drony is in the foreground — display name varies ("Drony"/"Droni") but package always contains "drony"
    const dronyOpen = xml.includes(DRONY_PKG) || xml.toLowerCase().includes("drony") || xml.toLowerCase().includes("droni");
    if (!dronyOpen) {
      return { ok: false, steps, error: "Drony is not in the foreground. Make sure BlueStacks is running and Drony is installed. Try opening Drony manually first, then retry." };
    }
    steps.push("Drony opened");

    // 2. Open a proxy entry to edit. Check if EditText fields are already visible first.
    let hasForm = _findEditTextN(xml, 0) !== null;
    if (!hasForm) {
      // Try FAB by resource-id (common Drony IDs), then by text, then by screen position (bottom-right)
      const fabPos =
        _findByResId(xml, ":id/fab", ":id/add", ":id/add_proxy", ":id/button_add") ||
        _findElem(xml, "+", "Add", "NEW PROXY", "New proxy", "Add proxy");
      if (fabPos) {
        await _adbTap(adb, serial, fabPos.x, fabPos.y);
        steps.push("Tapped + (add proxy)");
      } else {
        // FAB has no text in many Drony builds — tap the bottom-right corner where it lives
        const scr = _getScreenSize(xml);
        await _adbTap(adb, serial, Math.floor(scr.w * 0.92), Math.floor(scr.h * 0.90));
        steps.push("Tapped FAB position (bottom-right)");
      }
      await _sleep(1500);
      xml = await _uiDump(adb, serial);
      hasForm = _findEditTextN(xml, 0) !== null;

      // If still no form, try tapping the first list item (may be an existing proxy entry)
      if (!hasForm) {
        const entryPos = _findByResId(xml, ":id/proxy_list", ":id/list_item", ":id/item") ||
          _findElem(xml, "Edit", "EDIT", "HTTP", "HTTPS", "SOCKS");
        if (entryPos) {
          await _adbTap(adb, serial, entryPos.x, entryPos.y);
          await _sleep(1200);
          xml = await _uiDump(adb, serial);
          hasForm = _findEditTextN(xml, 0) !== null;
          if (hasForm) steps.push("Opened existing proxy to edit");
        }
      } else {
        steps.push("Proxy form opened");
      }
    } else {
      steps.push("Proxy form already open");
    }

    if (!hasForm) {
      steps.push("⚠ Could not open proxy form — Drony UI not recognised");
    } else {
      // 3. Set proxy protocol type (SOCKS5/SOCKS4/HTTP/HTTPS) via the type spinner
      const targetType = (config.proxyType ?? "SOCKS5").toUpperCase();
      const typeSpinner =
        _findByResId(xml, ":id/proxy_type", ":id/type_spinner", ":id/protocol_spinner", ":id/spinner_type") ||
        _findElem(xml, "SOCKS5", "SOCKS4", "HTTP", "HTTPS", "None", "Type", "Protocol");
      if (typeSpinner) {
        await _adbTap(adb, serial, typeSpinner.x, typeSpinner.y);
        await _sleep(1000);
        const menuXml = await _uiDump(adb, serial);
        const typeOption = _findElem(menuXml, targetType);
        if (typeOption) {
          await _adbTap(adb, serial, typeOption.x, typeOption.y);
          await _sleep(700);
          xml = await _uiDump(adb, serial);
          steps.push(`Protocol set to ${targetType}`);
        } else {
          steps.push(`⚠ ${targetType} option not found in dropdown — check proxy type manually`);
          await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "drony-close-protocol-picker");
          await _sleep(500);
          xml = await _uiDump(adb, serial);
        }
      } else {
        steps.push(`⚠ Proxy type dropdown not found — ${targetType} must be selected manually`);
      }

      // 4. Fill Host — try resource-id, then text/hint, then 1st EditText by index
      const hostPos =
        _findByResId(xml, ":id/hostname", ":id/host_name", ":id/host", ":id/server_host", ":id/proxy_host") ||
        _findElem(xml, "Host name or IP address", "Hostname or IP address", "Proxy host", "Host", "Server host") ||
        _findEditTextN(xml, 0);
      if (hostPos) {
        await _tapField(adb, serial, hostPos, config.host);
        steps.push(`Host → ${config.host}`);
      } else {
        steps.push("⚠ Host field not found");
      }

      // Re-dump (keyboard may shift layout)
      xml = await _uiDump(adb, serial);

      // 4. Fill Port — resource-id, then text/hint, then 2nd EditText by index
      const portPos =
        _findByResId(xml, ":id/port", ":id/port_number", ":id/server_port", ":id/proxy_port") ||
        _findElem(xml, "Port number", "Port", "Server port", "Proxy port") ||
        _findEditTextN(xml, 1);
      if (portPos) {
        await _tapField(adb, serial, portPos, String(config.port));
        steps.push(`Port → ${config.port}`);
      } else {
        steps.push("⚠ Port field not found");
      }

      xml = await _uiDump(adb, serial);

      // 5. Auth (optional)
      if (config.user) {
        const userPos =
          _findByResId(xml, ":id/username", ":id/login", ":id/user_name", ":id/user") ||
          _findElem(xml, "Login", "Username", "User name") ||
          _findEditTextN(xml, 2);
        if (userPos) {
          await _tapField(adb, serial, userPos, config.user);
          steps.push(`Username → ${config.user}`);
        }
        xml = await _uiDump(adb, serial);
        const passPos =
          _findByResId(xml, ":id/password", ":id/pass") ||
          _findElem(xml, "Password") ||
          _findEditTextN(xml, 3);
        if (passPos) {
          await _tapField(adb, serial, passPos, config.pass ?? "");
          steps.push("Password set");
        }
        xml = await _uiDump(adb, serial);
      }

      // 6. Save — resource-id, then text, then top-right area (common toolbar "OK" position)
      const savePos =
        _findByResId(xml, ":id/save", ":id/ok", ":id/confirm", ":id/done", ":id/action_ok") ||
        _findElem(xml, "OK", "Save", "SAVE", "Done", "DONE", "Apply", "✓");
      if (savePos) {
        await _adbTap(adb, serial, savePos.x, savePos.y);
        await _sleep(1200);
        steps.push("Configuration saved");
      } else {
        // Toolbar OK is often top-right — tap there
        const scr2 = _getScreenSize(xml);
        await _adbTap(adb, serial, Math.floor(scr2.w * 0.95), Math.floor(scr2.h * 0.06));
        await _sleep(1000);
        steps.push("Tapped toolbar top-right (save fallback)");
      }
    }

    // 7. Activate VPN toggle on the main screen
    await _sleep(800);
    xml = await _uiDump(adb, serial);
    const scr3 = _getScreenSize(xml);

    // Try by resource-id, then by text, then use screen-centre-upper area where Drony puts the power button
    const togglePos =
      _findByResId(xml, ":id/start_stop", ":id/power", ":id/toggle", ":id/vpn_toggle", ":id/btn_start", ":id/button_start") ||
      _findElem(xml, "OFF", "Stopped", "Tap to start", "START", "Start", "Enable", "Disabled");
    if (togglePos) {
      await _adbTap(adb, serial, togglePos.x, togglePos.y);
      steps.push("VPN toggle tapped");
    } else {
      // Drony's power button is typically at ~50% x, ~30% y
      await _adbTap(adb, serial, Math.floor(scr3.w * 0.50), Math.floor(scr3.h * 0.30));
      steps.push("Tapped power button position (centre-upper fallback)");
    }
    await _sleep(2000);

    // 8. Accept Android VPN permission dialog if it appeared
    xml = await _uiDump(adb, serial);
    const vpnOkPos = _findElem(xml, "OK", "Allow", "ACCEPT", "Yes");
    if (vpnOkPos && (xml.includes("VPN") || xml.toLowerCase().includes("network") || xml.toLowerCase().includes("connection"))) {
      await _adbTap(adb, serial, vpnOkPos.x, vpnOkPos.y);
      await _sleep(1000);
      steps.push("VPN permission accepted");
    }

    // 9. Proactively reconnect ADB — Drony's VPN briefly restarts Android networking
    // which drops the TCP link. Re-issuing `adb connect` brings it back in seconds
    // instead of waiting for BlueStacks's 2-minute auto-reconnect.
    await _sleep(1500);
    if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(serial)) {
      spawnSync(adb, ["connect", serial], { encoding: "utf8", timeout: 8000 });
      steps.push(`ADB reconnected (${serial})`);
    } else {
      // Serial is emulator-XXXX style — try the default BlueStacks TCP ports
      for (const addr of ["127.0.0.1:5555", "127.0.0.1:5556", "127.0.0.1:5565"]) {
        spawnSync(adb, ["connect", addr], { encoding: "utf8", timeout: 5000 });
      }
      steps.push("ADB reconnect attempted (default ports)");
    }

    return { ok: true, steps };
  } catch (e: any) {
    return { ok: false, steps, error: e?.message ?? "Automation failed" };
  }
}

/**
 * Open Instagram, navigate to the email sign-up screen, and pre-fill the email.
 * The user completes the rest (OTP, username, password) manually.
 */
export async function instagramSignup(serial: string, email: string): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  try {
    _bringBlueStacksToFront();
    await _sleep(400);
    steps.push("BlueStacks brought to front");

    // Launch Instagram
    spawnSync(adb, ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.MAIN",
      "-n", "com.instagram.android/.activity.MainTabActivity"], { encoding: "utf8", timeout: 8000 });
    await _sleep(4500);
    steps.push("Instagram launched");

    let xml = await _uiDump(adb, serial);
    if (!xml || xml.length < 200) { await _sleep(3000); xml = await _uiDump(adb, serial); }

    // Tap "Get started" / "Create new account" on the welcome screen
    const getStartedPos =
      _findElem(xml, "Get started", "GET STARTED", "Create new account", "Sign up for an account") ||
      _findByResId(xml, ":id/get_started_button", ":id/sign_up_button");
    if (getStartedPos) {
      await _adbTap(adb, serial, getStartedPos.x, getStartedPos.y);
      steps.push("Tapped Get Started");
      await _sleep(2500);
      xml = await _uiDump(adb, serial);
    } else {
      steps.push("⚠ Get Started button not found — Instagram may already be on a signup screen");
    }

    // Some versions show a "Sign up with email or phone" link; tap it
    const emailLinkPos =
      _findElem(xml, "Sign up with email or phone number", "Use email or phone", "Sign up with email", "Email") ||
      _findByResId(xml, ":id/email_phone_field", ":id/signup_with_email_button");
    if (emailLinkPos) {
      await _adbTap(adb, serial, emailLinkPos.x, emailLinkPos.y);
      steps.push("Selected email signup");
      await _sleep(2000);
      xml = await _uiDump(adb, serial);
    }

    // Fill the email / phone field (first EditText on screen)
    const emailFieldPos =
      _findByResId(xml, ":id/email_field", ":id/registration_email_field", ":id/phone_or_email") ||
      _findElem(xml, "Email address", "Email or phone number", "Phone number, username or email") ||
      _findEditTextN(xml, 0);
    if (emailFieldPos) {
      await _tapField(adb, serial, emailFieldPos, email);
      steps.push(`Email filled: ${email}`);
      // Tap Next / Continue
      await _sleep(500);
      xml = await _uiDump(adb, serial);
      const nextPos =
        _findElem(xml, "Next", "NEXT", "Continue", "CONTINUE") ||
        _findByResId(xml, ":id/next_button", ":id/button_continue");
      if (nextPos) {
        await _adbTap(adb, serial, nextPos.x, nextPos.y);
        steps.push("Tapped Next — complete signup manually (OTP, username, password)");
      } else {
        steps.push("Email filled — tap Next manually, then complete the remaining steps");
      }
    } else {
      steps.push("⚠ Email field not found — Instagram signup screen may differ. Open Mirror and complete signup manually.");
    }

    return { ok: true, steps };
  } catch (e: any) {
    return { ok: false, steps, error: e?.message ?? "Failed" };
  }
}

/**
 * Open Google Play Store to the Instagram page and tap Install automatically.
 * Brings BlueStacks to the front first so the user can watch.
 */
export async function installInstagramFromPlayStore(serial: string): Promise<{ ok: boolean; steps: string[]; error?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  try {
    _bringBlueStacksToFront();
    await _sleep(500);
    steps.push("BlueStacks brought to front");

    // Open Play Store directly on the Instagram page
    spawnSync(adb, ["-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW",
      "-d", "market://details?id=com.instagram.android", "com.android.vending"],
      { encoding: "utf8", timeout: 8000 });
    await _sleep(4500); // Give Play Store time to load the app page
    steps.push("Play Store opened on Instagram page");

    let xml = await _uiDump(adb, serial);
    if (!xml || xml.length < 200) {
      await _sleep(3000);
      xml = await _uiDump(adb, serial);
    }

    // Check if already installed
    const openPos = _findElem(xml, "Open", "OPEN") || _findByResId(xml, ":id/launch_button");
    if (openPos) {
      steps.push("Instagram is already installed — nothing to do");
      return { ok: true, steps };
    }

    // Find the Install button (text, resource-id, or index-based)
    const installPos =
      _findElem(xml, "Install", "INSTALL") ||
      _findByResId(xml, ":id/buy_button", ":id/install_button", ":id/0_resource_name_obfuscated");
    if (!installPos) {
      steps.push("⚠ Install button not found — Play Store may still be loading. Try again in a moment.");
      return { ok: false, steps, error: "Install button not found in Play Store. Make sure BlueStacks has internet access and is signed into a Google account." };
    }

    await _adbTap(adb, serial, installPos.x, installPos.y);
    steps.push("Tapped Install");
    await _sleep(2500);

    // Accept any permissions / account selection dialog that may appear
    xml = await _uiDump(adb, serial);
    const acceptPos = _findElem(xml, "Accept", "Continue", "OK", "Allow");
    if (acceptPos && (xml.toLowerCase().includes("account") || xml.toLowerCase().includes("permission") || xml.toLowerCase().includes("accept"))) {
      await _adbTap(adb, serial, acceptPos.x, acceptPos.y);
      steps.push("Accepted permissions dialog");
    }

    steps.push("Installation started — Instagram is downloading. This takes 1–2 minutes.");
    return { ok: true, steps };
  } catch (e: any) {
    return { ok: false, steps, error: e?.message ?? "Failed" };
  }
}

export async function findInstagramNotificationsIcon(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const live = await findButtonByLabel(serial, "Activity").catch(() => null);
  if (!live) onLog?.("[notifications] live Activity node not found — skipping notifications tap");
  return live;
}

/**
 * Confirm that the current Instagram surface is the notifications/activity
 * page.  This is intentionally a separate check from finding a notification
 * row: a feed story avatar can look like a row candidate, and an empty
 * notifications page has no row to find.
 */
export async function isInstagramNotificationsScreen(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;

  const { w, h } = _getScreenSize(xml);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    const text = attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "";
    const contentDesc = attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "";
    const resourceId = attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "";
    const labels = [text, contentDesc].filter(Boolean);
    if (x2 <= x1 || y2 <= y1 || x1 >= w || y1 >= h) continue;

    // The title is the strongest signal. Restrict it to the header region so
    // an unrelated notification sentence lower in a feed cannot qualify.
    if (y1 <= h * 0.25 && labels.some((label) =>
      /^(?:notifications?|activity|updates?)(?:\s*,.*)?$/i.test(label.trim())
    )) {
      return true;
    }

    // Some Instagram builds expose the title only through an obfuscated
    // resource id. These ids are accepted only in the upper portion of the
    // current hierarchy, never from a generic clickable node.
    if (y1 <= h * 0.25 && /(?:activity[_-]?feed|notification[_-]?feed|notifications?)/i.test(resourceId)) {
      return true;
    }

  }
  return false;
}

/**
 * Confirm that an Instagram surface currently exposes a live upper-left
 * Back/Close control.  Callers still dispatch the calibrated settingsBack
 * coordinate; this only prevents that coordinate from landing on Home's
 * create (+) button when the expected detail page has already disappeared.
 */
export async function isInstagramBackSurfaceOpen(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return false;

  const { w, h } = _getScreenSize(xml);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    const text = attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "";
    const contentDesc = attrs.match(/content-desc="([^"]*)"/i)?.[1] ?? "";
    const resourceId = attrs.match(/resource-id="([^"]*)"/i)?.[1] ?? "";
    const labels = [text, contentDesc].filter(Boolean);
    const isBackLabel = labels.some((label) =>
      /^(?:back|close|navigate up)(?:\s*,.*)?$/i.test(label.trim())
    );
    const isBackResource = /(?:back|close|navigate[_-]?up|up_button)/i.test(resourceId);
    const isClickable = /clickable="true"/i.test(attrs);
    const isUpperLeft = x1 <= w * 0.20 && y1 <= h * 0.20;
    if (isUpperLeft && (isBackLabel || (isBackResource && isClickable))) {
      return true;
    }
  }
  return false;
}

/**
 * Find the Instagram Profile tab (person icon, rightmost bottom-nav item).
 * Tries resource IDs and the "Profile" content-desc label.
 */
export async function findInstagramProfileTab(serial: string): Promise<{ x: number; y: number } | null> {
  // Use the same live XML lookup used by account switching. Do not guess a
  // coordinate from screen dimensions: mirror letterboxing and Instagram
  // layout variants can put the actual control elsewhere.
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const byResource = _findBottomProfileResource(xml);
  if (byResource) return byResource;
  const byLabel = _findBottomProfileLabel(xml);
  if (byLabel) return byLabel;
  const { w, h } = _getScreenSize(xml);
  if (!w || !h) return null;
  const candidates: { x: number; y: number }[] = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds || !/clickable="true"/i.test(attrs)) continue;
    const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
    const x = Math.round((x1 + x2) / 2);
    const y = Math.round((y1 + y2) / 2);
    if (y >= Math.round(h * 0.82) && x >= Math.round(w * 0.72)) candidates.push({ x, y });
  }
  candidates.sort((a, b) => a.x - b.x || a.y - b.y);
  return candidates.at(-1) ?? null;
  /*
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const { w: xmlW, h: xmlH } = _getScreenSize(xml);
  // ── Strategy 1: content-desc prefix match.
  // Use "Profil" (not "Profile") so this also matches the Indonesian locale
  // where Instagram renders the tab as content-desc="Profil" (no trailing 'e').
  // "Profil" is a prefix of "Profile", "Profil", "Profilo" (IT), etc.
  //
  // IMPORTANT: scan ALL matches and keep only those whose y-centre is in the
  // bottom-nav band (> 85 % of screen height). Instagram's story tray and feed
  // posts carry "Profile picture" / user-avatar nodes at the TOP of the
  // accessibility tree that also match "Profil" — a simple first-match returns
  // those top-of-screen coordinates and taps the wrong element.
  {
    const s1Re = /content-desc="Profil[^"]*"[^>]*bounds="(\[[^\]]+\]\[[^\]]+\])"/gi;
    const botMin = Math.round(xmlH * 0.85);
    const hits: { x: number; y: number }[] = [];
    let s1m: RegExpExecArray | null;
    while ((s1m = s1Re.exec(xml)) !== null) {
      const c = _parseCenter(s1m[1]);
      if (c && c.y > botMin) hits.push(c);
    }
    if (hits.length > 0) {
      hits.sort((a, b) => a.x - b.x);
      return hits[hits.length - 1]; // rightmost in bottom-nav band = Profile tab
    }
  }
  // ── Strategy 2: known resource-ids — :id/profile_tab confirmed on this device (node [96]).
  const byId = _findBottomProfileResource(xml);
  if (byId) return byId;
  // ── Strategy 2b: unlabeled bottom-right profile avatar.
  // Some Xiaomi/Instagram combinations expose the avatar as a plain ImageView
  // with no content-desc/resource-id and mark only its parent navigation item
  // clickable.  Do not guess a screen coordinate: use the live accessibility
  // node bounds, require the node to be in the bottom-nav/right-edge region,
  // and require avatar-sized bounds so feed media/action nodes cannot match.
  {
    const rightMin = Math.round(xmlW * 0.82);
    const bottomMin = Math.round(xmlH * 0.86);
    const avatarCandidates: { x: number; y: number; area: number }[] = [];
    const avatarRe = /<node\s([^>]+?)\s*\/?>/g;
    let am: RegExpExecArray | null;
    while ((am = avatarRe.exec(xml)) !== null) {
      const attrs = am[1];
      const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bm) continue;
      const x1 = Number(bm[1]), y1 = Number(bm[2]);
      const x2 = Number(bm[3]), y2 = Number(bm[4]);
      const w = x2 - x1, h = y2 - y1;
      const cx = Math.round((x1 + x2) / 2);
      const cy = Math.round((y1 + y2) / 2);
      if (cx < rightMin || cy < bottomMin) continue;
      if (w < 24 || h < 24 || w > 140 || h > 140) continue;
      if (Math.max(w, h) / Math.max(1, Math.min(w, h)) > 1.8) continue;
      const className = attrs.match(/class="([^"]*)"/i)?.[1] ?? "";
      if (!/(ImageView|View|Layout|Button)/i.test(className)) continue;
      avatarCandidates.push({ x: cx, y: cy, area: w * h });
    }
    if (avatarCandidates.length > 0) {
      avatarCandidates.sort((a, b) => b.x - a.x || a.y - b.y || a.area - b.area);
      const avatar = avatarCandidates[0];
      onLog?.(`  ↳ Profile tab found via unlabeled bottom-right avatar node at (${avatar.x},${avatar.y})`);
      return { x: avatar.x, y: avatar.y };
    }
  }
  // ── Strategy 2c: clickable navigation container around an unlabeled icon.
  // On some builds the avatar ImageView is not clickable and has no semantic
  // attributes, while its bottom-nav parent is the actionable node. Use that
  // parent's live bounds rather than inventing a screen coordinate.
  {
    const rightMin = Math.round(xmlW * 0.75);
    const bottomMin = Math.round(xmlH * 0.82);
    const candidates: { x: number; y: number; area: number }[] = [];
    const containerRe = /<node\s([^>]+?)\s*\/?>/g;
    let cm: RegExpExecArray | null;
    while ((cm = containerRe.exec(xml)) !== null) {
      const attrs = cm[1];
      const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bm) continue;
      const x1 = Number(bm[1]), y1 = Number(bm[2]);
      const x2 = Number(bm[3]), y2 = Number(bm[4]);
      const w = x2 - x1, h = y2 - y1;
      const cx = Math.round((x1 + x2) / 2);
      const cy = Math.round((y1 + y2) / 2);
      if (cx < rightMin || cy < bottomMin) continue;
      if (w < 40 || h < 40 || w > 320 || h > 320) continue;
      if (w / Math.max(1, h) > 2.8 || h / Math.max(1, w) > 2.8) continue;
      candidates.push({ x: cx, y: cy, area: w * h });
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.x - a.x || a.area - b.area);
      const container = candidates[0];
      onLog?.(`  ↳ Profile tab found via clickable bottom-right navigation node at (${container.x},${container.y})`);
      return { x: container.x, y: container.y };
    }
  }
  // ── Strategy 3: positional fallback.
  // Collect clickable nodes in the bottom-nav band (y > 88 % of screen height),
  // deduplicate, sort left-to-right, return the RIGHTMOST — the Profile tab is
  // always the 5th/rightmost of Instagram's 5 bottom-nav tabs.
  //
  // GUARDS against false positives:
  //  a) Require ≥ 4 candidates — a real nav bar has 4-5 tabs; if we see fewer
  //     the phone is probably showing a full-screen Reels/story view whose action
  //     icons (Like, Comment, Send) sit at the same y-band but are too few.
  //  b) Require candidates span > 55 % of screen width — Instagram's nav tabs
  //     spread across the full card width, while Reels action icons are all
  //     clustered on the right edge and fail this check.
  // (xmlW / xmlH already parsed above for Strategy 1)
  const botMin = Math.round(xmlH * 0.88);
  const raw: { x: number; y: number }[] = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let nm: RegExpExecArray | null;
  while ((nm = nodeRe.exec(xml)) !== null) {
    const attrs = nm[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
    if (cy < botMin) continue;
    raw.push({ x: Math.round((Number(bm[1]) + Number(bm[3])) / 2), y: cy });
  }
  const deduped = raw.filter((n, i, arr) =>
    arr.findIndex(o => Math.abs(o.x - n.x) < 40 && Math.abs(o.y - n.y) < 40) === i,
  );
  if (deduped.length < 4) return null; // guard (a): too few nodes → not a nav bar
  deduped.sort((a, b) => a.x - b.x);
  const spanW = deduped[deduped.length - 1].x - deduped[0].x;
  if (spanW < xmlW * 0.55) return null; // guard (b): too narrow → action-icon cluster, not nav bar
  return deduped[deduped.length - 1]; // rightmost = Profile tab
  */
}

/**
 * Resolve resource-id profile-tab nodes only when they are physically in the
 * bottom navigation band. Instagram reuses avatar/profile resource IDs in
 * the story tray and feed, so an ID-only lookup can return the top-left story
 * avatar instead of the bottom-right navigation tab.
 */
function _findBottomProfileResource(xml: string): { x: number; y: number } | null {
  const { h: xmlH } = _getScreenSize(xml);
  const bottomMin = Math.round(xmlH * 0.82);
  const wanted = /(?:profile_tab|\/profile|tab_profile|nav_profile|bottom_tab_profile|avatar_tab)$/i;
  const re = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]+)"/i)?.[1] ?? "";
    if (!wanted.test(rid)) continue;
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x = (Number(bm[1]) + Number(bm[3])) / 2;
    const y = (Number(bm[2]) + Number(bm[4])) / 2;
    if (y >= bottomMin) return { x: Math.round(x), y: Math.round(y) };
  }
  return null;
}

function _findBottomProfileLabel(xml: string): { x: number; y: number } | null {
  const { h: xmlH } = _getScreenSize(xml);
  const bottomMin = Math.round(xmlH * 0.82);
  const re = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const label = attrs.match(/(?:content-desc|text)="([^"]*)"/i)?.[1] ?? "";
    if (!/^profil(e|o)?$/i.test(label.trim())) continue;
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x = (Number(bm[1]) + Number(bm[3])) / 2;
    const y = (Number(bm[2]) + Number(bm[4])) / 2;
    if (y >= bottomMin) return { x: Math.round(x), y: Math.round(y) };
  }
  return null;
}

/**
 * Reels resource IDs are also reused by profile/content tabs on some
 * Instagram builds. Only accept a matching node when its center is in the
 * bottom navigation band; a node in a profile's middle tab row is not the
 * Reels navigation control.
 */
function _findBottomReelsResource(xml: string): { x: number; y: number } | null {
  const { h: xmlH } = _getScreenSize(xml);
  const bottomMin = Math.round(xmlH * 0.82);
  const wanted = /(?:clips_tab|reels_tab|tab_clips|nav_clips|clips_tab_icon_view|reels_icon|clips_icon)$/i;
  const re = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const rid = attrs.match(/resource-id="([^"]+)"/i)?.[1] ?? "";
    if (!wanted.test(rid)) continue;
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x = (Number(bm[1]) + Number(bm[3])) / 2;
    const y = (Number(bm[2]) + Number(bm[4])) / 2;
    if (y >= bottomMin) return { x: Math.round(x), y: Math.round(y) };
  }
  return null;
}

function _findBottomReelsLabel(xml: string): { x: number; y: number } | null {
  const { h: xmlH } = _getScreenSize(xml);
  const bottomMin = Math.round(xmlH * 0.82);
  const re = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1];
    const label = attrs.match(/(?:content-desc|text)="([^"]*)"/i)?.[1] ?? "";
    if (!/^reels?$/i.test(label.trim())) continue;
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x = (Number(bm[1]) + Number(bm[3])) / 2;
    const y = (Number(bm[2]) + Number(bm[4])) / 2;
    if (y >= bottomMin) return { x: Math.round(x), y: Math.round(y) };
  }
  return null;
}

/**
 * Find the Instagram profile-page "Options" hamburger button (three lines, top-right).
 * Confirmed UIAutomator node: ImageView content-desc="Options" at ~(992,181) on this farm.
 *
 * Strategy 1: content-desc="Options" anywhere in the top header area (y < 15 % of height).
 * Strategy 2: Rightmost clickable ImageView in the top header strip (x > 80 % width, y < 15 %).
 */
export async function findInstagramProfileOptionsButton(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const { w: xmlW, h: xmlH } = _getScreenSize(xml);
  const topThresh = Math.round(xmlH * 0.15);
  // ── Strategy 1: content-desc exact "Options" in header area.
  {
    const s1Re = /content-desc="Options"[^>]*bounds="(\[[^\]]+\]\[[^\]]+\])"/gi;
    let s1m: RegExpExecArray | null;
    while ((s1m = s1Re.exec(xml)) !== null) {
      const c = _parseCenter(s1m[1]);
      if (c && c.y < topThresh) return c;
    }
  }
  // ── Strategy 2: positional fallback — rightmost clickable node in top-right header strip.
  const rightMin = Math.round(xmlW * 0.80);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  let best: { x: number; y: number } | null = null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const cx = Math.round((Number(bm[1]) + Number(bm[3])) / 2);
    const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
    if (cx > rightMin && cy < topThresh) {
      if (!best || cx > best.x) best = { x: cx, y: cy };
    }
  }
  return best;
}

/**
 * Find one safe, top-level row on Instagram's "Settings and activity" page.
 *
 * This deliberately returns only a single validated row. The random-settings
 * flow must never guess at a coordinate or tap a second-level setting after
 * the first tap, because a second navigation tap can leave the flow in an
 * unexpected screen on different Instagram builds.
 */
export async function findInstagramSettingsRow(
  serial: string,
): Promise<{ x: number; y: number; label: string } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const { w, h } = _getScreenSize(xml);
  const top = Math.round(h * 0.10);
  const bottom = Math.round(h * 0.88);
  const knownLabels = [
    "Your activity",
    "Notifications",
    "Time spent",
    "Privacy",
    "Supervision",
    "Saved",
    "Close Friends",
    "Favorites",
    "Muted",
    "Blocked",
    "Security",
    "Ads",
    "Account",
    "Help",
    "About",
  ];
  // Instagram uses both spellings across builds. Accounts Centre/Center is
  // the header card, not a settings row; without this exclusion its label
  // contains "Account" and can be misclassified as the Account row below it.
  const excluded = /^(Settings and activity|Search|Your account|Meta|How you use Instagram|Your insights and tools|Accounts? Cent(?:er|re)|Log out|Add account|Switch account|Meta Verified)$/i;
  const candidates: Array<{ x: number; y: number; label: string }> = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    const width = x2 - x1;
    const height = y2 - y1;
    const x = Math.round((x1 + x2) / 2);
    const y = Math.round((y1 + y2) / 2);
    if (y < top || y > bottom || width < w * 0.60 || height < 32 || height > 220) continue;

    const text = attrs.match(/\btext="([^"]*)"/)?.[1] ?? "";
    const desc = attrs.match(/\bcontent-desc="([^"]*)"/)?.[1] ?? "";
    const label = text || desc;
    const clickable = /\bclickable="true"/i.test(attrs);
    const className = attrs.match(/\bclass="([^"]*)"/i)?.[1] ?? "";
    // Section headings are exposed as wide text nodes but are not interactive.
    // Requiring an interactive accessibility node prevents "Your account",
    // "How you use Instagram", and similar headings from being selected even
    // when a build gives them row-sized bounds.
    if (!label || !clickable || /EditText/i.test(className) || excluded.test(label.trim()) ||
        /^Manage your connected experiences\b/i.test(label)) continue;
    const known = knownLabels.find(candidate => label.toLowerCase().includes(candidate.toLowerCase()));
    if (!known && !/^[A-Za-z][A-Za-z '&·.-]{2,48}$/.test(label)) continue;
    candidates.push({ x, y, label: known ?? label });
  }

  // Collapse parent/child duplicates from the same row before choosing one.
  const deduped = candidates.filter((candidate, index, all) =>
    all.findIndex(other =>
      Math.abs(other.x - candidate.x) < 45 &&
      Math.abs(other.y - candidate.y) < 45,
    ) === index,
  );
  if (deduped.length === 0) return null;
  return deduped[Math.floor(Math.random() * deduped.length)];
}

/**
 * Confirm that a settings-row tap opened the selected row's detail surface.
 *
 * A coordinate tap succeeding at the input layer is not enough: on the farm,
 * the tap can land on the Settings and activity list without navigating. The
 * list has a stable "Settings and activity" heading; a detail surface should
 * remove that heading and retain the selected label as its title/content. The
 * selected-label check also prevents a stray tap from opening Instagram's
 * Create sheet from being mistaken for a successful settings visit.
 */
export async function confirmInstagramSettingsRowOpened(
  serial: string,
  selectedLabel: string,
): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) {
    logger.warn({ serial, selectedLabel }, "[jitter-visit-settings] confirmation dump empty");
    return false;
  }

  const hasSettingsHeading =
    /\btext="Settings and activity"/i.test(xml) ||
    /\bcontent-desc="Settings and activity"/i.test(xml);
  if (hasSettingsHeading) {
    logger.warn({ serial, selectedLabel }, "[jitter-visit-settings] row tap did not leave Settings and activity");
    return false;
  }

  const decodeXmlText = (value: string) => value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
  const wanted = decodeXmlText(selectedLabel).trim().toLowerCase();
  const hasSelectedLabel = [...xml.matchAll(/\b(?:text|content-desc)="([^"]*)"/gi)]
    .some(match => decodeXmlText(match[1] ?? "").trim().toLowerCase() === wanted);
  if (!hasSelectedLabel) {
    logger.warn({ serial, selectedLabel }, "[jitter-visit-settings] row tap left no selected-setting marker");
    return false;
  }

  return true;
}


/**
 * Find the "Saved" row on Instagram's Settings and activity page.
 * Confirmed UIAutomator node: View content-desc="Saved" at ~(540,1033) on this farm.
 *
 * Strategy 1: content-desc="Saved" (any y position on the page).
 * Strategy 2: TextView text="Saved" (some IG builds use text not content-desc).
 */
export async function findInstagramSavedRow(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  // ── Strategy 1: content-desc="Saved".
  const byDesc = _findElem(xml, "Saved");
  if (byDesc) return byDesc;
  // ── Strategy 2: text="Saved" in a TextView node.
  {
    const s2Re = /text="Saved"[^>]*bounds="(\[[^\]]+\]\[[^\]]+\])"/gi;
    let s2m: RegExpExecArray | null;
    while ((s2m = s2Re.exec(xml)) !== null) {
      const c = _parseCenter(s2m[1]);
      if (c) return c;
    }
  }
  return null;
}

/**
 * Find the Instagram Direct Messages tab (paper-plane icon, bottom-nav centre-right).
 * Tries resource IDs and content-desc labels first; falls back to a positional
 * scan of clickable nodes in the bottom-nav band at ~60–75 % of screen width.
 */
export async function findInstagramDmTab(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const { w: xmlW, h: xmlH } = _getScreenSize(xml);
  // ── Strategy 1: content-desc match for DM / Messenger / Direct.
  {
    const s1Re = /content-desc="(?:Direct|Messenger|Chats?|Messages?|DM)[^"]*"[^>]*bounds="(\[[^\]]+\]\[[^\]]+\])"/gi;
    const botMin = Math.round(xmlH * 0.85);
    let s1m: RegExpExecArray | null;
    while ((s1m = s1Re.exec(xml)) !== null) {
      const c = _parseCenter(s1m[1]);
      if (c && c.y > botMin) return c;
    }
  }
  // ── Strategy 2: known resource-ids.
  const byId = _findByResId(xml,
    ":id/direct_inbox", ":id/direct_tab", ":id/messenger_tab",
    ":id/nav_direct", ":id/bottom_tab_direct", ":id/tab_direct");
  if (byId) return byId;
  // ── Strategy 3: positional fallback.
  // Instagram's bottom nav has 5 tabs: Home, Search, Reels, Shop/+, Profile.
  // The DM paper-plane is NOT in the bottom nav — it lives in the top-right
  // header of the home feed. We cannot rely on a bottom-nav positional scan.
  // Instead look for a clickable node in the TOP-RIGHT quadrant (x > 75% of
  // width, y < 15% of height) that is NOT the notifications bell
  // (which is further right). The DM icon is typically the leftmost of the
  // two top-right header icons on this device layout.
  const rightMin = Math.round(xmlW * 0.60);
  const rightMax = Math.round(xmlW * 0.82);
  const topThresh = Math.round(xmlH * 0.15);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  const candidates: { x: number; y: number }[] = [];
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const cx = Math.round((Number(bm[1]) + Number(bm[3])) / 2);
    const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
    if (cx >= rightMin && cx <= rightMax && cy < topThresh) {
      candidates.push({ x: cx, y: cy });
    }
  }
  if (candidates.length > 0) {
    // Return leftmost candidate in the zone — the DM icon sits to the left
    // of the notifications bell in Instagram's header layout.
    candidates.sort((a, b) => a.x - b.x);
    return candidates[0];
  }
  return null;
}

/**
 * Find any visible inbox row to tap.
 *
 * Check Inbox intentionally does not inspect sender names, message text,
 * content-desc, resource IDs, or clickable flags. Instagram exposes several
 * different row hierarchies across builds, and this tool only needs one
 * generic row coordinate before pressing Back.
 */
export async function findDmConversationItem(serial: string): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  const { w, h } = _getScreenSize(xml);
  const topSkip = Math.round(h * 0.12); // skip the fixed inbox/header controls
  const botSkip = Math.round(h * 0.88); // skip the bottom navigation
  const minRowH = Math.max(24, Math.round(h * 0.025));
  const maxRowH = Math.round(h * 0.24);
  const minRowW = Math.round(w * 0.35);
  const candidates: Array<{ x: number; y: number; area: number }> = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x1 = Number(bm[1]), y1 = Number(bm[2]), x2 = Number(bm[3]), y2 = Number(bm[4]);
    const rowW = x2 - x1;
    const rowH = y2 - y1;
    if (rowW < minRowW || rowH < minRowH || rowH > maxRowH) continue;
    if (y1 < topSkip || y2 > botSkip) continue;
    candidates.push({
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
      area: rowW * rowH,
    });
  }
  if (candidates.length === 0) return null;
  // Prefer the largest row-like node at each vertical position so nested
  // accessibility children do not create dozens of duplicate tap choices.
  candidates.sort((a, b) => a.y - b.y || b.area - a.area);
  const rows: Array<{ x: number; y: number; area: number }> = [];
  const rowMergeGap = Math.max(minRowH, Math.round(h * 0.035));
  for (const candidate of candidates) {
    const existing = rows.find(row => Math.abs(row.y - candidate.y) <= rowMergeGap);
    if (!existing) {
      rows.push(candidate);
    } else if (candidate.area > existing.area) {
      existing.x = candidate.x;
      existing.y = candidate.y;
      existing.area = candidate.area;
    }
  }
  if (rows.length === 0) return null;
  return rows[Math.floor(Math.random() * rows.length)];
}

/**
 * Find the text area of a random notification on Instagram's notifications
 * page. The avatar is a separate left-column control: tapping it opens the
 * notifying user's profile/story and can take the flow away from the
 * notification action. The notification body text is the safe target because
 * its parent row handles the notification navigation while avoiding the
 * profile-picture affordance.
 */
export async function findRandomNotificationItem(
  serial: string,
  onLog?: (message: string) => void,
): Promise<{ x: number; y: number; isComment: boolean } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) return null;
  // Use the same live hierarchy coordinate space as the node bounds. The
  // physical display can include a navigation bar that UIAutomator excludes;
  // mixing wm size with XML bounds shifts the bottom cutoff and makes the
  // selector inspect the wrong part of the page.
  const { w, h } = _getScreenSize(xml);
  const topSkip = Math.round(h * 0.10); // skip the fixed header row ("Notifications")
  const botSkip = Math.round(h * 0.92); // skip the bottom nav bar
  const rowMergeGap = Math.round(h * 0.035);
  const excludedLabels = /^(?:follow|following|requested|message|remove|delete|notifications?|filter|more|close|dismiss|like|comment|share)$/i;
  const excludedInformationalRows = [
    /you['’]re\s+all\s+caught\s+up/i,
    /your\s+weekly\s+recap\s+is\s+ready/i,
  ];
  // Login-security alerts describe unfamiliar devices and must never be
  // opened by Random Actions. Instagram uses both US and UK spellings.
  const excludedUnrecognizedDeviceRows = /\bunrecogn(?:ized|ised)\b/i;
  // Instagram can show a Threads cross-promotion inside Notifications.
  // Tapping that row launches the separate Threads app, not an Instagram
  // notification detail. Reject the whole grouped row, including when only
  // one of several UIAutomator text nodes contains the marker.
  const excludedThreadsRows = /\bthreads?\b/i;
  const visibleNodes: Array<{
    x1: number; y1: number; x2: number; y2: number;
    text: string; contentDesc: string; resourceId: string; clickable: boolean;
  }> = [];
  const excludedControls: string[] = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = nodeRe.exec(xml)) !== null) {
    const attrs = m[1];
    const bm = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bm) continue;
    const x1 = Number(bm[1]); const y1 = Number(bm[2]);
    const x2 = Number(bm[3]); const y2 = Number(bm[4]);
    if (x2 <= x1 || y2 <= y1) continue;
    const text = attrs.match(/\btext="([^"]*)"/i)?.[1]?.trim() ?? "";
    const contentDesc = attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1]?.trim() ?? "";
    const resourceId = attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    if (y2 <= topSkip || y1 >= botSkip) continue;
    visibleNodes.push({
      x1, y1, x2, y2, text, contentDesc, resourceId,
      clickable: /clickable="true"/i.test(attrs),
    });
  }

  // Prefer live avatar/image bounds when Instagram exposes them. This keeps
  // the body target immediately to the right of the actual avatar column
  // instead of assuming that the body always starts at one quarter of the
  // screen. If this build hides avatar semantics, use a conservative
  // left-side guard only as a fallback.
  const avatarRight = visibleNodes
    .filter(node =>
      node.x2 - node.x1 < w * 0.40 &&
      /(?:profile\s*picture|avatar|profile[_-]?image|notification[_-]?.*(?:image|photo))/i
        .test(`${node.text} ${node.contentDesc} ${node.resourceId}`),
    )
    .reduce((right, node) => Math.max(right, node.x2), 0);
  const bodyMinX = avatarRight > 0 ? avatarRight : Math.round(w * 0.12);

  // Follow/Message/Remove controls are the right-side action column. Their
  // live left edge is a safer boundary than a fixed screen percentage.
  const actionColumnLeft = visibleNodes
    .filter(node =>
      [node.text, node.contentDesc].some(label =>
        /^(?:follow|following|requested|message|remove|delete)$/i.test(label),
      ) ||
      /(?:follow|message|remove|delete)(?:[_-]?(?:button|action|control))?/i.test(node.resourceId),
    )
    .reduce((left, node) => Math.min(left, node.x1), w);

  const candidates: Array<{
    x: number;
    y: number;
    x1: number;
    x2: number;
    y1: number;
    y2: number;
    text: string;
    contentDesc: string;
    resourceId: string;
    clickable: boolean;
    score: number;
  }> = [];
  for (const node of visibleNodes) {
    const { x1, y1, x2, y2, text, contentDesc, resourceId, clickable } = node;
    const label = text || contentDesc;
    const cx = Math.round((x1 + x2) / 2);
    const cy = Math.round((y1 + y2) / 2);
    if (x1 < bodyMinX || cx >= actionColumnLeft) continue;
    if (!label || excludedLabels.test(label)) continue;
    if (/^(?:@?[\w.]{2,40})$/.test(label) && !/\s/.test(label)) continue;
    if (/profile\s*picture|avatar|story\s+of/i.test(label)) continue;

    if (/(?:follow|remove|dismiss|close|overflow|more|like|comment|share)/i.test(resourceId)) {
      excludedControls.push(
        `${resourceId || "no-resource-id"} bounds=[${x1},${y1}][${x2},${y2}] ` +
        `text=${JSON.stringify(text)} contentDesc=${JSON.stringify(contentDesc)} clickable=${clickable}`,
      );
      continue;
    }

    // Prefer a notification sentence/action over a standalone username or
    // timestamp. Longer text is normally the body node on this screen.
    let score = Math.min(text.length, 140);
    if (/\b(?:liked|likes|commented|mentioned|started following|requested|shared|posted|replied|tagged|your|story|reel|photo|video)\b/i.test(label)) {
      score += 80;
    }
    if (/\b(?:\d+\s*(?:m|h|d|w)|just now|yesterday)\b/i.test(label)) {
      score -= 45;
    }
    candidates.push({ x: cx, y: cy, x1, x2, y1, y2, text: label, contentDesc, resourceId, clickable, score });
  }
  onLog?.(
    `[notifications] row scan bounds=${w}x${h} bodyMinX=${bodyMinX} ` +
    `actionColumnLeft=${actionColumnLeft === w ? "none" : actionColumnLeft} ` +
    `visibleNodes=${visibleNodes.length} candidates=${candidates.length} ` +
    `excludedControls=${excludedControls.length}`,
  );
  if (excludedControls.length) {
    onLog?.(`[notifications] excluded controls: ${excludedControls.slice(0, 12).join(" | ")}`);
  }
  if (!candidates.length) {
    onLog?.("[notifications] no notification body candidates survived the live bounds/identity filters");
    return null;
  }

  // UIAutomator often exposes the same notification as several text nodes.
  // Collapse nearby nodes into rows, then choose the strongest body-text node
  // in each row so a username/timestamp cannot win just because it is closer
  // to the avatar.
  candidates.sort((a, b) => a.y - b.y);
  const rows: typeof candidates[] = [];
  for (const candidate of candidates) {
    const row = rows[rows.length - 1];
    if (row && candidate.y - row[row.length - 1].y <= rowMergeGap) {
      row.push(candidate);
    } else {
      rows.push([candidate]);
    }
  }
  const rowMatchesPattern = (row: typeof candidates, pattern: RegExp) =>
    row.some(candidate => pattern.test(`${candidate.text} ${candidate.contentDesc}`));
  const commentNotificationPattern = /\b(?:comment(?:ed|s?)?|repl(?:ied|y|ies))\b/i;
  const rowCandidates = rows
    .filter(row =>
      !excludedInformationalRows.some(pattern => rowMatchesPattern(row, pattern)) &&
      !rowMatchesPattern(row, excludedThreadsRows) &&
      !rowMatchesPattern(row, excludedUnrecognizedDeviceRows),
    )
    .map(row => {
      const selected = row.sort((a, b) => b.score - a.score || (b.x2 - b.x1) - (a.x2 - a.x1))[0];
      return {
        ...selected,
        isComment: row.some(candidate =>
          commentNotificationPattern.test(`${candidate.text} ${candidate.contentDesc}`),
        ),
      };
    })
    .filter(Boolean);
  const excludedThreadsCount = rows.filter(row =>
    rowMatchesPattern(row, excludedThreadsRows),
  ).length;
  if (excludedThreadsCount > 0) {
    onLog?.(`[notifications] excluded ${excludedThreadsCount} row(s) containing Thread/Threads`);
  }
  const excludedUnrecognizedDeviceCount = rows.filter(row =>
    rowMatchesPattern(row, excludedUnrecognizedDeviceRows),
  ).length;
  if (excludedUnrecognizedDeviceCount > 0) {
    onLog?.(`[notifications] excluded ${excludedUnrecognizedDeviceCount} unrecognized-device login alert row(s)`);
  }
  if (!rowCandidates.length) return null;

  const selected = rowCandidates[Math.floor(Math.random() * rowCandidates.length)];
  onLog?.(
    `[notifications] candidates: ${rowCandidates.slice(0, 12).map(candidate =>
      `bounds=[${candidate.x1},${candidate.y1}][${candidate.x2},${candidate.y2}] ` +
      `text=${JSON.stringify(candidate.text)} contentDesc=${JSON.stringify(candidate.contentDesc)} ` +
      `resourceId=${JSON.stringify(candidate.resourceId)} clickable=${candidate.clickable} ` +
      `tap=(${candidate.x},${candidate.y})`,
    ).join(" | ")}`,
  );
  onLog?.(
    `[notifications] selected text=${JSON.stringify(selected.text)} ` +
    `type=${selected.isComment ? "comment" : "other"} ` +
    `bounds=[${selected.x1},${selected.y1}][${selected.x2},${selected.y2}] ` +
    `tap=(${selected.x},${selected.y})`,
  );
  return { x: selected.x, y: selected.y, isComment: selected.isComment };
}

/**
 * Find the Instagram Search tab (magnifying-glass icon) in the bottom nav.
 * Returns the tap coordinates or null if not found.
 *
 * This detector must never infer Search from horizontal position. Reels and
 * Search are adjacent on some Instagram layouts, so selecting an index from
 * the bottom-nav row can send Follow into Reels.
 */
/**
 * Detects whether Instagram (or any foreground app) is running inside a MIUI
 * floating window rather than fullscreen. A floating window is smaller than
 * the real device screen — UIAutomator's dump reports the window's own bounds
 * as the root, which will be noticeably shorter than the real display height.
 *
 * Root cause (confirmed 15 Jul 2026): when Instagram is in a floating window
 * the ui-dump root bounds height is ~1709 instead of the real 2460 px, so
 * _getScreenSize(xml) returns the wrong height. This shifts the bottom-nav
 * cutoff (botMin = h * 0.88) to a position that no longer corresponds to
 * where the bottom navigation bar actually sits, making findInstagramSearchTab
 * find 0 nodes and return null every time — even though Instagram's own layout
 * and code are completely unchanged. The fix is to detect the mismatch before
 * entering the search-tab / per-user follow loop, and recover by relaunching
 * Instagram fullscreen before proceeding.
 *
 * Returns the detected window height (from ui dump), the real device height
 * (from adb wm size), and whether a floating-window mismatch was found.
 */
export async function detectFloatingWindow(
  serial: string,
): Promise<{ floating: boolean; windowH: number; deviceH: number; windowW: number; deviceW: number }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { w: deviceW, h: deviceH } = getScreenSize(serial);
  const xml = await _uiDump(adb, serial).catch(() => null);
  if (!xml) return { floating: false, windowH: deviceH, deviceH, windowW: deviceW, deviceW };
  const xmlSize = _getScreenSizeFromXml(xml);
  if (!xmlSize) {
    return { floating: false, windowH: deviceH, deviceH, windowW: deviceW, deviceW };
  }
  const { w: windowW, h: windowH } = xmlSize;
  // Use 0.88 threshold — a floating window is typically 60–80 % of screen height;
  // 12 % headroom avoids false-positives from status-bar / notch differences.
  const floating = windowH < deviceH * 0.88 || windowW < deviceW * 0.88;
  return { floating, windowH, deviceH, windowW, deviceW };
}

export async function findInstagramSearchTab(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const xml = await _uiDump(adb, serial);
  if (!xml) return null;
  const { h: screenH } = getScreenSize(serial);
  const bottomNavMinY = Math.round(screenH * 0.80);
  const wantedIds = [":id/search", ":id/tab_search", ":id/nav_search", ":id/bottom_tab_search"]
    .map(id => id.replace(/^:id\//, "").toLowerCase());

  // Resource IDs are not sufficient on their own: Instagram can expose the
  // top Explore search field with the same generic "search" ID. Validate the
  // candidate's own bounds before accepting it as the bottom navigation tab.
  for (const node of xml.match(/<node\b[^>]*>/gi) ?? []) {
    const resourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1]?.toLowerCase() ?? "";
    if (!resourceId || !wantedIds.some(id => resourceId.includes(id))) continue;
    const bounds = node.match(/\bbounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]);
    const y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]);
    const y2 = Number(bounds[4]);
    if (y2 < bottomNavMinY) continue;
    const result = { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
    onLog?.(`Follow: Search tab resource node validated in bottom nav "${resourceId}" at (${result.x}, ${result.y})`);
    return result;
  }

  // Do not use the generic _findElem() fallback here. On Explore, the first
  // matching "Search" node is commonly the large top EditText search field,
  // not the bottom navigation tab. Tapping it immediately opens the keyboard
  // and makes View Explore appear to navigate correctly before entering the
  // wrong interaction state.
  const nodeRe = /<node\b[^>]*>/gi;
  let nodeMatch: RegExpExecArray | null;
  while ((nodeMatch = nodeRe.exec(xml)) !== null) {
    const node = nodeMatch[0];
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const y1 = Number(bounds[2]);
    const y2 = Number(bounds[4]);
    if (y2 < bottomNavMinY) continue;
    const resourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    const contentDesc = node.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "";
    const label = `${resourceId} ${contentDesc}`;
    if (!/(?:search|explore)/i.test(label)) continue;
    if (!/(?:search|explore)/i.test(contentDesc) &&
        !/(?:search|tab_search|nav_search|bottom_tab_search)/i.test(resourceId)) continue;
    const x1 = Number(bounds[1]);
    const x2 = Number(bounds[3]);
    const result = { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
    onLog?.(`Follow: Search tab bottom-nav node "${resourceId}" "${contentDesc}" at (${result.x}, ${result.y})`);
    return result;
  }

  // Unlabeled bottom-nav nodes are intentionally not enough. Their horizontal
  // order is not stable: on the failing layout the second node is Reels, not
  // Search. Wait for a semantic Search node/resource-id instead of guessing.
  onLog?.(
    "Follow: Search tab semantic node not found — refusing positional/pixel fallback",
  );
  return null;
}

/**
 * Find the Instagram search input bar (after tapping the Search tab).
 * Returns the tap coordinates or null if not found.
 *
 * Fixed: the old narrow height limit and the unconstrained `_findElem` fallback
 * could match elements deep in the Explore grid (causing a tap below the bar
 * that looked like a swipe/pull-to-refresh). The detector still requires a
 * search-labelled node, but accepts the clickable container Instagram exposes
 * on some renders and uses a bounded top-region search with retries.
 */
export async function findInstagramSearchBar(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<{ x: number; y: number } | null> {
  const visual = await findInstagramSearchFieldByPixels(serial, onLog);
  return visual ? { x: visual.x, y: visual.y } : null;

  /*
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { h: screenH } = getScreenSize(serial);
  const topLimit = Math.round(screenH * 0.45);
  const searchIds = [
    "action_bar_search_edit_text",
    "search_bar_input",
    "search_bar",
    "search_input",
    "search_field",
    "search_bar_container",
    "action_bar_search_hints_text_layout",
    "explore_action_bar_container",
    "explore_action_bar",
  ];

  // The live node is authoritative. Do this before any visual work and retry
  // fresh dumps while Explore finishes rendering. The old active path claimed
  // to retry, but its retry loop was inside a commented-out block, so it only
  // performed one dump after the visual scan.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await _sleep(450);
    const xml = await _uiDump(adb, serial).catch(() => "");
    if (!xml) continue;

    const exact = _findLiveNodeByResId(xml, ":id/action_bar_search_edit_text");
    if (exact && exact.y <= topLimit) {
      onLog?.(`Follow: live search field action_bar_search_edit_text at (${exact.x}, ${exact.y}) attempt=${attempt + 1}`);
      return exact;
    }

    const live = _findLiveNodeByResId(xml, ...searchIds.map(id => `:id/${id}`));
    if (live && live.y <= topLimit) {
      onLog?.(`Follow: live search field resource node at (${live.x}, ${live.y}) attempt=${attempt + 1}`);
      return live;
    }
  }

  // Accessibility can omit the resource-id during an Instagram transition.
  // Use the screenshot matcher only after the live-node retries have failed.
  const visual = await findInstagramSearchFieldByPixels(serial, onLog);
  if (visual) return { x: visual.x, y: visual.y };

  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) {
    onLog?.("Follow: live search-node retries, visual match, and accessibility dump all unavailable");
    return null;
  }

  type SearchCandidate = { x: number; y: number; score: number; id: string; label: string };
  const candidates: SearchCandidate[] = [];
  for (const match of xml.matchAll(/<node\b[^>]*>/gi)) {
    const node = match[0];
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
    const centerY = (y1 + y2) / 2;
    if (centerY > topLimit || x2 <= x1 || y2 <= y1) continue;
    const resourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    const label = [
      node.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      node.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
      node.match(/\bhint="([^"]*)"/i)?.[1] ?? "",
    ].join(" ").trim();
    const idMatch = searchIds.find(id => resourceId.toLowerCase().includes(id));
    const mentionsSearch = /search/i.test(`${resourceId} ${label}`);
    const isEditText = /class="android\.widget\.EditText"/i.test(node);
    const interactive = /(?:clickable|focusable)="true"/i.test(node);
    if (!idMatch && !mentionsSearch) continue;
    // A generic top-region EditText is not sufficient. Require either a
    // Search-labelled node or a known Instagram search resource id.
    const score = (idMatch ? 100 : 0) + (isEditText ? 35 : 0) +
      (interactive ? 15 : 0) + (label ? 5 : 0);
    candidates.push({
      x: Math.round((x1 + x2) / 2),
      y: Math.round(centerY),
      score,
      id: resourceId || "(no resource-id)",
      label: label || "(no label)",
    });
  }
  if (candidates.length) {
    candidates.sort((a, b) => b.score - a.score || a.y - b.y);
    const best = candidates[0];
    onLog?.(`Follow: accessibility search bar "${best.id}" "${best.label}" at (${best.x}, ${best.y})`);
    return { x: best.x, y: best.y };
  }

  onLog?.("Follow: search bar visual match and semantic accessibility node not found");
  return null;

  /*
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");

  // Use the adb-queried screen size rather than parsing it from the XML dump.
  // _getScreenSize(xml) falls back to { w:1600, h:900 } (a landscape/desktop
  // default) when the XML root element doesn't carry the expected
  // bounds="[0,0][w,h]" — which gives topLimit = Math.round(900*0.15) = 135 px.
  // On this Xiaomi phone (portrait, ~2400 px tall) the search bar sits at
  // ~180–260 px from the top, so 135 px rejected it every time → "search bar
  // not found". getScreenSize(serial) runs `adb shell wm size` and defaults to
  // 1080×2400 on error — both are correct for a portrait phone.
  const { h: screenH } = getScreenSize(serial);

  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await _sleep(800);
    const xml = await _uiDump(adb, serial);
    if (!xml) {
      onLog?.(`Follow: @${clean} search-results dump was empty — target aborted safely`);
      return { found: false };
    }

    // The search control can render lower while Explore is transitioning
    // (especially after returning from a spread page). Keep this bounded to
    // the upper 45% and require a search-labelled resource/text/description.
    // Do not require clickable/focusable: Instagram has exposed the visible
    // Search node with both flags false on some renders.
    const topLimit = Math.round(screenH * 0.45);

    // Instagram's Explore screen exposes the real top search field with this
    // stable resource-id. Prefer it before any label/candidate ranking so the
    // bottom Search tab, profile controls, and child overlays can never win.
    const exactTopSearch = _findLiveNodeByResId(xml, ":id/action_bar_search_edit_text");
    if (exactTopSearch && exactTopSearch.y <= topLimit) {
      onLog?.(`Follow: tapping top search field action_bar_search_edit_text at (${exactTopSearch.x}, ${exactTopSearch.y})`);
      return exactTopSearch;
    }

    // Scan complete node records and parse attributes independently. Android
    // UIAutomator is free to emit attributes in either order; never depend on
    // resource-id appearing before bounds in the XML.
    const nodeRe = /<node\b[^>]*>/gi;
    const searchIds = [
      "action_bar_search_edit_text", "search_bar_input", "search_bar",
      "search_input", "search_field", "search_bar_container",
      "action_bar_search_hints_text_layout", "explore_action_bar_container",
      "explore_action_bar",
    ];
    type SearchCandidate = { x: number; y: number; score: number; id: string; label: string };
    const candidates: SearchCandidate[] = [];
    let nodeMatch: RegExpExecArray | null;
    while ((nodeMatch = nodeRe.exec(xml)) !== null) {
      const node = nodeMatch[0];
      const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
      if (!bounds) continue;
      const centerY = (Number(bounds[2]) + Number(bounds[4])) / 2;
      if (centerY > topLimit) continue;
      const resourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
      const text = node.match(/\btext="([^"]*)"/i)?.[1] ?? "";
      const contentDesc = node.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "";
      const hint = node.match(/\bhint="([^"]*)"/i)?.[1] ?? "";
      const label = `${text} ${contentDesc} ${hint}`.trim();
      const isEditText = /class="android\.widget\.EditText"/i.test(node);
      const mentionsSearch = /search/i.test(`${resourceId} ${label}`);
      const interactive = /(?:clickable|focusable)="true"/i.test(node);
      const matchedId = searchIds.find(id => resourceId.toLowerCase().includes(id));
      // A generic EditText is not enough: Instagram can expose keyboard,
      // hidden form, or login fields in the same top region.
      if (!matchedId && !mentionsSearch) continue;
      const score =
        (matchedId ? 100 : 0) +
        (isEditText ? 35 : 0) +
        (interactive ? 15 : 0) +
        (label ? 5 : 0);
      candidates.push({
        x: Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
        y: Math.round(centerY),
        score,
        id: resourceId || "(no resource-id)",
        label: label || "(no label)",
      });
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.score - a.score || a.y - b.y);
      const best = candidates[0];
      onLog?.(`Follow: search bar node "${best.id}" "${best.label}" at (${best.x}, ${best.y})`);
      return { x: best.x, y: best.y };
    }

    // 2. Any node in the top 30% whose text or content-desc contains "Search"
    //    (case-insensitive) and is clickable or focusable.
    //
    //    Previous approach used two regex patterns that required a specific
    //    attribute order (text/content-desc → clickable → bounds OR bounds →
    //    clickable → text/content-desc).  UIAutomator doesn't guarantee order, so
    //    any node where bounds appears between those two would silently miss both
    //    patterns.  Additionally, IG's content-desc varies by version:
    //    "Search", "Search Instagram", "Search accounts, hashtags, and places",
    //    etc.  A line-by-line check is attribute-order-independent and catches
    //    all variants.
    for (const xmlLine of xml.split(/\r?\n/)) {
      // Quick reject: line must mention "search" somewhere
      if (!xmlLine.toLowerCase().includes("search")) continue;
      // Must have a bounds attribute we can parse
      const bm = xmlLine.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bm) continue;
      const centerY = (Number(bm[2]) + Number(bm[4])) / 2;
      if (centerY > topLimit) continue;
      // "search" must appear inside a text="" or content-desc="" attribute value
      // (not just anywhere in the line, e.g. a resource-id containing "search")
      if (!/(?:text|content-desc|hint)="[^"]*[Ss]earch[^"]*"/.test(xmlLine)) continue;
      return { x: Math.round((Number(bm[1]) + Number(bm[3])) / 2), y: Math.round(centerY) };
    }
    // attempt loop continues — wait and re-dump
  }

    // Method 3 — container nodes (action_bar_search_hints_text_layout /
  // explore_action_bar_container / explore_action_bar) are present in the
  // accessibility tree even when the inner EditText is transitioning or
  // temporarily detached.  Do one final dump and check for them.
  {
    const xml4 = await _uiDump(adb, serial);
    if (xml4) {
    for (const containerId of [
        ":id/action_bar_search_hints_text_layout",
        ":id/explore_action_bar_container",
        ":id/explore_action_bar",
      ]) {
        if (!xml4.includes(containerId)) continue;
        for (const node of xml4.match(/<node\b[\s\S]*?(?:\/>|<\/node>)/gi) ?? []) {
          if (!node.includes(containerId)) continue;
          const bm = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
          if (!bm) continue;
          const cx = Math.round((Number(bm[1]) + Number(bm[3])) / 2);
          const cy = Math.round((Number(bm[2]) + Number(bm[4])) / 2);
          onLog?.(`Follow: search bar found via container "${containerId}" at (${cx}, ${cy})`);
          return { x: cx, y: cy };
        }
      }
    }
  }

  // Do not guess from screen dimensions. If Instagram does not expose the
  // search field as an accessibility node, the caller must skip this user.
  onLog?.("Follow: search bar node not found — refusing coordinate fallback");
  return null;
  */
}

/** Confirm that Instagram's live search field owns focus before typing or
 * sending any navigation key. This prevents a failed search tap from making
 * Back exit Instagram entirely. */
export async function isInstagramSearchBarFocused(
  serial: string,
  onLog?: (msg: string) => void,
  options: { allowCalibratedSearchKeyboardFallback?: boolean } = {},
): Promise<boolean> {
  // Follow calls this only after tapping the per-device calibrated Search
  // field (or reusing a field whose focus was already confirmed). Check the
  // IME first: Android can omit the focused EditText from a live tree dump,
  // and dumping the search results plus keyboard can block for several seconds.
  const keyboardShown = await isKeyboardShown(serial).catch(() => false);
  let foregroundPackage: string | null = null;
  if (keyboardShown) {
    foregroundPackage = await getForegroundPackage(serial).catch(() => null);
    if (
      options.allowCalibratedSearchKeyboardFallback &&
      foregroundPackage === "com.instagram.android"
    ) {
      onLog?.("Follow: search focus confirmed by visible keyboard + Instagram foreground after calibrated Search-field interaction");
      return true;
    }
  }

  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const { h: screenH } = getScreenSize(serial);
  const topLimit = Math.round(screenH * 0.30);
  const xml = await _uiDump(adb, serial).catch(() => "");
  if (!xml) {
    onLog?.(
      `Follow: search focus unconfirmed — UI tree was empty ` +
      `(keyboard=${keyboardShown}, foreground=${foregroundPackage ?? "unknown"})`,
    );
    return false;
  }
  let hasTopFocusedEditText = false;
  let hasTopSearchEditText = false;
  let hasTopInstagramSearchEditText = false;
  for (const match of xml.matchAll(/<node\b[^>]*>/gi)) {
    const node = match[0];
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const centerY = (Number(bounds[2]) + Number(bounds[4])) / 2;
    if (centerY > topLimit) continue;
    const resourceId = node.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    const nodePackage = node.match(/\bpackage="([^"]*)"/i)?.[1] ?? "";
    const instagramNode =
      nodePackage === "com.instagram.android" ||
      resourceId.startsWith("com.instagram.android:");
    const label = [
      node.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      node.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
      node.match(/\bhint="([^"]*)"/i)?.[1] ?? "",
    ].join(" ");
    if (!/edittext/i.test(node)) continue;
    const focused = /focused="true"/i.test(node);
    const searchIdentified = /search/i.test(`${resourceId} ${label}`);
    const instagramSearchIdentified =
      searchIdentified && (instagramNode || foregroundPackage === "com.instagram.android");
    hasTopFocusedEditText ||= focused;
    hasTopSearchEditText ||= searchIdentified;
    hasTopInstagramSearchEditText ||= instagramSearchIdentified;
    if (focused && instagramSearchIdentified) return true;
  }

  // UIAutomator can take several seconds on an open keyboard. Re-sample the
  // IME after the tree arrives so a keyboard that opened during that wait is
  // not rejected based on the earlier snapshot.
  const keyboardVisible = keyboardShown || await isKeyboardShown(serial).catch(() => false);
  if (foregroundPackage && foregroundPackage !== "com.instagram.android") {
    onLog?.(`Follow: search focus unconfirmed — foreground is ${foregroundPackage}, not Instagram`);
    return false;
  }

  // Instagram/MIUI intermittently omits either focused=true or the Search
  // label/resource-id from the otherwise-live EditText node. The visible IME
  // is the authoritative focus signal in that state. Keep this fallback
  // tightly scoped to Instagram and to a top-region EditText so a comment/DM
  // composer can never be mistaken for Follow's search field. The stronger
  // keyboard-only path above is opt-in and only valid after Follow's calibrated
  // Search-field interaction.
  if (keyboardVisible && !foregroundPackage && hasTopInstagramSearchEditText) {
    onLog?.("Follow: search focus confirmed by live Instagram Search EditText + visible keyboard; foreground package was unavailable");
    return true;
  }
  if (!hasTopFocusedEditText && !hasTopSearchEditText) {
    onLog?.(
      `Follow: search focus unconfirmed — keyboard=${keyboardVisible}, ` +
      `foreground=${foregroundPackage ?? "unknown"}, no top Search/focused EditText`,
    );
    return false;
  }
  if (keyboardVisible && foregroundPackage === "com.instagram.android") {
    onLog?.(
      `Follow: search focus confirmed by visible keyboard + top ` +
      `${hasTopSearchEditText ? "Search EditText" : "focused EditText"} fallback`,
    );
    return true;
  }
  onLog?.(
    `Follow: search focus unconfirmed — keyboard=${keyboardVisible}, ` +
    `foreground=${foregroundPackage ?? "unknown"}, ` +
    `topFocusedEditText=${hasTopFocusedEditText}, topSearchEditText=${hasTopSearchEditText}, ` +
    `instagramSearchEditText=${hasTopInstagramSearchEditText}`,
  );
  return false;
}

/** Type into the already-focused phone field through the UiAutomator2 driver. */
export async function typeViaOnscreenKeyboard(
  serial: string,
  text: string,
  typingProfile: TypingSpeedProfile,
  onLog?: (msg: string) => void,
): Promise<void> {
  if (!text) return;
  const minimum = Math.max(0, Math.round(typingProfile?.minMs ?? 150));
  const maximum = Math.max(minimum, Math.round(typingProfile?.maxMs ?? 1500));
  onLog?.(`[keyboard] entering ${text.length} character(s) through UiAutomator2`);
  await inputTextHumanized(serial, text, { delayMinMs: minimum, delayMaxMs: maximum });
  return;

  // Unreachable legacy calibration implementation retained for compatibility.
  // All live text entry returns through the UiAutomator2 path above.
  // ── Calibration-map path ───────────────────────────────────────────────────
  // If a getevent-calibrated key map exists for this device, use real tap
  // coordinates. Each keystroke is a real OS touch event — indistinguishable
  // from a human pressing the physical key on screen.
  const calMap = loadKeyCalibrationMap(serial);
  if (calMap && Object.keys(calMap).length > 5) {
    const hasPoint = (key: string): boolean => {
      const point = calMap[key];
      return !!point && Number.isFinite(point.x) && Number.isFinite(point.y);
    };
    const missingCalKeys = new Set<string>();
    const moreSymbolChars = new Set([
      "~", "`", "|", "•", "√", "π", "÷", "×", "§", "∆", "£", "€", "¥",
      "^", "°", "{", "}", "[", "]", "\\", "<", ">",
    ]);
    let needsSymbols = false;
    let needsMoreSymbols = false;
    for (const ch of text) {
      if (ch === " ") {
        if (!hasPoint("space")) missingCalKeys.add("space");
      } else if (ch === "\n") {
        if (!hasPoint("enter")) missingCalKeys.add("enter");
      } else if (/^[a-z]$/i.test(ch)) {
        if (!hasPoint(ch.toLowerCase()) && !hasPoint(ch)) missingCalKeys.add(ch.toLowerCase());
        if (ch !== ch.toLowerCase() && !hasPoint("shift")) missingCalKeys.add("shift");
      } else {
        needsSymbols = true;
        if (moreSymbolChars.has(ch)) needsMoreSymbols = true;
        if (!hasPoint(ch)) missingCalKeys.add(ch);
      }
    }
    if (needsSymbols && !hasPoint("symbols")) missingCalKeys.add("symbols");
    if (needsMoreSymbols && !hasPoint("moreSymbols")) missingCalKeys.add("moreSymbols");

    if (missingCalKeys.size === 0) {
      onLog?.(`[keyboard] using calibration map (${Object.keys(calMap).length} keys)`);
      const result = await typeViaCalibrationMap(serial, text, calMap, onLog, typingProfile, {
        batchTaps: true,
      });
      if (result.ok) return;
      throw new Error(`Calibrated typing incomplete — missing ${result.missing.join(", ")}`);
    } else {
      throw new Error(
        `Calibrated typing requires mapped key(s): ${[...missingCalKeys].join(", ")}`,
      );
    }
  }

  throw new Error("Calibrated typing requires a saved keyboard calibration map");

  /* Unreachable legacy accessibility typing implementation retained below
   * only for source-history context; live text entry returns through UiAutomator2.
   */
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  let keyMap = new Map<string, { x: number; y: number }>();
  let keyMapMode: "letters" | "symbols" = "letters";

  /** Build key-position map from a standard UIAutomator dump. */
  const refreshKeyMap = async (mode: "letters" | "symbols") => {
    keyMapMode = mode;
    keyMap.clear();
    const xml = await _uiDump(adb, serial);
    if (!xml) return;
    const { h } = _getScreenSize(xml);
    // Keyboard occupies the bottom ~45 % of the screen.
    const keyboardTopY = Math.round(h * 0.55);
    const nodeRe = /<node\s([^>]+?)(?:\/?>)/g;
    let m: RegExpExecArray | null;
    while ((m = nodeRe.exec(xml)) !== null) {
      const attrs = m[1];
      const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bounds) continue;
      const x1 = +bounds[1], y1 = +bounds[2], x2 = +bounds[3], y2 = +bounds[4];
      const centerY = (y1 + y2) / 2;
      if (centerY < keyboardTopY) continue;
      const label = (
        attrs.match(/\btext="([^"]+)"/i)?.[1] ??
        attrs.match(/\bcontent-desc="([^"]+)"/i)?.[1] ?? ""
      ).trim();
      // Short single-key labels only (a–z, digits, @, ?, !, ., etc.)
      // Multi-word labels belong to app UI elements, not keyboard keys.
      if (!label || label.length > 3) continue;
      const cx = Math.round((x1 + x2) / 2);
      const cy = Math.round(centerY);
      if (!keyMap.has(label)) keyMap.set(label, { x: cx, y: cy });
      // Also index by lowercase for case-insensitive letter lookup.
      const low = label.toLowerCase();
      if (!keyMap.has(low)) keyMap.set(low, { x: cx, y: cy });
    }
    onLog?.(`[keyboard] ${mode} layer: ${keyMap.size} keys found`);
  };

  const switchToSymbols = async () => {
    if (keyMapMode === "symbols") return;
    const sym = keyMap.get("?123") ?? keyMap.get("123") ?? keyMap.get("!#1") ?? keyMap.get("&=<");
    if (sym) {
      await _adbTap(adb, serial, sym.x, sym.y);
    } else {
      const xml2 = await _uiDump(adb, serial);
      const symKey = _findByResId(xml2, ":id/sym_keyboard_key", ":id/key_switch_alpha_numeric", ":id/numberswitch_key") ||
        _findElem(xml2, "?123", "123", "!#1");
      if (symKey) await _adbTap(adb, serial, symKey.x, symKey.y);
    }
    await _sleep(400);
    await refreshKeyMap("symbols");
  };

  const switchToLetters = async () => {
    if (keyMapMode === "letters") return;
    const abc = keyMap.get("ABC") ?? keyMap.get("abc");
    if (abc) {
      await _adbTap(adb, serial, abc.x, abc.y);
    } else {
      const xml2 = await _uiDump(adb, serial);
      const abcKey = _findByResId(xml2, ":id/alpha_keyboard_key", ":id/key_switch_alpha_numeric") ||
        _findElem(xml2, "ABC", "abc");
      if (abcKey) await _adbTap(adb, serial, abcKey.x, abcKey.y);
    }
    await _sleep(400);
    await refreshKeyMap("letters");
  };

  await refreshKeyMap("letters");

  const visibleLetterKeys = new Set(
    [...keyMap.keys()].filter(key => /^[a-z]$/.test(key)),
  );
  const requestedLetterMissing = [...text].some(
    ch => /^[a-z]$/i.test(ch) && !keyMap.has(ch.toLowerCase()) && !keyMap.has(ch),
  );
  const asciiText = /^[\x20-\x7e]*$/.test(text);
  if (keyMap.size < 5 || visibleLetterKeys.size < 8 || (requestedLetterMissing && asciiText)) {
    // UIAutomator may return a few unrelated bottom-screen nodes while still
    // exposing no actual keyboard key. Check the requested key itself rather
    // than trusting a single matching node, otherwise an X/x press can
    // silently tap an unrelated app control.
    // This fallback is for ordinary ASCII typing only; the Story Emoji route
    // never calls this function and never injects Unicode.
    const reason = keyMap.size < 5
      ? "too few keyboard nodes"
      : visibleLetterKeys.size < 8
        ? `only ${visibleLetterKeys.size} keyboard letters found`
        : "requested letter missing";
    onLog?.(`[keyboard] ${reason} — using checked ASCII input fallback for ${text.length} character(s)`);
    await inputText(serial, text);
    return;
  }

  for (const ch of text) {
    // ── Space ─────────────────────────────────────────────────────────────────
    if (ch === " ") {
      if (keyMapMode !== "letters") await switchToLetters();
      const spaceKey = keyMap.get(" ") ?? keyMap.get("space") ?? keyMap.get("Space");
      if (spaceKey) {
        await _adbTap(adb, serial, spaceKey.x, spaceKey.y);
        onLog?.(`[keyboard] tapped space at (${spaceKey.x},${spaceKey.y})`);
      } else {
        onLog?.(`[keyboard] space key not found — skipping`);
      }
      await _sleep(150 + Math.round(Math.random() * 100));
      continue;
    }

    // ── @ ─────────────────────────────────────────────────────────────────────
    if (ch === "@") {
      await switchToSymbols();
      const atKey = keyMap.get("@");
      if (atKey) {
        await _adbTap(adb, serial, atKey.x, atKey.y);
        onLog?.(`[keyboard] tapped @ at (${atKey.x},${atKey.y})`);
      } else {
        onLog?.(`[keyboard] @ not found — skipping`);
      }
      await _sleep(200 + Math.round(Math.random() * 100));
      await switchToLetters();
      continue;
    }

    // ── Digits ────────────────────────────────────────────────────────────────
    if (ch >= "0" && ch <= "9") {
      await switchToSymbols();
      const numKey = keyMap.get(ch);
      if (numKey) {
        await _adbTap(adb, serial, numKey.x, numKey.y);
        onLog?.(`[keyboard] tapped '${ch}' at (${numKey.x},${numKey.y})`);
      } else {
        onLog?.(`[keyboard] '${ch}' not found — skipping`);
      }
      await _sleep(200 + Math.round(Math.random() * 100));
      continue;
    }

    // ── Letters ───────────────────────────────────────────────────────────────
    if (keyMapMode !== "letters") await switchToLetters();

    const isUpper = ch !== ch.toLowerCase();
    const lower = ch.toLowerCase();

    if (isUpper) {
      // Tap Shift to capitalise the next letter.
      const shiftKey = keyMap.get("⇧") ?? keyMap.get("shift") ?? keyMap.get("Shift");
      if (shiftKey) {
        await _adbTap(adb, serial, shiftKey.x, shiftKey.y);
        onLog?.(`[keyboard] tapped Shift at (${shiftKey.x},${shiftKey.y})`);
        await _sleep(150);
        await refreshKeyMap("letters");
      } else {
        onLog?.(`[keyboard] Shift key not found — will try uppercase label directly`);
      }
    }

    let key = keyMap.get(lower) ?? keyMap.get(ch);
    if (!key) {
      // One refresh in case the keyboard re-rendered.
      await refreshKeyMap("letters");
      key = keyMap.get(lower) ?? keyMap.get(ch);
    }
    // Symbol not on letters layer — try symbols layer.
    if (!key) {
      await switchToSymbols();
      key = keyMap.get(ch);
      if (key) {
        await _adbTap(adb, serial, key.x, key.y);
        onLog?.(`[keyboard] tapped '${ch}' at (${key.x},${key.y}) (symbols layer)`);
        await _sleep(150 + Math.round(Math.random() * 100));
        await switchToLetters();
        continue;
      }
      await switchToLetters();
    }
    if (key) {
      await _adbTap(adb, serial, key.x, key.y);
      onLog?.(`[keyboard] tapped '${ch}' at (${key.x},${key.y})`);
    } else {
      onLog?.(`[keyboard] '${ch}' not found in key map — skipping`);
    }
    await _sleep(150 + Math.round(Math.random() * 100));
  }
}

// ─── Keyboard Calibration ─────────────────────────────────────────────────────
//
// One-time calibration: the user physically taps each key on the on-screen
// keyboard while `adb shell getevent -l` captures the raw hardware touch
// coordinates. Those are scaled to screen pixels and stored per device.
// Typing now uses UiAutomator2 text entry, so keyboard key coordinates are no
// longer needed by the mirror or the automation runner.

/** Map from key label (e.g. "a", "@", "space", "delete") to screen coordinate. */
export type KeyCalibrationMap = Record<string, { x: number; y: number }>;
export type TypingSpeedProfile = {
  minMs: number;
  maxMs: number;
  errorPercentMin: number;
  errorPercentMax: number;
  dwellMinMs: number;
  dwellMaxMs: number;
  hesitationMinMs: number;
  hesitationMaxMs: number;
};

// Keyboard layer is stateful across typing calls. Track the last layer
// selected per device so a later call never assumes ABC blindly.
const _calKeyboardLayer = new Map<string, "letters" | "symbols" | "moreSymbols">();

// Per-session cache so repeated captureOneTap calls during a calibration
// session skip the slow getevent -lp query. Keyed by device serial and cleared
// automatically when the server restarts. The display size is intentionally
// NOT cached: Android's logical display can change while the calibration
// dialog is open, and input tap/UIAutomator use the current wm size.
const _calDeviceInfoCache = new Map<string, {
  device: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}>();

/**
 * Pre-warm the per-device touchscreen calibration cache.
 * Call once when the calibration dialog opens so all subsequent captureOneTap
 * calls return almost immediately instead of spending 3-5 s on setup queries.
 */
export async function prefetchCalibrationData(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  if (!_calDeviceInfoCache.has(serial)) {
    const devInfo = await _getTouchDeviceInfo(adb, serial);
    if (devInfo) _calDeviceInfoCache.set(serial, devInfo);
  }
  const { w, h } = getScreenSize(serial);
  return w > 0 && h > 0 && _calDeviceInfoCache.has(serial);
}

function _calibrationPath(serial: string): string {
  const safeSerial = serial.replace(/[^a-z0-9]/gi, "-");
  const dir = process.env.EQUINOX_DATA_DIR ?? process.cwd();
  return path.join(dir, `keyboard-cal-${safeSerial}.json`);
}

// Fixed Instagram controls are calibrated separately from the keyboard.  Do
// not add these to KeyCalibrationMap: keyboard maps may be partial, change
// layers, and are intentionally allowed to merge over time.
export const NAVIGATION_CONTROL_IDS = [
  "snapchatClickPaperclip",
  "snapchatUploadSnapClickPaperclip",
  "snapchatClickText",
  "snapchatUploadSnapClickText",
  "snapchatMassSnapSend",
  "snapchatFriendSuggestionDismissX",
  "home",
  "reels",
  "directMessages",
  "search",
  "profile",
  "createPost",
  "makePostCropToFit",
  "makePostFilters",
  "makePostMostRightFilter",
  "makePostFinishFilterSelection",
  "makePostFirstNext",
  "makePostSecondNext",
  "makePostShare",
  "userSearch",
  "notifications",
  "settingsBack",
  "whatsappFirstMediaGallery",
] as const;
export type NavigationControlId = typeof NAVIGATION_CONTROL_IDS[number];
export type NavigationPoint = { x: number; y: number };
export type NavigationCalibrationMap = {
  version: 1;
  serial: string;
  screen: { w: number; h: number };
  points: Partial<Record<NavigationControlId, NavigationPoint>>;
};

function _navigationCalibrationPath(serial: string): string {
  const safeSerial = serial.replace(/[^a-z0-9]/gi, "-");
  const dir = process.env.EQUINOX_DATA_DIR ?? process.cwd();
  return path.join(dir, `navigation-cal-${safeSerial}.json`);
}

function _isNavigationControlId(value: unknown): value is NavigationControlId {
  return typeof value === "string" &&
    (NAVIGATION_CONTROL_IDS as readonly string[]).includes(value);
}

function _parseNavigationMap(raw: unknown): NavigationCalibrationMap | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as any;
  if (value.version !== 1 || typeof value.serial !== "string" ||
      !value.screen || !Number.isInteger(value.screen.w) ||
      !Number.isInteger(value.screen.h) || value.screen.w <= 0 || value.screen.h <= 0 ||
      !value.points || typeof value.points !== "object" || Array.isArray(value.points)) {
    return null;
  }
  const points: Partial<Record<NavigationControlId, NavigationPoint>> = {};
  for (const [key, point] of Object.entries(value.points)) {
    if (!_isNavigationControlId(key)) return null;
    if (!point || typeof point !== "object") return null;
    const { x, y } = point as any;
    if (!Number.isFinite(x) || !Number.isFinite(y) ||
        x < 0 || x >= value.screen.w || y < 0 || y >= value.screen.h) return null;
    points[key] = { x, y };
  }
  return { version: 1, serial: value.serial, screen: { w: value.screen.w, h: value.screen.h }, points };
}

/** Load a fixed-control map without accepting malformed data. */
export function loadNavigationCalibrationMap(serial: string): NavigationCalibrationMap | null {
  try {
    const raw = JSON.parse(fs.readFileSync(_navigationCalibrationPath(serial), "utf8"));
    const parsed = _parseNavigationMap(raw);
    return parsed && parsed.serial === serial ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Save fixed-control points against the display size they were captured for.
 * The wrapper owns screen metadata so callers cannot accidentally omit it or
 * save a point from one logical display against another.
 */
export function saveNavigationCalibrationMap(
  serial: string,
  points: Partial<Record<NavigationControlId, NavigationPoint>>,
): NavigationCalibrationMap {
  const { w, h } = getScreenSize(serial);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`Navigation calibration cannot save: invalid device display size ${w}x${h}`);
  }
  for (const [key, point] of Object.entries(points)) {
    if (!_isNavigationControlId(key)) throw new Error(`Unknown navigation control '${key}'`);
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        point.x < 0 || point.x >= w || point.y < 0 || point.y >= h) {
      throw new Error(`Navigation calibration point '${key}' is outside ${w}x${h}`);
    }
  }
  const map: NavigationCalibrationMap = {
    version: 1,
    serial,
    screen: { w, h },
    points: { ...points },
  };
  fs.writeFileSync(_navigationCalibrationPath(serial), JSON.stringify(map, null, 2), "utf8");
  return map;
}

export function deleteNavigationCalibrationMap(serial: string): void {
  try { fs.unlinkSync(_navigationCalibrationPath(serial)); } catch { /**/ }
}

export function deleteNavigationCalibrationControl(
  serial: string,
  control: NavigationControlId,
): NavigationCalibrationMap | null {
  if (!_isNavigationControlId(control)) {
    throw new Error(`Unknown calibrated navigation control '${String(control)}'`);
  }
  const map = loadNavigationCalibrationMap(serial);
  if (!map) return null;
  const points = { ...map.points };
  delete points[control];
  const nextMap: NavigationCalibrationMap = { ...map, points };
  fs.writeFileSync(_navigationCalibrationPath(serial), JSON.stringify(nextMap, null, 2), "utf8");
  return nextMap;
}

/**
 * Strictly tap one fixed app control. This is the only fixed-control
 * lookup used by HST operations: no reference image, accessibility, or
 * positional fallback is permitted here.
 */
export async function tapCalibratedNavigationControl(
  serial: string,
  control: NavigationControlId,
  onLog?: (msg: string) => void,
  reason?: string,
): Promise<NavigationPoint> {
  const point = getCalibratedNavigationControl(serial, control);
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  const { w, h } = getScreenSize(serial);
  onLog?.(`[cal-navigation] tapping ${control} at (${x},${y}) on ${w}x${h}`);
  // Calibration tests must exercise the saved point exactly. The bot tap
  // path adds humanisation jitter, which makes a correct calibration appear
  // wrong (especially on small controls) and makes diagnosis impossible.
  await tap(
    serial,
    x,
    y,
    "manual",
    reason ?? `Calibrated navigation: tap ${control}`,
    "automation",
  );
  return { x, y };
}

/**
 * Tap a Snapchat Add Friends row using a per-device calibrated horizontal
 * coordinate and the current row's live vertical position. The captured Y is
 * intentionally ignored because each suggestion appears at a different row.
 */
export async function tapCalibratedNavigationControlAtY(
  serial: string,
  control: "snapchatFriendSuggestionDismissX",
  y: number,
  onLog?: (msg: string) => void,
  reason?: string,
): Promise<NavigationPoint> {
  const point = getCalibratedNavigationControl(serial, control);
  const x = Math.round(point.x);
  const { w, h } = getScreenSize(serial);
  if (!Number.isFinite(y) || y < 0 || y >= h) {
    throw new Error(`Live row Y ${y} is outside the ${w}x${h} display`);
  }
  const liveY = Math.round(y);
  onLog?.(`[cal-navigation] tapping ${control} at calibrated X ${x} and live row Y ${liveY} on ${w}x${h}`);
  await tap(
    serial,
    x,
    liveY,
    "manual",
    reason ?? `Calibrated navigation: tap ${control} at the live row Y`,
    "automation",
  );
  return { x, y: liveY };
}

/** Resolve a fixed control without dispatching input (used for long-press). */
export function getCalibratedNavigationControl(
  serial: string,
  control: NavigationControlId,
): NavigationPoint {
  if (!_isNavigationControlId(control)) {
    throw new Error(`Unknown calibrated navigation control '${String(control)}'`);
  }
  const map = loadNavigationCalibrationMap(serial);
  if (!map) {
    throw new Error(`No valid navigation calibration map for device ${serial}`);
  }
  const { w, h } = getScreenSize(serial);
  if (map.screen.w !== w || map.screen.h !== h) {
    throw new Error(
      `Navigation calibration is stale for ${serial}: captured ${map.screen.w}x${map.screen.h}, current display is ${w}x${h}`,
    );
  }
  const point = map.points[control];
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      point.x < 0 || point.x >= w || point.y < 0 || point.y >= h) {
    throw new Error(`Navigation calibration is missing or invalid for '${control}' on ${serial}`);
  }
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  if (x < 0 || x >= w || y < 0 || y >= h) {
    throw new Error(`Navigation calibration rounded point is outside ${w}x${h} for '${control}'`);
  }
  return { x, y };
}

/** Load the saved calibration map for a device. Returns null if none exists. */
export function loadKeyCalibrationMap(serial: string): KeyCalibrationMap | null {
  try {
    const raw = fs.readFileSync(_calibrationPath(serial), "utf8");
    return JSON.parse(raw) as KeyCalibrationMap;
  } catch { return null; }
}

/**
 * Type only through the saved Android keyboard calibration map.
 *
 * This is intentionally strict. Callers that require real on-screen keyboard
 * taps must fail explicitly when calibration is missing or incomplete.
 */
export async function typeViaSavedCalibrationMap(
  serial: string,
  text: string,
  typingProfile: TypingSpeedProfile | undefined,
  onLog?: (msg: string) => void,
  options?: { disableHumanErrors?: boolean; debugLabel?: string; skipMissingKeys?: boolean; compactLogs?: boolean; onProgress?: () => void; batchTaps?: boolean; measureTapTimings?: boolean; bestEffortTyping?: boolean },
): Promise<{ ok: boolean; available: boolean; missing: string[]; fatal?: boolean; failure?: CalibratedKeyboardFailure }> {
  const map = loadKeyCalibrationMap(serial);
  const mapPath = _calibrationPath(serial);
  const uniqueChars = [...new Set([...text])].join("");
  if (!options?.compactLogs) logger.info({
    serial,
    map: map ? "loaded" : "missing",
    mapEntries: map ? Object.keys(map).length : 0,
    typingGapMs: typingProfile?.minMs ?? null,
    typingGapMaxMs: typingProfile?.maxMs ?? null,
    keyDwellMinMs: typingProfile?.dwellMinMs ?? null,
    keyDwellMaxMs: typingProfile?.dwellMaxMs ?? null,
    hesitationMinMs: typingProfile?.hesitationMinMs ?? null,
    hesitationMaxMs: typingProfile?.hesitationMaxMs ?? null,
    errorPercentMin: typingProfile?.errorPercentMin ?? null,
    errorPercentMax: typingProfile?.errorPercentMax ?? null,
    textLength: text.length,
  }, "[cal-keyboard] execution profile resolved");
  if (!options?.compactLogs) onLog?.(
    `[cal-keyboard] serial=${serial} map=${map ? "loaded" : "missing"} ` +
    `entries=${map ? Object.keys(map).length : 0} typingProfile=${typingProfile ? "loaded" : "missing"} ` +
    `textLength=${text.length} uniqueChars=${JSON.stringify(uniqueChars)} path=${mapPath}`,
  );
  if (!map) {
    if (!options?.compactLogs) onLog?.("[cal-keyboard] no saved calibration map");
    return { ok: false, available: false, missing: [...text] };
  }

  // By default, preflight every key before the first tap so strict callers
  // cannot leave a partial string. Snapchat replies can opt into skipping
  // missing keys and best-effort continuation through tap/layer failures.
  const moreSymbolChars = new Set([
    "~", "`", "|", "•", "√", "π", "÷", "×", "§", "∆", "£", "€", "¥",
    "^", "°", "{", "}", "[", "]", "\\", "<", ">",
  ]);
  const hasPoint = (key: string) => {
    const aliases: Record<string, string[]> = {
      "'": ["'", "apostrophe", "singleQuote", "single-quote"],
      "\"": ["\"", "quote", "doubleQuote", "double-quote"],
    };
    const point = [key, ...(aliases[key] ?? [])]
      .map(alias => map[alias])
      .find(candidate => candidate && Number.isFinite(candidate.x) && Number.isFinite(candidate.y));
    return !!point && Number.isFinite(point.x) && Number.isFinite(point.y);
  };
  const required = new Set<string>();
  let needsSymbols = false;
  let needsMoreSymbols = false;
  for (const ch of text) {
    if (ch === " ") {
      required.add("space");
    } else if (ch === "\n") {
      required.add("enter");
    } else if (/^[a-z]$/i.test(ch)) {
      required.add(ch.toLowerCase());
      if (ch !== ch.toLowerCase()) required.add("shift");
    } else {
      required.add(ch);
      if (moreSymbolChars.has(ch)) needsMoreSymbols = true;
      else if (ch !== "," && ch !== ".") needsSymbols = true;
    }
  }
  if (needsSymbols) required.add("symbols");
  if (needsMoreSymbols) required.add("moreSymbols");
  if (needsSymbols || needsMoreSymbols) required.add("abc");
  const missing = [...required].filter(key => !hasPoint(key));
  if (missing.length) {
    const missingLayerControl = missing.find(key => ["symbols", "moreSymbols", "abc"].includes(key));
    if (!options?.compactLogs || missingLayerControl) onLog?.(
      `[cal-keyboard] calibration preflight missing: ${missing.join(", ")} ` +
      `(serial=${serial}, mappedKeys=${Object.keys(map).length}` +
      `${options?.skipMissingKeys ? "; unmapped characters will be skipped" : ""})`,
    );
    if (options?.skipMissingKeys && missingLayerControl && !options?.bestEffortTyping) {
      const failure: CalibratedKeyboardFailure = {
        code: "missing-calibration-coordinate",
        control: missingLayerControl,
        phase: "preflight",
      };
      onLog?.(
        `[${options?.debugLabel ?? "cal-keyboard"}] keyboard preflight failed ` +
        `control=${failure.control} cause=${failure.code}; no key taps were sent.`,
      );
      return { ok: false, available: true, missing, fatal: true, failure };
    }
    if (!options?.skipMissingKeys) return { ok: false, available: true, missing };
  }

  const result = await typeViaCalibrationMap(serial, text, map, onLog, typingProfile, {
    disableHumanErrors: options?.disableHumanErrors,
    debugLabel: options?.debugLabel,
    compactLogs: options?.compactLogs,
    onProgress: options?.onProgress,
    batchTaps: options?.batchTaps,
    measureTapTimings: options?.measureTapTimings,
    bestEffortTyping: options?.bestEffortTyping,
  });
  return { ...result, available: true };
}

/** Type a numeric 2FA code using the separately calibrated Instagram keypad. */
export async function typeViaSaved2faKeypad(
  serial: string,
  text: string,
  typingProfile: TypingSpeedProfile | undefined,
  onLog?: (msg: string) => void,
): Promise<{ ok: boolean; available: boolean; missing: string[] }> {
  const map = loadKeyCalibrationMap(serial);
  const missing = [...new Set([...text].filter(ch => !/^\d$/.test(ch) || !map?.[`2fa:${ch}`]))];
  if (!map || missing.length) {
    onLog?.(`[2fa-keypad] calibration missing: ${missing.join(", ") || "all digits"}`);
    return { ok: false, available: !!map, missing };
  }
  if (!typingProfile) throw new Error("Complete Typing Speed Profile is required for calibrated typing");
  for (const ch of text) {
    const pos = map[`2fa:${ch}`];
    const dwellMin = Math.max(1, Math.min(typingProfile.dwellMinMs, typingProfile.dwellMaxMs));
    const dwellMax = Math.max(dwellMin, typingProfile.dwellMaxMs);
    const dwell = Math.round(dwellMin + Math.random() * (dwellMax - dwellMin));
    await runInputShell(serial,
      ["swipe", String(Math.round(pos.x)), String(Math.round(pos.y)), String(Math.round(pos.x)), String(Math.round(pos.y)), String(dwell)],
      "2fa-keypad-dwell-tap");
    const min = Math.max(0, Math.min(typingProfile.minMs, typingProfile.maxMs));
    const max = Math.max(min, typingProfile.maxMs);
    await _sleep(min + Math.round(Math.random() * (max - min)));
    onLog?.(`[2fa-keypad] tapped ${ch} at (${pos.x},${pos.y})`);
  }
  return { ok: true, available: true, missing: [] };
}

/**
 * Resolve and tap a named keyboard control.
 *
 * Gboard is inconsistent about exposing its controls through UIAutomator. Use
 * the live IME node when available, then fall back to the same-device physical
 * calibration point, and finally to the visual Emoji detector for Emoji. The
 * calibration point is deliberately bounded to the current screen and lower
 * keyboard region so a stale/corrupt map cannot turn into a random app tap.
 */
export async function tapCalibratedKeyboardKey(
  serial: string,
  keyName: string,
  onLog?: (msg: string) => void,
  options?: { directSavedCalibration?: boolean },
): Promise<boolean> {
  const normalized = keyName.trim().toLowerCase();
  const isEmojiAction = normalized === "emoji" || normalized === "emoticon" || normalized === "smiley";
  const map = loadKeyCalibrationMap(serial);
  if (!map) {
    onLog?.(`[cal-keyboard] '${keyName}' has no saved calibration map — continuing with live/visual lookup`);
  }
  const aliases = normalized === "emoji" || normalized === "emoticon" || normalized === "smiley"
    ? ["emoji", "emoticon", "smiley"]
    : [normalized, keyName];
  const mapKey = map ? aliases.find(alias => map[alias] != null) : undefined;
  if (!mapKey) {
    onLog?.(
      `[cal-keyboard] '${keyName}' is not in calibration map — ` +
      `continuing with ${isEmojiAction ? "live/visual" : "live-node"} lookup`,
    );
  }

  if (options?.directSavedCalibration) {
    // The caller already knows the intended named key. Skip the full live-IME
    // hierarchy scan when it explicitly requests its saved physical bind.
    const savedPoint = mapKey && map ? map[mapKey] : undefined;
    const { w: screenW, h: screenH } = await getScreenSizeAsync(serial);
    const safe = !!savedPoint &&
      Number.isFinite(savedPoint.x) &&
      Number.isFinite(savedPoint.y) &&
      savedPoint.x >= 0 &&
      savedPoint.x < screenW &&
      savedPoint.y >= Math.round(screenH * 0.45) &&
      savedPoint.y < screenH;
    if (!safe || !savedPoint) {
      onLog?.(`[cal-keyboard] '${keyName}' has no safe saved keyboard calibration; refusing the direct tap`);
      return false;
    }
    const x = Math.round(savedPoint.x);
    const y = Math.round(savedPoint.y);
    await tap(
      serial,
      x,
      y,
      "bot",
      `Calibrated keyboard: tap ${keyName}`,
      "automation",
      { exact: true },
    );
    await _sleep(180);
    onLog?.(`[cal-keyboard] tapped saved physical bind '${mapKey}' directly at (${x},${y})`);
    return true;
  }

  // Prefer the live IME hierarchy whenever Gboard exposes it. Some builds
  // render the key but omit the node entirely, which is why the calibrated
  // physical-tap fallback below is necessary.
  const { xml, imeIncluded } = await dumpUiWithIme(serial);
  const { w: screenW, h: screenH } = getScreenSize(serial);
  const activeImePackage = await getActiveInputMethodPackage(serial).catch(() => "");
  type KeyboardNode = {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    x: number;
    y: number;
    cy: number;
    label: string;
    resourceId: string;
    packageName: string;
    className: string;
    imeNode: boolean;
    activeImeNode: boolean;
    clickable: boolean;
    focusable: boolean;
    score: number;
  };
  const allImeNodes: KeyboardNode[] = [];
  const candidates: KeyboardNode[] = [];
  const isKeyControl = (node: KeyboardNode): boolean =>
    node.clickable ||
    node.focusable ||
    /(?:button|key|keyboard)/i.test(`${node.className} ${node.resourceId}`);
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
    const cy = Math.round((y1 + y2) / 2);
    if (cy < Math.round(screenH * 0.45)) continue;
    const isClickable = attrs.includes('clickable="true"');
    const isFocusable = attrs.includes('focusable="true"');
    if (attrs.includes('enabled="false"')) continue;

    const label = [
      attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bhint="([^"]*)"/i)?.[1] ?? "",
    ].join(" ").replace(/\s+/g, " ").trim();
    const resourceId = attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    const packageName = attrs.match(/\bpackage="([^"]*)"/i)?.[1] ?? "";
    const className = attrs.match(/\bclass="([^"]*)"/i)?.[1] ?? "";
    const imeNode =
      /(?:inputmethod|keyboard|ime)/i.test(resourceId) ||
      /(?:inputmethod|keyboard|ime|gboard|swiftkey|latin)/i.test(packageName);
    const activeImeNode =
      !!activeImePackage &&
      !!packageName &&
      (packageName === activeImePackage || packageName.startsWith(`${activeImePackage}.`));
    // When --include-ime works, package-less lower-window nodes can still be
    // part of Gboard's live hierarchy. Do not, however, treat labelled
    // Instagram nodes in the combined dump as keyboard nodes.
    const packageLessIncludedNode = imeIncluded && !packageName;
    if (!imeNode && !activeImeNode && !packageLessIncludedNode) continue;

    const keyboardNode: KeyboardNode = {
      x1,
      y1,
      x2,
      y2,
      x: Math.round((x1 + x2) / 2),
      y: cy,
      cy,
      label,
      resourceId,
      packageName,
      className,
      imeNode,
      activeImeNode,
      clickable: isClickable,
      focusable: isFocusable,
      score: 0,
    };
    // When --include-ime is available, the lower-window nodes are part of the
    // live IME tree even if this Android build omits the IME package/resource
    // attributes. Keep those nodes for the structural unlabeled-key lookup.
    if (imeNode || activeImeNode || packageLessIncludedNode) allImeNodes.push(keyboardNode);

    // A combined --include-ime dump can also contain the underlying Instagram
    // window. Do not let an Instagram story label containing "emoji" become a
    // keyboard target; explicit label/resource matches must identify the IME.
    const labelMatch = (imeNode || activeImeNode) && aliases.some(alias =>
      label.toLowerCase().includes(alias.toLowerCase()) ||
      resourceId.toLowerCase().includes(alias.toLowerCase()),
    );
    if (!labelMatch) continue;

    const exactLabel = aliases.some(alias => label.toLowerCase() === alias.toLowerCase());
    keyboardNode.score =
      (exactLabel ? 8 : 0) +
      (resourceId.toLowerCase().includes("emoji") ? 4 : 0) +
      (resourceId.toLowerCase().includes("key") ? 1 : 0) +
      (imeNode ? 4 : 0) +
      (activeImeNode ? 5 : 0) +
      (isClickable ? 2 : 0) +
      (isFocusable ? 1 : 0);
    candidates.push(keyboardNode);
  }

  // Some Gboard/MIUI builds visibly render the Emoji key but expose it as an
  // unlabeled ImageButton (or omit its resource-id).  It is still represented
  // by the live IME tree.  In that case, use the keyboard's own accessible
  // structure: the Emoji key is the key immediately to the left of the live
  // Space key in the same bottom row.  This is deliberately not a screen
  // coordinate, pixel, or saved-calibration fallback.
  if (candidates.length === 0 && (normalized === "emoji" || normalized === "emoticon" || normalized === "smiley")) {
    // Prefer nodes anchored by the active IME package. Only use package-less
    // nodes when this device exposes no package metadata at all; otherwise an
    // app node from the combined dump could masquerade as a keyboard key.
    const packageAnchoredImeNodes = allImeNodes.filter(node => node.imeNode || node.activeImeNode);
    const structuralPool = packageAnchoredImeNodes.length > 0
      ? packageAnchoredImeNodes
      : allImeNodes.filter(node => node.packageName === "");
    const spaceNodes = structuralPool
      .filter(node => /\bspace(?:bar)?\b/i.test(`${node.label} ${node.resourceId}`))
      .sort((a, b) =>
        Number(b.activeImeNode) - Number(a.activeImeNode) ||
        b.score - a.score ||
        b.y2 - a.y2 ||
        (a.x2 - a.x1) - (b.x2 - b.x1),
      );
    const space = spaceNodes[0];
    if (space) {
      const rowNeighbors = allImeNodes
        .filter(node => structuralPool.includes(node))
        .filter(node => node !== space)
        .filter(node => node.x2 <= space.x1)
        .filter(node => Math.abs(node.cy - space.cy) <= Math.max(node.y2 - node.y1, space.y2 - space.y1))
        .filter(node => space.x1 - node.x2 <= Math.max(node.y2 - node.y1, space.y2 - space.y1))
        .filter(node => isKeyControl(node))
        .sort((a, b) =>
          Number(b.activeImeNode) - Number(a.activeImeNode) ||
          b.x2 - a.x2,
        );
      const structuralEmoji = rowNeighbors[0];
      if (structuralEmoji) {
        structuralEmoji.score = 6 +
          (structuralEmoji.imeNode ? 4 : 0) +
          (structuralEmoji.activeImeNode ? 5 : 0);
        candidates.push(structuralEmoji);
        onLog?.(
          `[cal-keyboard] Gboard Emoji has no label — using live key immediately left of ` +
          `Space (${structuralEmoji.x},${structuralEmoji.y}; ` +
          `active-ime=${activeImePackage || "unknown"})`,
        );
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.y - b.y);
  const node = candidates[0];
  const tapAndVerify = async (x: number, y: number, source: string): Promise<boolean> => {
    await tap(serial, x, y);
    await _sleep(220 + Math.round(Math.random() * 120));
    if (isEmojiAction) {
      const pickerOpen = await isKeyboardEmojiPickerOpen(serial);
      if (!pickerOpen) {
        onLog?.(`[cal-keyboard] ${source} did not open a detectable Emoji picker`);
        return false;
      }
    }
    onLog?.(`[cal-keyboard] ${source} succeeded at (${Math.round(x)},${Math.round(y)})`);
    return true;
  };

  if (node) {
    if (await tapAndVerify(
      node.x,
      node.y,
      `tapped live IME node '${keyName}' via bind '${mapKey}'`,
    )) return true;
    // Do not fire a second control tap after an attempted live-node tap. If
    // the picker opened but its nodes are not exposed, the next coordinate
    // would land on a picker cell rather than on the keyboard.
    onLog?.(`[cal-keyboard] live-node attempt was not verified; refusing a second control tap`);
    return false;
  }

  const savedPoint = mapKey && map ? map[mapKey] : undefined;
  const savedPointIsSafe = !!savedPoint &&
    Number.isFinite(savedPoint.x) &&
    Number.isFinite(savedPoint.y) &&
    savedPoint.x >= 0 &&
    savedPoint.x < screenW &&
    savedPoint.y >= Math.round(screenH * 0.45) &&
    savedPoint.y < screenH;

  onLog?.(
    `[cal-keyboard] live IME node '${keyName}' not found — ` +
    `trying calibrated physical tap (${savedPointIsSafe ? "available" : "invalid"}) ` +
    `(ime=${imeIncluded ? "yes" : "no"}, active-ime=${activeImePackage || "unknown"}, ` +
    `imeNodes=${allImeNodes.length}, ` +
    `spaceNodes=${allImeNodes.filter(n => /\bspace(?:bar)?\b/i.test(`${n.label} ${n.resourceId}`)).length}, ` +
    `bottomNodes=${allImeNodes
      .filter(n => n.cy >= Math.round(screenH * 0.78))
      .sort((a, b) => a.x - b.x)
      .slice(-16)
      .map(n => `${n.label || "∅"}@${n.x},${n.y}${n.clickable ? ":C" : ""}`)
      .join("|") || "none"})`,
  );

  if (savedPointIsSafe) {
    onLog?.(
      `[cal-keyboard] trying saved physical bind '${mapKey}' at ` +
      `(${Math.round(savedPoint.x)},${Math.round(savedPoint.y)})`,
    );
    if (await tapAndVerify(
      savedPoint.x,
      savedPoint.y,
      `saved physical bind '${mapKey}'`,
    )) return true;
    // Same safety rule as above: once a physical control tap has been sent,
    // do not guess again while the picker state may be visually open.
    onLog?.(`[cal-keyboard] calibrated attempt was not verified; refusing a second control tap`);
    return false;
  }

  // The pixel detector is intentionally the final fallback and is restricted
  // to Emoji. It identifies the actual bottom-row key geometry rather than
  // using a screen-percentage guess.
  if (isEmojiAction) {
    const visualPoint = await findKeyboardEmojiButton(serial);
    if (visualPoint &&
        visualPoint.x >= 0 && visualPoint.x < screenW &&
        visualPoint.y >= Math.round(screenH * 0.45) && visualPoint.y < screenH) {
      if (await tapAndVerify(
        visualPoint.x,
        visualPoint.y,
        "visually detected Emoji key",
      )) return true;
    }
    onLog?.("[cal-keyboard] calibrated and visual Emoji fallbacks both unavailable");
  }

  onLog?.(`[cal-keyboard] bind '${mapKey}' could not produce a safe tap`);
  return false;
}

/**
 * Select one emoji from the live IME accessibility tree after its Emoji
 * control has opened the picker. This intentionally does not use the saved
 * calibration map, screenshot pixels, or guessed coordinates. The picker
 * cell's current accessibility bounds are the only tap target.
 */
export async function tapKeyboardEmojiNode(
  serial: string,
  onLog?: (msg: string) => void,
): Promise<boolean> {
  const { xml, imeIncluded } = await dumpUiWithIme(serial);
  const { h: screenH } = getScreenSize(serial);
  const activeImePackage = await getActiveInputMethodPackage(serial).catch(() => "");
  const candidates: Array<{ x: number; y: number; label: string; score: number }> = [];
  const nodeRe = /<node\s([^>]+?)\s*\/?>/gi;
  let match: RegExpExecArray | null;
  while ((match = nodeRe.exec(xml)) !== null) {
    const attrs = match[1];
    const bounds = attrs.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i);
    if (!bounds) continue;
    const x1 = Number(bounds[1]), y1 = Number(bounds[2]);
    const x2 = Number(bounds[3]), y2 = Number(bounds[4]);
    const cy = Math.round((y1 + y2) / 2);
    if (cy < Math.round(screenH * 0.42)) continue;
    const isClickable = attrs.includes('clickable="true"');
    const isFocusable = attrs.includes('focusable="true"');
    if (attrs.includes('enabled="false"')) continue;

    const label = [
      attrs.match(/\btext="([^"]*)"/i)?.[1] ?? "",
      attrs.match(/\bcontent-desc="([^"]*)"/i)?.[1] ?? "",
    ].join(" ").replace(/\s+/g, " ").trim();
    const resourceId = attrs.match(/\bresource-id="([^"]*)"/i)?.[1] ?? "";
    const packageName = attrs.match(/\bpackage="([^"]*)"/i)?.[1] ?? "";
    const imeNode =
      /(?:inputmethod|keyboard|ime)/i.test(resourceId) ||
      /(?:inputmethod|keyboard|ime|gboard|swiftkey|latin)/i.test(packageName);
    const activeImeNode =
      !!activeImePackage &&
      !!packageName &&
      (packageName === activeImePackage || packageName.startsWith(`${activeImePackage}.`));
    const packageLessIncludedNode = imeIncluded && !packageName;
    if (!imeNode && !activeImeNode && !packageLessIncludedNode) continue;
    if (!label) continue;

    // Gboard exposes picker cells as descriptive labels such as "grinning
    // face" or as the emoji glyph itself. Exclude navigation/category and
    // keyboard controls so only an actual picker cell can be selected.
    if (/(?:emoji|emoticon|smiley|backspace|delete|enter|return|space|shift|settings|search|category|sticker|gif|clipboard)/i.test(label) &&
        !/\p{Extended_Pictographic}/u.test(label)) {
      continue;
    }
    const hasEmojiGlyph = /\p{Extended_Pictographic}/u.test(label);
    const namedEmoji = /(?:face|heart|hand|thumb|fire|sparkles|laugh|cry|kiss|wink|grin|smile|folded hands|party|eyes|love|angry|sad|joy)/i.test(label);
    if (!hasEmojiGlyph && !namedEmoji) continue;
    candidates.push({
      x: Math.round((x1 + x2) / 2),
      y: cy,
      label,
      score:
        (hasEmojiGlyph ? 4 : 0) +
        (namedEmoji ? 3 : 0) +
        (imeNode ? 3 : 0) +
        (activeImeNode ? 5 : 0) +
        (isClickable ? 2 : 0) +
        (isFocusable ? 1 : 0),
    });
  }

  if (candidates.length === 0) {
    onLog?.(
      `[cal-keyboard] live Emoji picker node not found — skipping reply ` +
      `(ime=${imeIncluded ? "yes" : "no"}, active-ime=${activeImePackage || "unknown"}, ` +
      `labelledCandidates=0)`,
    );
    return false;
  }

  // Keep selection deterministic and node-based. The picker itself provides
  // the ordering; no screen coordinate or pixel heuristic is involved.
  candidates.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x);
  const node = candidates[0];
  await tap(serial, node.x, node.y);
  onLog?.(
    `[cal-keyboard] tapped live Emoji picker node (label="${node.label}", ` +
    `candidates=${candidates.length}, ime=${imeIncluded ? "yes" : "no"})`,
  );
  await _sleep(220 + Math.round(Math.random() * 120));
  return true;
}

/** Persist a calibration map for a device. */
export function saveKeyCalibrationMap(serial: string, map: KeyCalibrationMap): void {
  fs.writeFileSync(_calibrationPath(serial), JSON.stringify(map, null, 2), "utf8");
}

/** Delete the calibration map for a device. */
export function deleteKeyCalibrationMap(serial: string): void {
  try { fs.unlinkSync(_calibrationPath(serial)); } catch { /**/ }
}

/**
 * Discover the touchscreen event device and its ABS_MT_POSITION X/Y axis
 * max values by parsing `adb shell getevent -lp`.
 * Returns null if no suitable device is found.
 */
async function _getTouchDeviceInfo(
  adb: string,
  serial: string,
): Promise<{
  device: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} | null> {
  const out = await runAdb(adb, ["-s", serial, "shell", "getevent", "-lp"], 8000);
  if (!out) return null;
  // Split on "add device N:" to get per-device blocks.
  const blocks = out.split(/^add device \d+:/m).filter(Boolean);
  for (const block of blocks) {
    const deviceMatch = block.match(/^\s*(\/dev\/input\/\S+)/m);
    if (!deviceMatch) continue;
    const device = deviceMatch[1].trim();
    const xMatch = block.match(/ABS_MT_POSITION_X\s*:.*?min\s+(-?\d+).*?max\s+(-?\d+)/i);
    const yMatch = block.match(/ABS_MT_POSITION_Y\s*:.*?min\s+(-?\d+).*?max\s+(-?\d+)/i);
    if (!xMatch || !yMatch) continue;
    const minX = parseInt(xMatch[1], 10);
    const maxX = parseInt(xMatch[2], 10);
    const minY = parseInt(yMatch[1], 10);
    const maxY = parseInt(yMatch[2], 10);
    if (maxX > minX && maxY > minY) return { device, minX, maxX, minY, maxY };
  }
  return null;
}

/**
 * Wait for the user to physically tap the phone screen once and return the
 * screen-pixel coordinate of that tap. Works by streaming `adb shell getevent`
 * events, capturing the first ABS_MT_POSITION_X + ABS_MT_POSITION_Y pair
 * before a SYN_REPORT, then scaling raw device values to screen pixels.
 *
 * @param timeoutMs  How long to wait for a tap (default 15 s).
 * @returns Screen {x, y} of the tap, or null on timeout / error.
 */
export async function captureOneTap(
  serial: string,
  timeoutMs = 15_000,
  onLog?: (msg: string) => void,
  diagnoseAllInputs = false,
): Promise<{ x: number; y: number } | null> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");

  // Use the same current logical display dimensions as UiAutomator2 and the
  // rest of the mobile input path. UIAutomator root bounds can omit the
  // bottom navigation area and must not define calibration's coordinate space.
  const { w: screenW, h: screenH } = getScreenSize(serial);
  if (!screenW || !screenH) {
    onLog?.("[keyboard-calibration] capture unavailable: missing logical display dimensions");
    return null;
  }

  // Use cached device info if available, otherwise discover it now.
  let devInfo = _calDeviceInfoCache.get(serial);
  const usedCachedDevice = Boolean(devInfo);
  if (!devInfo) {
    const discovered = await _getTouchDeviceInfo(adb, serial);
    if (!discovered) {
      onLog?.("[keyboard-calibration] capture unavailable: no compatible touchscreen found by getevent -lp");
      return null;
    }
    _calDeviceInfoCache.set(serial, discovered);
    devInfo = discovered;
  }
  const { device, minX, maxX, minY, maxY } = devInfo;
  const rangeX = maxX - minX;
  const rangeY = maxY - minY;
  onLog?.(
    `[keyboard-calibration] capture ready: device=${device}, cached=${usedCachedDevice}, timeoutMs=${timeoutMs}, ` +
    `rawX=${minX}..${maxX}, rawY=${minY}..${maxY}, display=${screenW}x${screenH}`,
  );

  return new Promise<{ x: number; y: number } | null>((resolve) => {
    let rawX: number | null = null;
    let rawY: number | null = null;
    let resolved = false;
    const startedAt = Date.now();
    let eventLines = 0;
    let xEvents = 0;
    let yEvents = 0;
    let syncEvents = 0;
    let stderr = "";

    const child = spawn(adb, ["-s", serial, "shell", "getevent", "-l", device]);
    // Observation only. Do not feed this stream into coordinate capture or
    // change the selected input used by working devices.
    const inputCounts = new Map<string, { events: number; x: number; y: number }>();
    const observedTouchDevices = new Map<string, {
      device: string; minX: number; maxX: number; minY: number; maxY: number;
    }>();
    const observedPoints = new Map<string, { x?: number; y?: number; complete?: boolean }>();
    const tryObservedTouch = () => {
      if (resolved || xEvents > 0 || yEvents > 0) return;
      const active = [...inputCounts.entries()].filter(([path, counts]) =>
        counts.x > 0 && counts.y > 0 && observedTouchDevices.has(path),
      );
      if (active.length !== 1) return;
      const path = active[0][0];
      const point = observedPoints.get(path);
      const bounds = observedTouchDevices.get(path)!;
      if (!point?.complete || point.x === undefined || point.y === undefined) return;
      const x = Math.round(Math.min(1, Math.max(0,
        (point.x - bounds.minX) / (bounds.maxX - bounds.minX),
      )) * (screenW - 1));
      const y = Math.round(Math.min(1, Math.max(0,
        (point.y - bounds.minY) / (bounds.maxY - bounds.minY),
      )) * (screenH - 1));
      _calDeviceInfoCache.set(serial, bounds);
      onLog?.(`[keyboard-calibration] captured observed touchscreen=${path}, mapped=(${x},${y}), previous=${device}`);
      finish({ x, y }, "captured-observed-input");
    };
    let observer: ReturnType<typeof spawn> | undefined;
    let observerError = "";
    let observerBuffer = "";
    if (diagnoseAllInputs) {
      observer = spawn(adb, ["-s", serial, "shell", "getevent", "-l"]);
      observer.stdout?.on("data", (chunk: Buffer) => {
        if (resolved) return;
        observerBuffer = (observerBuffer + chunk.toString()).slice(-65536);
        const lines = observerBuffer.split("\n");
        observerBuffer = lines.pop() ?? "";
        for (const line of lines) {
          const source = line.match(/\/dev\/input\/event\d+/)?.[0];
          if (!source || (!inputCounts.has(source) && inputCounts.size >= 64)) continue;
          const counts = inputCounts.get(source) ?? { events: 0, x: 0, y: 0 };
          counts.events++;
          if (/ABS_(?:MT_POSITION_)?X\b/.test(line)) counts.x++;
          if (/ABS_(?:MT_POSITION_)?Y\b/.test(line)) counts.y++;
          inputCounts.set(source, counts);
          const point = observedPoints.get(source) ?? {};
          const value = line.match(/([0-9a-f]{8})\s*$/i);
          if (/ABS_MT_POSITION_X/.test(line) && value) {
            point.x = parseInt(value[1], 16);
            point.complete = false;
          }
          if (/ABS_MT_POSITION_Y/.test(line) && value) {
            point.y = parseInt(value[1], 16);
            point.complete = false;
          }
          if (/SYN_REPORT/.test(line) && point.x !== undefined && point.y !== undefined) {
            point.complete = true;
          }
          observedPoints.set(source, point);
        }
        tryObservedTouch();
      });
      observer.stderr?.on("data", (chunk: Buffer) => {
        if (!resolved) observerError = (observerError + chunk.toString()).slice(0, 1500);
      });
      observer.on("error", error => {
        if (!resolved) observerError = error.message.slice(0, 1500);
      });
      observer.on("close", (code, signal) => {
        if (!resolved) onLog?.(`[keyboard-calibration] input observer closed: code=${code}, signal=${signal}`);
      });
      // Discovery is asynchronous and read-only; never delays normal capture.
      void runAdb(adb, ["-s", serial, "shell", "getevent", "-lp"], 8000).then(output => {
        const inputs = output.split(/^add device \d+:/m).flatMap(block => {
          const path = block.match(/^\s*(\/dev\/input\/\S+)/m)?.[1];
          if (!path) return [];
          const x = block.match(/ABS_MT_POSITION_X\s*:.*?min\s+(-?\d+).*?max\s+(-?\d+)/i);
          const y = block.match(/ABS_MT_POSITION_Y\s*:.*?min\s+(-?\d+).*?max\s+(-?\d+)/i);
          if (x && y) {
            const bounds = {
              device: path,
              minX: Number(x[1]), maxX: Number(x[2]),
              minY: Number(y[1]), maxY: Number(y[2]),
            };
            if (bounds.maxX > bounds.minX && bounds.maxY > bounds.minY) {
              observedTouchDevices.set(path, bounds);
            }
          }
          return [{
            path,
            name: block.match(/name:\s*"([^"]*)"/)?.[1]?.slice(0, 100) ?? "unknown",
            multitouchX: /ABS_MT_POSITION_X/.test(block),
            multitouchY: /ABS_MT_POSITION_Y/.test(block),
            absoluteX: /\bABS_X\b/.test(block),
            absoluteY: /\bABS_Y\b/.test(block),
          }];
        }).slice(0, 64);
        onLog?.(`[keyboard-calibration] input inventory: ${JSON.stringify(inputs)}`);
        tryObservedTouch();
      }).catch(error => {
        onLog?.(`[keyboard-calibration] input inventory failed: ${String(error?.message ?? error).slice(0, 1500)}`);
      });
    }

    const finish = (result: { x: number; y: number } | null, reason: string) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      onLog?.(
        `[keyboard-calibration] capture finished: reason=${reason}, device=${device}, ` +
        `elapsedMs=${Date.now() - startedAt}, eventLines=${eventLines}, ` +
        `xEvents=${xEvents}, yEvents=${yEvents}, syncEvents=${syncEvents}, ` +
        `parsedX=${rawX !== null}, parsedY=${rawY !== null}` +
        (stderr ? `, stderr=${JSON.stringify(stderr)}` : ""),
      );
      if (diagnoseAllInputs) {
        onLog?.(`[keyboard-calibration] input observer summary: selected=${device}, sources=${JSON.stringify(Object.fromEntries(inputCounts))}, error=${JSON.stringify(observerError || null)}`);
        // Some phones advertise an inactive touchscreen before the real one.
        // Preserve successful readers; only replace a silent reader with one
        // unambiguous, observed multitouch source, using its own axis bounds.
        if (!result && reason === "timeout" && eventLines === 0) {
          const active = [...inputCounts.entries()].filter(([path, counts]) =>
            path !== device && counts.x > 0 && counts.y > 0 && observedTouchDevices.has(path),
          );
          if (active.length === 1) {
            const replacement = observedTouchDevices.get(active[0][0])!;
            _calDeviceInfoCache.set(serial, replacement);
            onLog?.(
              `[keyboard-calibration] selected input was silent; next capture will use observed touchscreen=${replacement.device}, ` +
              `rawX=${replacement.minX}..${replacement.maxX}, rawY=${replacement.minY}..${replacement.maxY}`,
            );
          }
        }
      }
      try { child.kill(); } catch { /**/ }
      try { observer?.kill(); } catch { /**/ }
      resolve(result);
    };

    const timer = setTimeout(() => finish(null, "timeout"), timeoutMs);
    // Bounded command errors only: never log raw touch streams or typed text.
    child.stderr?.on("data", (chunk: Buffer) => {
      if (!resolved && stderr.length < 1500) {
        stderr += chunk.toString().slice(0, 1500 - stderr.length);
      }
    });

    let buf = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) eventLines++;
        if (/SYN_REPORT/.test(line)) syncEvents++;
        if (/ABS_MT_POSITION_X/.test(line)) {
          xEvents++;
          const m = line.match(/([0-9a-f]{8})\s*$/i);
          if (m) rawX = parseInt(m[1], 16);
        } else if (/ABS_MT_POSITION_Y/.test(line)) {
          yEvents++;
          const m = line.match(/([0-9a-f]{8})\s*$/i);
          if (m) rawY = parseInt(m[1], 16);
        } else if (/SYN_REPORT/.test(line) && rawX !== null && rawY !== null) {
          // First complete touch-down event captured. Normalize within the
          // touchscreen's advertised axis bounds before mapping to the current
          // logical display. Clamp out-of-range noise instead of allowing a
          // stale/raw calibration value to escape the screen.
          const normalizedX = Math.min(1, Math.max(0, (rawX - minX) / rangeX));
          const normalizedY = Math.min(1, Math.max(0, (rawY - minY) / rangeY));
          const x = Math.round(normalizedX * (screenW - 1));
          const y = Math.round(normalizedY * (screenH - 1));
          onLog?.(
            `[keyboard-calibration] captured raw=(${rawX},${rawY}) ` +
            `mapped=(${x},${y}) display=${screenW}x${screenH}`,
          );
          finish({ x, y }, "captured");
        }
      }
    });

    child.on("error", (error) => {
      if (!resolved) stderr = `${stderr} ${error.message}`.slice(0, 1500);
      finish(null, "process-error");
    });
    child.on("close", (code, signal) => finish(null, `process-close(code=${code},signal=${signal})`));
  });
}

/**
 * Type text using a pre-calibrated key map (getevent-captured coordinates).
 * Each character is sent as a UiAutomator2 click at its saved keyboard key.
 */
type CalibratedKeyboardLayer = "letters" | "symbols" | "moreSymbols";
type CalibratedKeyboardFailure = {
  code: "missing-calibration-coordinate" | "uiautomator2-input-failed" | "unknown-tap-failure";
  control: string;
  phase: "preflight" | "layer-transition";
  fromLayer?: CalibratedKeyboardLayer;
  targetLayer?: CalibratedKeyboardLayer;
  transitionStep?: string;
  x?: number;
  y?: number;
  error?: string;
};

export async function typeViaCalibrationMap(
  serial: string,
  text: string,
  map: KeyCalibrationMap,
  onLog: ((msg: string) => void) | undefined,
  typingProfile: TypingSpeedProfile | undefined,
  options?: { disableHumanErrors?: boolean; shiftEnterNewlines?: boolean; debugLabel?: string; compactLogs?: boolean; redactKeyLabels?: boolean; onProgress?: () => void; batchTaps?: boolean; measureTapTimings?: boolean; bestEffortTyping?: boolean },
): Promise<{
  ok: boolean;
  missing: string[];
  fatal?: boolean;
  failure?: CalibratedKeyboardFailure;
}> {
  if (!typingProfile ||
      !Number.isFinite(typingProfile.minMs) ||
      !Number.isFinite(typingProfile.maxMs) ||
      !Number.isFinite(typingProfile.errorPercentMin) ||
      !Number.isFinite(typingProfile.errorPercentMax) ||
      !Number.isFinite(typingProfile.dwellMinMs) ||
      !Number.isFinite(typingProfile.dwellMaxMs) ||
      !Number.isFinite(typingProfile.hesitationMinMs) ||
      !Number.isFinite(typingProfile.hesitationMaxMs)) {
    throw new Error("Complete Typing Speed Profile, including dwell and hesitation, is required for calibrated typing");
  }
  const missing: string[] = [];
  // A newly focused Instagram text field opens Gboard on its letters layer.
  // Do not trust the process-local cached layer here: a previous typing run
  // may have been interrupted after tapping ?123, leaving the cache out of
  // sync with the keyboard that Android presents for this new field.  Using
  // the stale state makes the first punctuation character tap the wrong
  // physical key while every UiAutomator2 click still appears successful.
  let layer: "letters" | "symbols" | "moreSymbols" = "letters";
  _calKeyboardLayer.set(serial, layer);
  const display = getScreenSize(serial);
  const pendingTaps: CalibratedTapBatchItem[] = [];
  let lastTapFailure: Omit<CalibratedKeyboardFailure, "phase" | "fromLayer" | "targetLayer" | "transitionStep"> | undefined;
  let fatalFailure: CalibratedKeyboardFailure | undefined;
  const flushPendingTaps = async () => {
    while (pendingTaps.length > 0) {
      const batch = pendingTaps.splice(0, MAX_CALIBRATED_TAPS_PER_BATCH);
      try {
        const timings = await runCalibratedTapBatch(serial, batch, options?.measureTapTimings);
        for (const _tap of batch) options?.onProgress?.();
        if (options?.batchTaps) {
          onLog?.(
            `[${options?.debugLabel ?? "cal-keyboard"}] sent ${batch.length} calibrated key tap(s) ` +
            `in ${timings.totalMs}ms (UiAutomator2 ${timings.driverMs}ms, queued ${timings.gateWaitMs}ms, ` +
            `configured pauses ${timings.configuredPauseMs}ms)`,
          );
          if (options?.measureTapTimings) {
            const timingDetails = timings.tapTimings
              .map(({ key, elapsedMs }) => `${JSON.stringify(key)}:${elapsedMs}ms`)
              .join(", ");
            onLog?.(
              `[${options.debugLabel ?? "cal-keyboard"}] per-tap UiAutomator2 timings ` +
              `(${timings.tapTimings.length}/${batch.length} captured, 10ms resolution): ` +
              `[${timingDetails}]`,
            );
          }
        }
      } catch (error) {
        if (!options?.bestEffortTyping) throw error;
        const detail = String((error as Error)?.message ?? error).replace(/\s+/g, " ").slice(0, 240);
        onLog?.(
          `[${options?.debugLabel ?? "cal-keyboard"}] UiAutomator2 key batch failed (${batch.length} tap(s)); ` +
          `continuing with the next batch without verifying typed text: ${JSON.stringify(detail)}`,
        );
      }
    }
  };
  const activeIme = options?.compactLogs ? "" : await getActiveInputMethodPackage(serial).catch(() => "");
  if (!options?.compactLogs) onLog?.(
    `[cal-keyboard] typing-session start serial=${serial} display=${display.w}x${display.h} ` +
    `ime=${activeIme || "unknown"} initialLayer=${layer} textLength=${text.length} ` +
    `typingGapMs=${typingProfile.minMs}-${typingProfile.maxMs} ` +
    `keyDwellMs=${typingProfile.dwellMinMs}-${typingProfile.dwellMaxMs} ` +
    `hesitationMs=${typingProfile.hesitationMinMs}-${typingProfile.hesitationMaxMs} ` +
    `errorPercent=${typingProfile.errorPercentMin}-${typingProfile.errorPercentMax} ` +
    `debugLabel=${options?.debugLabel ?? "none"}`,
  );

  const tapMapped = async (
    label: string,
    description = label,
    _dwellOverrideMs?: number,
    allowDestructive = false,
  ): Promise<boolean> => {
    lastTapFailure = undefined;
    if (/(?:backspace|delete|forward[ -]?delete)/i.test(label) ||
        /(?:backspace|delete|forward[ -]?delete)/i.test(description)) {
      if (!allowDestructive) {
        onLog?.(`[cal-keyboard] denied destructive key '${description}'`);
        return false;
      }
    }
    const dwellMin = allowDestructive && _dwellOverrideMs != null
      ? Math.max(0, _dwellOverrideMs)
      : Math.max(0, Math.min(typingProfile.minMs, typingProfile.maxMs));
    const dwellMax = allowDestructive && _dwellOverrideMs != null
      ? dwellMin
      : Math.max(dwellMin, typingProfile.maxMs);
    if (!options?.compactLogs && allowDestructive && options?.debugLabel) {
      onLog?.(
        `[${options.debugLabel}] destructive-key permitted key=${JSON.stringify(description)} ` +
        `dwell=${dwellMin}ms layer=${layer} configuredTyping=${typingProfile.minMs}-${typingProfile.maxMs}ms`,
      );
    }
    const aliases: Record<string, string[]> = {
      "'": ["'", "apostrophe", "singleQuote", "single-quote"],
      "\"": ["\"", "quote", "doubleQuote", "double-quote"],
    };
    const pos = [label, ...(aliases[label] ?? [])]
      .map(alias => map[alias])
      .find(candidate => candidate && Number.isFinite(candidate.x) && Number.isFinite(candidate.y));
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
      lastTapFailure = {
        code: "missing-calibration-coordinate",
        control: label,
      };
      if (!options?.compactLogs || ["abc", "symbols", "moreSymbols"].includes(label)) {
        onLog?.(
          `[${options?.debugLabel ?? "cal-keyboard"}] calibrated control missing ` +
          `control=${label} layer=${layer} cause=missing-calibration-coordinate`,
        );
      }
      return false;
    }
    if (!options?.compactLogs && options?.debugLabel) {
      onLog?.(
        `[${options.debugLabel}] tap-plan key=${JSON.stringify(description)} ` +
        `coordinate=(${pos.x},${pos.y}) layer=${layer} display=${display.w}x${display.h}`,
      );
    }
    const dispatched = applySmallTapOffset(pos.x, pos.y);
    if (!options?.compactLogs) logger.info({
      serial,
      key: options?.redactKeyLabels ? "[redacted]" : description,
      requestedX: Math.round(pos.x),
      requestedY: Math.round(pos.y),
      x: dispatched.x,
      y: dispatched.y,
      jitterPx: dispatched.jitterPx,
      layer,
    }, "[cal-keyboard] tap dispatched");
    const tapStartedAt = Date.now();
    const pause = dwellMin + Math.round(Math.random() * (dwellMax - dwellMin));
    const layerControl = label === "abc" || label === "symbols" || label === "moreSymbols";
    if (options?.batchTaps && !layerControl) {
      pendingTaps.push({
        x: dispatched.x,
        y: dispatched.y,
        pauseMs: pause,
        key: options?.redactKeyLabels ? "[redacted]" : description,
      });
      if (pendingTaps.length >= MAX_CALIBRATED_TAPS_PER_BATCH) await flushPendingTaps();
      return true;
    }
    try {
      if (options?.batchTaps) await flushPendingTaps();
      // A zero-distance swipe is not a tap with a configurable dwell: on
      // Xiaomi/MIUI it can be interpreted as a long-press and emit repeats.
      // Calibration records coordinates, so emit exactly one native tap and
      // keep human pacing in the delay below. Never turn a character tap into
      // a gesture.
      await runInputShell(
        serial,
        ["tap", String(dispatched.x), String(dispatched.y)],
        "calibrated-tap",
      );
      options?.onProgress?.();
    } catch (e: any) {
      const error = String(e?.message ?? e ?? "unknown error").replace(/\s+/g, " ").slice(0, 300);
      lastTapFailure = {
        code: "uiautomator2-input-failed",
        control: label,
        x: dispatched.x,
        y: dispatched.y,
        error,
      };
      onLog?.(
        `[${options?.debugLabel ?? "cal-keyboard"}] calibrated control tap failed ` +
        `control=${label} layer=${layer} point=(${dispatched.x},${dispatched.y}) ` +
        `cause=uiautomator2-input-failed error=${JSON.stringify(error)}`,
      );
      return false;
    }
    if (!options?.compactLogs) {
      onLog?.(`[cal-keyboard] tapped ${description} at (${dispatched.x},${dispatched.y}) requested=(${pos.x},${pos.y}) elapsed=${Date.now() - tapStartedAt}ms`);
    }
    if (!options?.compactLogs && options?.debugLabel && /(?:shift|enter|backspace|delete)/i.test(description)) {
      onLog?.(`[${options.debugLabel}] key-event=${description} coordinate=(${pos.x},${pos.y})`);
    }
    if (!options?.compactLogs) onLog?.(`[cal-keyboard] pacing after ${description}: ${pause}ms (range=${dwellMin}-${dwellMax}ms)`);
    const pacingStartedAt = Date.now();
    await _sleep(pause);
    const pacingElapsedMs = Date.now() - pacingStartedAt;
    if (!options?.compactLogs) logger.info({
      serial,
      key: description,
      scheduledMs: pause,
      elapsedMs: pacingElapsedMs,
      configuredMinMs: dwellMin,
      configuredMaxMs: dwellMax,
      completed: true,
    }, "[cal-keyboard] pacing completed");
    if (!options?.compactLogs) onLog?.(`[cal-keyboard] pacing completed after ${description}: elapsed=${pacingElapsedMs}ms scheduled=${pause}ms`);
    return true;
  };
  const maybeHumanError = async () => {
    if (options?.disableHumanErrors) {
      if (!options.compactLogs && options.debugLabel) onLog?.(`[${options.debugLabel}] human-error correction skipped (disabled)`);
      return;
    }
    if (!typingProfile || !map.backspace) {
      if (options?.debugLabel) onLog?.(`[${options.debugLabel}] human-error correction unavailable`);
      return;
    }
    const lo = Math.max(0, Math.min(typingProfile.errorPercentMin, typingProfile.errorPercentMax));
    const hi = Math.min(100, Math.max(lo, typingProfile.errorPercentMax));
    if (options?.debugLabel) {
      onLog?.(
        `[${options.debugLabel}] human-error config probability=${lo}-${hi}% ` +
        `typingGap=${typingProfile.minMs}-${typingProfile.maxMs}ms ` +
        `backspaceMap=${map.backspace ? "present" : "missing"} layer=${layer}`,
      );
    }
    const errorRoll = Math.random() * 100;
    const errorThreshold = lo + Math.random() * (hi - lo);
    if (options?.debugLabel) {
      onLog?.(
        `[${options.debugLabel}] human-error roll=${errorRoll.toFixed(3)} ` +
        `threshold=${errorThreshold.toFixed(3)}% range=${lo}-${hi}% layer=${layer}`,
      );
    }
    if (errorRoll >= errorThreshold) {
      if (options?.debugLabel) onLog?.(`[${options.debugLabel}] human-error correction not selected`);
      return;
    }
    const candidates = Object.keys(map).filter(k => /^[a-z]$/i.test(k) && k !== "backspace");
    const wrong = candidates[Math.floor(Math.random() * candidates.length)];
    if (!wrong) return;
    if (options?.debugLabel) {
      onLog?.(
        `[${options.debugLabel}] human-error correction selected ` +
        `wrongKey=${wrong} intendedCorrection=one-character`,
      );
    }
    const typoStartedAt = Date.now();
    const typoSent = await tapMapped(wrong, `intentional typing error '${wrong}'`);
    onLog?.(
      `[${options?.debugLabel ?? "cal-keyboard"}] human-error typo-result key=${wrong} ` +
      `sent=${typoSent} elapsed=${Date.now() - typoStartedAt}ms`,
    );
    // Do not tap the calibrated Backspace key here. On Gboard/MIUI that
    // coordinate can behave like a held key even with a short requested dwell
    // and delete the preceding real word/characters. Android's DEL key event
    // removes exactly one committed character: the injected typo.
    const backspaceStartedAt = Date.now();
    let backspaceSent = false;
    try {
      await deleteOneCharacterForTyping(serial);
      backspaceSent = true;
      await _sleep(35 + Math.round(Math.random() * 65));
    } catch {
      backspaceSent = false;
    }
    onLog?.(
      `[${options?.debugLabel ?? "cal-keyboard"}] human-error backspace-result ` +
      `sent=${backspaceSent} elapsed=${Date.now() - backspaceStartedAt}ms ` +
        `expectedSingleDelete=true dwell=35ms layer=${layer}`,
    );
  };
  const waitWordHesitation = async () => {
    const hesitationMin = Math.max(0, Math.min(typingProfile.hesitationMinMs, typingProfile.hesitationMaxMs));
    const hesitationMax = Math.max(hesitationMin, typingProfile.hesitationMaxMs);
    const hesitation = hesitationMin + Math.round(Math.random() * (hesitationMax - hesitationMin));
    if (options?.batchTaps && pendingTaps.length > 0) {
      pendingTaps[pendingTaps.length - 1].pauseMs += hesitation;
    } else {
      await _sleep(hesitation);
    }
  };

  const failLayerSwitch = (
    targetLayer: CalibratedKeyboardLayer,
    transitionStep: string,
    expectedControl: string,
  ): boolean => {
    const tapFailure = lastTapFailure ?? {
      code: "unknown-tap-failure" as const,
      control: expectedControl,
    };
    const currentFailure: CalibratedKeyboardFailure = {
      ...tapFailure,
      phase: "layer-transition",
      fromLayer: layer,
      targetLayer,
      transitionStep,
    };
    if (options?.bestEffortTyping) {
      layer = targetLayer;
      _calKeyboardLayer.set(serial, layer);
      onLog?.(
        `[${options?.debugLabel ?? "cal-keyboard"}] keyboard layer tap failed; continuing without a layout check ` +
        `from=${currentFailure.fromLayer} target=${targetLayer} step=${transitionStep} control=${currentFailure.control} ` +
        `cause=${currentFailure.code}` +
        (currentFailure.error ? ` error=${JSON.stringify(currentFailure.error)}` : ""),
      );
      return true;
    }
    fatalFailure ??= currentFailure;
    onLog?.(
      `[${options?.debugLabel ?? "cal-keyboard"}] fatal keyboard layer transition ` +
      `from=${layer} target=${targetLayer} step=${transitionStep} control=${currentFailure.control} ` +
      `cause=${currentFailure.code}` +
      (currentFailure.x !== undefined && currentFailure.y !== undefined ? ` point=(${currentFailure.x},${currentFailure.y})` : "") +
      (currentFailure.error ? ` error=${JSON.stringify(currentFailure.error)}` : ""),
    );
    return false;
  };

  const switchLayer = async (target: CalibratedKeyboardLayer): Promise<boolean> => {
    if (layer === target) return true;
    // The extended symbols screen is reached through ?123 first, and the
    // regular symbols screen is reached through ABC when returning from it.
    // Do not jump directly between non-adjacent layers: the saved coordinate
    // is a real key tap, so the intermediate screen matters.
    if (target === "letters") {
      // On Gboard, ABC from the extended-symbol page returns to ?123 first.
      // A second ABC tap is required to reach the letters page.
      if (layer === "moreSymbols") {
        const returnedToSymbols = await tapMapped("abc", "ABC (back to symbols)");
        if (!returnedToSymbols) return failLayerSwitch(target, "moreSymbols-to-symbols", "abc");
        await _sleep(120 + Math.round(Math.random() * 380));
        layer = "symbols";
        _calKeyboardLayer.set(serial, layer);
      }
      const switched = await tapMapped("abc", "ABC");
      if (!switched) return failLayerSwitch(target, `${layer}-to-letters`, "abc");
      if (switched) {
        await _sleep(120 + Math.round(Math.random() * 380));
        layer = "letters";
        _calKeyboardLayer.set(serial, layer);
      }
      return switched;
    }
    if (target === "symbols") {
      if (layer === "moreSymbols") {
        const returnedToLetters = await tapMapped("abc", "ABC");
        if (!returnedToLetters) return failLayerSwitch(target, "moreSymbols-to-letters", "abc");
        layer = "letters";
        _calKeyboardLayer.set(serial, layer);
      }
      const switched = await tapMapped("symbols", "?123");
      if (!switched) return failLayerSwitch(target, `${layer}-to-symbols`, "symbols");
      if (switched) {
        await _sleep(120 + Math.round(Math.random() * 380));
        layer = "symbols";
        _calKeyboardLayer.set(serial, layer);
      }
      return switched;
    }
    if (layer === "letters") {
      const switchedToSymbols = await tapMapped("symbols", "?123");
      if (!switchedToSymbols) return failLayerSwitch(target, "letters-to-symbols", "symbols");
      layer = "symbols";
      _calKeyboardLayer.set(serial, layer);
    }
    const switched = await tapMapped("moreSymbols", "more symbols");
    if (!switched) return failLayerSwitch(target, "symbols-to-moreSymbols", "moreSymbols");
    if (switched) {
      await _sleep(120 + Math.round(Math.random() * 380));
      layer = "moreSymbols";
      _calKeyboardLayer.set(serial, layer);
    }
    return switched;
  };

  // These punctuation keys are available on the ABC layer in the common
  // Android keyboards used by the farm. The remaining punctuation is captured
  // on the two symbols layers below.
  const abcPunctuation = new Set([",", "."]);
  const moreSymbolChars = new Set([
    "~", "`", "|", "•", "√", "π", "÷", "×", "§", "∆", "£", "€", "¥",
    "^", "°", "{", "}", "[", "]", "\\", "<", ">",
  ]);

  let charIndex = 0;
  let fatal = false;
  for (const ch of text) {
    const debugChar = ch === "\n" ? "\\n" : ch === " " ? "<space>" : ch;
    if (!options?.compactLogs && options?.debugLabel) onLog?.(`[${options.debugLabel}] char ${charIndex + 1}/${text.length} begin=${debugChar}`);
    await maybeHumanError();
    const label = ch === " " ? "space" : ch === "\n" ? "enter" : ch.toLowerCase();
    if (ch === " " || ch === "\n") {
      if (!await switchLayer("letters")) {
        missing.push(ch);
        fatal = true;
        break;
      }
      if (ch === "\n") {
        // A bio newline must not use Shift+Enter. On the farm keyboard that
        // combination can enter selection/navigation mode and act on the last
        // word. Send Android's plain Enter key event instead.
        try {
          if (options?.batchTaps) await flushPendingTaps();
          await keyevent(serial, 66); // KEYCODE_ENTER
          onLog?.(options?.debugLabel
            ? `[${options.debugLabel}] newline: plain KEYCODE_ENTER (66); no Shift`
            : "[cal-keyboard] newline: plain KEYCODE_ENTER (66); no Shift");
          const min = Math.max(0, Math.min(typingProfile.minMs, typingProfile.maxMs));
          const max = Math.max(min, typingProfile.maxMs);
          await _sleep(min + Math.round(Math.random() * (max - min)));
        } catch {
          missing.push(ch);
        }
      } else if (!await tapMapped(label, "space")) {
        missing.push(ch);
      }
        if (ch === " ") {
          await waitWordHesitation();
        }
      if (!options?.compactLogs && options?.debugLabel) onLog?.(`[${options.debugLabel}] char ${charIndex + 1}/${text.length} end=${debugChar}`);
      charIndex++;
      continue;
    }

    if (/^[a-z]$/i.test(ch) || abcPunctuation.has(ch)) {
      if (!await switchLayer("letters")) {
        missing.push(ch);
        fatal = true;
        break;
      }

      if (ch !== ch.toLowerCase()) {
        if (!await tapMapped("shift", "Shift")) {
          missing.push(ch);
          continue;
        }
      }
      if (!await tapMapped(map[label] ? label : ch, ch)) missing.push(ch);
      if (!options?.compactLogs && options?.debugLabel) onLog?.(`[${options.debugLabel}] char ${charIndex + 1}/${text.length} end=${debugChar}`);
      charIndex++;
      continue;
    }

    if (moreSymbolChars.has(ch)) {
      if (!await switchLayer("moreSymbols")) {
        missing.push(ch);
        fatal = true;
        break;
      }
    } else if (!await switchLayer("symbols")) {
      missing.push(ch);
      fatal = true;
      break;
    }

    if (!await tapMapped(map[label] ? label : ch, ch)) {
      // A symbol can be on the extended layer even if the caller did not
      // classify it above; make one explicit attempt after the layer switch.
      if (!moreSymbolChars.has(ch) && map[ch]) {
        if (!await switchLayer("moreSymbols")) {
          missing.push(ch);
          fatal = true;
          break;
        }
        if (await tapMapped(ch, ch)) continue;
      }
      missing.push(ch);
    }
    if (ch === "." || ch === "_") await waitWordHesitation();
    if (!options?.compactLogs && options?.debugLabel) onLog?.(`[${options.debugLabel}] char ${charIndex + 1}/${text.length} end=${debugChar}`);
    charIndex++;
  }

  // Leave the IME on its normal letters layer. This matters when a symbol or
  // digit was the final character, and prevents the next isolated caller from
  // inheriting the symbols screen and typing into the wrong key positions.
  if (layer !== "letters" && !await switchLayer("letters")) fatal = true;
  if (options?.batchTaps) await flushPendingTaps();
  _calKeyboardLayer.set(serial, layer);
  if (!options?.compactLogs) onLog?.(
    `[cal-keyboard] typing-session end serial=${serial} display=${display.w}x${display.h} ` +
    `ime=${activeIme || "unknown"} finalLayer=${layer} ok=${missing.length === 0} ` +
    `missing=${missing.join(",") || "none"}`,
  );
  return {
    ok: missing.length === 0 && !fatal,
    missing,
    ...(fatal ? { fatal: true } : {}),
    ...(fatalFailure ? { failure: fatalFailure } : {}),
  };
}

/**
 * After typing a username in Instagram's search bar, wait for results and
 * tap the first result matching that username. Returns true if tapped.
 *
 * Instagram's search is a network round-trip — results can take 1–5 s to
 * appear in the accessibility tree even when they are visually visible.
 * The caller has already typed the username, but Instagram still needs a
 * short network/render settle. Use one compact settle rather than stacking
 * several multi-second waits between targets; exact matching remains required.
 */
export async function findAndTapUserInSearch(
  serial: string,
  username: string,
  onLog?: (msg: string) => void,
): Promise<{ found: boolean; profileXml?: string }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const clean = username.replace(/^@/, "");

  // The caller has completed calibrated typing, but Instagram's search request
  // and result rows can still lag behind the final key tap.
  await _sleep(1000);

  {
    // ── Candidate selection ───────────────────────────────────────────────────
    //
    // Fix 5 (26 Jul 2026) — avatar-ring positive signal replaces broken chip
    // filter:
    //
    //   Problem: Instagram's search results page can show 0, 1, or 2 "chip"
    //   rows above the real user-profile rows.  Chips are either a search-
    //   keyword chip (magnifying-glass icon, text="@username") or a recent-
    //   search chip (clock icon, text="@username").  Both carry the searched
    //   username as their text, so they matched the text-scan and were being
    //   tapped as if they were profile rows.
    //
    //   The previous chip filter checked id="row_search_keyword_title" but
    //   raw UIAutomator XML uses resource-id="com.instagram.android:id/..."
    //   — the substring id=" never appears next to the id name, so the filter
    //   never matched and chips continued to slip through.
    //
    //   Fix: instead of excluding chip nodes (fragile), positively identify
    //   real profile rows by scanning for row_search_avatar_in_ring /
    //   row_search_avatar_with_ring nodes.  These resource-ids are present
    //   ONLY in real user-profile rows (they carry the circular avatar with
    //   story ring); chip rows show a search or clock icon via a completely
    //   different node tree and never contain these ids.
    //
    //   The avatar ring node's vertical center equals its containing row's
    //   vertical center (confirmed from UIAutomator dump: ring bounds
    //   [904,600][1025,721] cy=661, row bounds [0,578][1080,743] cy=661).
    //   We tap at screen-horizontal-centre × ring-vertical-centre.
    //
    //   Text-match candidates (fix 1–4 logic) are kept as a secondary
    //   fallback for the rare case where IG does not expose avatar-ring nodes.

    // Primary: require an exact username node. Avatar-ring nodes identify real
    // profile rows, but they do not identify WHICH profile row they belong to.
    // Tapping the first ring (or using DPAD order) can therefore follow an
    // unrelated account when Instagram omits the requested username. On some
    // Instagram builds the exact username label is not itself clickable even
    // though tapping its center opens the row, so actionOwnerIndex is not an
    // identity gate here.
    const normalizeUsernameLabel = (value: string) =>
      value
        .normalize("NFKC")
        .replace(/[\u200B-\u200F\uFEFF]/g, "")
        .trim()
        .toLocaleLowerCase();
    const cleanLc = normalizeUsernameLabel(clean);
    const exactNames = new Set([cleanLc, `@${cleanLc}`]);
    const exactUserPositions: Array<{ x: number; y: number }> = [];
    const exactUserSeen = new Set<string>();
    let disabledExactLabelCount = 0;
    let xml = "";
    let searchNodes: LiveActionNode[] = [];
    let completeDumpCount = 0;
    let matchScan = 0;
    const maxResultScans = 3;
    const retryDelayMs = 900;

    // Take fresh trees rather than treating a single early snapshot as a
    // definitive search miss. Only an exact username match can authorize a
    // tap; the retries never fall back to a row index, avatar, or coordinate.
    for (let scan = 1; scan <= maxResultScans; scan++) {
      if (scan > 1) await _sleep(retryDelayMs);
      const currentXml = await _uiDump(adb, serial).catch(() => "");
      if (!currentXml) {
        if (scan < maxResultScans) {
          onLog?.(`Follow: @${clean} result scan ${scan}/${maxResultScans} had no complete UI dump — retrying`);
        }
        continue;
      }

      xml = currentXml;
      completeDumpCount++;
      searchNodes = _liveActionNodes(xml);
      exactUserPositions.length = 0;
      exactUserSeen.clear();
      disabledExactLabelCount = 0;
      for (const node of searchNodes) {
        if (/android\.widget\.EditText$/i.test(node.className)) continue;
        if (node.resourceId.includes("/row_search_keyword_title") ||
            node.resourceId.includes("/search_keyword_title") ||
            node.resourceId.includes("/row_search_recent_chip") ||
            node.resourceId.includes("/search_recent_chip")) continue;
        const text = normalizeUsernameLabel(node.text);
        const desc = normalizeUsernameLabel(node.contentDesc);
        if (!exactNames.has(text) && !exactNames.has(desc)) continue;
        if (!node.enabled) disabledExactLabelCount++;
        // A result's username TextView can be marked disabled even though the
        // enclosing row still responds to taps. Exact text establishes identity;
        // the post-tap profile-surface check below must still confirm navigation
        // before Follow proceeds.
        const x = node.x;
        const y = node.y;
        // Child and wrapper can both repeat the exact username. Prefer the
        // action owner when one is exposed; otherwise deduplicate by the exact
        // label's center and retain the older working text-node tap behavior.
        const key = node.actionOwnerIndex == null
          ? `point:${x},${y}`
          : `owner:${node.actionOwnerIndex}`;
        if (!exactUserSeen.has(key)) {
          exactUserSeen.add(key);
          exactUserPositions.push({ x, y });
        }
      }
      if (exactUserPositions.length > 0) {
        matchScan = scan;
        break;
      }
      if (scan < maxResultScans) {
        onLog?.(
          `Follow: @${clean} result scan ${scan}/${maxResultScans} found no exact username in ` +
          `${searchNodes.length} bounded accessibility nodes — retrying in ${retryDelayMs}ms`,
        );
      }
    }

    if (completeDumpCount === 0) {
      onLog?.(`Follow: @${clean} search-results dump stayed empty across ${maxResultScans} scans — target aborted safely`);
      return { found: false };
    }

    if (disabledExactLabelCount > 0) {
      onLog?.(
        `Follow: @${clean} exact username matched ${disabledExactLabelCount} disabled label node(s); ` +
        `retaining exact identity and requiring profile verification after tap`,
      );
    }
    exactUserPositions.sort((a, b) => a.y - b.y);
    if (exactUserPositions.length > 1) {
      onLog?.(
        `Follow: @${clean} has ${exactUserPositions.length} distinct actionable exact-username rows — ` +
        `identity is ambiguous, target aborted safely`,
      );
      return { found: false };
    }
    if (exactUserPositions.length === 0) {
      onLog?.(
        `Follow: @${clean} exact username label was not exposed after ${maxResultScans} result scans ` +
        `(${completeDumpCount} complete dumps; last complete dump had ${searchNodes.length} bounded accessibility nodes) — target aborted safely`,
      );
      return { found: false };
    }

    const ringPositions: Array<{ x: number; y: number }> = exactUserPositions;
    ringPositions.sort((a, b) => a.y - b.y); // topmost (first result) first

    // Secondary fallback: text-match scan with chip nodes excluded.
    // Used only when no avatar-ring nodes are found in the tree.
    const legacyCleanLc = clean.toLowerCase();
    const atLegacyCleanLc = `@${legacyCleanLc}`;
    const seenKeys = new Set<string>();
    const candidatePos: Array<{ x: number; y: number }> = [];
    if (ringPositions.length === 0) {
      for (const seg of xml.split(/(?=<node )/)) {
        if (!seg.startsWith("<node ")) continue;
        // Skip the search bar — it holds the typed "@username" as its text value
        if (/class="android\.widget\.EditText"/i.test(seg)) continue;
        // Skip search keyword chip nodes (resource-id contains /row_search_keyword_title
        // or /search_keyword_title — these are definitively chip nodes, never user rows).
        // Note: raw UIAutomator XML uses resource-id="com.instagram.android:id/..."
        // so the correct substring to check is /row_search_keyword_title" not id="...".
        if (seg.includes("/row_search_keyword_title\"") ||
            seg.includes("/search_keyword_title\"")) continue;
        // Exact-match on text= or content-desc= only (avoids partial substring hits)
        const segLc = seg.toLowerCase();
        const hasMatch =
          segLc.includes(`text="${legacyCleanLc}"`) ||
          segLc.includes(`text="${atLegacyCleanLc}"`) ||
          segLc.includes(`content-desc="${legacyCleanLc}"`) ||
          segLc.includes(`content-desc="${atLegacyCleanLc}"`);
        if (!hasMatch) continue;
        const bb = seg.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
        if (!bb) continue;
        const cx = Math.round((parseInt(bb[1]) + parseInt(bb[3])) / 2);
        const cy = Math.round((parseInt(bb[2]) + parseInt(bb[4])) / 2);
        const key = `${cx},${cy}`;
        if (!seenKeys.has(key)) { seenKeys.add(key); candidatePos.push({ x: cx, y: cy }); }
      }
      candidatePos.sort((a, b) => a.y - b.y); // topmost first
    }

    // Use ring positions if found (they bypass chips entirely); else text candidates.
    const finalCandidates = ringPositions;
    onLog?.(
      `Follow: @${clean} — exact username node found on scan ${matchScan}/${maxResultScans} ` +
      `(${finalCandidates.length} match${finalCandidates.length === 1 ? "" : "es"})`,
    );

    if (finalCandidates.length > 0) {
      // Try candidates top-to-bottom. After each tap, verify we landed on a
      // profile page (Follow / Following / Requested button present). The
      // post-tap verification loop is the safety net — if a chip somehow slips
      // through the avatar-ring filter we detect the miss and try the next row.
      for (let ci = 0; ci < finalCandidates.length; ci++) {
        const pos = finalCandidates[ci];
        onLog?.(`Follow: tapping @${clean} result row ${ci + 1}/${finalCandidates.length} at (${pos.x},${pos.y})`);
        await _adbTap(adb, serial, pos.x, pos.y);
        await _sleep(2000);
        const verifyXml = await _uiDump(adb, serial).catch(() => "");
        // Negative gate first: if the search results page is still on screen
        // (avatar-ring nodes present OR EditText search bar present), we did NOT
        // navigate to a profile — we hit a chip or something that kept us on the
        // results page.  The inline Follow buttons visible in each search result
        // row would otherwise fool the positive check below into thinking we
        // landed on a profile page.
        const stillOnSearchResults =
          verifyXml.includes("/row_search_avatar_in_ring\"") ||
          verifyXml.includes("/row_search_avatar_with_ring\"") ||
          /class="android\.widget\.EditText"[^>]*resource-id="[^"]*search/i.test(verifyXml);
        const onProfile = !stillOnSearchResults && (
          /(?:text|content-desc)="Follow(?:ing|ed)?"/.test(verifyXml) ||
          /(?:text|content-desc)="Requested"/.test(verifyXml) ||
          /(?:text|content-desc)="Follow"/.test(verifyXml) ||
          verifyXml.includes(":id/follow_button") ||
          verifyXml.includes(":id/follow_btn") ||
          verifyXml.includes(":id/inline_follow_button")
        );
        if (onProfile) return { found: true, profileXml: verifyXml }; // caller handles Follow tap and may reuse the verified dump
        // Not on a profile page — likely hit a chip; dismiss / back and try next row
        if (ci < finalCandidates.length - 1) {
          onLog?.(`Follow: row ${ci + 1} did not open a profile (chip?) — trying next row`);
          await runInputShell(serial, ["keyevent", "KEYCODE_BACK"], "follow-dismiss-search-result").catch(() => {});
          await _sleep(800);
        }
      }
      // All rows tried, none opened a profile. Do not report a match here:
      // the caller would otherwise continue into the profile/follow phase
      // while still on the search results screen.
      onLog?.(`Follow: no result row opened a confirmed profile for @${clean}`);
       return { found: false };
    }
  }

  // No exact username was exposed after polling. Never guess by row order,
  // generic containers, or DPAD: those can open a different account.
  onLog?.(`Follow: @${clean} exact username was not found after waiting — aborting target`);
  return { found: false };

  // ── Last-resort fallback (unreachable; retained below only as historical
  // documentation of the old unsafe behavior) ─────────────────────────────
  // Some Instagram/device combinations don't expose search result rows in the
  // accessibility tree even while they are visibly rendered. Since the exact
  // username was entered, use only device-agnostic evidence from the current
  // dump before falling back to generic directional navigation.
  //
  // Try one more node scan with generic row container resource-ids before
  // resorting to a coordinate tap — these ids appear on builds that do
  // expose containers but not individual avatar-ring or text nodes.
  {
    let verifyXml = await _uiDump(adb, serial).catch(() => "");
    if (!verifyXml.includes("com.instagram.android")) {
      onLog?.(`Follow: fallback skipped — Instagram not in foreground`);
      return false;
    }

    // Prefer an exact username node whenever the current accessibility dump
    // exposes one. This keeps the fallback tied to the requested account
    // rather than blindly selecting an unrelated visible row.
    const cleanLcFallback = clean.toLowerCase();
    const atCleanLcFallback = `@${cleanLcFallback}`;
    const exactUserPositions: Array<{ x: number; y: number }> = [];
    const exactUserSeen = new Set<string>();
    for (const seg of verifyXml.split(/(?=<node )/)) {
      if (!seg.startsWith("<node ")) continue;
      if (/class="android\.widget\.EditText"/i.test(seg)) continue;
      if (seg.includes("/row_search_keyword_title\"") ||
          seg.includes("/search_keyword_title\"")) continue;
      const segLc = seg.toLowerCase();
      const exactMatch =
        segLc.includes(`text="${cleanLcFallback}"`) ||
        segLc.includes(`text="${atCleanLcFallback}"`) ||
        segLc.includes(`content-desc="${cleanLcFallback}"`) ||
        segLc.includes(`content-desc="${atCleanLcFallback}"`);
      if (!exactMatch) continue;
      const bb = seg.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
      if (!bb) continue;
      const x = Math.round((parseInt(bb[1]) + parseInt(bb[3])) / 2);
      const y = Math.round((parseInt(bb[2]) + parseInt(bb[4])) / 2);
      const key = `${x},${y}`;
      if (!exactUserSeen.has(key)) {
        exactUserSeen.add(key);
        exactUserPositions.push({ x, y });
      }
    }
    exactUserPositions.sort((a, b) => a.y - b.y);
    if (exactUserPositions.length > 0) {
      const pos = exactUserPositions[0];
      onLog?.(`Follow: @${clean} found in fallback tree at (${pos.x},${pos.y}) — tapping exact result`);
      await _adbTap(adb, serial, pos.x, pos.y);
      await _sleep(1800);
      const profileXml = await _uiDump(adb, serial).catch(() => "");
      const stillOnSearchResults =
        profileXml.includes("/row_search_avatar_in_ring\"") ||
        profileXml.includes("/row_search_avatar_with_ring\"") ||
        /class="android\.widget\.EditText"[^>]*resource-id="[^"]*search/i.test(profileXml);
      const onProfile =
        !stillOnSearchResults &&
        (/(?:text|content-desc)="Follow(?:ing|ed)?"/.test(profileXml) ||
          /(?:text|content-desc)="Requested"/.test(profileXml) ||
          profileXml.includes(":id/follow_button") ||
          profileXml.includes(":id/follow_btn") ||
          profileXml.includes(":id/inline_follow_button"));
      if (onProfile) return true;
      onLog?.(`Follow: exact @${clean} result did not open a confirmed profile — skipping safely`);
      return false;
    }

    // Extra node scan: look for any search-result row container by resource-id.
    const rowNode =
      _findByResId(verifyXml,
        ":id/row_search_user_container",
        ":id/search_result_user",
        ":id/row_search_result_container",
        ":id/search_result_item",
      );
    if (rowNode) {
      onLog?.(`Follow: @${clean} found via row-container id at (${rowNode.x},${rowNode.y}) — tapping`);
      await _adbTap(adb, serial, rowNode.x, rowNode.y);
      await _sleep(1800);
      const profileXml = await _uiDump(adb, serial).catch(() => "");
      const stillOnSearchResults =
        profileXml.includes("/row_search_avatar_in_ring\"") ||
        profileXml.includes("/row_search_avatar_with_ring\"") ||
        /class="android\.widget\.EditText"[^>]*resource-id="[^"]*search/i.test(profileXml);
      const onProfile =
        !stillOnSearchResults &&
        (/(?:text|content-desc)="Follow(?:ing|ed)?"/.test(profileXml) ||
          /(?:text|content-desc)="Requested"/.test(profileXml) ||
          profileXml.includes(":id/follow_button") ||
          profileXml.includes(":id/follow_btn") ||
          profileXml.includes(":id/inline_follow_button"));
      if (onProfile) return true;
      onLog?.(`Follow: row-container tap did not open a confirmed profile — skipping safely`);
      return false;
    }

    // DPAD fallback — only reached when the current accessibility dump exposes
    // no usable result nodes. This is generic Android directional navigation,
    // not a device-specific coordinate or keyboard workaround.
    //
    // We typed the exact username so Instagram ranks the matching account first.
    // Rather than a fixed-percentage coordinate tap (which lands on a wrong row
    // because the first result is near the very top of the screen, not at 27%),
    // we use DPAD navigation which operates at the Android OS input level and
    // works regardless of what the accessibility tree exposes:
    //
    //   1. KEYCODE_DPAD_DOWN — moves focus from the search bar to the first
    //      focusable element below it (may be a keyword/recent-search chip).
    //   2. After a short settle, dump to check if the focused element is a chip
    //      (chip nodes carry /row_search_keyword_title or /search_keyword).
    //      If so, send another DPAD_DOWN to step past it onto the first real
    //      user profile row.
    //   3. KEYCODE_ENTER — activates the currently-focused item (the profile row).
    //
    // This avoids all pixel/percentage coordinates and works for any screen size.
    onLog?.(`Follow: @${clean} not in a11y tree — using DPAD navigation to first result`);
    runInputShell(serial, ["keyevent", "20"], "keyevent"); // KEYCODE_DPAD_DOWN (20)
    await _sleep(350);

    // Check if focus landed on a chip row — if so, step past it.
    const dpadXml = await _uiDump(adb, serial).catch(() => "");
    const onChip =
      dpadXml.includes("/row_search_keyword_title\"") ||
      dpadXml.includes("/search_keyword_title\"") ||
      dpadXml.includes("/row_search_recent_chip\"") ||
      dpadXml.includes("/search_recent_chip\"");
    if (onChip) {
      onLog?.(`Follow: DPAD landed on chip row — stepping past it`);
      runInputShell(serial, ["keyevent", "20"], "keyevent"); // another DPAD_DOWN
      await _sleep(300);
    }

    runInputShell(serial, ["keyevent", "66"], "keyevent"); // KEYCODE_ENTER (66)
    await _sleep(1800);
    const profileXml = await _uiDump(adb, serial).catch(() => "");
    const stillOnSearchResults =
      profileXml.includes("/row_search_avatar_in_ring\"") ||
      profileXml.includes("/row_search_avatar_with_ring\"") ||
      /class="android\.widget\.EditText"[^>]*resource-id="[^"]*search/i.test(profileXml);
    const onProfile =
      !stillOnSearchResults &&
      (/(?:text|content-desc)="Follow(?:ing|ed)?"/.test(profileXml) ||
        /(?:text|content-desc)="Requested"/.test(profileXml) ||
        profileXml.includes(":id/follow_button") ||
        profileXml.includes(":id/follow_btn") ||
        profileXml.includes(":id/inline_follow_button"));
    if (!onProfile) {
      onLog?.(`Follow: DPAD result did not open a confirmed profile — skipping safely`);
    }
    return onProfile;
  }
}

/**
 * Tap the Follow button on an Instagram profile page.
 * Returns true if the button was found and tapped.
 */
export async function tapFollowButtonOnProfilePage(serial: string): Promise<boolean> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  await _sleep(1500);
  const xml = await _uiDump(adb, serial);
  if (!xml) return false;
  // Use an exact-match regex for "Follow" so we never accidentally match
  // "Following" (already following — tapping that would UNfollow) or
  // "Unfollow" (same problem). _findElem's substring fallback would incorrectly
  // match both of those. Same pattern as findStoryFollowButton.
  const exactFollowRe = /(?:text|content-desc)="Follow"[^>]*bounds="([^"]+)"/;
  const exactM = xml.match(exactFollowRe);
  const btn = (exactM ? _parseCenter(exactM[1]) : null) ||
    // inline_follow_button: used on profiles with many action buttons (Call, Email,
    // Message, YouTube etc.) where the Follow button has this resource-id instead
    // of the standard follow_button / follow_btn ids.
    _findByResId(xml, ":id/inline_follow_button", ":id/follow_button", ":id/follow_btn", ":id/button_follow");
  if (!btn) return false;
  await _adbTap(adb, serial, btn.x, btn.y);
  // Verify the Follow tap actually worked by confirming the button label
  // changed to "Following" (public account) or "Requested" (private account).
  // Only then do we report success — this prevents false positive follow logs
  // that were appearing when the tap landed but Instagram rejected it silently.
  await _sleep(2000);
  const xml2 = await _uiDump(adb, serial);
  if (!xml2) return false;
  const confirmed =
    /(?:text|content-desc)="Following"/.test(xml2) ||
    /(?:text|content-desc)="Requested"/.test(xml2);
  return confirmed;
}

// ─── Battery spoof ────────────────────────────────────────────────────────────

/** Read the current battery status from dumpsys battery. */
export async function getBatteryInfo(serial: string): Promise<{
  level: number;
  status: string;
  plugged: string;
  present: boolean;
  temperatureC: number;
  raw: string;
}> {
  const tools = detectToolset();
  const adb   = requireTool(tools.adb, "adb");
  const raw   = await runAdb(adb, ["-s", serial, "shell", "dumpsys", "battery"]);
  const get   = (key: string) => { const m = raw.match(new RegExp(`${key}:\\s*(.+)`)); return m ? m[1].trim() : ""; };
  const statusMap: Record<string, string> = { "1": "Unknown", "2": "Charging", "3": "Discharging", "4": "Not Charging", "5": "Full" };
  const pluggedMap: Record<string, string> = { "0": "Unplugged", "1": "AC", "2": "USB", "4": "Wireless" };
  return {
    level:        parseInt(get("level") || "0", 10),
    status:       statusMap[get("status")] ?? get("status"),
    plugged:      pluggedMap[get("plugged")] ?? get("plugged"),
    present:      get("present") === "true",
    temperatureC: parseInt(get("temperature") || "0", 10) / 10,
    raw,
  };
}

// Sysfs paths that gate physical charging on common chipsets / OEMs.
// Ordered by likelihood — Xiaomi/Qualcomm first, then MTK, then generic.
const CHARGING_SYSFS_PATHS = [
  "/sys/class/power_supply/battery/charging_enabled",
  "/sys/class/power_supply/battery/battery_charging_enabled",
  "/sys/class/power_supply/bq2589x-charger/charging_enabled",
  "/sys/class/power_supply/mtk-master-charger/charging_enabled",
  "/sys/class/power_supply/wireless/charging_enabled",
];

export type ChargingControlSupport =
  | { supported: true;  path: string; needsRoot: boolean }
  | { supported: false; reason: string };

/**
 * Probe whether this device supports real hardware charging control via sysfs.
 * Tries each known path with and without root.  Returns the first that works.
 * Takes 2–5 s — run once and cache the result.
 */
export async function probeChargingControl(serial: string): Promise<ChargingControlSupport> {
  const tools = detectToolset();
  const adb   = requireTool(tools.adb, "adb");

  for (const syspath of CHARGING_SYSFS_PATHS) {
    // ── without root ────────────────────────────────────────────────────────
    const readOut = await runAdb(adb, ["-s", serial, "shell", `cat ${syspath} 2>&1`]);
    if (/^[01]\s*$/.test(readOut.trim())) {
      // Path is readable — try writing
      const writeOut = await runAdb(adb, ["-s", serial, "shell",
        `echo 1 > ${syspath} 2>&1 && echo OK || echo FAIL`]);
      if (writeOut.includes("OK")) {
        return { supported: true, path: syspath, needsRoot: false };
      }
    }

    // ── with root (su -c) ────────────────────────────────────────────────────
    const rootRead = await runAdb(adb, ["-s", serial, "shell",
      `su -c "cat ${syspath}" 2>&1`]);
    if (/^[01]\s*$/.test(rootRead.trim())) {
      const rootWrite = await runAdb(adb, ["-s", serial, "shell",
        `su -c "echo 1 > ${syspath}" 2>&1 && echo OK || echo FAIL`]);
      if (rootWrite.includes("OK")) {
        return { supported: true, path: syspath, needsRoot: true };
      }
    }
  }

  return {
    supported: false,
    reason: "No writable sysfs charging path found on this device. " +
      "Physical charging control requires either a rooted device or a smart " +
      "USB hub with per-port power switching (hardware solution).",
  };
}

/** App-level spoof: makes all apps see the battery as unplugged at `level`%.
 *  Physical charging continues — fallback when sysfs is unavailable. */
export async function setBatterySpoof(serial: string, level: number): Promise<void> {
  const tools = detectToolset();
  const adb   = requireTool(tools.adb, "adb");
  await runAdb(adb, ["-s", serial, "shell", "dumpsys", "battery", "unplug"]);
  await runAdb(adb, ["-s", serial, "shell", "dumpsys", "battery", "set", "level",
    String(Math.min(100, Math.max(1, Math.round(level))))]);
}

/** Clear the app-level spoof and restore real battery state. */
export async function clearBatterySpoof(serial: string): Promise<void> {
  const tools = detectToolset();
  const adb   = requireTool(tools.adb, "adb");
  await runAdb(adb, ["-s", serial, "shell", "dumpsys", "battery", "reset"]);
}

/**
 * Actually stop physical charging by writing 0 to the sysfs charging node.
 * `support` must come from a successful `probeChargingControl()` call.
 */
export async function stopPhysicalCharging(
  serial: string, support: Extract<ChargingControlSupport, { supported: true }>
): Promise<void> {
  const tools = detectToolset();
  const adb   = requireTool(tools.adb, "adb");
  const cmd = support.needsRoot
    ? `su -c "echo 0 > ${support.path}"`
    : `echo 0 > ${support.path}`;
  await runAdb(adb, ["-s", serial, "shell", cmd]);
}

/**
 * Resume physical charging by writing 1 to the sysfs charging node.
 */
export async function resumePhysicalCharging(
  serial: string, support: Extract<ChargingControlSupport, { supported: true }>
): Promise<void> {
  const tools = detectToolset();
  const adb   = requireTool(tools.adb, "adb");
  const cmd = support.needsRoot
    ? `su -c "echo 1 > ${support.path}"`
    : `echo 1 > ${support.path}`;
  await runAdb(adb, ["-s", serial, "shell", cmd]);
}

// ─────────────────────────────────────────────────────────────────────────────

/** Deactivate Drony: open it and tap the ON/active toggle. */
export async function deactivateDrony(serial: string): Promise<{ ok: boolean; steps: string[] }> {
  const tools = detectToolset();
  const adb = requireTool(tools.adb, "adb");
  const steps: string[] = [];
  try {
    spawnSync(adb, ["-s", serial, "shell", "am", "start", "-n", DRONY_ACTIVITY], { encoding: "utf8", timeout: 6000 });
    await _sleep(1800);
    steps.push("Drony opened");
    const xml = await _uiDump(adb, serial);
    const offPos = _findElem(xml, "ON", "Running", "STOP", "Stop", "Disable", "Connected");
    if (offPos) {
      await _adbTap(adb, serial, offPos.x, offPos.y);
      await _sleep(1000);
      steps.push("VPN deactivated");
    } else {
      steps.push("VPN toggle not found — may already be off");
    }
    return { ok: true, steps };
  } catch (e: any) {
    return { ok: false, steps, error: e?.message } as any;
  }
}
