/**
 * Android device discovery and Wireless debugging pairing endpoints.
 * Emulator entries and unregistered TCP transports are excluded from the
 * Phone Farm device picker.
 */

import { Router } from "express";
import { spawnSync as nativeSpawnSync } from "child_process";
import path from "path";
import fs from "fs";
import https from "https";
import { isIP } from "node:net";
import { pipeline } from "stream/promises";
import { sqlite } from "@workspace/db";
import { recordUsbPoll, type UsbPollDiagnostic } from "../mobile/usbDiagnostics";
import {
  getFarmSerialForTransport,
  getRegisteredAdbTransport,
  isTransientAdbSerial,
  listRegisteredAdbTransports,
  removeRegisteredAdbTransport,
  resolveAdbTransportArgs,
  saveRegisteredAdbTransport,
  setActiveAdbTransport,
} from "../mobile/adbTransportRegistry";

const spawnSync: typeof nativeSpawnSync = ((command: any, argsOrOptions: any, options?: any) =>
  Array.isArray(argsOrOptions)
    ? nativeSpawnSync(command, resolveAdbTransportArgs(command, argsOrOptions), options)
    : nativeSpawnSync(command, argsOrOptions)) as typeof nativeSpawnSync;

// Official Google-hosted platform-tools zip. No account/API key needed — this
// is the same URL "Download SDK Platform-Tools" links to on Android's own
// developer site.
const PLATFORM_TOOLS_URL: Record<string, string> = {
  win32: "https://dl.google.com/android/repository/platform-tools-latest-windows.zip",
  darwin: "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip",
  linux: "https://dl.google.com/android/repository/platform-tools-latest-linux.zip",
};

// ── Manual ADB path override ───────────────────────────────────────────────────
// Lets a user paste the folder containing adb.exe directly in the UI instead of
// editing the Windows PATH environment variable. Persisted so it survives restarts.

/**
 * Where ADB tooling and the override file are persisted. Electron passes
 * ADB_TOOLS_DIR pointing at app.getPath("userData") for packaged installs
 * (process.cwd() there is often read-only without admin rights — e.g.
 * Program Files). Falls back to cwd in plain dev/server-only runs.
 */
function adbToolsDir(): string {
  const dir = process.env.ADB_TOOLS_DIR || process.cwd();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function overrideFilePath(): string {
  return path.join(adbToolsDir(), "adb-path-override.json");
}

function loadOverridePath(): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(overrideFilePath(), "utf8"));
    return typeof raw?.folder === "string" && raw.folder.trim() ? raw.folder.trim() : null;
  } catch { return null; }
}

function saveOverridePath(folder: string | null): void {
  fs.writeFileSync(overrideFilePath(), JSON.stringify({ folder }, null, 2));
}

function resolveAdbInFolder(folder: string): string | null {
  const isWin = process.platform === "win32";
  const candidate = path.join(folder, isWin ? "adb.exe" : "adb");
  try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
  return null;
}

// ── ADB discovery ─────────────────────────────────────────────────────────────

function findAdb(): string | null {
  const isWin = process.platform === "win32";

  // 1. User-provided override always wins — most reliable, no PATH needed.
  const override = loadOverridePath();
  if (override) {
    const found = resolveAdbInFolder(override);
    if (found) return found;
  }

  // On Windows we only accept the real binary (.exe) so spawnSync works without
  // shell semantics.  .cmd/.bat wrappers require `cmd.exe /c` to execute and
  // would silently fail when spawned directly.
  const exts = isWin ? [".exe"] : [""];
  const dirs = (process.env.PATH ?? "").split(path.delimiter);

  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, `adb${ext}`);
      try { if (fs.statSync(full).isFile()) return full; } catch { /* next */ }
    }
  }

  // Fallback: common installation locations
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const lad  = process.env.LOCALAPPDATA ?? "";
  const pf86 = process.env["ProgramFiles(x86)"] ?? "";

  const candidates = isWin
    ? [
        path.join(lad,  "Android", "Sdk", "platform-tools", "adb.exe"),
        path.join(pf86, "Android", "android-sdk", "platform-tools", "adb.exe"),
        "C:\\Android\\platform-tools\\adb.exe",
      ]
    : [
        path.join(home, "Library", "Android", "sdk", "platform-tools", "adb"),
        path.join(home, "Android", "Sdk", "platform-tools", "adb"),
        "/usr/local/bin/adb",
        "/usr/bin/adb",
      ];

  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch { /* next */ }
  }

  return null;
}

type AdbRunResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  error: string | null;
  durationMs: number;
};

function runAdbDetailed(adbPath: string, args: string[]): AdbRunResult {
  const startedAt = Date.now();
  try {
    const r = spawnSync(adbPath, args, { timeout: 8_000, encoding: "utf8" });
    const error = r.error as (NodeJS.ErrnoException & { code?: string }) | undefined;
    const timedOut = error?.code === "ETIMEDOUT" || r.signal === "SIGTERM";
    return {
      ok: !error && r.status === 0,
      stdout: String(r.stdout ?? ""),
      stderr: String(r.stderr ?? ""),
      exitCode: r.status,
      signal: r.signal ?? null,
      timedOut,
      error: error?.message ?? null,
      durationMs: Date.now() - startedAt,
    };
  } catch (error: any) {
    return {
      ok: false,
      stdout: "",
      stderr: "",
      exitCode: null,
      signal: null,
      timedOut: false,
      error: error?.message ?? String(error),
      durationMs: Date.now() - startedAt,
    };
  }
}

function runAdb(adbPath: string, args: string[]): string | null {
  const result = runAdbDetailed(adbPath, args);
  return result.ok ? result.stdout.trim() : null;
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface UsbPhone {
  serial:         string;
  /** "device" = fully authorised and ready, "unauthorized" = needs dialog on phone, "offline" = cable issue */
  state:          "device" | "unauthorized" | "offline" | string;
  model?:         string;
  marketName?:    string;
  manufacturer?:  string;
  androidVersion?: string;
  product?:       string;
  transport?:     "usb" | "wifi";
}

function isPrivateIpv4(host: string): boolean {
  if (isIP(host) !== 4) return false;
  const octets = host.split(".").map(Number);
  return octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

function getHardwareSerial(adbPath: string, transportSerial: string): string {
  for (const property of ["ro.serialno", "ro.boot.serialno", "ro.product.serial"]) {
    const result = runAdbDetailed(adbPath, ["-s", transportSerial, "shell", "getprop", property]);
    const value = result.ok ? result.stdout.trim() : "";
    if (value && value.toLowerCase() !== "unknown") return value;
  }
  return "";
}

function adbMessage(result: AdbRunResult): string {
  return (result.stdout || result.stderr || result.error || "ADB returned no details").trim().slice(0, 500);
}

type WifiConnectResult =
  | { ok: true; status: 200; body: Record<string, unknown> }
  | { ok: false; status: number; retryWithoutPair: boolean; body: Record<string, unknown> };

function connectAndRegisterWifiTransport(
  adbPath: string,
  farmSerial: string,
  host: string,
  connectPort: number,
): WifiConnectResult {
  const networkSerial = `${host}:${connectPort}`;
  const currentOwnerRow = sqlite.prepare(
    "SELECT farm_serial FROM phone_farm_device_transports WHERE transport_serial = ?",
  ).get(networkSerial) as { farm_serial: string } | undefined;
  const currentOwner = currentOwnerRow?.farm_serial ?? null;
  if (currentOwner && currentOwner !== farmSerial) {
    return {
      ok: false,
      status: 409,
      retryWithoutPair: false,
      body: { ok: false, error: "That Wi-Fi ADB address is already assigned to another Phone Farm slot." },
    };
  }

  const connect = runAdbDetailed(adbPath, ["connect", networkSerial]);
  if (!connect.ok || !/connected|already connected/i.test(connect.stdout)) {
    return {
      ok: false,
      status: 400,
      retryWithoutPair: true,
      body: { ok: false, error: `The debugging connection failed: ${adbMessage(connect)}` },
    };
  }

  const wifiHardwareSerial = getHardwareSerial(adbPath, networkSerial);
  const savedTransport = getRegisteredAdbTransport(farmSerial);
  const usbDevices = runAdbDetailed(adbPath, ["devices"]);
  const usbIsCurrentlyConnected = usbDevices.ok && usbDevices.stdout
    .split(/\r?\n/)
    .some(line => line.trim().split(/\s+/)[0] === farmSerial);
  const usbHardwareSerial = usbIsCurrentlyConnected
    ? getHardwareSerial(adbPath, farmSerial)
    : "";
  const expectedHardwareSerial = usbHardwareSerial || savedTransport?.hardwareSerial || farmSerial;

  if (!wifiHardwareSerial || wifiHardwareSerial.toLowerCase() !== expectedHardwareSerial.toLowerCase()) {
    if (!currentOwner) runAdbDetailed(adbPath, ["disconnect", networkSerial]);
    return {
      ok: false,
      status: 409,
      retryWithoutPair: false,
      body: {
        ok: false,
        error: wifiHardwareSerial
          ? "This Wi-Fi connection belongs to a different phone. No Phone Farm slot was changed."
          : "Could not verify this phone's hardware identity. Keep the phone connected by USB for this check, then pair again.",
      },
    };
  }

  try {
    saveRegisteredAdbTransport({
      farmSerial,
      transportSerial: networkSerial,
      hardwareSerial: wifiHardwareSerial,
    });
    if (savedTransport && savedTransport.transportSerial !== networkSerial) {
      runAdbDetailed(adbPath, ["disconnect", savedTransport.transportSerial]);
    }
    setActiveAdbTransport(farmSerial, "wifi");
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        farmSerial,
        transport: "wifi",
        device: { serial: farmSerial, state: "device", transport: "wifi" },
      },
    };
  } catch (error: any) {
    const ownerAfterFailure = sqlite.prepare(
      "SELECT farm_serial FROM phone_farm_device_transports WHERE transport_serial = ?",
    ).get(networkSerial) as { farm_serial: string } | undefined;
    if (!ownerAfterFailure || ownerAfterFailure.farm_serial === farmSerial) {
      runAdbDetailed(adbPath, ["disconnect", networkSerial]);
    }
    return {
      ok: false,
      status: 500,
      retryWithoutPair: false,
      body: {
        ok: false,
        error: `The phone connected, but its Wi-Fi route could not be saved: ${error?.message ?? "database error"}`,
      },
    };
  }
}

// ── Core logic ────────────────────────────────────────────────────────────────

// Device props (manufacturer/model/Android version) never change for a given
// serial while it stays plugged in — the frontend's Mobile Farm page polls
// this endpoint every 3 s just to refresh connection status, but the old
// code ran 2–3 extra `adb shell getprop ...` calls on EVERY poll for every
// fully-connected phone, forever, for as long as the tab stayed open. Each
// of those is a fresh `adb shell` invocation, which keeps re-touching the
// USB data connection to the device — reported by the user as the phone
// "lighting up as if it's connecting or doing a check" every time the
// Mobile Farm tool is open, especially right after the server restarts and
// the tab remounts. Caching per-serial after the first successful read
// means these three calls now only ever run ONCE per phone per server
// process lifetime (or once per reconnect, if the phone was unplugged and
// the cache entry was cleared), not 20+ times a minute.
const devicePropsCache = new Map<string, { manufacturer?: string; androidVersion?: string; model?: string; marketName?: string }>();
const seenSerials = new Set<string>();

// ── Fake phone injection ───────────────────────────────────────────────────────
// Lets users test the Phone Farm UI without physical hardware by injecting N
// synthetic UsbPhone entries into every /api/mobile/usb-phones response.

function fakePhoneCountFile(): string {
  return path.join(adbToolsDir(), "fake-phone-count.json");
}

function loadFakePhoneCount(): number {
  try {
    const raw = JSON.parse(fs.readFileSync(fakePhoneCountFile(), "utf8"));
    return typeof raw?.count === "number" && raw.count >= 0 ? Math.min(raw.count, 10) : 0;
  } catch { return 0; }
}

function saveFakePhoneCount(count: number): void {
  fs.writeFileSync(fakePhoneCountFile(), JSON.stringify({ count }, null, 2));
}

const FAKE_PHONE_MODELS: Array<{ manufacturer: string; marketName: string; androidVersion: string }> = [
  { manufacturer: "Xiaomi", marketName: "Redmi Note 12",  androidVersion: "13" },
  { manufacturer: "Xiaomi", marketName: "Redmi Note 14",  androidVersion: "14" },
  { manufacturer: "Xiaomi", marketName: "Redmi 12 5G",    androidVersion: "13" },
  { manufacturer: "Xiaomi", marketName: "Redmi A5",       androidVersion: "13" },
  { manufacturer: "Xiaomi", marketName: "Redmi Note 13",  androidVersion: "14" },
  { manufacturer: "Xiaomi", marketName: "POCO X6",        androidVersion: "14" },
  { manufacturer: "Xiaomi", marketName: "Xiaomi 13T",     androidVersion: "13" },
  { manufacturer: "Xiaomi", marketName: "Redmi 13C",      androidVersion: "13" },
  { manufacturer: "Xiaomi", marketName: "Redmi A3",       androidVersion: "14" },
  { manufacturer: "Xiaomi", marketName: "POCO M6 Pro",    androidVersion: "14" },
  { manufacturer: "Xiaomi", marketName: "Redmi Note 11",  androidVersion: "12" },
];

// ── List-based fake phone injection ──────────────────────────────────────────
// Stores a user-chosen list of specific device models (as opposed to the
// count-based system which just cycles through FAKE_PHONE_MODELS by index).

type FakePhoneEntry = { manufacturer: string; marketName: string; androidVersion: string };

function fakePhoneListFile(): string {
  return path.join(adbToolsDir(), "fake-phone-list.json");
}

function loadFakePhoneList(): FakePhoneEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(fakePhoneListFile(), "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

function saveFakePhoneList(list: FakePhoneEntry[]): void {
  fs.writeFileSync(fakePhoneListFile(), JSON.stringify(list, null, 2));
}

function generateFakePhone(index: number): UsbPhone {
  const m = FAKE_PHONE_MODELS[index % FAKE_PHONE_MODELS.length];
  return {
    serial:         `FAKE_${String(index + 1).padStart(3, "0")}`,
    state:          "device",
    model:          "FAKE",
    marketName:     m.marketName,
    manufacturer:   m.manufacturer,
    androidVersion: m.androidVersion,
  };
}

function listUsbPhones(adbPath: string, diag?: UsbPollDiagnostic): UsbPhone[] {
  const result = runAdbDetailed(adbPath, ["devices", "-l"]);
  const out = result.ok ? result.stdout.trim() : null;
  if (diag) {
    diag.commandOk = result.ok;
    diag.exitCode = result.exitCode;
    diag.signal = result.signal;
    diag.timedOut = result.timedOut;
    diag.error = result.error;
    diag.stderr = result.stderr;
    diag.durationMs = result.durationMs;
    diag.rawOutput = result.stdout || result.stderr;
  }
  if (!out) return [];

  const phones: UsbPhone[] = [];

  // Parse "adb devices -l" output — format per line:
  //   <serial>   <state>   product:<x> model:<y> device:<z> transport_id:<n>
  const lines = out.split("\n").slice(1); // skip "List of devices attached"
  const deviceLines = lines
    .map(raw => raw.trim())
    .filter(line => line && !line.startsWith("*"))
    .map(line => ({ line, serial: line.split(/\s+/)[0] }));
  const liveSerials = new Set(deviceLines.map(row => row.serial));

  for (const { line, serial } of deviceLines) {

    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;

    const state  = parts[1];

    const looksLikeEmulator = serial.startsWith("emulator-");
    const looksLikeNetwork = /^[\w.-]+:\d+$/.test(serial);
    const looksLikeMdnsService = isTransientAdbSerial(serial) && !looksLikeNetwork;
    if (looksLikeEmulator) continue;

    const mappedFarmSerial = getFarmSerialForTransport(serial);
    if (looksLikeMdnsService) continue;
    if (looksLikeNetwork && !mappedFarmSerial) continue;
    const farmSerial = mappedFarmSerial ?? serial;
    const registeredTransport = getRegisteredAdbTransport(farmSerial);
    const wifiOnline = Boolean(
      registeredTransport && liveSerials.has(registeredTransport.transportSerial),
    );
    const usbOnline = liveSerials.has(farmSerial);
    if (registeredTransport) {
      setActiveAdbTransport(farmSerial, wifiOnline ? "wifi" : usbOnline ? "usb" : "offline");
    }
    // Prefer the verified Wi-Fi transport when both paths are visible so the
    // status badge reflects the transport the app will actually use.
    if (!mappedFarmSerial && registeredTransport && wifiOnline && serial === farmSerial) continue;

    // Parse key:value pairs from -l suffix
    const kv: Record<string, string> = {};
    for (let i = 2; i < parts.length; i++) {
      const idx = parts[i].indexOf(":");
      if (idx > 0) kv[parts[i].slice(0, idx)] = parts[i].slice(idx + 1);
    }

    const phone: UsbPhone = {
      serial: farmSerial,
      state,
      model:   kv["model"]?.replace(/_/g, " ") ?? undefined,
      product: kv["product"] ?? undefined,
      transport: mappedFarmSerial || (registeredTransport && wifiOnline) ? "wifi" : "usb",
    };

    // For fully connected devices, read extra props — but only once per
    // serial (cached below), not on every 3 s poll. See devicePropsCache
    // comment above for why.
    if (state === "device") {
      seenSerials.add(farmSerial);
      let cached = devicePropsCache.get(farmSerial);
      if (!cached) {
        cached = {};
        const mfrResult = runAdbDetailed(adbPath, ["-s", farmSerial, "shell", "getprop", "ro.product.manufacturer"]);
        const mfr = mfrResult.ok ? mfrResult.stdout.trim() : null;
        if (!mfrResult.ok) diag?.probeFailures?.push({ serial: farmSerial, operation: "manufacturer", error: mfrResult.error ?? mfrResult.stderr ?? "ADB command failed" });
        if (mfr) cached.manufacturer = mfr;

        const verResult = runAdbDetailed(adbPath, ["-s", farmSerial, "shell", "getprop", "ro.build.version.release"]);
        const ver = verResult.ok ? verResult.stdout.trim() : null;
        if (!verResult.ok) diag?.probeFailures?.push({ serial: farmSerial, operation: "androidVersion", error: verResult.error ?? verResult.stderr ?? "ADB command failed" });
        if (ver) cached.androidVersion = ver;

        // Keep the public model from `adb devices -l` in the cache too. The
        // screenshot-folder resolver runs independently of this response and
        // must not fall back to the serial just because the model came from
        // `-l` instead of getprop.
        if (phone.model) {
          cached.model = phone.model;
        } else {
          // If model wasn't in the -l output, try getprop.
          const mdlResult = runAdbDetailed(adbPath, ["-s", farmSerial, "shell", "getprop", "ro.product.model"]);
          const mdl = mdlResult.ok ? mdlResult.stdout.trim() : null;
          if (!mdlResult.ok) diag?.probeFailures?.push({ serial: farmSerial, operation: "model", error: mdlResult.error ?? mdlResult.stderr ?? "ADB command failed" });
          if (mdl) cached.model = mdl;
        }

        // Marketing/human-readable name (e.g. "Redmi Note 12" vs raw "23076RN8DY")
        const mktResult = runAdbDetailed(adbPath, ["-s", farmSerial, "shell", "getprop", "ro.product.marketname"]);
        const mkt = mktResult.ok ? mktResult.stdout.trim() : null;
        if (!mktResult.ok) diag?.probeFailures?.push({ serial: farmSerial, operation: "marketName", error: mktResult.error ?? mktResult.stderr ?? "ADB command failed" });
        if (mkt && mkt.trim()) {
          cached.marketName = mkt.trim();
        } else {
          const mkt2Result = runAdbDetailed(adbPath, ["-s", farmSerial, "shell", "getprop", "ro.product.vendor.marketname"]);
          const mkt2 = mkt2Result.ok ? mkt2Result.stdout.trim() : null;
          if (!mkt2Result.ok) diag?.probeFailures?.push({ serial: farmSerial, operation: "vendorMarketName", error: mkt2Result.error ?? mkt2Result.stderr ?? "ADB command failed" });
          if (mkt2 && mkt2.trim()) cached.marketName = mkt2.trim();
        }

        devicePropsCache.set(farmSerial, cached);
      }
      if (cached.manufacturer) phone.manufacturer = cached.manufacturer;
      if (cached.androidVersion) phone.androidVersion = cached.androidVersion;
      if (!phone.model && cached.model) phone.model = cached.model;
      if (cached.marketName) phone.marketName = cached.marketName;
    }

    phones.push(phone);
  }

  for (const transport of listRegisteredAdbTransports()) {
    if (phones.some(phone => phone.serial === transport.farmSerial)) continue;
    setActiveAdbTransport(transport.farmSerial, "offline");
    phones.push({
      serial: transport.farmSerial,
      state: "offline",
      transport: "wifi",
    });
  }

  // Drop cached props for any serial that's no longer in this listing at
  // all (fully unplugged, not just briefly "unauthorized") so a different
  // phone reusing the same serial slot — or the same phone reconnecting
  // after a factory reset — re-reads fresh props instead of stale ones.
  const currentSerials = new Set(phones.filter(phone => phone.state !== "offline").map(p => p.serial));
  for (const s of seenSerials) {
    if (!currentSerials.has(s)) { devicePropsCache.delete(s); seenSerials.delete(s); }
  }

  return phones;
}

// ── Route ─────────────────────────────────────────────────────────────────────

const router = Router();

/**
 * GET /api/mobile/usb-phones
 * Returns:
 *   { adbFound: boolean, adbPath: string|null, phones: UsbPhone[], checkedAt: string }
 */
router.get("/mobile/usb-phones", (_req, res) => {
  const adbPath = findAdb();
  const diag: UsbPollDiagnostic = {
    adbFound: adbPath !== null,
    adbPath,
    durationMs: 0,
    commandOk: false,
    exitCode: null,
    signal: null,
    timedOut: false,
    error: adbPath ? null : "ADB executable was not found",
    stderr: "",
    rawOutput: "",
    phones: [],
    probeFailures: [],
  };
  const phones = adbPath ? listUsbPhones(adbPath, diag) : [];
  diag.phones = phones.map(phone => ({ serial: phone.serial, state: phone.state }));
  recordUsbPoll(diag);

  // Append count-based fake phones (legacy).
  const fakeCount = loadFakePhoneCount();
  for (let i = 0; i < fakeCount; i++) {
    phones.push(generateFakePhone(i));
  }

  // Append list-based fake phones (user-chosen specific models).
  const fakeList = loadFakePhoneList();
  for (let i = 0; i < fakeList.length; i++) {
    const m = fakeList[i];
    phones.push({
      serial:         `FAKE_CUSTOM_${String(i + 1).padStart(3, "0")}`,
      state:          "device",
      model:          "FAKE",
      marketName:     m.marketName,
      manufacturer:   m.manufacturer,
      androidVersion: m.androidVersion,
    });
  }

  if (phones.length === 0) {
    console.warn(
      `[device-watchdog] usb-phones returned zero devices ` +
      `(adbFound=${adbPath !== null}, adbPath=${adbPath ?? "none"}, ` +
      `rawOutputBytes=${diag.rawOutput.length}, fakeCount=${fakeCount}, fakeList=${fakeList.length})`,
    );
  }

  res.json({
    // Treat fake phones as "adb found" so the UI doesn't block behind the
    // "ADB not found" gate when testing without real hardware.
    adbFound:  adbPath !== null || phones.length > 0,
    adbPath:   adbPath,
    phones,
    rawOutput: adbPath ? diag.rawOutput : null,
    checkedAt: new Date().toISOString(),
  });
});

/**
 * Pair a phone's Android 11+ Wireless debugging endpoint and bind it to an
 * existing Phone Farm serial. The physical serial remains the app identity;
 * all ADB commands are redirected to the saved network transport after the
 * caller verifies that both transports report the same hardware serial.
 */
router.post("/mobile/wifi-adb/pair", (req, res) => {
  const host = typeof req.body?.host === "string" ? req.body.host.trim() : "";
  const pairPort = Number(req.body?.pairPort);
  const connectPort = Number(req.body?.connectPort);
  const pairingCode = typeof req.body?.pairingCode === "string" ? req.body.pairingCode.trim() : "";
  const farmSerial = typeof req.body?.farmSerial === "string" ? req.body.farmSerial.trim() : "";

  if (!isPrivateIpv4(host)) {
    res.status(400).json({ ok: false, error: "Enter the phone's private IPv4 address on your local Wi-Fi." });
    return;
  }
  if (![pairPort, connectPort].every(port => Number.isInteger(port) && port >= 1 && port <= 65535)) {
    res.status(400).json({ ok: false, error: "Both Android Wireless debugging ports must be between 1 and 65535." });
    return;
  }
  if (!/^\d{6}$/.test(pairingCode)) {
    res.status(400).json({ ok: false, error: "The Android pairing code must contain six digits." });
    return;
  }
  if (!farmSerial || farmSerial.length > 200) {
    res.status(400).json({ ok: false, error: "Choose an existing Phone Farm device to keep its slot and settings." });
    return;
  }

  const registered = sqlite.prepare(
    "SELECT serial FROM phone_farm_devices WHERE serial = ?",
  ).get(farmSerial) as { serial: string } | undefined;
  if (!registered) {
    res.status(404).json({ ok: false, error: "That Phone Farm device is no longer registered. Refresh and choose it again." });
    return;
  }

  const adbPath = findAdb();
  if (!adbPath) {
    res.status(503).json({ ok: false, error: "ADB is not installed. Set up ADB from the Add Device panel first." });
    return;
  }

  const networkSerial = `${host}:${connectPort}`;
  const currentOwnerRow = sqlite.prepare(
    "SELECT farm_serial FROM phone_farm_device_transports WHERE transport_serial = ?",
  ).get(networkSerial) as { farm_serial: string } | undefined;
  const currentOwner = currentOwnerRow?.farm_serial ?? null;
  if (currentOwner && currentOwner !== farmSerial) {
    res.status(409).json({
      ok: false,
      error: "That Wi-Fi ADB address is already assigned to another Phone Farm slot.",
    });
    return;
  }
  const pair = runAdbDetailed(adbPath, ["pair", `${host}:${pairPort}`, pairingCode]);
  if (!pair.ok || !/paired|success/i.test(pair.stdout)) {
    res.status(400).json({
      ok: false,
      error: `Android pairing failed: ${adbMessage(pair)}`,
    });
    return;
  }

  const result = connectAndRegisterWifiTransport(adbPath, farmSerial, host, connectPort);
  if (!result.ok) {
    res.status(result.status).json({
      ...result.body,
      pairSucceeded: result.retryWithoutPair,
    });
    return;
  }
  res.json(result.body);
});

router.post("/mobile/wifi-adb/connect", (req, res) => {
  const host = typeof req.body?.host === "string" ? req.body.host.trim() : "";
  const connectPort = Number(req.body?.connectPort);
  const farmSerial = typeof req.body?.farmSerial === "string" ? req.body.farmSerial.trim() : "";

  if (!isPrivateIpv4(host)) {
    res.status(400).json({ ok: false, error: "Enter the phone's private IPv4 address on your local Wi-Fi." });
    return;
  }
  if (!Number.isInteger(connectPort) || connectPort < 1 || connectPort > 65535) {
    res.status(400).json({ ok: false, error: "The Android debugging port must be between 1 and 65535." });
    return;
  }
  if (!farmSerial || farmSerial.length > 200) {
    res.status(400).json({ ok: false, error: "Choose an existing Phone Farm device to keep its slot and settings." });
    return;
  }
  const registered = sqlite.prepare(
    "SELECT serial FROM phone_farm_devices WHERE serial = ?",
  ).get(farmSerial) as { serial: string } | undefined;
  if (!registered) {
    res.status(404).json({ ok: false, error: "That Phone Farm device is no longer registered. Refresh and choose it again." });
    return;
  }
  const adbPath = findAdb();
  if (!adbPath) {
    res.status(503).json({ ok: false, error: "ADB is not installed. Set up ADB from the Add Device panel first." });
    return;
  }

  const result = connectAndRegisterWifiTransport(adbPath, farmSerial, host, connectPort);
  res.status(result.status).json(result.body);
});

router.delete("/mobile/wifi-adb/:farmSerial", (req, res) => {
  const farmSerial = typeof req.params.farmSerial === "string" ? req.params.farmSerial : "";
  const removed = removeRegisteredAdbTransport(farmSerial);
  if (removed) {
    const adbPath = findAdb();
    if (adbPath) runAdbDetailed(adbPath, ["disconnect", removed.transportSerial]);
  }
  res.json({ ok: true, removed: Boolean(removed) });
});

/**
 * GET /api/mobile/fake-phone-count
 * Returns the current number of fake phones being injected.
 */
router.get("/mobile/fake-phone-count", (_req, res) => {
  res.json({ count: loadFakePhoneCount() });
});

/**
 * POST /api/mobile/fake-phone-count
 * Body: { count: number }  — how many fake phones to inject (0–10)
 */
router.post("/mobile/fake-phone-count", (req, res) => {
  const raw = Number(req.body?.count);
  if (!Number.isFinite(raw) || raw < 0) {
    res.status(400).json({ ok: false, error: "count must be a non-negative number" });
    return;
  }
  const count = Math.min(Math.floor(raw), 10);
  saveFakePhoneCount(count);
  res.json({ ok: true, count });
});

/**
 * GET /api/mobile/fake-phone-list
 * Returns the current list of user-chosen injected fake phone models.
 */
router.get("/mobile/fake-phone-list", (_req, res) => {
  res.json({ phones: loadFakePhoneList() });
});

/**
 * POST /api/mobile/fake-phone-list
 * Body: { phones: Array<{manufacturer, marketName, androidVersion}> }
 * Replaces the entire list of injected fake phones.
 */
router.post("/mobile/fake-phone-list", (req, res) => {
  const list = req.body?.phones;
  if (!Array.isArray(list)) {
    res.status(400).json({ ok: false, error: "phones must be an array" });
    return;
  }
  const clean: FakePhoneEntry[] = list
    .filter((e): e is FakePhoneEntry =>
      e && typeof e.manufacturer === "string" &&
      typeof e.marketName === "string" &&
      typeof e.androidVersion === "string"
    )
    .slice(0, 10);
  saveFakePhoneList(clean);
  res.json({ ok: true, phones: loadFakePhoneList() });
});

/**
 * POST /api/mobile/adb-path
 * Body: { folder: string }  — folder containing adb.exe (or adb on mac/linux)
 * Saves the override and validates it immediately so the UI can show a clear
 * error rather than silently failing on the next poll.
 */
router.post("/mobile/adb-path", (req, res) => {
  const folder = String(req.body?.folder ?? "").trim();
  if (!folder) {
    res.status(400).json({ ok: false, error: "Please paste a folder path." });
    return;
  }

  let stat;
  try { stat = fs.statSync(folder); } catch {
    res.status(400).json({ ok: false, error: "That folder doesn't exist. Double-check the path." });
    return;
  }
  if (!stat.isDirectory()) {
    res.status(400).json({ ok: false, error: "That's not a folder — paste the folder that contains adb.exe, not the file itself." });
    return;
  }

  const found = resolveAdbInFolder(folder);
  if (!found) {
    const isWin = process.platform === "win32";
    res.status(400).json({
      ok: false,
      error: `No ${isWin ? "adb.exe" : "adb"} found in that folder. Make sure you're pointing at the exact folder that has the file in it.`,
    });
    return;
  }

  saveOverridePath(folder);
  res.json({ ok: true, adbPath: found });
});

/**
 * POST /api/mobile/adb-auto-install
 * Downloads Google's official platform-tools zip for the current OS,
 * extracts it locally, and saves it as the ADB override — so the user never
 * has to manually download/unzip/paste a folder path. Idempotent: if it was
 * already installed by this route before, re-uses the existing extraction
 * instead of re-downloading.
 */
router.post("/mobile/adb-auto-install", async (_req, res) => {
  const platform = process.platform;
  const url = PLATFORM_TOOLS_URL[platform];
  if (!url) {
    res.status(400).json({ ok: false, error: `No auto-install available for this OS (${platform}). Please download platform-tools manually.` });
    return;
  }

  const vendorDir = adbToolsDir();
  const installDir = path.join(vendorDir, "platform-tools");
  const alreadyInstalled = resolveAdbInFolder(installDir);
  if (alreadyInstalled) {
    saveOverridePath(installDir);
    res.json({ ok: true, adbPath: alreadyInstalled, reused: true });
    return;
  }

  const zipPath = path.join(vendorDir, "platform-tools.zip");
  try {
    await downloadFile(url, zipPath);

    // The zip's own top-level folder is "platform-tools/" — extract it
    // directly into vendorDir so files land at vendorDir/platform-tools/adb.exe.
    const AdmZip = (await import("adm-zip")).default;
    const zip = new AdmZip(zipPath);
    zip.extractAllTo(vendorDir, true);
    fs.rmSync(zipPath, { force: true });

    const found = resolveAdbInFolder(installDir);
    if (!found) {
      res.status(500).json({ ok: false, error: "Downloaded platform-tools but couldn't find adb inside it — the archive layout may have changed." });
      return;
    }

    saveOverridePath(installDir);
    res.json({ ok: true, adbPath: found, reused: false });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message ?? "Failed to download/install ADB automatically. Check your internet connection, or use the manual folder option below." });
  }
});

function downloadFile(url: string, destPath: string, redirectsLeft = 5): Promise<void> {
  return new Promise((resolve, reject) => {
    https.get(url, (response) => {
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        if (redirectsLeft <= 0) { reject(new Error("Too many redirects")); return; }
        response.resume();
        downloadFile(response.headers.location, destPath, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`Download failed with HTTP ${response.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(destPath);
      pipeline(response, file).then(resolve, reject);
    }).on("error", reject);
  });
}

/**
 * Returns a filesystem-safe label for a device — uses the human-readable
 * market name (e.g. "Redmi_Note_12") or model when available, falls back to
 * the sanitized serial. Used as the per-device subfolder name under
 * debug-screenshots/ so the folders read like "Redmi_Note_12" not a serial.
 */
export function getDeviceLabel(serial: string): string {
  const cached = devicePropsCache.get(serial);
  const name = cached?.marketName?.trim() || cached?.model?.trim();
  if (name) {
    return name.replace(/[^a-zA-Z0-9_\-]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  }
  return serial.replace(/[^a-zA-Z0-9_\-]/g, "_");
}

export default router;
