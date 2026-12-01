import path from "node:path";
import { sqlite } from "@workspace/db";

export interface RegisteredAdbTransport {
  farmSerial: string;
  transportSerial: string;
  hardwareSerial: string;
  transportType: "wifi";
  updatedAt: string;
}

/** These ADB names are disposable network handles, not stable phone identities. */
export function isTransientAdbSerial(serial: string): boolean {
  return /^[^\s:]+:\d{1,5}$/.test(serial)
    || /^adb-[\w.-]+\.?_adb-tls-(?:connect|pairing)\._tcp$/i.test(serial);
}

let transportCache = new Map<string, RegisteredAdbTransport>();
let transportCacheAt = 0;
const activeTransportByFarmSerial = new Map<string, "wifi" | "usb" | "offline">();
const TRANSPORT_CACHE_TTL_MS = 500;

function readTransports(): Map<string, RegisteredAdbTransport> {
  const now = Date.now();
  if (now - transportCacheAt < TRANSPORT_CACHE_TTL_MS) return transportCache;

  const rows = sqlite.prepare(
    `SELECT farm_serial, transport_serial, hardware_serial, transport_type, updated_at
       FROM phone_farm_device_transports`,
  ).all() as Array<{
    farm_serial: string;
    transport_serial: string;
    hardware_serial: string;
    transport_type: string;
    updated_at: string;
  }>;

  transportCache = new Map(rows.map(row => [row.farm_serial, {
    farmSerial: row.farm_serial,
    transportSerial: row.transport_serial,
    hardwareSerial: row.hardware_serial,
    transportType: "wifi" as const,
    updatedAt: row.updated_at,
  }]));
  transportCacheAt = now;
  return transportCache;
}

export function getRegisteredAdbTransport(farmSerial: string): RegisteredAdbTransport | null {
  return readTransports().get(farmSerial) ?? null;
}

export function getFarmSerialForTransport(transportSerial: string): string | null {
  for (const [farmSerial, entry] of readTransports()) {
    if (entry.transportSerial === transportSerial) return farmSerial;
  }
  return null;
}

export function listRegisteredAdbTransports(): RegisteredAdbTransport[] {
  return [...readTransports().values()];
}

export function saveRegisteredAdbTransport(input: {
  farmSerial: string;
  transportSerial: string;
  hardwareSerial: string;
}): RegisteredAdbTransport {
  const updatedAt = new Date().toISOString();
  sqlite.prepare(
    `INSERT INTO phone_farm_device_transports
       (farm_serial, transport_serial, hardware_serial, transport_type, updated_at)
     VALUES (?, ?, ?, 'wifi', ?)
     ON CONFLICT(farm_serial) DO UPDATE SET
       transport_serial = excluded.transport_serial,
       hardware_serial = excluded.hardware_serial,
       transport_type = 'wifi',
       updated_at = excluded.updated_at`,
  ).run(input.farmSerial, input.transportSerial, input.hardwareSerial, updatedAt);

  const value: RegisteredAdbTransport = {
    farmSerial: input.farmSerial,
    transportSerial: input.transportSerial,
    hardwareSerial: input.hardwareSerial,
    transportType: "wifi",
    updatedAt,
  };
  transportCache.set(input.farmSerial, value);
  transportCacheAt = Date.now();
  return value;
}

export function removeRegisteredAdbTransport(farmSerial: string): RegisteredAdbTransport | null {
  const previous = getRegisteredAdbTransport(farmSerial);
  sqlite.prepare("DELETE FROM phone_farm_device_transports WHERE farm_serial = ?").run(farmSerial);
  transportCache.delete(farmSerial);
  activeTransportByFarmSerial.delete(farmSerial);
  transportCacheAt = Date.now();
  return previous;
}

export function setActiveAdbTransport(
  farmSerial: string,
  transport: "wifi" | "usb" | "offline",
): void {
  activeTransportByFarmSerial.set(farmSerial, transport);
}

function isAdbExecutable(command: unknown): boolean {
  if (typeof command !== "string") return false;
  return /^adb(?:\.exe)?$/i.test(path.basename(command));
}

/** Redirect commands for a stable Phone Farm serial to its current Wi-Fi ADB transport. */
export function resolveAdbTransportArgs(command: unknown, args: readonly string[]): string[] {
  if (!isAdbExecutable(command)) return [...args];
  const selectorIndex = args.indexOf("-s");
  const farmSerial = selectorIndex >= 0 ? args[selectorIndex + 1] : undefined;
  if (!farmSerial) return [...args];
  const entry = getRegisteredAdbTransport(farmSerial);
  if (!entry) return [...args];
  if (activeTransportByFarmSerial.get(farmSerial) === "usb") return [...args];

  const resolved = [...args];
  resolved[selectorIndex + 1] = entry.transportSerial;
  return resolved;
}
