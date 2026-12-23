import type { Browser, Page } from "puppeteer";
import type { ServerResponse } from "http";
import https from "https";
import WebSocket from "ws";
import { generateTotp } from "./totp";
import fs from "fs";
import path from "path";
import os from "os";
import net from "net";
import tls from "tls";

import { db } from "@workspace/db";
import { instagramApiCalls } from "../shared/schema";
import { storage } from "../storage";
import { generateEbFingerprint } from "./browserFingerprint";
import { LEAKS_PAGE_HTML } from "./leaksPage";
import {
  closeGoogleChromeDmChats,
  diagnoseGoogleChromeDmMessageTarget,
  findGoogleChromeDmAttachFileControl,
  findGoogleChromeDmControl,
  findGoogleChromeDmMessageButton,
  inspectGoogleChromeDmSentVideo,
  isGoogleChromeDmSignupControl,
  isGoogleChromeDmWhatsappControl,
} from "./googleChromeDmControls";
import { attachGoogleChromeDmVideo } from "./googleChromeDmFileChooser";
import {
  waitForGoogleChromeDmFixedDelay,
  waitForGoogleChromeDmDelay,
  type GoogleChromeDmDelayResult,
  type GoogleChromeDmDelaySlice,
} from "./googleChromeDmDelay";
import { googleChromeGirlsOnlyRejection } from "./googleChromeDmEligibility";
import {
  captureGoogleChromeDmFollowersScroll,
  restoreGoogleChromeDmFollowersScroll,
  scrollGoogleChromeDmFollowers,
  waitForGoogleChromeDmFollowers,
  waitForGoogleChromeDmFollowersEnd,
} from "./googleChromeDmFollowers";
import { findGoogleChromeDmComposer, diagnoseGoogleChromeDmComposer } from "./googleChromeDmComposer";
import { installGoogleChromeDmBackgroundVisibility, selectGoogleChromeDmTab } from "./googleChromeDmBackground";
import {
  clearGoogleChromeDmContacts,
  clearGoogleChromeDmPendingContacts,
  googleChromeDmRecipientKey,
  readGoogleChromeDmContacts,
  readGoogleChromeDmPendingContacts,
  recordGoogleChromeDmContacts,
  recordGoogleChromeDmPendingContacts,
  findGoogleChromeDmUnavailableChat,
  inspectGoogleChromeDmHistory,
} from "./googleChromeDmHistory";
import { clickGoogleChromeDmSend, diagnoseGoogleChromeDmSendState, inspectGoogleChromeDmSentMessage } from "./googleChromeDmSent";
import { personalizeGoogleChromeDmMessage } from "./googleChromeDmPersonalization";
import {
  hasGoogleChromeDmSendContent,
  normalizeGoogleChromeDmMessages,
} from "./googleChromeDmPayload";
import {
  inspectGoogleChromeDmGroupMembersPage,
  scrollGoogleChromeDmGroupMembersPage,
} from "./googleChromeDmGroupMembers";
import {
  streamGoogleChromeDmGroupPostRecipients,
  type GoogleChromeDmGroupPostBatch,
  isGoogleChromeGroupPostsSourcePage,
  isGoogleChromeGroupPostsUrl,
} from "./googleChromeDmGroupPosts";
import { inspectGoogleChromeDmSearchPage } from "./googleChromeDmSearch";
import {
  inspectGoogleChromePageStructure,
} from "./googleChromePageInspector";
import {
  appendGoogleChromeDmDiagnostic,
  appendGoogleChromeDmDebugLog,
  inferGoogleChromeDmDebugKind,
  type GoogleChromeDmDebugKind,
} from "./googleChromeDmDebugLog";
import { userAgents as UA_POOL } from "../shared/userAgents";

// ── Electron native EB mode ───────────────────────────────────────────────────
// When running inside Electron, `EB_IPC_PORT` is set to the port of the native
// ebManager IPC server.  All embedded-browser operations are forwarded to that
// server (which drives a real BrowserWindow) instead of using Puppeteer/CDP.
const IS_ELECTRON_EB = !!process.env.EB_IPC_PORT;
const EB_IPC_BASE    = `http://127.0.0.1:${process.env.EB_IPC_PORT ?? "0"}`;
// Reserved general-purpose browser ID; Phone Farm browser IDs are 1,000,000–9,999,999.
export const GOOGLE_CHROME_BROWSER_PROFILE_ID = 10_000_000;

async function ebIpc(method: string, urlPath: string, body?: unknown): Promise<any> {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10 * 60_000);
  try {
    const res = await fetch(`${EB_IPC_BASE}${urlPath}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body:   body != null ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`EB IPC ${method} ${urlPath} → ${res.status}: ${txt}`);
    }
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

interface ElectronSessionState {
  ws:        WebSocket | null;
  proxyKey:  string;
  challengeUrl?: string;
  lastLoginSuccessAt?: number;
}
const electronSessions = new Map<number, ElectronSessionState>();
const activeGoogleChromeDmDiagnosticRunIds = new Map<number, string>();

function log(msg: string, category?: string) {
  const ts = new Date().toISOString().replace("T", " ").slice(0, 19);
  const match = msg.match(/^\[googleChromeDm:(\d+)\]\s*(.*)$/s)
    ?? msg.match(/^\[(?:launch-timing|getOrCreate):(\d+)\]\s*(.*)$/s);
  let output = msg;
  if (match) {
    const profileId = Number(match[1]);
    const runId = msg.startsWith(`[googleChromeDm:`)
      ? activeGoogleChromeDmDiagnosticRunIds.get(profileId)
      : undefined;
    const body = runId && !match[2].startsWith(`[run=${runId}]`)
      ? `[run=${runId}] ${match[2]}`
      : match[2];
    output = msg.startsWith(`[googleChromeDm:`)
      ? `[googleChromeDm:${profileId}] ${body}`
      : msg;
    const explicitKind = category?.startsWith("googleChromeDmStatus:")
      ? category.slice("googleChromeDmStatus:".length) as GoogleChromeDmDebugKind
      : null;
    const inferredKind: GoogleChromeDmDebugKind = inferGoogleChromeDmDebugKind(body);
    appendGoogleChromeDmDebugLog(profileId, body, explicitKind ?? inferredKind);
  }
  console.log(`[${ts}] [browser] ${output}`);
}

// ── EB challenge classifier ───────────────────────────────────────────────────
// Maps an Instagram URL (redirect target or current page) to an accountStatus
// value so the DB always reflects what the embedded browser is actually showing.
export function classifyEbChallengeUrl(url: string): string | null {
  if (!url || !url.includes("instagram.com")) return null;
  if (/confirm_email|email.*verif|verif.*email|email_confirmation/i.test(url)) return "email_confirmation";
  if (/update_risky_contactpoint|\/challenge\/|auth_platform\/recaptcha/i.test(url))  return "captcha";
  if (/accounts\/disabled/i.test(url))                                          return "account_disabled";
  if (/accounts\/suspended/i.test(url))                                         return "confirm_human";
  if (/phone.*verif|verif.*phone|phone_required|confirm.*phone/i.test(url))     return "phone_verification";
  // Device-approval / login-notification challenge — Instagram asks the user to
  // approve the new login from another trusted device.  This surfaces on the web
  // at /accounts/login/two_factor (method=notification) and causes ERR_TOO_MANY_
  // REDIRECTS in headless Chrome because Instagram keeps re-issuing the challenge
  // redirect before we can land.  Classifying it lets followChallengeRedirects
  // resolve the final URL server-side and navigate Chrome there in one hop.
  if (/accounts\/login\/two_factor|two_factor.*login|login.*two_factor/i.test(url)) return "login_approval";
  return null;
}

// ── Proxy health check ────────────────────────────────────────────────────────
// Before launching Chrome we do a quick TCP connect to the proxy host:port.
// A dead or unreachable proxy causes Chrome to hang completely (its renderer
// thread blocks on the CONNECT tunnel) making even screenshots time out.
// Detecting this upfront avoids the 40-second crash loop entirely.
function testProxyReachable(host: string, port: number, timeoutMs = 2500): Promise<{ ok: boolean; errorCode?: string }> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve({ ok: false, errorCode: "TIMEOUT" });
    }, timeoutMs);
    sock.on("connect", () => {
      clearTimeout(timer);
      sock.destroy();
      resolve({ ok: true });
    });
    sock.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ ok: false, errorCode: err.code ?? err.message });
    });
  });
}

// ── Cookie persistence ───────────────────────────────────────────────────────
// When DATABASE_PATH is set (Electron production), store cookies next to the
// database in userData so they survive app updates and reinstalls.
// In dev (no DATABASE_PATH) fall back to the old process.cwd()-relative path.
const COOKIES_DIR = process.env.DATABASE_PATH
  ? path.join(path.dirname(process.env.DATABASE_PATH), "browser-data")
  : path.join(process.cwd(), "server", "browser-data");

function cookiePath(profileId: number) {
  return path.join(COOKIES_DIR, `cookies-${profileId}.json`);
}

async function saveCookies(profileId: number, page: Page): Promise<void> {
  try {
    // Always request cookies for instagram.com explicitly — page.cookies() without args
    // returns cookies for the CURRENT page URL only. When the page is on chrome-error://
    // (ERR_TOO_MANY_REDIRECTS after login) that returns nothing. CDP's Network.getCookies
    // accepts an explicit URL list and returns matching cookies regardless of current page.
    const cookies = await page.cookies(
      "https://www.instagram.com",
      "https://i.instagram.com",
      "https://instagram.com",
    );
    if (!cookies.length) return;

    // ── Guard: never overwrite the JSON file with a session-less snapshot ─────
    // When a session expires, Chrome's jar still holds device tokens (mid, ig_did)
    // but loses sessionid.  Without this guard the 60-second heartbeat would
    // overwrite the JSON file with ONLY device tokens, so the next EB open would
    // load a file with no sessionid, navigate to instagram.com, and immediately
    // hit the login form — making it appear as though cookies were "lost".
    // If the current Chrome jar has no sessionid, check whether the existing JSON
    // file still has one.  If it does, preserve the richer file rather than
    // stamping it with degraded data.
    const currentSessionId = cookies.find(c => c.name === "sessionid")?.value ?? "";
    if (!currentSessionId) {
      try {
        const p = cookiePath(profileId);
        if (fs.existsSync(p)) {
          const existing = JSON.parse(fs.readFileSync(p, "utf8"));
          if (Array.isArray(existing) && existing.some((c: any) => c.name === "sessionid" && c.value)) {
            log(`[cookies:${profileId}] Skipping JSON overwrite — Chrome has no sessionid but file still has one (session likely expired; file preserved)`, "browser");
            return;
          }
        }
      } catch { /* non-fatal — fall through and write normally */ }
    }

    fs.mkdirSync(COOKIES_DIR, { recursive: true });
    fs.writeFileSync(cookiePath(profileId), JSON.stringify(cookies, null, 2), "utf8");
    log(`[cookies:${profileId}] Saved ${cookies.length} cookies (explicit IG domain fetch)`, "browser");

    // ── Sync device fingerprint tokens back to the DB ─────────────────────────
    // Chrome is the source of truth for mid, ig_did, datr, csrftoken, and
    // sessionid.  Whenever Chrome updates any of these (e.g. Instagram rotates
    // mid after a challenge, or issues a fresh sessionid after login), the DB
    // copy must match — otherwise the mobile API presents a different device
    // fingerprint and Instagram fires "Unrecognised device" on the next request.
    const get = (name: string) => cookies.find(c => c.name === name)?.value ?? "";
    const sessionid  = get("sessionid");
    const csrftoken  = get("csrftoken");
    const dsUserId   = get("ds_user_id");
    const mid        = get("mid");
    const igDid      = get("ig_did");

    // Only write ig_api_cookies if we have the two essential device tokens.
    if (sessionid && mid) {
      const parts = [
        `sessionid=${sessionid}`,
        csrftoken  ? `csrftoken=${csrftoken}`    : "",
        dsUserId   ? `ds_user_id=${dsUserId}`    : "",
        `mid=${mid}`,
        igDid      ? `ig_did=${igDid}`           : "",
      ].filter(Boolean);
      const newApiCookies = parts.join(";");

      // Also keep ig_device_state.igDid in sync so the mobile API client never
      // falls back to a random ig_did.
      let deviceStateUpdate: Record<string, unknown> | null = null;
      if (igDid) {
        try {
          const profile = await storage.getProfile(profileId);
          if (profile) {
            const ds = JSON.parse((profile.igDeviceState as string | null) ?? "{}");
            if (ds.igDid !== igDid) {
              ds.igDid = igDid;
              deviceStateUpdate = ds;
            }
          }
        } catch { /* non-fatal */ }
      }

      const dbUpdate: Record<string, unknown> = { igApiCookies: newApiCookies };
      if (deviceStateUpdate) dbUpdate.igDeviceState = JSON.stringify(deviceStateUpdate);
      await storage.updateProfile(profileId, dbUpdate as any).catch(() => {});
      log(`[cookies:${profileId}] DB ig_api_cookies synced (mid=${mid.slice(0, 10)}… ig_did=${igDid ? igDid.slice(0, 8) + "…" : "none"})`, "browser");
    }
  } catch (e: any) {
    log(`[cookies:${profileId}] Save error: ${e?.message}`, "browser");
  }
}

async function loadCookies(profileId: number, page: Page): Promise<boolean> {
  try {
    const p = cookiePath(profileId);
    if (!fs.existsSync(p)) return false;
    const raw = fs.readFileSync(p, "utf8");
    const cookies = JSON.parse(raw);
    if (!Array.isArray(cookies) || !cookies.length) return false;
    await page.setCookie(...cookies);
    log(`[cookies:${profileId}] Restored ${cookies.length} cookies`, "browser");
    return true;
  } catch (e: any) {
    log(`[cookies:${profileId}] Load error: ${e?.message}`, "browser");
    return false;
  }
}

export function hasSavedCookies(profileId: number): boolean {
  try {
    return fs.existsSync(cookiePath(profileId));
  } catch { return false; }
}

export function deleteSavedCookies(profileId: number): void {
  try {
    const p = cookiePath(profileId);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {}
}

// ── Live EB fingerprint stats ─────────────────────────────────────────────────
// Replicates the exact djb2 + LCG PRNG call sequence from applyStealthScripts
// so the server can compute the current battery level and connection speed for
// real-time display in the UI without polling the Puppeteer page.
//
// Call order must match evaluateOnNewDocument exactly:
//   call 1  → rp(_PROF)          (device profile picker)
//   call 2  → r()                (battery start level)
//   call 3  → r()                (charging state)
//   call 4  → rI(...)            (charge time OR discharge time — one call either way)
//   call 5  → rp(connTypes)      (connection type)
//   call 6  → r()                (downlink Mbps)
function _ebDjb2(ua: string): number {
  let s = 5381;
  for (let i = 0; i < ua.length; i++) {
    s = (((s << 5) + s) ^ ua.charCodeAt(i)) >>> 0;
  }
  return s || 1;
}

function _computeEbSeedValues(ua: string): { batteryStart: number; charging: boolean; downlink: number } {
  let s = _ebDjb2(ua);
  const r  = () => { s = ((Math.imul(1664525, s) + 1013904223) >>> 0); return s / 0x100000000; };
  const rI = (lo: number, hi: number) => { r(); return lo + hi; }; // advances seed; return value unused
  const rp = <T>(arr: readonly T[]) => arr[Math.floor(r() * arr.length)];

  const PROF = [
    [360, 808,  3.0,   8,  8], [411, 914,  2.625,  8,  9], [411, 914,  2.625,  8,  9],
    [360, 780,  3.0,   8, 10], [360, 780,  3.0,    8,  8], [393, 851,  2.75,   8,  8],
    [412, 915,  2.625, 8,  8], [412, 900,  2.70,   8,  8], [393, 873,  2.75,   8,  8],
    [393, 873,  2.75,  8,  8], [393, 868,  2.75,   8,  8], [360, 780,  3.0,    8,  8],
  ] as const;
  rp(PROF);                                                              // call 1 — discard

  const batteryStart = Math.round((0.60 + r() * 0.39) * 100) / 100;   // call 2
  const charging     = r() > 0.35;                                      // call 3
  if (charging) rI(0, 3600); else rI(1800, 28800);                     // call 4 — discard

  rp(["wifi", "wifi", "wifi", "cellular"] as const);                    // call 5 — discard
  const downlink = Math.round(2 + r() * 98);                            // call 6

  return { batteryStart, charging, downlink };
}

// ── Proxy geo-timezone resolution ─────────────────────────────────────────────
// Before launching the EB we resolve the proxy exit-IP timezone via ip-api.com
// (HTTP, plain-text JSON — no key needed) through the proxy itself.  The result
// [IANA name, stdOffset, dstOffset] replaces the PRNG-selected timezone in
// applyStealthScripts so Instagram's signal always matches the proxy's country.
//
// stdOffset / dstOffset are minutes WEST of UTC — the convention used by
// Date.prototype.getTimezoneOffset() and the existing _TZ_POOL entries.
// (New York STD = 300, Berlin STD = -60, etc.)

const _TZ_MAP: Record<string, readonly [string, number, number]> = {
  "America/New_York":       ["America/New_York",       300, 240],
  "America/Chicago":        ["America/Chicago",         360, 300],
  "America/Denver":         ["America/Denver",          420, 360],
  "America/Phoenix":        ["America/Phoenix",         420, 420],
  "America/Los_Angeles":    ["America/Los_Angeles",     480, 420],
  "America/Anchorage":      ["America/Anchorage",       540, 480],
  "America/Toronto":        ["America/Toronto",         300, 240],
  "America/Vancouver":      ["America/Vancouver",       480, 420],
  "America/Sao_Paulo":      ["America/Sao_Paulo",       180, 120],
  "America/Mexico_City":    ["America/Mexico_City",     360, 300],
  "America/Buenos_Aires":   ["America/Buenos_Aires",    180, 180],
  "America/Bogota":         ["America/Bogota",          300, 300],
  "Europe/London":          ["Europe/London",             0, -60],
  "Europe/Dublin":          ["Europe/Dublin",             0, -60],
  "Europe/Lisbon":          ["Europe/Lisbon",             0, -60],
  "Europe/Paris":           ["Europe/Paris",            -60, -120],
  "Europe/Berlin":          ["Europe/Berlin",           -60, -120],
  "Europe/Amsterdam":       ["Europe/Amsterdam",        -60, -120],
  "Europe/Brussels":        ["Europe/Brussels",         -60, -120],
  "Europe/Madrid":          ["Europe/Madrid",           -60, -120],
  "Europe/Rome":            ["Europe/Rome",             -60, -120],
  "Europe/Warsaw":          ["Europe/Warsaw",           -60, -120],
  "Europe/Stockholm":       ["Europe/Stockholm",        -60, -120],
  "Europe/Vienna":          ["Europe/Vienna",           -60, -120],
  "Europe/Zurich":          ["Europe/Zurich",           -60, -120],
  "Europe/Prague":          ["Europe/Prague",           -60, -120],
  "Europe/Budapest":        ["Europe/Budapest",         -60, -120],
  "Europe/Athens":          ["Europe/Athens",          -120, -180],
  "Europe/Bucharest":       ["Europe/Bucharest",       -120, -180],
  "Europe/Helsinki":        ["Europe/Helsinki",        -120, -180],
  "Europe/Istanbul":        ["Europe/Istanbul",        -180, -180],
  "Europe/Moscow":          ["Europe/Moscow",          -180, -180],
  "Asia/Dubai":             ["Asia/Dubai",             -240, -240],
  "Asia/Karachi":           ["Asia/Karachi",           -300, -300],
  "Asia/Kolkata":           ["Asia/Kolkata",           -330, -330],
  "Asia/Dhaka":             ["Asia/Dhaka",             -360, -360],
  "Asia/Bangkok":           ["Asia/Bangkok",           -420, -420],
  "Asia/Singapore":         ["Asia/Singapore",         -480, -480],
  "Asia/Hong_Kong":         ["Asia/Hong_Kong",         -480, -480],
  "Asia/Shanghai":          ["Asia/Shanghai",          -480, -480],
  "Asia/Seoul":             ["Asia/Seoul",             -540, -540],
  "Asia/Tokyo":             ["Asia/Tokyo",             -540, -540],
  "Australia/Sydney":       ["Australia/Sydney",       -600, -660],
  "Australia/Melbourne":    ["Australia/Melbourne",    -600, -660],
  "Pacific/Auckland":       ["Pacific/Auckland",       -720, -780],
};

function tzFromIana(iana: string): readonly [string, number, number] {
  return _TZ_MAP[iana] ?? ["America/New_York", 300, 240];
}

interface ProxyGeo {
  timezone: string | null;
  countryCode: string | null;
}

/**
 * Resolves the IANA timezone AND ISO 3166-1 country code of the proxy exit IP
 * by sending a plain HTTP GET to http://ip-api.com/json?fields=timezone,countryCode
 * through the proxy.
 *
 * Uses a raw TCP connection via the `net` module — no extra dependencies.
 * Plain HTTP proxies forward the full request without CONNECT.
 * Returns null fields on any error or timeout (caller falls back to PRNG timezone / en_US locale).
 */
export function resolveProxyGeo(
  proxyHost: string,
  proxyPort: number,
  proxyUser?: string | null,
  proxyPass?: string | null,
  timeoutMs = 7000,
): Promise<ProxyGeo> {
  const NULL_GEO: ProxyGeo = { timezone: null, countryCode: null };
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: ProxyGeo) => { if (!settled) { settled = true; resolve(v); } };

    const sock = net.createConnection({ host: proxyHost, port: proxyPort });
    const timer = setTimeout(() => { sock.destroy(); done(NULL_GEO); }, timeoutMs);

    sock.on("error", () => { clearTimeout(timer); done(NULL_GEO); });
    sock.on("connect", () => {
      let req = "GET http://ip-api.com/json?fields=timezone,countryCode HTTP/1.1\r\n" +
                "Host: ip-api.com\r\n" +
                "Connection: close\r\n";
      if (proxyUser) {
        const creds = Buffer.from(`${proxyUser}:${proxyPass ?? ""}`).toString("base64");
        req += `Proxy-Authorization: Basic ${creds}\r\n`;
      }
      req += "\r\n";
      sock.write(req);

      let raw = "";
      sock.on("data", (chunk) => { raw += chunk.toString("utf8"); });
      sock.on("end", () => {
        clearTimeout(timer);
        try {
          const body = raw.slice(raw.indexOf("\r\n\r\n") + 4).trim();
          const parsed = JSON.parse(body) as { timezone?: string; countryCode?: string };
          done({ timezone: parsed.timezone ?? null, countryCode: parsed.countryCode ?? null });
        } catch { done(NULL_GEO); }
      });
    });
  });
}

// ── Proxy locale helpers ──────────────────────────────────────────────────────
// Maps ISO 3166-1 alpha-2 country codes to the Instagram API locale suffix that
// a real device in that country would send (the final field in the API UA string,
// e.g. "en_US", "en_GB"). Accounts use UK and USA proxies almost exclusively,
// so GB → en_GB and US → en_US are the critical mappings; the full table covers
// any future proxy geography expansion without code changes.

const COUNTRY_TO_IG_LOCALE: Record<string, string> = {
  US: "en_US", GB: "en_GB", CA: "en_CA", AU: "en_AU", NZ: "en_NZ",
  IE: "en_IE", ZA: "en_ZA", IN: "en_IN", NG: "en_NG", PH: "en_PH",
  SG: "en_SG", MY: "en_MY", PK: "en_PK",
  DE: "de_DE", AT: "de_AT",
  FR: "fr_FR", BE: "fr_BE",
  ES: "es_ES", MX: "es_MX", AR: "es_AR", CO: "es_CO",
  IT: "it_IT",
  PT: "pt_PT", BR: "pt_BR",
  NL: "nl_NL",
  RU: "ru_RU",
  TR: "tr_TR",
  JP: "ja_JP",
  KR: "ko_KR",
  CN: "zh_CN", TW: "zh_TW", HK: "zh_HK",
  TH: "th_TH",
  ID: "id_ID",
  PL: "pl_PL",
  SE: "sv_SE", NO: "nb_NO", DK: "da_DK", FI: "fi_FI",
  VN: "vi_VN",
  SA: "ar_SA", AE: "ar_AE", EG: "ar_EG",
  IL: "he_IL",
};

export function countryToIgLocale(cc: string): string {
  return COUNTRY_TO_IG_LOCALE[cc.toUpperCase()] ?? "en_US";
}

/**
 * Converts an Instagram locale string to an HTTP Accept-Language header value.
 * "en_GB" → "en-GB,en;q=0.9"   (BCP-47 hyphen, with base-lang fallback)
 */
export function localeToAcceptLanguage(locale: string): string {
  const bcp47 = locale.replace("_", "-");  // "en_GB" → "en-GB"
  const base  = bcp47.split("-")[0];        // "en"
  return bcp47 === base ? `${base};q=1` : `${bcp47},${base};q=0.9`;
}

/**
 * Replaces the locale suffix at the end of an Instagram API UA string.
 * "35/15; 480dpi; 1344x2992; Google; Pixel 9 Pro; caiman; gs302; en_US"
 *  → "35/15; 480dpi; 1344x2992; Google; Pixel 9 Pro; caiman; gs302; en_GB"
 * If no locale-style suffix is found the new locale is appended.
 */
export function patchApiUALocale(apiUA: string, locale: string): string {
  if (/;\s*[a-z]{2}_[A-Z]{2}\s*$/.test(apiUA)) {
    return apiUA.replace(/;\s*[a-z]{2}_[A-Z]{2}\s*$/, `; ${locale}`);
  }
  return `${apiUA}; ${locale}`;
}

/**
 * Returns the estimated live EB fingerprint state for a profile.
 * Always returns a value (never null) so the UI can show live-updating
 * battery and connection speed for every account, not just open sessions.
 *
 * Battery:
 *   - When an EB session is running: drifts from batteryStart at 0.1%/min
 *     (midpoint of the 0.08–0.12 range the stealth script uses in Chrome).
 *   - When no session is open: held at the seeded batteryStart value
 *     (we can't know elapsed time without a real session epoch).
 *
 * Downlink:
 *   Oscillates ±25% around the seeded base on a 30-second sin cycle using
 *   Date.now() as the clock.  Each profile has a unique phase offset so
 *   accounts don't all pulse in sync.  The UI polls every 5 s so users see
 *   a visible Mbps change on every refresh — matching the behaviour of the
 *   real stealth script that re-randomises the value every 25–35 s.
 */
export function getEbLiveStats(
  profileId: number,
  userAgent: string,
): { battery: number; charging: boolean; downlink: number } {
  const { batteryStart, charging, downlink: baseDownlink } = _computeEbSeedValues(userAgent);

  // Battery drift — use API session epoch (automation engine running) first,
  // then EB session epoch, then static seed (no session of any kind active).
  const apiEpoch = apiSessionEpochs.get(profileId);
  const ebSession = sessions.get(profileId);
  const epochMs = apiEpoch ?? ebSession?.startedAt;
  let battery: number;
  if (epochMs !== undefined) {
    const elapsedMin = (Date.now() - epochMs) / 60_000;
    const drift = elapsedMin * 0.001; // 0.1 %/min as a fraction (matches stealth script)
    battery = charging
      ? Math.min(1.0, batteryStart + drift)
      : Math.max(0.05, batteryStart - drift);
    battery = Math.round(battery * 100) / 100;
  } else {
    battery = batteryStart;
  }

  // Downlink oscillation — visible on every 5-second UI poll
  // Phase offset per profile so accounts fluctuate independently
  const phase = (Date.now() / 30_000) * Math.PI * 2 + profileId * 1.3;
  const downlink = Math.max(1, Math.round(baseDownlink * (1 + 0.25 * Math.sin(phase))));

  return { battery, charging, downlink };
}

// ── Minimal Chrome args for the throwaway harvest session ─────────────────────
// LAUNCH_ARGS is optimised for long-running EBs: it includes
// --disable-background-networking and --js-flags=--max-old-space-size=128 to
// cut RAM usage.  For the short-lived harvest session those flags are harmful:
//   • --disable-background-networking stops Chrome's background service worker
//     and CDN pre-fetch requests — Instagram piggybacks device-ID cookie setting
//     on these requests, so blocking them prevents mid/ig_did from being written.
//   • 128 MB JS heap is too small for Instagram's web bundle; V8 GCs aggressively
//     and sometimes aborts the fingerprinting scripts before cookies are written.
// The harvest runs for ~10–20 s then the browser is destroyed, so memory
// optimisation is irrelevant here.
const HARVEST_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--no-first-run",
  "--disable-extensions",
  "--disable-sync",
  "--mute-audio",
  "--hide-scrollbars",
  "--window-size=1280,760",
  "--disable-gpu",
  "--disk-cache-size=8388608",
  "--media-cache-size=1",
  "--disable-features=AudioServiceOutOfProcess,Translate",
  "--disable-component-update",
  "--disable-breakpad",
  "--disable-client-side-phishing-detection",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--enforce-webrtc-ip-permission-check",
  "--disable-blink-features=AutomationControlled",
];

// ── EB signup cookie harvester ────────────────────────────────────────────────
// Spins up a temporary headless Chrome, navigates to instagram.com/accounts/emailsignup/,
// and collects the browser-originated cookies (mid, ig_did, csrftoken) that Instagram's
// CDN sets on first contact.  These are then passed to createInstagramAccountViaApi so
// the mobile API handshake uses real EB cookies instead of randomly generated device IDs.
//
// This mirrors the Jarvee two-stage handshake used for the login flow:
//   1. EB visits instagram.com → Instagram CDN sets mid, ig_did, csrftoken
//   2. Those cookies seed the mobile API signup call → Instagram sees a real device
//
// The session is throwaway (no persistent user-data-dir) — we only need fresh cookies,
// not a long-lived device identity.  The browser is closed as soon as cookies are collected.
export async function harvestSignupCookiesFromEB(opts?: {
  proxyHost?: string;
  proxyPort?: number;
  proxyUsername?: string;
  proxyPassword?: string;
  userAgent?: string;
  /** Sites to visit BEFORE Instagram (cookie baker pre-bake) */
  preBakeSites?: string[];
  preBakeSitesMin?: number;
  preBakeSitesMax?: number;
  preBakeScrollMin?: number;
  preBakeScrollMax?: number;
  preBakePctWebsite?: number;
  preBakePctYt?: number;
  preBakePctGoogle?: number;
  preBakeYoutube?: boolean;
  preBakeGoogle?: boolean;
  onStep?: (msg: string) => void;
}): Promise<{ mid: string; ig_did: string; csrftoken: string; cookieStrings: string[]; ebUserAgent: string } | null> {
  const logPfx = "[harvestSignupCookies]";
  log(`${logPfx} Starting EB cookie harvest for signup...`);
  opts?.onStep?.("EB harvest: starting temporary Chrome for cookie collection...");

  // Throwaway data dir — deleted after harvest.  Using COOKIES_DIR (not os.tmpdir)
  // keeps it on the same volume as the rest of browser-data and avoids tmpfs limits.
  const tmpDataDir = path.join(
    COOKIES_DIR,
    `signup-harvest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  fs.mkdirSync(tmpDataDir, { recursive: true });

  // We need puppeteer loaded before CHROMIUM_PATH is used
  let puppeteerLib: any;
  try {
    puppeteerLib = (await import("puppeteer-core")).default;
  } catch {
    try {
      puppeteerLib = (await import("puppeteer")).default;
    } catch (e: any) {
      log(`${logPfx} Cannot load puppeteer: ${e?.message}`);
      opts?.onStep?.(`EB harvest failed: Puppeteer not available (${e?.message})`);
      try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
      return null;
    }
  }

  if (!CHROMIUM_PATH) {
    log(`${logPfx} No CHROMIUM_PATH — cannot harvest cookies`);
    opts?.onStep?.("EB harvest failed: Chrome executable not found (CHROMIUM_PATH not set) — cannot harvest cookies");
    try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
    return null;
  }

  // ── IP-LEAK PREVENTION ────────────────────────────────────────────────────
  // The harvest browser visits Instagram to seed device cookies.  Without a
  // proxy, Chrome connects via the server/home IP — Instagram fingerprints it
  // and may flag the account before it is even created.  Block early.
  if (!opts?.proxyHost) {
    log(`${logPfx} No proxy configured — refusing to harvest EB cookies without a proxy (home IP would be exposed)`);
    opts?.onStep?.("EB harvest blocked: no proxy configured — a proxy is required to prevent IP exposure during signup");
    try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
    return null;
  }

  const proxyArg = [`--proxy-server=${opts.proxyHost}:${opts.proxyPort ?? 80}`];

  let browser: any;
  try {
    browser = await puppeteerLib.launch({
      headless: true,
      executablePath: CHROMIUM_PATH,
      // Use HARVEST_ARGS (not LAUNCH_ARGS): the harvest session is throwaway so
      // memory optimisation is irrelevant.  LAUNCH_ARGS includes
      // --disable-background-networking which stops the CDN background requests
      // that Instagram uses to write mid/ig_did, and caps the JS heap at 128 MB
      // which can abort Instagram's fingerprinting scripts under GC pressure.
      args: [...HARVEST_ARGS, `--user-data-dir=${tmpDataDir}`, ...proxyArg],
      ignoreHTTPSErrors: true,
    });
    log(`${logPfx} Temporary Chrome launched`);
    opts?.onStep?.(`EB harvest: Chrome launched ✓ (proxy: ${opts?.proxyHost}:${opts?.proxyPort ?? 80})`);
  } catch (e: any) {
    log(`${logPfx} Browser launch failed: ${e?.message}`);
    opts?.onStep?.(`EB harvest failed: Chrome could not launch — ${e?.message}`);
    try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
    return null;
  }

  // ── UA-FINGERPRINT PREVENTION ─────────────────────────────────────────────
  // The harvest EB MUST use a mobile Chrome UA that matches the API signup UA.
  // Instagram tags mid/ig_did cookies with the device type that first requested
  // them.  If those cookies are set by a desktop browser the mobile API signup
  // call that follows will present desktop-tagged device cookies on an Android
  // UA — an immediate fingerprint mismatch that flags every account.
  //
  // Resolution order:
  //   1. opts.userAgent is already a mobile Chrome UA ("Mozilla/5.0...Android") → use it
  //   2. opts.userAgent is an Instagram API UA format ("35/15; 480dpi; ...") → find
  //      the matching embedded Chrome UA in the UA pool
  //   3. No UA / no pool match → pick a random embedded Chrome mobile UA from the pool
  //
  // We also derive the matching API-format UA for applyStealthScripts so screen
  // dimensions are computed from the real device specs, ensuring the JS fingerprint
  // matches the API UA exactly.
  let effectiveUA: string;
  let harvestApiUA: string | undefined;
  {
    const provided = opts?.userAgent ?? "";
    if (isMobileUA(provided)) {
      // Already a valid mobile Chrome UA ("Mozilla/5.0 (Linux; Android …)")
      effectiveUA = provided;
      const match = UA_POOL.find(e => e.embedded === provided);
      harvestApiUA = match?.api;
    } else if (provided) {
      // Likely an API-format UA ("35/15; 480dpi; Pixel 9 Pro; …")
      // Find the pool entry whose .api field matches and use its .embedded Chrome UA.
      const match = UA_POOL.find(e => e.api === provided || provided.includes(e.api));
      if (match) {
        effectiveUA = match.embedded;
        harvestApiUA = match.api;
        log(`${logPfx} Resolved API UA → mobile Chrome UA for harvest: ${effectiveUA.slice(0, 80)}`);
      } else {
        const entry = UA_POOL[Math.floor(Math.random() * UA_POOL.length)];
        effectiveUA = entry.embedded;
        harvestApiUA = entry.api;
        log(`${logPfx} No pool match for provided UA — using random mobile Chrome UA for harvest`);
      }
    } else {
      const entry = UA_POOL[Math.floor(Math.random() * UA_POOL.length)];
      effectiveUA = entry.embedded;
      harvestApiUA = entry.api;
      log(`${logPfx} No UA configured — using random mobile Chrome UA for harvest`);
    }
  }
  opts?.onStep?.(`EB harvest: using mobile Chrome UA: ${effectiveUA.slice(0, 80)}${effectiveUA.length > 80 ? "..." : ""}`);

  try {
    const [page] = await browser.pages();
    // NOTE: do NOT touch _signupPage / _signupWs here.  This is a throwaway
    // harvest browser.  The user's visible signup browser (openSignupBrowser)
    // owns those globals.  Overwriting them mid-harvest was corrupting the
    // BrowserPanel stream and causing the "constantly refreshing" loop.
    await page.setUserAgent(effectiveUA);
    // Use a viewport that matches the mobile UA — mobile viewport (isMobile:true,
    // hasTouch:true) ensures Instagram's JS sees a real phone and sets cookies
    // tagged to mobile.  This must match the API UA's device type.
    const vp = viewportForUA(effectiveUA);
    await page.setViewport(vp);
    log(`${logPfx} Harvest viewport: ${vp.width}×${vp.height} isMobile=${!!vp.isMobile}`);

    if (opts?.proxyUsername) {
      await page.authenticate({ username: opts.proxyUsername, password: opts.proxyPassword ?? "" });
    }

    // Pass harvestApiUA so applyStealthScripts derives exact screen dims from the
    // API UA device specs rather than using a fallback PRNG profile.
    await applyStealthScripts(page, effectiveUA, undefined, harvestApiUA ?? undefined);

    // ── Pre-bake: visit websites / YouTube / Google before Instagram ──────────
    // Builds organic browsing history so Chrome's cookie jar looks natural
    // when Instagram's fingerprinting scripts run.  Runs only when the caller
    // passes preBakeSites / preBakeYoutube / preBakeGoogle.
    {
      const pbSites   = opts?.preBakeSites ?? [];
      const hasYt     = !!opts?.preBakeYoutube;
      const hasGoogle = !!opts?.preBakeGoogle;
      if (pbSites.length > 0 || hasYt || hasGoogle) {
        const pctWebsite = opts?.preBakePctWebsite ?? 33;
        const pctYt      = opts?.preBakePctYt      ?? 33;
        const pctGoogle  = opts?.preBakePctGoogle  ?? 33;

        // Build source list with weights (only include enabled sources)
        const sources: Array<{ type: string; weight: number }> = [];
        if (pbSites.length > 0) sources.push({ type: "website", weight: pctWebsite });
        if (hasYt)               sources.push({ type: "youtube", weight: pctYt     });
        if (hasGoogle)           sources.push({ type: "google",  weight: pctGoogle  });

        // Pick first source by weighted random
        const total = sources.reduce((s, x) => s + x.weight, 0);
        let rng = Math.random() * total;
        let firstType = sources[0]?.type ?? "website";
        for (const src of sources) { rng -= src.weight; if (rng <= 0) { firstType = src.type; break; } }

        // Rotate so chosen first-source is first
        const ordered = [
          ...sources.filter(s => s.type === firstType),
          ...sources.filter(s => s.type !== firstType),
        ];

        const minS     = opts?.preBakeSitesMin  ?? 1;
        const maxS     = opts?.preBakeSitesMax  ?? 3;
        const scrollLo = (opts?.preBakeScrollMin ?? 5) * 1000;
        const scrollHi = (opts?.preBakeScrollMax ?? 15) * 1000;
        const numSites = Math.floor(Math.random() * (maxS - minS + 1)) + minS;
        const shuffled = [...pbSites].sort(() => Math.random() - 0.5).slice(0, numSites);

        // Organic scroll helper — scrolls the page for a given duration
        const organicScroll = async (ms: number) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            try {
              await page.evaluate(() => { window.scrollBy(0, 120 + Math.random() * 180); });
            } catch {}
            await new Promise(r => setTimeout(r, 600 + Math.random() * 800));
          }
        };

        const scrollMs = () => scrollLo + Math.random() * (scrollHi - scrollLo);

        for (const src of ordered) {
          if (src.type === "website") {
            for (const rawUrl of shuffled) {
              const url = rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`;
              try {
                opts?.onStep?.(`Pre-bake: visiting ${url}...`);
                log(`${logPfx} Pre-bake → ${url}`);
                await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
                await dismissCookieBanner(page);
                await organicScroll(scrollMs());
              } catch (e: any) {
                log(`${logPfx} Pre-bake skip (${url}): ${e?.message}`);
                opts?.onStep?.(`Pre-bake: skipped ${url} (load failed)`);
              }
            }
          } else if (src.type === "youtube") {
            try {
              opts?.onStep?.("Pre-bake: visiting YouTube...");
              log(`${logPfx} Pre-bake → YouTube`);
              await page.goto("https://www.youtube.com/", { waitUntil: "domcontentloaded", timeout: 25000 });
              await dismissCookieBanner(page);
              // Scroll the homepage feed organically
              await organicScroll(3000 + Math.random() * 3000);
              // Click a random video from the homepage grid
              try {
                const YT_SELECTORS = [
                  "ytd-rich-item-renderer a#thumbnail",
                  "ytd-video-renderer a#thumbnail",
                  "ytd-thumbnail a",
                  "a#thumbnail[href*='/watch']",
                  "a[href*='/watch'][id='thumbnail']",
                  "ytd-rich-grid-media a#thumbnail",
                ];
                let thumbs: any[] = [];
                for (const sel of YT_SELECTORS) {
                  try {
                    await page.waitForSelector(sel, { timeout: 3000 });
                    thumbs = await page.$$(sel);
                    if (thumbs.length > 0) break;
                  } catch {}
                }
                if (thumbs.length > 0) {
                  opts?.onStep?.("Pre-bake: clicking YouTube video...");
                  await thumbs[Math.floor(Math.random() * Math.min(6, thumbs.length))].click();
                  await new Promise(r => setTimeout(r, 1500));
                  await dismissCookieBanner(page);
                  await organicScroll(4000 + Math.random() * 4000);
                } else {
                  opts?.onStep?.("Pre-bake: YouTube homepage loaded (no video grid found — continuing)");
                }
              } catch {}
            } catch (e: any) {
              log(`${logPfx} Pre-bake warning (YouTube): ${e?.message}`);
              opts?.onStep?.("Pre-bake: YouTube load issue — continuing");
            }
          } else if (src.type === "google") {
            try {
              opts?.onStep?.("Pre-bake: visiting Google...");
              log(`${logPfx} Pre-bake → Google`);
              await page.goto("https://www.google.com/", { waitUntil: "domcontentloaded", timeout: 25000 });
              await dismissCookieBanner(page);
              await new Promise(r => setTimeout(r, 1500));
              // Perform an organic search for a random common topic
              const SEARCH_TERMS = [
                "weather today", "news headlines", "sports scores",
                "movies 2025", "best recipes", "travel destinations",
                "technology news", "fitness tips", "photography ideas",
              ];
              const term = SEARCH_TERMS[Math.floor(Math.random() * SEARCH_TERMS.length)];
              try {
                opts?.onStep?.(`Pre-bake: Google search "${term}"...`);
                log(`${logPfx} Pre-bake → Google search: "${term}"`);
                await page.type("textarea[name='q'], input[name='q']", term, { delay: 80 + Math.random() * 60 });
                await page.keyboard.press("Enter");
                await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
                await dismissCookieBanner(page);
                await organicScroll(3000 + Math.random() * 3000);
              } catch (e: any) {
                log(`${logPfx} Pre-bake Google search warning: ${e?.message}`);
              }
            } catch (e: any) {
              log(`${logPfx} Pre-bake warning (Google): ${e?.message}`);
              opts?.onStep?.("Pre-bake: Google load issue — continuing");
            }
          }
        }
        opts?.onStep?.("Pre-bake complete — now harvesting Instagram cookies...");
        log(`${logPfx} Pre-bake complete`);
      }
    }

    // Helper: scrape all three target cookies from Chrome's cookie jar.
    // Checks all three instagram.com origins so root-domain cookies (.instagram.com)
    // are captured regardless of which subdomain set them.
    const IG_ORIGINS = [
      "https://www.instagram.com",
      "https://i.instagram.com",
      "https://instagram.com",
    ];
    const readIgCookies = async () => {
      const all = await page.cookies(...IG_ORIGINS) as Array<{ name: string; value: string }>;
      return {
        mid:       all.find(c => c.name === "mid")?.value       ?? "",
        ig_did:    all.find(c => c.name === "ig_did")?.value    ?? "",
        csrftoken: all.find(c => c.name === "csrftoken")?.value ?? "",
        all,
      };
    };

    // ── Step 1: Visit homepage to seed mid / ig_did fingerprint cookies ───────
    // Use waitUntil:"load" (not "networkidle2") — Instagram keeps background
    // long-poll connections open, so networkidle2 almost always hits the 30 s
    // timeout before settling.  After the DOM is loaded we wait an explicit 6 s
    // to let Instagram's fingerprinting JS execute and write mid/ig_did.
    // Instagram's fingerprinting JS runs on the homepage and writes mid/ig_did.
    // We visit the homepage first, then ALWAYS navigate to the signup form so
    // the user can see the signup page in the EB stream and Instagram sees a
    // natural navigation path (homepage → signup, not signup cold).
    log(`${logPfx} Step 1: Navigating to instagram.com homepage to seed device cookies...`);
    opts?.onStep?.("EB: visiting Instagram homepage to seed device cookies (mid, ig_did)...");
    try {
      await page.goto("https://www.instagram.com/", {
        waitUntil: "load",
        timeout: 30000,
      });
    } catch (e: any) {
      log(`${logPfx} Homepage navigation warning (continuing): ${e?.message}`);
    }
    // Give Instagram's fingerprinting scripts time to run and write cookies.
    await new Promise(r => setTimeout(r, 4000));
    await dismissCookieBanner(page);
    await new Promise(r => setTimeout(r, 2000));

    let { mid, ig_did, csrftoken } = await readIgCookies();
    log(`${logPfx} After homepage+6s: mid=${mid ? "✓" : "✗"} ig_did=${ig_did ? "✓" : "✗"} csrftoken=${csrftoken ? "✓" : "✗"}`);
    opts?.onStep?.(`EB harvest step 1 (instagram.com): mid=${mid ? "✓" : "✗ not yet"} ig_did=${ig_did ? "✓" : "✗ not yet"} csrftoken=${csrftoken ? "✓" : "✗ not yet"}`);

    // ── Step 2: Navigate to the signup page (always) ─────────────────────────
    // This gives the user a visible signup form in the EB stream and often
    // provides the csrftoken cookie that the homepage does not always set.
    log(`${logPfx} Step 2: Navigating to instagram.com/accounts/emailsignup/ ...`);
    opts?.onStep?.("EB: navigating to Instagram signup page...");
    try {
      await page.goto("https://www.instagram.com/accounts/emailsignup/", {
        waitUntil: "load",
        timeout: 30000,
      });
    } catch (e: any) {
      log(`${logPfx} Signup page navigation warning (still checking cookies): ${e?.message}`);
    }
    await new Promise(r => setTimeout(r, 4000));
    await dismissCookieBanner(page);
    await new Promise(r => setTimeout(r, 2000));
    {
      const after = await readIgCookies();
      if (after.mid)       mid       = after.mid;
      if (after.ig_did)    ig_did    = after.ig_did;
      if (after.csrftoken) csrftoken = after.csrftoken;
    }
    log(`${logPfx} After signup page+6s: mid=${mid ? "✓" : "✗"} ig_did=${ig_did ? "✓" : "✗"} csrftoken=${csrftoken ? "✓" : "✗"}`);
    opts?.onStep?.(`EB harvest step 2 (emailsignup): mid=${mid ? "✓" : "✗ MISSING"} ig_did=${ig_did ? "✓" : "✗ MISSING"} csrftoken=${csrftoken ? "✓" : "✗ missing"}`);

    // ── Step 3: Poll until all three cookies appear (up to 15 s more) ─────────
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && (!mid || !ig_did)) {
      await new Promise(r => setTimeout(r, 1000));
      const poll = await readIgCookies();
      if (poll.mid)       mid       = poll.mid;
      if (poll.ig_did)    ig_did    = poll.ig_did;
      if (poll.csrftoken) csrftoken = poll.csrftoken;
    }
    if (!csrftoken) {
      // One final poll — csrftoken can arrive later than the device IDs.
      const poll = await readIgCookies();
      if (poll.csrftoken) csrftoken = poll.csrftoken;
    }

    // ── Warm-up: organic Instagram browsing to age the mid/ig_did session ─────
    // A brand-new mid with zero activity is Instagram's clearest bot signal —
    // real devices have months of browsing history on that mid before ever
    // creating an account.  We browse the homepage and explore page for ~60–90 s
    // to give this device organic activity before the API signup calls start.
    // All navigation is wrapped in try/catch so failures are non-fatal.
    {
      const warmUpScroll = async (ms: number) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          try { await page.evaluate(() => { window.scrollBy(0, 80 + Math.random() * 200); }); } catch {}
          await new Promise(r => setTimeout(r, 700 + Math.random() * 1100));
        }
      };
      opts?.onStep?.("EB warm-up: browsing Instagram to build session history before signup...");
      // Scroll homepage feed 25–40 s
      try { await warmUpScroll(25000 + Math.random() * 15000); } catch {}
      // Navigate to explore and scroll 20–35 s
      try {
        await page.goto("https://www.instagram.com/explore/", { waitUntil: "domcontentloaded", timeout: 15000 });
        await new Promise(r => setTimeout(r, 2000 + Math.random() * 2000));
        await warmUpScroll(20000 + Math.random() * 15000);
      } catch {}
      // Re-read cookies — warm-up browsing may have refreshed or added tokens
      const postWarm = await readIgCookies();
      if (postWarm.mid)       mid       = postWarm.mid;
      if (postWarm.ig_did)    ig_did    = postWarm.ig_did;
      if (postWarm.csrftoken) csrftoken = postWarm.csrftoken;
      opts?.onStep?.("EB warm-up: Instagram session browsing complete ✓");
    }

    // Build a clean cookie string array from whatever Instagram set
    const allCookies = await page.cookies(
      "https://www.instagram.com",
      "https://i.instagram.com",
      "https://instagram.com",
    ) as Array<{ name: string; value: string }>;
    const cookieStrings = allCookies.map(c => `${c.name}=${c.value}`);

    log(
      `${logPfx} Harvest result: mid=${mid ? mid.slice(0, 8) + "..." : "(none)"}` +
      ` ig_did=${ig_did ? ig_did.slice(0, 8) + "..." : "(none)"}` +
      ` csrftoken=${csrftoken ? csrftoken.slice(0, 8) + "..." : "(none)"}` +
      ` total_cookies=${cookieStrings.length}`
    );
    opts?.onStep?.(`EB harvest result: mid=${mid ? mid.slice(0, 8) + "..." : "MISSING"} ig_did=${ig_did ? ig_did.slice(0, 8) + "..." : "MISSING"} csrftoken=${csrftoken ? "✓" : "missing"} — ${cookieStrings.length} cookies total`);

    if (!mid && !ig_did) {
      log(`${logPfx} No IG device cookies harvested — harvest failed`);
      opts?.onStep?.("EB harvest FAILED: Instagram did not set mid/ig_did cookies — proxy may be blocked at CDN level, or Chrome fingerprinting scripts were blocked");
      return null;
    }

    return { mid, ig_did, csrftoken, cookieStrings, ebUserAgent: effectiveUA };
  } finally {
    // Only close the LOCAL harvest browser.  Do NOT touch _signupPage or
    // _signupCdp — those globals belong to the user-visible openSignupBrowser
    // instance.  Clearing them here was silently killing the BrowserPanel
    // stream whenever a harvest ran concurrently with the manual signup EB.
    try { await browser.close(); } catch {}
    try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
    log(`${logPfx} Temporary Chrome closed and data dir cleaned up`);
    opts?.onStep?.("EB harvest: temporary Chrome closed and cleaned up ✓");
  }
}

// Returns the existing Puppeteer Browser for a profile if an EB session is
// already running, or null if the EB has never been opened for this profile.
// The cookie baker uses this to open a new background tab instead of spawning
// a second Chrome process — avoids launch failures and resource waste.
export function getSessionChallengeUrl(profileId: number): string | null {
  return sessions.get(profileId)?.challengeUrl ?? null;
}

export function getExistingBrowser(profileId: number): any | null {
  return sessions.get(profileId)?.browser ?? null;
}

export interface ProxyConfig {
  host: string;
  port: number;
  type?: "http" | "socks5";
  username?: string;
  password?: string;
}

interface Session {
  browser: Browser;
  page: Page;          // always === pages[activePage] — kept in sync on tab switch
  pages: Page[];
  activePage: number;
  ws: WebSocket | null; // WebSocket client — null when no client is connected
  frameLoop: ReturnType<typeof setInterval> | null; // kept for backward compat — always null now
  // Set to true while a setImmediate frame-decode is pending; the next frame
  // from Chrome is dropped (not decoded or sent) until the current one clears.
  // Prevents pile-up on the Node.js event loop when Chrome delivers frames
  // faster than the client WS + base64 decode can absorb them.
  framePending: boolean;
  // Dedicated CDP session used exclusively for Page.startScreencast so that
  // screencast frames are pushed on a separate CDP message queue from the one
  // used for user input (clicks, typing, navigate). Chrome serialises commands
  // within a single session, so keeping frame delivery on its own session means
  // a slow or large JPEG frame can never delay a click command.
  screencastCdp: any | null;
  // Lightweight housekeeping interval — cookie save, popup dismiss, keep-alive
  // ping and error-page recovery. No screenshots taken here; all frame delivery
  // is handled by the screencast session above.
  housekeepLoop: ReturnType<typeof setInterval> | null;
  // Epoch ms of the last frame received from the screencast session.
  // The housekeep crash detector uses this to identify a frozen renderer.
  lastScreencastFrameAt: number;
  // Epoch ms when the most recent Page.startScreencast command succeeded.
  // Used by the watchdog to decide whether a frame has arrived since start.
  screencastStartedAt?: number;
  lastUrl: string;
  proxyKey: string; // "direct" or "host:port" — used to detect proxy changes
  userAgent: string; // profile's userAgentEmbedded — applied to every page/popup
  pendingInitUrl?: string; // set by getOrCreateSession, consumed by attachSSE on first connect
  // Timestamp (ms) until which the housekeep error-page auto-retry is suppressed.
  // Set whenever an intentional goto() is fired so the loop doesn't race against it.
  navProtectedUntil?: number;
  // True while browserAutoLogin is executing — suppresses the crash detector so
  // the page isn't destroyed mid-login causing a false ok:false result.
  autoLoginInProgress?: boolean;
  // ms timestamp of the most recent successful autoLogin.
  lastLoginSuccessAt?: number;
  // Account's API user-agent string (device string format: "SDK/OS; DPIdpi; WxH; mfr; model; ...")
  // Stored so every new popup/tab opened in this session gets the same device fingerprint.
  userAgentApi?: string | null;
  // Proxy geo-resolved IANA timezone [name, stdOffsetMin, dstOffsetMin] — set at
  // session start and reused for every new page/tab opened in the same session.
  resolvedTZ?: readonly [string, number, number];
  // Unique token per session instance. autoLogin captures this at start and checks
  // it before returning ok:true — if the session was replaced (clearSession pressed
  // while login was in progress) the token will differ and the stale loginDone
  // event is suppressed, preventing a false-positive "✅ Login successful" on the
  // newly-launched Chrome session.
  sessionToken: symbol;
  // Set when a security-challenge redirect (update_risky_contactpoint, /challenge/,
  // /suspended) is detected by the response interceptor. autoLogin reads this before
  // attempting a fresh credential submission — if set it returns an error immediately
  // without clearing cookies or re-submitting credentials, preventing the hammering
  // loop that causes Instagram to deepen the security lock on every retry.
  challengeUrl?: string;
  // Set to true after one manual CDP redirect-follow attempt so we don't loop.
  challengeManualFollowAttempted?: boolean;
  // ms timestamp of the last user input (click, scroll, key, mousemove, navigate).
  lastActivityAt: number;
  // ms timestamp when this browser session was first opened.
  // Used to estimate the current battery level for live display in the UI.
  startedAt: number;
}

// Tracks when each profile's automation (mobile-API) session started.
// Set by the automation engine when any runner (follow, unfollow, DM, contact,
// human-session) launches.  Used by getEbLiveStats to drift the battery level
// even when the EB browser is not open — API work drains the phone too.
export const apiSessionEpochs = new Map<number, number>();

// Challenge URLs from IgCheckpointError — set by the verify route, consumed by getOrCreateSession
// Converts mobile API URL (i.instagram.com) → desktop web URL (www.instagram.com) for the browser
const checkpointUrlCache = new Map<number, string>();
export function setCheckpointUrl(profileId: number, mobileOrWebUrl: string) {
  const webUrl = mobileOrWebUrl.replace("https://i.instagram.com", "https://www.instagram.com");
  checkpointUrlCache.set(profileId, webUrl);
}

function wsWrite(ws: WebSocket | null, data: object) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try { ws.send(JSON.stringify(data)); } catch {}
}

const sessions = new Map<number, Session>();

/** Inspect the currently active tab in the standalone Google Chrome session. */
export async function inspectGoogleChromePage(profileId: number) {
  if (profileId !== GOOGLE_CHROME_BROWSER_PROFILE_ID) {
    throw new Error("Page inspection is only available for the standalone Google Chrome browser.");
  }
  const session = sessions.get(profileId);
  if (!session || session.page.isClosed()) {
    throw new Error("Open the Google Chrome browser before inspecting a page.");
  }
  return session.page.evaluate(inspectGoogleChromePageStructure);
}

/**
 * Returns the geo-locale-patched API UA string for an open session, or undefined
 * if no session is active. The automation engine uses this so API requests sent
 * via setDeviceInfo carry the correct locale suffix (e.g. "en_GB" for UK proxies)
 * rather than whatever static value is stored in the DB.
 */
export function getSessionUserAgentApi(profileId: number): string | null | undefined {
  return sessions.get(profileId)?.userAgentApi;
}

// ── Event-loop lag monitor ────────────────────────────────────────────────────
// Measures the difference between when a setInterval callback was _scheduled_
// to fire and when it _actually_ fired.  Any gap > 100 ms means the Node.js
// event loop was blocked for that duration — useful for diagnosing freezes
// caused by synchronous work (DB writes, CPU-heavy CDP event processing, etc.).
// Fires every 5 s; only logs when lag is significant to avoid log noise.
{
  const LAG_WARN_MS  = 100;   // log at WARN level above this
  const LAG_ALERT_MS = 500;   // log extra context (open sessions, screencasts) above this
  const INTERVAL_MS  = 5_000;
  let _lastTick = Date.now();
  setInterval(() => {
    const now  = Date.now();
    const lag  = now - _lastTick - INTERVAL_MS;
    _lastTick  = now;
    if (lag >= LAG_WARN_MS) {
      const openIds   = [...sessions.keys()];
      const castCount = openIds.filter(id => sessions.get(id)?.screencastCdp).length;
      const pollCount = openIds.filter(id => (sessions.get(id) as any)?._approvalPolling).length;
      const msg = `[eventloop-lag] ${lag} ms delay detected — open=${openIds.length} screencasts=${castCount} challengePolling=${pollCount}`;
      if (lag >= LAG_ALERT_MS) {
        log(`⚠ ${msg}`, "browser");
      } else {
        log(msg, "browser");
      }
    }
  }, INTERVAL_MS).unref();
}

// Prevents concurrent Chrome launches for the same profile.
// A profile ID is in this Set while its getOrCreateSession call is actively
// launching Chrome.  Other concurrent callers poll until it's done.
const _launchingProfiles = new Set<number>();
const _profileLaunchGeneration = new Map<number, number>();

// ── Signup Browser Live Stream ────────────────────────────────────────────────
// The signup route registers the temporary Chrome page here so the frontend
// can watch the embedded browser in real time via a dedicated WebSocket.
let _signupPage:    any | null = null;
let _signupCdp:     any | null = null;
let _signupWs:      WebSocket | null = null;
let _signupBrowser: any | null = null;
let _signupDataDir: string | null = null; // per-attempt unique dir, wiped on every close
// Set to true when Ghost Browser warmup completes so auto-popup-dismissal stops
// and the user can interact with Instagram signup dialogs uninterrupted.
let _ghostWarmupDone = false;
const pendingFileChoosers = new Map<number, any>(); // profileId → FileChooser
const automatedFileChooserPages = new Set<any>();

// ── Signup automation WS helpers ─────────────────────────────────────────────
/** Send a JSON message to the signup browser WebSocket (if connected). */
export function sendSignupWsMsg(msg: object): void {
  if (_signupWs && _signupWs.readyState === 1 /* OPEN */) {
    try { _signupWs.send(JSON.stringify(msg)); } catch {}
  }
}

/** Session ID storage for the pause/continue flow (email verification mid-signup). */
let _pendingAutomateEBSession: string | null = null;
export function storePendingAutomateSession(id: string): void { _pendingAutomateEBSession = id; }
export function consumePendingAutomateSession(): string | null {
  const id = _pendingAutomateEBSession;
  _pendingAutomateEBSession = null;
  return id;
}

// ── Graceful shutdown: save all open EB sessions before the process exits ────
// Without this, cookies are only saved on navigation events and every 60s in
// the frame loop. If the app is closed between ticks (or Instagram rotated the
// sessionid during the session), the JSON file on disk is stale and the account
// appears logged out on next open — even with a static proxy.
async function saveAllSessionsAndExit(signal: string) {
  const ids = [...sessions.keys()];
  if (ids.length) {
    log(`[shutdown] ${signal} received — saving cookies for ${ids.length} open EB session(s) before exit`, "browser");
    await Promise.allSettled(ids.map(async (id) => {
      const s = sessions.get(id);
      if (s?.page) {
        try { await saveCookies(id, s.page); } catch {}
      }
    }));
    log(`[shutdown] Cookie save complete — exiting`, "browser");
  }
  process.exit(0);
}
process.on("SIGTERM", () => saveAllSessionsAndExit("SIGTERM"));
process.on("SIGINT",  () => saveAllSessionsAndExit("SIGINT"));

// ── Global EB health log — fires every 30 s whenever any session is open ──────
// Logs: session count, per-session frame age, WS state, screencast state.
// This is the primary diagnostic for freeze issues — shows exactly which
// sessions are delivering frames and which are stuck.
setInterval(() => {
  if (!sessions.size) return;
  const now = Date.now();
  const lines = [...sessions.entries()].map(([id, s]) => {
    const frameAgeSec = s.lastScreencastFrameAt ? ((now - s.lastScreencastFrameAt) / 1000).toFixed(1) : "never";
    const wsState = s.ws ? ["CONNECTING","OPEN","CLOSING","CLOSED"][s.ws.readyState] ?? s.ws.readyState : "none";
    const hasScreencast = !!s.screencastCdp;
    const idleSec = ((now - s.lastActivityAt) / 1000).toFixed(0);
    return `  id=${id} ws=${wsState} screencast=${hasScreencast} frameAge=${frameAgeSec}s idle=${idleSec}s`;
  });
  log(`[EB-HEALTH] open=${sessions.size}\n${lines.join("\n")}`, "browser");
}, 30000);

// Global screenshot concurrency limiter. With many Chrome instances all taking
// screenshots simultaneously, the Node.js event loop and CPU saturate, causing
// all EBs to freeze. Cap concurrent screenshot operations — sessions that hit
// the limit skip that tick and retry on the next tick, spreading the load.
// The primary freeze prevention is the activity-based frame rate (see startFrameLoop):
// idle/dormant EBs only fire every 8th–20th tick, so in practice ≤2–3 sessions
// compete for slots at any given moment even when 25+ EBs are open.
// Raised from 4 → 6 to match the higher session count made possible by the
// memory-optimisation flags and background media blocking.
let globalScreenshotCount = 0;
const MAX_CONCURRENT_SCREENSHOTS = 6;


// Mark a session as "recently active". Called by every input handler.
// The frame loop reads lastActivityAt to decide the screenshot cadence:
//   active  (<3 s since input) → every tick    (~6.7 fps)
//   idle    (3–30 s)           → every 8th tick (~0.8 fps)
//   dormant (>30 s)            → every 20th tick (~0.33 fps)
// Background EBs therefore consume almost no screenshot slots, leaving the
// active one to run at full speed regardless of how many EBs are open.
function touchActivity(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  const wasIdle = s.lastActivityAt < Date.now() - 3000;
  s.lastActivityAt = Date.now();
}

// --no-sandbox is required in all environments.
// --no-zygote is intentionally EXCLUDED — it crashes Chrome silently on Windows
//   when combined with --no-sandbox. It is only needed in sandboxed Linux containers.
const LAUNCH_ARGS_BASE = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--no-first-run",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-sync",
  "--metrics-recording-only",
  "--disable-default-apps",
  "--mute-audio",
  "--hide-scrollbars",
  "--window-size=1280,760",
  // Disable GPU hardware acceleration — forces software rendering instead.
  // Do NOT also add --disable-software-rasterizer: that kills the software
  // fallback too, leaving Chrome with no rendering path and causing freezes.
  //
  // NOTE: This flag is filtered OUT on Windows — see below. On Windows (Electron)
  // the GPU is available and hardware-accelerated compositing keeps CPU low.
  // On Linux (Replit, CI) there is no display/GPU so software rendering is required.
  "--disable-gpu",

  // ── Memory & process-count optimisations (allows 25+ concurrent EBs) ──────────
  //
  // By default each Chrome instance spawns 4–6 OS processes (browser, renderer,
  // GPU, network service, audio service, etc.) and uses ~300–500 MB RAM.  With
  // 25 accounts open simultaneously that is 7–12 GB — far beyond server limits.
  //
  // The flags below cut each instance down to ~2 processes and ~80–150 MB,
  // matching Jarvee's resource profile for large multi-account setups.

  // Cap the V8 JS heap to 256 MB per renderer (default can grow to 1.5 GB).
  // Instagram's JS bundle + runtime data needs ~150-200 MB; 128 MB caused
  // V8 to run a major GC (mark-compact) at ~2 minutes after page load when
  // the heap pressure peaked, appearing as a CPU spike. 256 MB gives enough
  // headroom to avoid that GC burst without exceeding practical RAM limits.
  "--js-flags=--max-old-space-size=256",

  // Limit Chrome to 1 renderer process per browser instance.
  // We only ever have a single tab, so this is always safe and eliminates
  // the spare renderer processes Chrome spawns speculatively.
  "--renderer-process-limit=1",

  // Kill on-disk caches — the EB is ephemeral and cookies are persisted
  // separately.  The defaults (~350 MB disk cache + ~150 MB media cache)
  // just burn disk and inflate the process working-set.
  "--disk-cache-size=8388608",   // 8 MB
  "--media-cache-size=1",        // effectively zero

  // Run the audio service in-process (one less spawned process).
  // NOTE: site-per-process and IsolateOrigins are intentionally NOT disabled —
  // removing those flags causes renderer crashes in Chrome 120+ on Windows.
  "--disable-features=AudioServiceOutOfProcess",

  // Aggressively free cached data under memory pressure instead of holding it.
  "--aggressive-cache-discard",

  // Disable spell-checking, translation, and other background services that
  // consume memory and occasionally spawn helper processes.
  "--disable-features=Translate,OptimizationHints,MediaRouter",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-breakpad",
  "--disable-client-side-phishing-detection",

  // ── WebRTC IP-leak prevention ───────────────────────────────────────────────
  // Without these flags Chrome's WebRTC stack sends UDP STUN requests directly
  // to Google's STUN servers (bypassing the HTTP proxy) and includes the real
  // host IP in ICE candidates.  Instagram's login JS can call
  //   new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"}]})
  // and harvest local/server IPs from onicecandidate events, exposing the Replit
  // server address instead of the proxy IP — a hard fingerprint mismatch.
  // "disable_non_proxied_udp" blocks all UDP unless it flows through a
  // configured proxy (which HTTP/SOCKS proxies don't forward UDP through, so in
  // practice WebRTC gets no ICE candidates and reveals nothing).
  // NOTE: the VALUE must be on the SAME flag — "--force-webrtc-ip-handling-policy"
  // alone (no value) is a boolean toggle that does nothing; the policy must be
  // embedded: "--force-webrtc-ip-handling-policy=disable_non_proxied_udp".
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--enforce-webrtc-ip-permission-check",

  // ── IP-leak safety net ─────────────────────────────────────────────────────
  // When a proxy is configured and fails (wrong type, auth failure, unreachable
  // after launch), Chrome's default behaviour is to silently fall back to a
  // direct connection — leaking the real server IP to every Instagram endpoint.
  // --no-proxy-fallback forces Chrome to show ERR_PROXY_CONNECTION_FAILED
  // instead of falling back, making proxy failures visible rather than silent.
  "--no-proxy-fallback",

  // Prevent Chrome from auto-playing video before a user gesture.
  // Instagram's feed auto-plays Reel videos as soon as they load. With
  // --disable-gpu, video decode runs on the CPU and spikes it heavily.
  // This flag stops the decode pipeline from starting at all — no gesture,
  // no decode, no spike.  Videos still display thumbnails.
  "--autoplay-policy=user-gesture-required",

  // Tell Blink not to set navigator.webdriver = true in the first place.
  // Without this flag Chrome's engine sets the property at a low level that
  // our JS Object.defineProperty override cannot fully hide — fingerprint
  // scripts using Object.getOwnPropertyDescriptor(navigator,'webdriver') can
  // still detect the override pattern.  This flag eliminates the root cause.
  "--disable-blink-features=AutomationControlled",
];

// --disable-gpu stays on ALL platforms, including Windows.
//
// v1.0.417 tried removing it on Windows to offload compositing to the GPU, but
// the GPU process does not help: Chrome's Page.screencastFrame JPEG encoder runs
// CPU-side regardless of GPU compositing, AND GPU compositing causes Chrome to
// generate compositor frames at the GPU refresh rate (~60fps) even for a
// completely static Instagram page — so the JPEG encoder fires far more often.
// With software rendering (--disable-gpu) Chrome only generates a compositor
// frame when page content actually changes, which for a dormant EB is nearly
// never.  Combined with the ACK-delay idle throttle (v1.0.416), software
// rendering keeps idle EB CPU usage at near-zero.
const LAUNCH_ARGS = LAUNCH_ARGS_BASE;

// Chromium executable — resolved from env (set by Electron main on Windows via
// findChromiumPath which locates Chrome/Edge/Brave) or puppeteer's bundled Chrome (Linux dev).
// The browser runs headless (completely invisible) with an isolated --user-data-dir
// so it never touches the user's personal browser profile.
function resolvePuppeteerChromePath(): string {
  try {
    // puppeteer (full package) ships with its own downloaded Chrome — use it directly.
    // This avoids depending on a Nix store path that changes with every Chromium update.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pup = require("puppeteer");
    if (typeof pup.executablePath === "function") {
      const p = pup.executablePath();
      if (p) return p;
    }
  } catch {}
  return "";
}

const CHROMIUM_PATH =
  process.env.CHROMIUM_PATH ||
  resolvePuppeteerChromePath();

// Detect whether a UA string represents a mobile Chrome Android browser.
// Used to decide which fingerprint values to spoof — mobile and desktop
// have completely different screen, touch, and platform signals.
function isMobileUA(ua: string): boolean {
  return /Android/i.test(ua) && /Mobile Safari/i.test(ua);
}

// Build the User-Agent Client Hints metadata object for Puppeteer's setUserAgent().
// This overrides the Sec-CH-UA-* HTTP request headers that Chrome automatically
// sends based on the REAL OS — without this, Chrome sends Sec-CH-UA-Platform: "Linux"
// and Sec-CH-UA-Mobile: ?0 even when the UA string says Android/mobile, which is
// the primary signal Instagram uses to detect non-mobile browsers.
function buildUAMetadata(ua: string): object | undefined {
  if (!isMobileUA(ua)) return undefined;

  const chromeFull = ua.match(/Chrome\/([\d.]+)/)?.[1] ?? "120.0.0.0";
  const chromeMajor = chromeFull.split(".")[0];
  // Android section: "Android 13; XT2343-1" → version="13", model="XT2343-1"
  const androidMatch = ua.match(/Android\s+([\d.]+);\s*([^)]+)\)/);
  const androidVersion = androidMatch?.[1] ?? "13";
  // Strip "Build/XXXX" suffix some Samsung / OEM UAs include in the model field
  const model = (androidMatch?.[2]?.replace(/\s+Build\/\S+$/, "").trim()) ?? "";

  return {
    brands: [
      { brand: "Not/A)Brand",   version: "8"          },
      { brand: "Chromium",      version: chromeMajor  },
      { brand: "Google Chrome", version: chromeMajor  },
    ],
    fullVersionList: [
      { brand: "Not/A)Brand",   version: "8.0.0.0"   },
      { brand: "Chromium",      version: chromeFull   },
      { brand: "Google Chrome", version: chromeFull   },
    ],
    platform:        "Android",
    platformVersion: androidVersion.includes(".") ? `${androidVersion}.0` : `${androidVersion}.0.0`,
    architecture:    "",
    model,
    mobile:          true,
    bitness:         "",
    wow64:           false,
  };
}

// Return Puppeteer viewport options consistent with the UA.
// Puppeteer's isMobile+hasTouch flags also wire up Chromium's internal touch
// emulation so navigator.maxTouchPoints is already > 0 at the C++ layer —
// but we override it in JS too for belt-and-braces.
export function viewportForUA(ua: string): { width: number; height: number; deviceScaleFactor?: number; isMobile?: boolean; hasTouch?: boolean } {
  if (isMobileUA(ua)) {
    // 412×915 is the logical (CSS pixel) resolution of a modern Android flagship
    // at ~2.625× device pixel ratio.  Matches most Samsung/Pixel profiles.
    return { width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true };
  }
  return { width: 1280, height: 760 };
}

export async function applyStealthScripts(
  page: Page,
  userAgent: string,
  overrideTZ?: readonly [string, number, number] | null,
  apiUA?: string | null,
): Promise<void> {
  const mobile = isMobileUA(userAgent);
  const meta = buildUAMetadata(userAgent) as any;

  await page.evaluateOnNewDocument((mobile: boolean, meta: any, _overrideTZ: readonly [string, number, number] | null, _apiUA: string | null) => {
    // Correct webdriver patch — two rules that the old code violated:
    //   1. Must live on Navigator.prototype, not the navigator instance.
    //      Real Chrome (non-automated) never has an own-instance "webdriver" property;
    //      shadowing it on the instance is itself a textbook automation tell.
    //   2. Must return false, not undefined.
    //      Every non-automated Chrome build returns false for navigator.webdriver.
    //      undefined is not a value any real browser ever produces, and mainstream
    //      anti-bot JS (including Instagram's) distinguishes undefined from false.
    // Step 1: remove any own-instance shadow (guards against partial Chromium internals)
    try { delete (navigator as any).webdriver; } catch (_) {}
    // Step 2: patch the prototype — spec-correct, returns false
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false, configurable: true });

    // ── Per-account device profile ───────────────────────────────────────────
    // Every value that could cluster across accounts (screen size, DPR, memory,
    // cores, battery level, connection speed) is derived from a seeded PRNG so:
    //  • Same account → same UA → same seed → identical values every session
    //  • Different accounts → different seeds → distinct values, no clustering
    //
    // Seed = djb2(navigator.userAgent)
    const _ua = navigator.userAgent;
    let _s = 5381;
    for (let i = 0; i < _ua.length; i++) { _s = (((_s << 5) + _s) ^ _ua.charCodeAt(i)) >>> 0; }
    _s = _s || 1;
    const _r  = () => { _s = Math.imul(1664525, _s) + 1013904223 >>> 0; return _s / 0x100000000; };
    const _rI = (lo: number, hi: number) => lo + Math.round(_r() * (hi - lo));
    const _rp = <T>(arr: readonly T[]) => arr[Math.floor(_r() * arr.length)];

    // Fallback pool of real Android device screen profiles: [cssW, cssH, dpr, memGB, cores]
    // Used only when no API UA is available (harvest EB, automation baker, etc.).
    // When _apiUA is present the specs are overridden with values computed directly
    // from the API UA's DPI and physical resolution — ensuring a 1-to-1 match
    // between the Chrome UA model name and the injected screen fingerprint.
    const _PROF = [
      [360, 808,  3.0,   8,  8], // Tensor G4  — Pixel 9 Pro     (1080×2424 @ 480dpi, 16GB→devMem8, 8c)
      [411, 914,  2.625, 8,  9], // Tensor G3  — Pixel 8a        (1080×2400 @ 420dpi,  8GB,          9c)
      [411, 914,  2.625, 8,  9], // Tensor G3  — Pixel 8         (1080×2400 @ 420dpi,  8GB,          9c)
      [360, 780,  3.0,   8, 10], // Exynos 2400 — Samsung S24    (1080×2340 @ 480dpi,  8GB,         10c)
      [360, 780,  3.0,   8,  8], // Exynos 2200 — Samsung S22    (1080×2340 @ 480dpi,  8GB,          8c)
      [393, 851,  2.75,  8,  8], // SD 8 Gen 3 — OnePlus 12      (1440×3168 → CSS393×851, 12GB→8,   8c)
      [412, 915,  2.625, 8,  8], // SD 8 Gen 1 — OnePlus 10 Pro  (1080×2400 @ 420dpi,  8GB,          8c)
      [412, 900,  2.70,  8,  8], // SD 8s Gen 3 — Motorola Edge  (1080×2400 @ 432dpi, 12GB→8,       8c)
      [393, 873,  2.75,  8,  8], // SD 8 Gen 3 — Xiaomi 14       (1080×2400 @ 440dpi, 12GB→8,       8c)
      [393, 873,  2.75,  8,  8], // SD 8 Gen 2 — Sony Xperia 1V  (1080×2400 @ 440dpi, 12GB→8,       8c)
      [393, 868,  2.75,  8,  8], // Dimensity 9200 — OPPO Find X6 (1080×2400 @ 440dpi,12GB→8,       8c)
      [360, 780,  3.0,   8,  8], // Exynos 1380 — Samsung A54    (1080×2340 @ 480dpi,  8GB,          8c)
    ] as const;
    // Always advance the PRNG past the profile pick so battery/connection call
    // counts stay identical whether or not the API UA override is applied.
    const _prf = _rp(_PROF) as unknown as [number, number, number, number, number];
    let _SW = _prf[0], _SH = _prf[1], _DPR = _prf[2], _MEM = _prf[3], _CORES = _prf[4];
    // Override: derive exact CSS dims, DPR and core count from the API UA.
    // API UA format: "SDK/OS; DPIdpi; PHYSWxPHYSH; Manufacturer; Model; Codename; Chipset; Locale"
    //   DPR  = dpi / 160 (Chrome's logical pixel ratio definition)
    //   cssW = round(physW / DPR),  cssH = round(physH / DPR)
    //   cores: Tensor/gs20x → 9, Exynos 2400 → 10, everything else → 8
    //   mem:   navigator.deviceMemory is capped at 8 for any device with ≥8 GB RAM
    if (_apiUA) {
      const _uaM = _apiUA.match(/;\s*(\d+)dpi;\s*(\d+)x(\d+)/);
      if (_uaM) {
        const _dpi = +_uaM[1], _pW = +_uaM[2], _pH = +_uaM[3];
        _DPR    = Math.round(_dpi / 160 * 10000) / 10000;
        _SW     = Math.round(_pW / _DPR);
        _SH     = Math.round(_pH / _DPR);
        _MEM    = 8;
        // Only Tensor G3 (Pixel 8 / 8 Pro / 8a) has 9 cores — match on model name,
        // not chipset string, because gs202 appears on both 8-core Pixel 7 and
        // 9-core Pixel 8 Pro; and "Tensor G4" / "Tensor G3" are format-dependent.
        _CORES  = /;\s*Pixel 8[^9]/i.test(_apiUA) ? 9
                : /exynos2400/i.test(_apiUA) ? 10
                : 8;
      }
    }

    // Battery — level and charging state vary per account
    const _BLVL = Math.round((0.60 + _r() * 0.39) * 100) / 100; // 0.60 – 0.99
    const _BCHG = _r() > 0.35;                                   // ~65% plugged in
    const _BCTM = _BCHG ? _rI(0, 3600) : 0;                      // seconds until full
    const _BDTM = _BCHG ? Infinity : _rI(1800, 28800);            // seconds until empty

    // Connection — downlink, RTT and connection type vary per account
    const _CTYPE = _rp(["wifi", "wifi", "wifi", "cellular"] as const); // 75% Wi-Fi
    const _CDL   = Math.round(2 + _r() * 98); // 2 – 100 Mbps
    const _CRTT  = _rI(10, 150);              // 10 – 150 ms

    // Timezone — resolved from proxy geo (preferred) or fallback PRNG pool.
    // _overrideTZ = [IANA name, stdOffset, dstOffset] supplied from Node when
    // the proxy exit-IP geolocation succeeded before the session launched.
    // The PRNG still advances so downstream call counts stay in sync.
    const _TZ_POOL = [
      ["America/New_York",    300, 240] as const,  // EST/EDT  — weighted ×2
      ["America/New_York",    300, 240] as const,
      ["America/Los_Angeles", 480, 420] as const,  // PST/PDT  — weighted ×2
      ["America/Los_Angeles", 480, 420] as const,
      ["America/Chicago",     360, 300] as const,  // CST/CDT
      ["America/Denver",      420, 360] as const,  // MST/MDT
      ["America/Phoenix",     420, 420] as const,  // MST (no DST)
      ["Europe/London",         0, -60] as const,  // GMT/BST
    ];
    const _TZ_PRNG = _rp(_TZ_POOL); // advance PRNG regardless — keeps call sequence stable
    const [_TZNAME, _TZSTD, _TZDST] = (_overrideTZ as any) ?? _TZ_PRNG;

    // ── WebRTC IP-leak prevention (JS layer) ────────────────────────────────
    // Belt-and-suspenders on top of the --webrtc-ip-handling-policy Chrome flag.
    // Overriding RTCPeerConnection in JS ensures no page script can enumerate
    // ICE candidates that would expose the real server IP address.
    // We replace it with a constructor that silently produces an unusable peer
    // connection — enough that the API exists (avoiding TypeError detection) but
    // that never fires onicecandidate with a local address.
    try {
      const _RTCPeerConnection = (window as any).RTCPeerConnection;
      if (_RTCPeerConnection) {
        (window as any).RTCPeerConnection = function (this: any, ...args: any[]) {
          const pc = new _RTCPeerConnection(...args);
          const origCreateOffer = pc.createOffer.bind(pc);
          pc.createOffer = (...offerArgs: any[]) => {
            // createOffer without an onicecandidate handler set to avoid leaks;
            // swallow ICE candidates before they reach userland.
            pc.onicecandidate = null;
            return origCreateOffer(...offerArgs);
          };
          return pc;
        } as any;
        (window as any).RTCPeerConnection.prototype = _RTCPeerConnection.prototype;
      }
    } catch { /* non-fatal */ }

    if (mobile) {
      // Mobile Chrome has no exposed plugin list
      Object.defineProperty(navigator, "plugins", {
        get: () => {
          const arr: any[] = [];
          arr.item = () => null;
          arr.namedItem = () => null;
          try { Object.setPrototypeOf(arr, PluginArray.prototype); } catch {}
          return arr;
        },
      });
    } else {
      Object.defineProperty(navigator, "plugins", {
        get: () => {
          const arr: any[] = [
            { name: "Chrome PDF Plugin", filename: "internal-pdf-viewer", description: "Portable Document Format", length: 1 },
            { name: "Chrome PDF Viewer", filename: "mhjfbmdgcfjbbpaeojofohoefgiehjai", description: "", length: 1 },
            { name: "Native Client", filename: "internal-nacl-plugin", description: "", length: 2 },
          ];
          arr.item = (i: number) => arr[i];
          arr.namedItem = (n: string) => arr.find((p: any) => p.name === n) ?? null;
          Object.setPrototypeOf(arr, PluginArray.prototype);
          return arr;
        },
      });
    }

    Object.defineProperty(navigator, "languages", { get: () => ["en-US", "en"] });
    (window as any).chrome = { app: { isInstalled: false }, runtime: {}, loadTimes: () => ({}), csi: () => ({}) };
    const originalQuery = window.navigator.permissions?.query;
    if (originalQuery) {
      (window.navigator.permissions as any).query = (params: any) => {
        if (params.name === "notifications")
          return Promise.resolve({ state: "prompt", onchange: null } as PermissionStatus);
        if (params.name === "gyroscope" || params.name === "accelerometer" || params.name === "magnetometer")
          return Promise.resolve({ state: "granted", onchange: null } as PermissionStatus);
        return originalQuery.call(window.navigator.permissions, params);
      };
    }

    if (mobile) {
      // Mobile fingerprint — must match a real Android Chrome session.
      // screen.width/height are CSS (logical) pixels, not physical pixels.
      // All values are seeded per account via _PROF — no two accounts share a profile.
      Object.defineProperty(screen, "width",       { get: () => _SW });
      Object.defineProperty(screen, "height",      { get: () => _SH });
      Object.defineProperty(screen, "availWidth",  { get: () => _SW });
      Object.defineProperty(screen, "availHeight", { get: () => _SH - 30 }); // subtract nav bar
      Object.defineProperty(screen, "colorDepth",  { get: () => 24 });
      Object.defineProperty(screen, "pixelDepth",  { get: () => 24 });
      // maxTouchPoints > 0 is required — 0 immediately exposes a non-touch device
      Object.defineProperty(navigator, "maxTouchPoints",      { get: () => 10 });
      // platform on Android Chrome is "Linux armv8l" — not "Linux x86_64"
      Object.defineProperty(navigator, "platform",            { get: () => "Linux armv8l" });
      Object.defineProperty(navigator, "hardwareConcurrency", { get: () => _CORES });
      Object.defineProperty(navigator, "deviceMemory",        { get: () => _MEM });
      // Device pixel ratio — seeded from UA, matches the chosen device profile
      Object.defineProperty(window, "devicePixelRatio",       { get: () => _DPR });

      // window.innerWidth/Height must match screen.width/Height on a real phone.
      // Without these overrides the EB window's actual render size (e.g. 1280px)
      // leaks through, making window.innerWidth >> screen.width — physically
      // impossible on any real mobile device and an immediate bot-detection tell.
      Object.defineProperty(window, "innerWidth",  { get: () => _SW });
      Object.defineProperty(window, "innerHeight", { get: () => _SH });

      // outerWidth/outerHeight — on mobile these match innerWidth/Height (no
      // desktop chrome decorations).  Unset, they expose the real Electron/OS
      // window frame size (~1280px), contradicting the spoofed screen.width.
      try { Object.defineProperty(window, "outerWidth",  { get: () => _SW, configurable: true }); } catch { /* non-fatal */ }
      try { Object.defineProperty(window, "outerHeight", { get: () => _SH, configurable: true }); } catch { /* non-fatal */ }

      // visualViewport.width/height — queried directly by Instagram's signup JS.
      // Even with innerWidth spoofed, visualViewport still reports the real render
      // width (1280px on the Electron window) until overridden here.
      try {
        if ((window as any).visualViewport) {
          Object.defineProperty((window as any).visualViewport, "width",  { get: () => _SW, configurable: true });
          Object.defineProperty((window as any).visualViewport, "height", { get: () => _SH, configurable: true });
          Object.defineProperty((window as any).visualViewport, "scale",  { get: () => 1,   configurable: true });
        }
      } catch { /* non-fatal */ }

      // matchMedia pointer/hover queries — real phones return coarse/none.
      // Electron on a desktop returns fine/hover — contradicts the mobile UA.
      // Instagram's signup script uses these to distinguish touchscreens.
      try {
        const _origMM = window.matchMedia.bind(window);
        (window as any).matchMedia = function(q: string) {
          const _mql: any = { matches: false, media: q, onchange: null,
            addListener() {}, removeListener() {},
            addEventListener() {}, removeEventListener() {},
            dispatchEvent() { return true; } };
          if (/(pointer:\s*coarse|any-pointer:\s*coarse)/.test(q)) return { ..._mql, matches: true };
          if (/(hover:\s*none|any-hover:\s*none)/.test(q))         return { ..._mql, matches: true };
          if (/(pointer:\s*fine|any-pointer:\s*fine|hover:\s*hover|any-hover:\s*hover)/.test(q)) return _mql;
          try { return _origMM(q); } catch { return _mql; }
        };
      } catch { /* non-fatal */ }

      // ontouchstart — must be defined (even as null) on touch devices.
      // undefined means "no touch support" — contradicts maxTouchPoints=10.
      try { if ((window as any).ontouchstart === undefined) (window as any).ontouchstart = null; } catch { /* non-fatal */ }

      // ── Screen / window orientation ───────────────────────────────────────
      // Mobile browsers always expose window.orientation (0 = portrait) and a
      // screen.orientation object.  Headless Chrome has neither — their absence
      // is an immediate mobile-emulation-vs-real-device tell.
      try { Object.defineProperty(window, "orientation", { get: () => 0, configurable: true }); } catch { /* frozen */ }
      try {
        const orientObj = {
          type: "portrait-primary" as OrientationType,
          angle: 0,
          onchange: null as any,
          lock: () => Promise.reject(new DOMException("Not supported", "NotSupportedError")),
          unlock: () => {},
          addEventListener:    () => {},
          removeEventListener: () => {},
          dispatchEvent:       () => true,
        };
        Object.defineProperty(screen, "orientation", { get: () => orientObj, configurable: true });
      } catch { /* frozen */ }

      // ── Network Information API (navigator.connection) ────────────────────
      // Every real Android Chrome exposes this object.  Headless Chrome does not.
      // Its absence is a reliable indicator that the device is not a real phone.
      // We stub a plausible 4G/Wi-Fi profile; the values are not checked for
      // precise accuracy — only the object's existence and rough shape matter.
      if (!(navigator as any).connection) {
        // Base values are per-account seeded; fluctuation uses Math.random() so
        // each session has unique variation — matching real network behaviour.
        const conn = {
          effectiveType: "4g",
          downlink:      _CDL,
          rtt:           _CRTT,
          saveData:      false,
          type:          _CTYPE as any,
          onchange:      null as any,
          addEventListener:    () => {},
          removeEventListener: () => {},
          dispatchEvent:       () => true,
        };
        // Fluctuate ±25% of the base value every 25–35 seconds — mirrors the
        // variance you see on a real phone as network load changes.
        const _connFluctInterval = 25_000 + Math.random() * 10_000;
        setInterval(() => {
          conn.downlink = Math.max(1, Math.round(_CDL * (0.75 + Math.random() * 0.5)));
          conn.rtt      = Math.max(5, Math.round(_CRTT * (0.75 + Math.random() * 0.5)));
        }, _connFluctInterval);
        try {
          Object.defineProperty(navigator, "connection", { get: () => conn, configurable: true });
        } catch { /* frozen */ }
      }

      // Spoof navigator.userAgentData (JS-accessible User-Agent Client Hints API).
      // CDP setUserAgent with metadata fixes HTTP headers; this fixes JS queries.
      if (meta && "userAgentData" in navigator) {
        try {
          const uaData = {
            brands:   meta.brands,
            mobile:   true,
            platform: "Android",
            getHighEntropyValues: (hints: string[]) => Promise.resolve({
              brands:          meta.brands,
              fullVersionList: meta.fullVersionList,
              mobile:          true,
              platform:        "Android",
              platformVersion: meta.platformVersion,
              architecture:    meta.architecture,
              bitness:         meta.bitness,
              model:           meta.model,
              uaFullVersion:   (meta.fullVersionList?.[2]?.version) ?? "",
              wow64:           false,
            }),
            toJSON: () => ({ brands: meta.brands, mobile: true, platform: "Android" }),
          };
          Object.defineProperty(navigator, "userAgentData", { get: () => uaData });
        } catch { /* non-fatal — some pages may freeze the property */ }
      }
    } else {
      Object.defineProperty(screen, "width",       { get: () => 1920 });
      Object.defineProperty(screen, "height",      { get: () => 1080 });
      Object.defineProperty(screen, "availWidth",  { get: () => 1920 });
      Object.defineProperty(screen, "availHeight", { get: () => 1040 });
      Object.defineProperty(screen, "colorDepth",  { get: () => 24 });
      Object.defineProperty(screen, "pixelDepth",  { get: () => 24 });
      Object.defineProperty(navigator, "maxTouchPoints",      { get: () => 0 });
      Object.defineProperty(navigator, "hardwareConcurrency", { get: () => _rp([4, 6, 8, 8, 8, 12, 16] as const) });
      Object.defineProperty(navigator, "deviceMemory",        { get: () => _rp([8, 8, 16, 32] as const) });
    }

    // ── document focus / visibility ──────────────────────────────────────────
    // document.hasFocus() returns false when the Electron/headless window is not
    // the active foreground window.  On a real phone the browser is almost always
    // focused during a signup flow — a false here is a reliable bot signal.
    // document.visibilityState / document.hidden have the same problem when the
    // EB runs in the background while the user is on a different window.
    try { document.hasFocus = () => true; } catch { /* non-fatal */ }
    try { Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true }); } catch { /* non-fatal */ }
    try { Object.defineProperty(document, "hidden",          { get: () => false,     configurable: true }); } catch { /* non-fatal */ }

    // ── Battery API — live draining / charging ───────────────────────────────
    // Real phones have navigator.getBattery().  A headless server has no battery
    // so Chrome throws or returns undefined — a reliable bot tell.
    //
    // A static level is also suspicious: a phone that reads 78% for the entire
    // 30-minute EB session has never drained or charged.  We simulate realistic
    // drift: ~0.08–0.12% change per minute (matching light-usage drain rates).
    // The object is mutable so the live level is always fresh on read.
    // Base level/charging are per-account seeded; the drift is real-time random.
    try {
      const _batt = {
        charging:             _BCHG,
        chargingTime:         _BCTM,
        dischargingTime:      _BDTM,
        level:                _BLVL,
        onchargingchange:     null as any,
        onchargingtimechange: null as any,
        ondischargingtimechange: null as any,
        onlevelchange:        null as any,
        addEventListener:     () => {},
        removeEventListener:  () => {},
        dispatchEvent:        () => true,
      };

      // Drift rate: 0.08–0.12% per minute — charge adds, drain subtracts.
      // Uses Math.random() (not seeded) so each session has unique drift.
      const _driftPct = 0.0008 + Math.random() * 0.0004;
      setInterval(() => {
        if (_batt.charging) {
          _batt.level = Math.min(1.0, Math.round((_batt.level + _driftPct) * 10000) / 10000);
          if (_batt.level >= 1.0) _batt.chargingTime = 0;
        } else {
          _batt.level = Math.max(0.05, Math.round((_batt.level - _driftPct) * 10000) / 10000);
        }
      }, 60_000); // tick every minute

      (navigator as any).getBattery = () => Promise.resolve(_batt);
    } catch { /* non-fatal */ }

    // ── Gyroscope / Accelerometer (DeviceMotion + DeviceOrientation) ──────────
    // Real Android phones fire these events continuously — even sitting still
    // on a desk.  Their complete absence is an immediate bot signal: no phone
    // → no motion hardware → not a real device.
    //
    // We fire at ~50 ms intervals (20 Hz), matching the default Android Chrome
    // sensor polling rate for a real device at rest.  Values stay in the
    // realistic "phone lying flat on a desk" range:
    //   alpha (compass/yaw):           0–360°, slow drift
    //   beta  (front-back tilt):       0–8°
    //   gamma (left-right tilt):       -3–3°
    //   acceleration x/y:              ±0.05–0.06 m/s² micro-tremor
    //   accelerationIncludingGravity.z: 9.81 ± 0.04 m/s²
    //   rotationRate:                  ±0.1–0.25 °/s
    //
    // Base orientation is seeded per-account (via UA) so two accounts that
    // run simultaneously always have different compass headings — just like
    // two phones sitting on the same desk facing slightly different directions.
    try {
      const _ua2 = navigator.userAgent;
      let _gs = 0xdeadbeef;
      for (let i = 0; i < _ua2.length; i++) {
        _gs = (Math.imul(_gs ^ _ua2.charCodeAt(i), 0x9e3779b9) >>> 0);
      }
      const _gr = () => { _gs = (Math.imul(1664525, _gs) + 1013904223) >>> 0; return _gs / 0x100000000; };

      let _alpha = _gr() * 360;
      let _beta  = _gr() * 8;        // 0–8°
      let _gamma = _gr() * 6 - 3;   // -3–3°

      const _fireSensors = () => {
        _alpha = (_alpha + (_gr() - 0.5) * 0.3 + 360) % 360;
        _beta  = Math.max(-5, Math.min(10, _beta  + (_gr() - 0.5) * 0.08));
        _gamma = Math.max(-5, Math.min( 5, _gamma + (_gr() - 0.5) * 0.05));

        const ax = (_gr() - 0.5) * 0.12;
        const ay = (_gr() - 0.5) * 0.10;
        const az = (_gr() - 0.5) * 0.08;

        try {
          window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", {
            alpha: _alpha, beta: _beta, gamma: _gamma, absolute: false,
          }));
        } catch { /* non-fatal */ }

        try {
          window.dispatchEvent(new DeviceMotionEvent("devicemotion", {
            acceleration:                 { x: ax, y: ay, z: az },
            accelerationIncludingGravity: { x: ax, y: ay, z: az + 9.81 },
            rotationRate: {
              alpha: (_gr() - 0.5) * 0.4,
              beta:  (_gr() - 0.5) * 0.3,
              gamma: (_gr() - 0.5) * 0.2,
            },
            interval: 50,
          }));
        } catch { /* non-fatal */ }
      };

      setInterval(_fireSensors, 50);
    } catch { /* non-fatal */ }

    // ── AudioContext fingerprint protection ───────────────────────────────────
    // Audio fingerprinting works by routing an OscillatorNode through an
    // AnalyserNode and reading back the frequency-domain float buffer.  The
    // floating-point output of the audio DSP pipeline differs by hardware and
    // OS audio stack — a server running Chrome produces a different signature
    // from a real Android phone.
    //
    // We apply the same seeded-noise approach used for canvas: add a tiny
    // deterministic offset (≤ 0.0001 per sample) that is unique and consistent
    // per account (seeded by UA) but invisible to real audio analysis.
    (() => {
      const ua = navigator.userAgent;
      let sa = 0x811c9dc5;
      for (let i = 0; i < ua.length; i++) { sa ^= ua.charCodeAt(i); sa = Math.imul(sa, 0x01000193) >>> 0; }
      sa = sa || 1;
      const arnd = () => { sa = Math.imul(1664525, sa) + 1013904223 >>> 0; return (sa / 0x100000000) * 0.0001 - 0.00005; };

      try {
        const origGetFloat = AnalyserNode.prototype.getFloatFrequencyData;
        AnalyserNode.prototype.getFloatFrequencyData = function (array: Float32Array) {
          origGetFloat.call(this, array);
          for (let i = 0; i < array.length; i++) array[i] += arnd();
        };
      } catch { /* non-fatal */ }

      try {
        const origGetByte = AnalyserNode.prototype.getByteFrequencyData;
        AnalyserNode.prototype.getByteFrequencyData = function (array: Uint8Array) {
          origGetByte.call(this, array);
          for (let i = 0; i < array.length; i++) {
            const v = array[i] + (arnd() > 0 ? 1 : 0);
            array[i] = Math.max(0, Math.min(255, v));
          }
        };
      } catch { /* non-fatal */ }

      try {
        const origGetTime = AnalyserNode.prototype.getFloatTimeDomainData;
        AnalyserNode.prototype.getFloatTimeDomainData = function (array: Float32Array) {
          origGetTime.call(this, array);
          for (let i = 0; i < array.length; i++) {
            array[i] = Math.max(-1, Math.min(1, array[i] + arnd()));
          }
        };
      } catch { /* non-fatal */ }
    })();

    // ── mediaDevices.enumerateDevices ────────────────────────────────────────
    // Headless Chrome returns an empty device list (0 entries).
    // A real Android phone returns at least 3 entries (mic, speaker, camera)
    // even when no media permission has been granted — the entries just have
    // empty labels and deviceIds.  0 devices is a strong headless bot signal.
    try {
      if (navigator.mediaDevices?.enumerateDevices) {
        const origEnum = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
        navigator.mediaDevices.enumerateDevices = async () => {
          const real = await origEnum();
          if (real.length === 0) {
            return [
              { deviceId: "", groupId: "", kind: "audioinput"  as MediaDeviceKind, label: "", toJSON: () => ({}) },
              { deviceId: "", groupId: "", kind: "audiooutput" as MediaDeviceKind, label: "", toJSON: () => ({}) },
              { deviceId: "", groupId: "", kind: "videoinput"  as MediaDeviceKind, label: "", toJSON: () => ({}) },
            ] as MediaDeviceInfo[];
          }
          return real;
        };
      }
    } catch { /* non-fatal */ }

    // ── Timezone spoof ────────────────────────────────────────────────────────
    // Server Chrome always reports UTC (getTimezoneOffset = 0). A real phone
    // in the US reports 240–480 minutes west of UTC depending on location and
    // whether DST is active.  Absence of a real timezone offset is detectable.
    //
    // DST detection (US / EU approximation):
    //   US: 2nd Sunday of March → 1st Sunday of November
    //   EU: last Sunday of March → last Sunday of October (≈ same window)
    // Computed at page-load time so the offset is correct for today's date.
    try {
      const _isDST = (() => {
        const n = Date.now();
        const yr = new Date(n).getUTCFullYear();
        // 2nd Sunday of March
        const m = new Date(Date.UTC(yr, 2, 1));
        m.setUTCDate(1 + (7 - m.getUTCDay()) % 7 + 7);
        // 1st Sunday of November
        const v = new Date(Date.UTC(yr, 10, 1));
        v.setUTCDate(1 + (7 - v.getUTCDay()) % 7);
        return n >= m.getTime() && n < v.getTime();
      })();
      const _TZO = _isDST ? _TZDST : _TZSTD;
      Date.prototype.getTimezoneOffset = function () { return _TZO; };
      // Also fix Intl.DateTimeFormat so resolvedOptions().timeZone reflects the
      // spoofed zone rather than the server's UTC.
      const _OrigDTF = Intl.DateTimeFormat;
      (Intl as any).DateTimeFormat = function (locale?: string, opts?: Intl.DateTimeFormatOptions) {
        const o = opts?.timeZone ? opts : { ...opts, timeZone: _TZNAME };
        return new _OrigDTF(locale, o);
      };
      (Intl as any).DateTimeFormat.prototype        = _OrigDTF.prototype;
      (Intl as any).DateTimeFormat.supportedLocalesOf = _OrigDTF.supportedLocalesOf.bind(_OrigDTF);
    } catch { /* non-fatal */ }

    // ── Speech synthesis voices ───────────────────────────────────────────────
    // Headless Chrome returns an empty voice list from speechSynthesis.getVoices().
    // Real Android Chrome returns Google voices.  An empty list is a headless tell.
    try {
      if (window.speechSynthesis) {
        const _fakeVoices = [
          { voiceURI: "Google US English",           name: "Google US English",           lang: "en-US", localService: false, default: true  },
          { voiceURI: "Google UK English Female",    name: "Google UK English Female",    lang: "en-GB", localService: false, default: false },
          { voiceURI: "Google UK English Male",      name: "Google UK English Male",      lang: "en-GB", localService: false, default: false },
          { voiceURI: "Google हिन्दी",               name: "Google हिन्दी",               lang: "hi-IN", localService: false, default: false },
          { voiceURI: "Google Español",              name: "Google Español",              lang: "es-ES", localService: false, default: false },
        ];
        const _origGetVoices = window.speechSynthesis.getVoices.bind(window.speechSynthesis);
        window.speechSynthesis.getVoices = () => {
          const real = _origGetVoices();
          return real.length ? real : (_fakeVoices as any[]);
        };
      }
    } catch { /* non-fatal */ }

    // ── Canvas fingerprint protection ────────────────────────────────────────
    // Server-side Chromium renders canvas via SwiftShader (software renderer).
    // Without interception, every account produces the same tell-tale pixel
    // output that Instagram's fingerprinting script instantly recognises as a
    // headless browser — triggering update_risky_contactpoint on fresh accounts
    // that have no cookie history to override the fingerprint check.
    //
    // We add a tiny deterministic noise to canvas reads that is:
    //  • Seeded by navigator.userAgent (already spoofed, unique per account)
    //    → same account always produces the same fingerprint (device continuity)
    //  • Distinct per account → no two accounts share a fingerprint cluster
    //  • ±1 per channel → invisible to the eye, undetectable by content checks
    //
    // toDataURL / toBlob are intercepted via an offscreen canvas so the original
    // canvas DOM element is never mutated — page rendering is untouched.
    (() => {
      // djb2 hash of UA → deterministic per-account seed
      const ua = navigator.userAgent;
      let seed = 5381;
      for (let i = 0; i < ua.length; i++) {
        seed = (((seed << 5) + seed) ^ ua.charCodeAt(i)) >>> 0;
      }
      seed = seed || 1;

      // LCG PRNG seeded from the UA hash — fast and deterministic
      const lcg = () => { seed = Math.imul(1664525, seed) + 1013904223 >>> 0; return seed / 0x100000000; };
      const noise = () => Math.round(lcg() * 2) - 1; // −1, 0, or +1
      const clamp = (v: number) => Math.max(0, Math.min(255, v));

      // ── getImageData intercept (primary fingerprinting vector) ────────────
      const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function (
        this: CanvasRenderingContext2D, ...args: Parameters<typeof origGetImageData>
      ) {
        const d = origGetImageData.apply(this, args);
        const px = d.data;
        for (let i = 0; i < px.length; i += 4) {
          px[i]     = clamp(px[i]     + noise());
          px[i + 1] = clamp(px[i + 1] + noise());
          px[i + 2] = clamp(px[i + 2] + noise());
          // alpha (px[i+3]) left untouched — changes there are detectable
        }
        return d;
      };

      // ── toDataURL intercept — offscreen copy, original canvas untouched ───
      const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = function (
        this: HTMLCanvasElement, ...args: Parameters<typeof origToDataURL>
      ) {
        try {
          if (this.width > 0 && this.height > 0) {
            const oc = document.createElement("canvas");
            oc.width  = this.width;
            oc.height = this.height;
            const octx = oc.getContext("2d");
            if (octx) {
              octx.drawImage(this, 0, 0);
              const px1 = origGetImageData.call(octx, 0, 0, 1, 1);
              px1.data[0] = clamp(px1.data[0] + noise());
              px1.data[1] = clamp(px1.data[1] + noise());
              px1.data[2] = clamp(px1.data[2] + noise());
              octx.putImageData(px1, 0, 0);
              return origToDataURL.apply(oc, args);
            }
          }
        } catch { /* fall through to original */ }
        return origToDataURL.apply(this, args);
      };

      // ── toBlob intercept — same offscreen copy approach ───────────────────
      const origToBlob = HTMLCanvasElement.prototype.toBlob;
      if (origToBlob) {
        HTMLCanvasElement.prototype.toBlob = function (
          this: HTMLCanvasElement,
          callback: BlobCallback,
          ...args: [string?, number?]
        ) {
          try {
            if (this.width > 0 && this.height > 0) {
              const oc = document.createElement("canvas");
              oc.width  = this.width;
              oc.height = this.height;
              const octx = oc.getContext("2d");
              if (octx) {
                octx.drawImage(this, 0, 0);
                const px1 = origGetImageData.call(octx, 0, 0, 1, 1);
                px1.data[0] = clamp(px1.data[0] + noise());
                octx.putImageData(px1, 0, 0);
                return origToBlob.call(oc, callback, ...args);
              }
            }
          } catch { /* fall through to original */ }
          return origToBlob.call(this, callback, ...args);
        };
      }
    })();

    // ── WebGL fingerprint protection ─────────────────────────────────────────
    // Server Chromium reports SwiftShader ANGLE as the renderer — a clear
    // headless-browser tell. Override getParameter and getExtension so
    // Instagram's WebGL fingerprinting script sees a plausible Android GPU
    // that is consistent per account (same UA → same GPU string).
    (() => {
      // GPU pool — plausible Android GPUs from common device families.
      // Indexed deterministically by UA hash so each account always gets
      // the same entry across sessions.
      const GPUS: [string, string][] = [
        ["Mali-G710 MP7",                     "ARM"],         // Tensor G2 (Pixel 7/8a)
        ["Mali-G715 MC10",                    "ARM"],         // Tensor G3 (Pixel 8/9)
        ["Mali-G78 MP14",                     "ARM"],         // Exynos 2200 (S22)
        ["Mali-G715 MP5",                     "ARM"],         // Exynos 2400 (S24)
        ["Adreno (TM) 730",                   "Qualcomm"],    // SD 8 Gen 1
        ["Adreno (TM) 740",                   "Qualcomm"],    // SD 8 Gen 2
        ["Adreno (TM) 750",                   "Qualcomm"],    // SD 8 Gen 3
        ["Adreno (TM) 650",                   "Qualcomm"],    // SD 865
        ["Mali-G610 MC6",                     "ARM"],         // Dimensity 9000
        ["Mali-G715 MC11",                    "ARM"],         // Dimensity 9200
        ["Mali-G720-Immortalis MC12",         "ARM"],         // Dimensity 9300
        ["PowerVR GM9446",                    "Imagination Technologies"], // Tensor G1
      ];

      const ua = navigator.userAgent;
      let h = 2166136261;
      for (let i = 0; i < ua.length; i++) { h ^= ua.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
      const [renderer, vendor] = GPUS[h % GPUS.length];

      const UNMASKED_VENDOR_WEBGL   = 0x9245;
      const UNMASKED_RENDERER_WEBGL = 0x9246;
      const GL_VENDOR   = 0x1F00;
      const GL_RENDERER = 0x1F01;

      const patchCtx = (proto: WebGLRenderingContext) => {
        const origGetParam = proto.getParameter;
        proto.getParameter = function (param: number) {
          if (param === GL_VENDOR   || param === UNMASKED_VENDOR_WEBGL)   return vendor;
          if (param === GL_RENDERER || param === UNMASKED_RENDERER_WEBGL) return renderer;
          return origGetParam.call(this, param);
        };
        const origGetExt = proto.getExtension;
        proto.getExtension = function (name: string) {
          if (name === "WEBGL_debug_renderer_info") {
            return { UNMASKED_VENDOR_WEBGL, UNMASKED_RENDERER_WEBGL };
          }
          return origGetExt.call(this, name);
        };
      };

      try { patchCtx(WebGLRenderingContext.prototype  as unknown as WebGLRenderingContext); } catch { /* not available */ }
      try { patchCtx(WebGL2RenderingContext.prototype as unknown as WebGLRenderingContext); } catch { /* not available */ }
    })();

  }, mobile, meta, overrideTZ ?? null, apiUA ?? null);
}

export async function getOrCreateSession(
  profileId: number,
  userAgent: string,
  proxy?: ProxyConfig,
  userAgentApi?: string | null,
): Promise<Session> {
  const isDeviceBrowser = profileId >= 1_000_000;
  const isStandaloneGoogleChrome = profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID;
  const launchGeneration = _profileLaunchGeneration.get(profileId) ?? 0;
  const launchWasCancelled = () => (_profileLaunchGeneration.get(profileId) ?? 0) !== launchGeneration;
  const assertLaunchNotCancelled = async (browser?: Browser) => {
    if (!isStandaloneGoogleChrome || !launchWasCancelled()) return;
    _launchingProfiles.delete(profileId);
    if (browser) await browser.close().catch(() => {});
    appendGoogleChromeDmDebugLog(profileId, "Chrome startup was cancelled by Stop.", "stop");
    throw new Error("Google Chrome startup was cancelled by Stop.");
  };
  const launchStartedAt = Date.now();
  const logLaunchPhase = (phase: string) => {
    log(`[launch-timing:${profileId}] ${phase} (+${Date.now() - launchStartedAt}ms)`, "browser");
  };
  // ── Electron native EB mode ────────────────────────────────────────────────
  // Device-browser IDs (≥ 1_000_000) are always Puppeteer-streamed even inside
  // Electron — the Phone Farm "Browser" tab uses forceStream=true and expects a
  // real Chrome session + screencast frames.  Skip the native EB path for them.
  if (IS_ELECTRON_EB && profileId < 1_000_000) {
    const newProxyKey = proxy ? `${proxy.host}:${proxy.port}` : "direct";
    // Always update the map and always call /eb/open.
    // openEbWindow already handles "already open" by focusing the existing window,
    // so it is safe to call every time. The old fast-path (return early if same
    // proxyKey) caused a bug where the EB window would not reopen after being
    // closed/cleared because the stale electronSessions entry was never evicted.
    electronSessions.set(profileId, { ws: null, proxyKey: newProxyKey });
    const profile = await storage.getProfile(profileId).catch(() => null);
    // Auto-generate and persist a browser fingerprint if the account doesn't have one yet.
    // This ensures every account has unique WebGL/canvas/audio/media-device seeds from first open.
    const ebUAStr = profile?.userAgentEmbedded ?? "";
    const isDesktopUA = !!ebUAStr && !ebUAStr.includes("Mobile");
    let ebFp = profile?.ebFingerprint ?? null;
    if (!ebFp && profile) {
      // Desktop UA accounts (disableApi=true / browser-only) need desktop GPU fingerprints.
      // Pass the EB UA so the GPU pool selection is coherent with the claimed platform.
      ebFp = JSON.stringify(generateEbFingerprint(profile.userAgentApi ?? undefined, isDesktopUA, ebUAStr));
      await storage.updateProfile(profileId, { ebFingerprint: ebFp }).catch(() => {});
    } else if (ebFp && profile) {
      // Coherence check: regenerate if the stored GPU contradicts the current EB UA.
      // Two cases must be caught:
      //   A) Desktop UA  + wrong desktop GPU (e.g. Apple Silicon renderer on an Intel Mac UA)
      //   B) Mobile UA   + any desktop GPU   (e.g. NVIDIA RTX Direct3D11 on Android UA)
      //      — this is the common failure mode after reverting from desktop→mobile UA: the
      //        stored fingerprint still has the old desktop ANGLE/D3D11 renderer but the UA
      //        string now says Android, so Instagram sees an impossible hardware combination
      //        and flags the session immediately.
      try {
        const fp = JSON.parse(ebFp);
        const r: string = fp.webglRenderer ?? "";
        if (isDesktopUA) {
          // Case A: desktop UA — check desktop-GPU coherence
          const isAppleSiliconRenderer = /Apple M\d/.test(r);
          const isD3DRenderer = r.includes("Direct3D11");
          const isIntelMacUA  = ebUAStr.includes("Intel Mac OS X");
          const isWindowsUA   = ebUAStr.includes("Windows NT");
          const incoherent =
            (isIntelMacUA && isAppleSiliconRenderer) || // Intel UA + ARM chip
            (isWindowsUA  && !isD3DRenderer && r.includes("ANGLE (Apple")); // Windows UA + macOS Metal
          if (incoherent) {
            console.log(`[fingerprint] @${profile.username}: regenerating incoherent desktop GPU fingerprint (UA=${ebUAStr.slice(0, 60)} renderer=${r})`);
            ebFp = JSON.stringify(generateEbFingerprint(profile.userAgentApi ?? undefined, true, ebUAStr));
            await storage.updateProfile(profileId, { ebFingerprint: ebFp }).catch(() => {});
          }
        } else {
          // Case B: mobile UA — stored fingerprint must NOT contain desktop GPU strings.
          // Direct3D11 = Windows, ANGLE (Apple/NVIDIA/AMD/Intel = macOS/Windows Metal/D3D
          const hasDesktopGpu =
            r.includes("Direct3D11") ||
            r.includes("ANGLE (Apple") ||
            r.includes("ANGLE (NVIDIA") ||
            r.includes("ANGLE (AMD") ||
            r.includes("ANGLE (Intel");
          if (hasDesktopGpu) {
            console.log(`[fingerprint] @${profile.username}: regenerating desktop GPU fingerprint stored for mobile UA — UA=${ebUAStr.slice(0, 60)} renderer=${r.slice(0, 80)}`);
            ebFp = JSON.stringify(generateEbFingerprint(profile.userAgentApi ?? undefined, false, ebUAStr));
            await storage.updateProfile(profileId, { ebFingerprint: ebFp }).catch(() => {});
          }
        }
      } catch { /* non-fatal — parse error on malformed stored fingerprint */ }
    }
    await ebIpc("POST", "/eb/open", {
      profileId,
      username:      profile?.username  ?? String(profileId),
      password:      profile?.password  ?? "",
      twoFAKey:      profile?.twoFASecretKey ?? "",
      proxy:         proxy ? { host: proxy.host, port: proxy.port, user: proxy.username, pass: proxy.password } : undefined,
      userAgent:     userAgent || undefined,
      apiUA:         profile?.userAgentApi ?? "",
      ebFingerprint: ebFp ?? undefined,
    }).catch(err => log(`[getOrCreate:${profileId}] EB open failed: ${err?.message}`, "browser"));
    return {} as unknown as Session;
  }
  // ── Puppeteer mode (dev / non-Electron) ───────────────────────────────────
  const newProxyKey = proxy ? `${proxy.type ?? "http"}://${proxy.host}:${proxy.port}` : "direct";
  let existing = sessions.get(profileId);

  // Fast-path: session already exists with the same proxy — return immediately.
  if (existing?.proxyKey === newProxyKey) {
    if (!isStandaloneGoogleChrome || (existing.browser.isConnected() && !existing.page.isClosed())) return existing;
    log(`[getOrCreate:${profileId}] standalone Chrome window was closed — replacing its stale session`, "browser");
    if ((existing as any)._detachTimer) {
      clearTimeout((existing as any)._detachTimer);
      (existing as any)._detachTimer = null;
    }
    if ((existing as any)._keepaliveInterval) {
      clearInterval((existing as any)._keepaliveInterval);
      (existing as any)._keepaliveInterval = null;
    }
    if (existing.housekeepLoop) {
      clearInterval(existing.housekeepLoop);
      existing.housekeepLoop = null;
    }
    sessions.delete(profileId);
    // This browser is already disconnected or its page is closed. Do not await
    // shutdown here: the await left a gap where a simultaneous stream reconnect
    // could launch another Chrome before this caller claimed _launchingProfiles.
    void existing.browser.close().catch(() => {});
    existing = undefined;
  }

  // ── Concurrent-launch guard ───────────────────────────────────────────────
  // Multiple WS reconnects (e.g. Replit proxy bouncing) call this function
  // simultaneously before any session is stored.  Without a guard they each
  // see "no session" and each launch their own Chrome, creating leaked processes
  // and a race where the last writer wins the sessions Map.
  // Fix: first caller sets a flag; subsequent callers poll every 500 ms for up
  // to 20 s until the shared session appears, then return it directly.
  if (_launchingProfiles.has(profileId)) {
    log(`[getOrCreate:${profileId}] launch already in progress — waiting`, "browser");
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (isStandaloneGoogleChrome && launchWasCancelled()) {
        throw new Error("Google Chrome startup wait was cancelled by Stop.");
      }
      const ready = sessions.get(profileId);
      if (ready?.proxyKey === newProxyKey) return ready;
      if (!_launchingProfiles.has(profileId)) break; // launch finished
    }
    const ready2 = sessions.get(profileId);
    if (ready2?.proxyKey === newProxyKey) return ready2;
    if (isStandaloneGoogleChrome && _launchingProfiles.has(profileId)) {
      appendGoogleChromeDmDebugLog(
        profileId,
        "Chrome is still starting; blocked a duplicate browser launch.",
        "fail",
      );
      throw new Error("Google Chrome is still starting; a second browser window was not opened.");
    }
    // Launch finished (possibly failed) or proxy changed — fall through.
  }

  // If session exists with a DIFFERENT proxy config, close and recreate it
  if (existing) {
    log(`Proxy changed for profile ${profileId} (${existing.proxyKey} → ${newProxyKey}), restarting browser`, "browser");
    await closeSession(profileId);
  }

  _launchingProfiles.add(profileId);
  await assertLaunchNotCancelled();

  // Build the --proxy-server arg using the correct protocol prefix.
  // HTTP proxies: "http://host:port" — credentials are supplied via page.authenticate() after launch.
  // SOCKS5 proxies: "socks5://user:pass@host:port" — credentials must be embedded in the URL
  //   because SOCKS5 does not use the HTTP 407 challenge that page.authenticate() intercepts.
  // Without an explicit protocol Chrome assumes HTTP.  Feeding a SOCKS5 server to an HTTP
  // proxy configuration causes Chrome to issue an HTTP CONNECT which SOCKS5 rejects, and
  // Chrome then silently falls back to a direct connection — leaking the real IP.
  if (proxy) {
    log(`Launching Chrome for profile ${profileId} via ${proxy.type ?? "http"} proxy ${proxy.host}:${proxy.port}${proxy.username ? ` (user: ${proxy.username})` : " (no auth)"}`, "browser");
  } else {
    log(`Launching Chrome for profile ${profileId} — NO PROXY (direct connection)`, "browser");
  }
  // ── Pre-flight proxy check ──────────────────────────────────────────────────
  // A dead proxy causes Chrome's renderer to hang completely — the page shows
  // chrome-error:// and even Puppeteer screenshots time out. Test reachability
  // before launching so we fail fast instead of spending 40 s in a crash loop.
  if (proxy && !isDeviceBrowser) {
    const proxyCheck = await testProxyReachable(proxy.host, proxy.port, 6000);
    if (!proxyCheck.ok) {
      const errMsg = `Proxy ${proxy.host}:${proxy.port} is unreachable (${proxyCheck.errorCode ?? "unknown"}) — not launching Chrome to avoid renderer freeze. Will retry on next open.`;
      log(`[proxy-check:${profileId}] ${errMsg}`, "browser");
      _launchingProfiles.delete(profileId);
      throw new Error(errMsg);
    }
    log(`[proxy-check:${profileId}] Proxy ${proxy.host}:${proxy.port} reachable ✓`, "browser");
  } else if (proxy && isDeviceBrowser) {
    // The Mobile Browser tab must become interactive even when a proxy is slow
    // or unavailable. Chrome will surface the proxy failure in the stream; do
    // not block the WebSocket handshake on a second network probe.
    log(`[proxy-check:${profileId}] skipped for synthetic device browser`, "browser");
  }

  let proxyArg: string[] = [];
  if (proxy) {
    if (proxy.type === "socks5") {
      const auth = proxy.username
        ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password ?? "")}@`
        : "";
      proxyArg = [`--proxy-server=socks5://${auth}${proxy.host}:${proxy.port}`];
    } else {
      proxyArg = [`--proxy-server=http://${proxy.host}:${proxy.port}`];
    }
  }

  // Each session gets its OWN isolated user-data-dir so Chrome never reuses or
  // touches any existing browser session on the machine.
  const userDataDir = path.join(COOKIES_DIR, `userdata-${profileId}`);
  fs.mkdirSync(userDataDir, { recursive: true });
  const userDataArg = [`--user-data-dir=${userDataDir}`];

  // ── EB-DEBUG: log the environment we received ────────────────────────────
  console.log(`[EB-DEBUG][browserSession] profileId=${profileId}`);
  console.log(`[EB-DEBUG][browserSession] CHROMIUM_PATH env = "${process.env.CHROMIUM_PATH ?? "(not set)"}"`);
  console.log(`[EB-DEBUG][browserSession] CHROMIUM_PATH resolved = "${CHROMIUM_PATH}"`);
  console.log(`[EB-DEBUG][browserSession] NODE_PATH = "${process.env.NODE_PATH ?? "(not set)"}"`);
  console.log(`[EB-DEBUG][browserSession] platform = ${process.platform}`);
  console.log(`[EB-DEBUG][browserSession] node version = ${process.version}`);
  console.log(`[EB-DEBUG][browserSession] userDataDir = ${userDataDir}`);

  // Try puppeteer-core first (ships with Electron app, no bundled Chromium).
  // Fall back to the full puppeteer package (used in Linux dev where it manages its own Chromium).
  let puppeteerLib: any;
  let puppeteerSource = "";
  try {
    puppeteerLib = (await import("puppeteer-core")).default;
    puppeteerSource = "puppeteer-core";
    console.log(`[EB-DEBUG][browserSession] puppeteer loaded: puppeteer-core ✓`);
  } catch (e: any) {
    console.log(`[EB-DEBUG][browserSession] puppeteer-core import failed (${e?.message}) — trying puppeteer fallback`);
    try {
      puppeteerLib = (await import("puppeteer")).default;
      puppeteerSource = "puppeteer";
      console.log(`[EB-DEBUG][browserSession] puppeteer loaded: puppeteer (fallback) ✓`);
    } catch (e2: any) {
      const msg = `Cannot load puppeteer or puppeteer-core: ${e2?.message}`;
      console.error(`[EB-DEBUG][browserSession] FATAL: ${msg}`);
      throw new Error(msg);
    }
  }

  if (!CHROMIUM_PATH) {
    const msg = "No browser found. Please install Google Chrome or Microsoft Edge, then restart Equinox.";
    console.error(`[EB-DEBUG][browserSession] FATAL: ${msg}`);
    _launchingProfiles.delete(profileId);
    throw new Error(msg);
  }

  // ── Purge Chrome singleton lock files from a previous crashed session ────────
  // When Chrome is force-killed (timeout, Electron restart, OS kill) it does NOT
  // clean up SingletonLock / SingletonSocket / SingletonCookie in its userDataDir.
  // The next launch then fails with "The browser is already running for <path>".
  // We delete those three files unconditionally before every launch — if Chrome
  // is genuinely running they will be recreated immediately; if it crashed they
  // are stale orphans and must be removed.
  const CHROME_LOCK_FILES = ["SingletonLock", "SingletonSocket", "SingletonCookie"];
  for (const lockFile of CHROME_LOCK_FILES) {
    const lockPath = path.join(userDataDir, lockFile);
    try {
      if (fs.existsSync(lockPath)) {
        fs.rmSync(lockPath, { force: true });
        console.log(`[EB-DEBUG][browserSession] Removed stale lock file: ${lockPath}`);
      }
    } catch (e: any) {
      console.warn(`[EB-DEBUG][browserSession] Could not remove lock file ${lockPath} (non-fatal): ${e?.message}`);
    }
  }

  // The standalone Google Chrome browser is one regular browsing session, not
  // one of the many concurrent account browsers. The account-browser limits
  // (single renderer, 256 MB JS heap, tiny caches, aggressive cache discard,
  // and disabled background networking) can starve Facebook's JS-heavy page
  // and Messenger UI. Keep those limits for account sessions, but let this
  // browser use Chrome's normal renderer, heap, cache, and network behaviour.
  const googleChromeResourceLimits = new Set([
    "--disable-background-networking",
    "--js-flags=--max-old-space-size=256",
    "--renderer-process-limit=1",
    "--disk-cache-size=8388608",
    "--media-cache-size=1",
    "--aggressive-cache-discard",
  ]);
  const launchArgs = profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID
    ? LAUNCH_ARGS.filter(argument => !googleChromeResourceLimits.has(argument))
    : LAUNCH_ARGS;
  const standaloneChromePath = isStandaloneGoogleChrome ? process.env.GOOGLE_CHROME_PATH : undefined;
  const executablePath = isStandaloneGoogleChrome ? standaloneChromePath : CHROMIUM_PATH;
  if (!executablePath) {
    _launchingProfiles.delete(profileId);
    throw new Error(
      isStandaloneGoogleChrome
        ? "Google Chrome was not found on this computer. Install Google Chrome and restart Aura Farming."
        : "No browser found. Please install Google Chrome or Microsoft Edge, then restart Equinox.",
    );
  }
  const standaloneChromeArgs = [
    "--new-window",
    "--no-first-run",
    "--no-default-browser-check",
    // The Send DMs tool must run whether or not its Chrome window is in front of
    // other windows or restored from the taskbar. Without these, Chrome throttles
    // timers, requestAnimationFrame and the compositor for occluded/minimised
    // windows, so screenshots stall and the cycle stops progressing.
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-background-timer-throttling",
    // Prevent Windows' native occlusion tracking from throttling a minimized window.
    "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling",
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ...userDataArg,
  ];
  const fullArgs = isStandaloneGoogleChrome
    ? standaloneChromeArgs
    : [...launchArgs, ...userDataArg, ...proxyArg];
  if (isStandaloneGoogleChrome) {
    appendGoogleChromeDmDebugLog(profileId, "Opening a new Google Chrome window.", "step");
  }
  console.log(`[EB-DEBUG][browserSession] launching via ${puppeteerSource}, executablePath="${executablePath}"`);
  if (profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID) {
    log(
      `Standalone Google Chrome: launching ${IS_ELECTRON_EB ? "a visible native Chrome window" : "headless Chrome"}`,
      "browser",
    );
  }
  console.log(`[EB-DEBUG][browserSession] launch args: ${fullArgs.join(" ")}`);

  let browser: Browser;
  logLaunchPhase("before Chrome launch");
  try {
    browser = await puppeteerLib.launch({
      headless: isStandaloneGoogleChrome ? !IS_ELECTRON_EB : true,
      executablePath,
      args: fullArgs,
      ...(isStandaloneGoogleChrome ? { defaultViewport: null } : {}),
      ignoreHTTPSErrors: true,
    });
    console.log(`[EB-DEBUG][browserSession] browser launched successfully ✓`);
  } catch (err: any) {
    const msg = `Chrome failed to launch: ${err?.message ?? err}`;
    console.error(`[EB-DEBUG][browserSession] LAUNCH ERROR: ${msg}`);
    if (err?.stack) console.error(`[EB-DEBUG][browserSession] stack: ${err.stack}`);
    _launchingProfiles.delete(profileId);
    throw new Error(msg);
  }
  await assertLaunchNotCancelled(browser);
  if (isStandaloneGoogleChrome) {
    appendGoogleChromeDmDebugLog(profileId, "Google Chrome process started; preparing the browser page.", "step");
  }
  logLaunchPhase("Chrome launched");

  const [page] = await browser.pages();
  const uaMeta = isStandaloneGoogleChrome ? undefined : buildUAMetadata(userAgent);
  if (!isStandaloneGoogleChrome && userAgent) {
    await (uaMeta ? page.setUserAgent(userAgent, uaMeta as any) : page.setUserAgent(userAgent));
  }
  // The EB canvas is always 1280×760.  Using viewportForUA() for mobile UAs would
  // produce screenshots at ~1082×2402 (412×915 @ 2.625x scale) which, when drawn
  // onto the 1280×760 canvas, cause severe stretching.  Force desktop dimensions so
  // the Puppeteer screenshot always matches the canvas size exactly.
  if (!isStandaloneGoogleChrome) {
    await page.setViewport({ width: 1280, height: 760 });
  }
  if (isStandaloneGoogleChrome) {
    await installGoogleChromeDmBackgroundVisibility(page, profileId);
  }

  // Authenticate proxy if credentials supplied — HTTP proxies only.
  // page.authenticate() handles the 407 Proxy Auth challenge Chromium receives on CONNECT.
  // SOCKS5 proxies don't use HTTP 407 challenges; credentials are embedded in the --proxy-server URL above.
  if (proxy?.username && proxy?.type !== "socks5") {
    await page.authenticate({ username: proxy.username, password: proxy.password ?? "" });
  }
  log(`Chrome launched for profile ${profileId}`, "browser");
  logLaunchPhase("page configured");

  // Resolve proxy exit-IP timezone AND country before injecting stealth scripts.
  // This ensures the browser's Date API timezone matches the proxy's country
  // rather than a randomly selected US/EU timezone from the fallback pool,
  // and that the Accept-Language header and API UA locale suffix match what
  // a real device in that country would send.
  let resolvedTZ: readonly [string, number, number] | undefined;
  let resolvedAcceptLang = "en-US,en;q=0.9";
  if (proxy?.host && proxy?.port && !isDeviceBrowser) {
    try {
      const geo = await resolveProxyGeo(proxy.host, proxy.port, proxy.username, proxy.password);
      if (geo.timezone) {
        resolvedTZ = tzFromIana(geo.timezone);
        log(`Geo-timezone for profile ${profileId}: ${geo.timezone} → [${resolvedTZ.join(", ")}]`, "browser");
      }
      if (geo.countryCode) {
        const locale = countryToIgLocale(geo.countryCode);
        resolvedAcceptLang = localeToAcceptLanguage(locale);
        // Patch the API UA locale suffix so it matches the proxy exit country.
        // This updates the local copy used by applyStealthScripts for JS-level
        // fingerprinting; the session object stores the patched version so the
        // automation engine picks it up for API requests via setDeviceInfo.
        if (userAgentApi) {
          userAgentApi = patchApiUALocale(userAgentApi, locale);
          // Persist the corrected locale back to DB so the UI and all other code
          // paths immediately reflect the right locale without a second launch.
          storage.updateProfile(profileId, { userAgentApi }).catch(() => {});
        }
        log(`Proxy locale for profile ${profileId}: ${geo.countryCode} → ${locale} (Accept-Language: ${resolvedAcceptLang})`, "browser");
      }
    } catch { /* non-fatal — fall back to defaults */ }
  } else if (isDeviceBrowser) {
    logLaunchPhase("skipped proxy geo for synthetic device browser");
  }

  // Stealth: spoof all common headless-Chrome fingerprints that Instagram checks
  if (!isStandaloneGoogleChrome) {
    await applyStealthScripts(page, userAgent, resolvedTZ, userAgentApi);
  }
  // Inject locale-matched Accept-Language — headless Chrome omits it by default
  // (a bot tell). Use the proxy's detected country for the correct regional value.
  if (!isStandaloneGoogleChrome) {
    await page.setExtraHTTPHeaders({ "Accept-Language": resolvedAcceptLang });
  }
  logLaunchPhase("stealth and headers ready");

  // ── Request filtering via CDP Fetch (replaces setRequestInterception) ─────────
  // page.setRequestInterception(true) pauses EVERY network request in Node.js and
  // requires a full CDP round-trip back to Chrome before each request can proceed.
  // With 20+ EBs open and 50–100 requests per page load, that is thousands of queued
  // CDP messages per navigation — request #500 waits for #1–499 to be acknowledged.
  // Result: pages that should load in 1–2 s take 30+ seconds under any real load.
  //
  // Fetch.enable with explicit resource-type patterns is the zero-overhead alternative:
  // only the ~5–10% of requests matching our block patterns (Media, Font, Image when
  // idle) are paused in Node.js; all other requests (XHR, Fetch, Document, Script,
  // Stylesheet, …) flow directly through Chrome with no Node.js involvement at all.
  // URL-pattern blocks (analytics/tracking) are handled by Network.setBlockedURLs —
  // also zero overhead, handled natively inside Chrome.
  if (!isDeviceBrowser) {
    const fetchCdp = await page.createCDPSession();

    // Intercept the challenge redirect URL and the scraping_warning consent loop.
    // No image/font/media blocking here — those restrictions caused pages to hang.
    await fetchCdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*update_risky_contactpoint*", requestStage: "Request" },
        { urlPattern: "*accounts/scraping_warning/*", requestStage: "Request" },
      ]
    });

    fetchCdp.on("Fetch.requestPaused", (p: any) => {
      const { requestId, request, redirectedRequestId } = p;

      // Challenge redirect interceptor — abort REDIRECT hops (redirectedRequestId set)
      // to prevent Chrome hitting ERR_TOO_MANY_REDIRECTS, and capture the freshest
      // token URL so startApprovalPolling can re-navigate on each iteration.
      if (redirectedRequestId) {
        const sc = sessions.get(profileId);
        if (sc && (sc as any)._challengeRedirectInterceptor) {
          (sc as any)._challengeRedirectInterceptor(request.url);
        }
        fetchCdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" }).catch(() => {});
        return;
      }

      // ── scraping_warning intercept ────────────────────────────────────────────
      // Instagram's cookie-consent loop: scraping_warning → consent/?flow=... → loop.
      // Only intercept when 'next' points to /consent/ (the loop case).
      // For interactive challenges (e.g. "Automated behaviour detected") where next
      // points to the home feed, let Chrome load the page so the user can dismiss it.
      if (request.url.includes("accounts/scraping_warning")) {
        try {
          const u = new URL(request.url);
          const nextRaw = u.searchParams.get("next") ?? "";
          if (nextRaw.includes("/consent/")) {
            log(`[scraping:${profileId}] scraping_warning (cookie-consent loop) — redirecting to consent: ${nextRaw.slice(0, 80)}`, "browser");
            fetchCdp.send("Fetch.continueRequest", { requestId, url: nextRaw }).catch(() => {
              fetchCdp.send("Fetch.continueRequest", { requestId }).catch(() => {});
            });
            return;
          }
          // Interactive challenge — let Chrome load the scraping_warning page normally.
          log(`[scraping:${profileId}] scraping_warning (interactive challenge) — letting Chrome load it`, "browser");
        } catch { /* fall through */ }
      }

      // All other intercepted requests — let Chrome follow normally.
      fetchCdp.send("Fetch.continueRequest", { requestId }).catch(() => {});
    });
  } else {
    logLaunchPhase("skipped Instagram request interception for synthetic device browser");
  }

  // Auto-dismiss cookie banners + post-login popups + save cookies on every main-frame navigation
  page.on("framenavigated", async (frame) => {
    if (frame !== page.mainFrame()) return;
    if (isDeviceBrowser) return;
    // Extend navProtectedUntil so the crash detector doesn't fire while Chrome is
    // mid-navigation — BUT skip this for chrome-error:// pages (ERR_TOO_MANY_REDIRECTS
    // etc.).  If we extend navProtectedUntil when an error page loads, the error-page
    // recovery check in the frame loop is blocked for 12 s and misses its one-shot
    // tick-15 window, leaving the browser permanently stuck on the error screen.
    const sNav = sessions.get(profileId);
    const navUrl = frame.url();
    log(`[nav:${profileId}] framenavigated → ${navUrl}`, "browser");
    if (sNav && !navUrl.startsWith("chrome-error://")) {
      sNav.navProtectedUntil = Math.max(sNav.navProtectedUntil ?? 0, Date.now() + 12000);
    } else if (sNav && navUrl.startsWith("chrome-error://")) {
      // Set a 30-second cooldown instead of clearing to 0.
      // Setting navProtectedUntil = 0 was designed to make error recovery fire
      // quickly after chrome-error, but it caused a tight refresh loop for banned
      // accounts: error recovery navigates to login → ban redirect → chrome-error →
      // navProtectedUntil = 0 → error recovery fires again in 5 s → repeat.
      // A 30-second cooldown still allows recovery but breaks the spin loop.
      sNav.navProtectedUntil = Date.now() + 30000;
    }
    const url = frame.url();
    // Small delay so banners/dialogs have time to render
    await new Promise(r => setTimeout(r, 1500));
    await dismissCookieBanner(page);
    await dismissInstagramPopups(page);
    // Extra pass after another short delay (some popups appear with animation)
    await new Promise(r => setTimeout(r, 1500));
    await dismissCookieBanner(page);
    await dismissInstagramPopups(page);
    // Third pass with a longer delay for slow-rendering Meta cookie consent
    // dialogs (React-controlled, may take 3–4 s to mount after navigation).
    setTimeout(() => { dismissCookieBanner(page).catch(() => {}); }, 3000);
    // If we've navigated to Instagram and are NOT on the login page,
    // save cookies so the session persists across restarts
    if (
      url &&
      url.includes("instagram.com") &&
      !url.includes("/accounts/login") &&
      !url.includes("/accounts/emailsignup") &&
      !url.includes("about:blank")
    ) {
      await saveCookies(profileId, page);
    }
  });

  // ── Instagram API call interception ─────────────────────────────────────────
  const STATIC_EXT = /\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|woff2?|ttf|eot|mp4|mp3)(\?.*)?$/i;
  const IG_HOSTS = ["instagram.com", "i.instagram.com", "graph.instagram.com", "www.instagram.com"];

  // Telemetry / infrastructure endpoints — not useful to log
  const NOISE_PATHS = new Set([
    "ajax/bz", "ajax/bootloader-endpoint", "ajax/bulk-route-definitions",
    "ajax/logging", "logging_client_events", "sync/instagram",
    "ajax/mercury/rollout", "ajax/navigation",
  ]);

  const isIgApiCall = (url: string) => {
    try {
      const u = new URL(url);
      return IG_HOSTS.some(h => u.hostname === h || u.hostname.endsWith("." + h))
        && !STATIC_EXT.test(u.pathname);
    } catch { return false; }
  };

  const getOpName = (url: string) => {
    try {
      const parts = new URL(url).pathname.replace(/\/$/, "").split("/").filter(Boolean);
      return parts.slice(-2).join("/") || new URL(url).pathname;
    } catch { return url; }
  };

  // Track pending requests: url → { startMs, method }
  const pending = new Map<string, { startMs: number; method: string }>();

  // ── Redirect-chain debug + Instagram challenge detection ─────────────────
  // framenavigated only fires on committed navigations. This catches every 3xx
  // so we can see the full chain and detect security challenges before the loop.
  // Stored on the session object (not a local) so autoLogin can read it and bail
  // out immediately instead of clearing cookies and re-submitting credentials.
  page.on("response", (res) => {
    const status = res.status();
    if (status >= 300 && status < 400) {
      const loc = res.headers()["location"] ?? "(no location)";
      log(`[redirect:${profileId}] ${status} ${res.url().slice(0, 120)} → ${loc.slice(0, 120)}`, "browser");
      // Capture Instagram security-challenge URLs (update_risky_contactpoint,
      // checkpoint, challenge) so autoLogin can bail without re-submitting creds.
      const fullLoc = loc.startsWith("http") ? loc : `https://www.instagram.com${loc}`;
      const challengeStatus = classifyEbChallengeUrl(fullLoc);
      if (challengeStatus) {
        const s = sessions.get(profileId);
        if (s) {
          const isUrc = fullLoc.includes("update_risky_contactpoint");
          // For URC, always update to the latest redirect token so the polling
          // loop advances 20 hops per iteration instead of replaying TOKEN1.
          // For other challenge types, only capture once (the URL is stable).
          if (isUrc || !s.challengeUrl) {
            const firstDetection = !s.challengeUrl;
            s.challengeUrl = fullLoc;
            if (firstDetection) {
              log(`[challenge:${profileId}] Security challenge detected (${challengeStatus}) → ${fullLoc.slice(0, 120)}`, "browser");
              sendStatus(profileId, `⚠ Instagram security check required — navigating to challenge page…`);
              storage.getProfile(profileId).then(p => {
                if (p?.accountStatus !== "stopped") {
                  storage.updateProfile(profileId, { accountStatus: challengeStatus }).catch(() => {});
                }
              }).catch(() => {});
            }
          }
        }
      }
    }
  });
  page.on("requestfailed", (req) => {
    const err = req.failure()?.errorText ?? "unknown";
    const url = req.url();
    if (url.includes("instagram.com") || url.startsWith("chrome-error")) {
      log(`[reqfail:${profileId}] ${err} — ${url.slice(0, 120)}`, "browser");
    }
    // When ERR_TOO_MANY_REDIRECTS fires for a challenge account, Chrome hit its
    // 20-redirect hard limit.  The challenge URL (update_risky_contactpoint) keeps
    // redirecting to itself with a fresh challenge_context token on every hop.
    // Fix: use CDP Fetch interception to follow each hop as an independent goto(),
    // resetting Chrome's internal counter on every hop so we can follow as many
    // hops as needed.  Only attempt this once per session; if it fails, park.
    const sc = sessions.get(profileId);
    if (err === "net::ERR_TOO_MANY_REDIRECTS") {
      if (!sc || !url.includes("instagram.com")) return;

      // ── scraping_warning redirect loop ────────────────────────────────────────
      // ERR_TOO_MANY_REDIRECTS on scraping_warning: only auto-recover for the
      // cookie-consent loop (next → /consent/).  For interactive challenges like
      // "Automated behaviour detected", navigate to the page itself so the user
      // can see and dismiss it; do NOT redirect to the home feed (that causes a
      // Facebook/Meta error page because Instagram rejects the flagged request).
      if (url.includes("scraping_warning")) {
        log(`[reqfail:${profileId}] scraping_warning ERR_TOO_MANY_REDIRECTS — recovering`, "browser");
        setTimeout(async () => {
          try {
            const scrapingUrl = new URL(url);
            const nextRaw = scrapingUrl.searchParams.get("next") ?? "";
            if (nextRaw.includes("/consent/")) {
              // Cookie-consent loop: jump to consent page to break the cycle.
              await page.goto(nextRaw, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
            } else {
              // Interactive challenge: reload the scraping_warning page itself.
              await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
            }
          } catch {
            await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
          }
        }, 1500);
        return;
      }

      // ── update_risky_contactpoint (device-approval polling challenge) ─────────
      // Instagram's device-approval flow works by issuing a redirect loop at
      // update_risky_contactpoint with a fresh challenge_context token on every
      // hop.  The loop only breaks (returns 200) after the user approves from
      // their phone.  Server-side HTTP hop-following never works because:
      //   • each hop gets a new token in ~10 ms — far faster than a human can
      //     approve, so 80 server hops exhaust in ~2 s and always time out.
      // Fix: Chrome-polling loop.  Every 4 s we navigate Chrome directly to the
      // latest challenge URL (resetting its 20-hop counter), let the requestfailed
      // handler capture the newest token, then repeat.  When the phone approves,
      // Instagram returns 200 and Chrome lands on instagram.com.
      if (url.includes("update_risky_contactpoint")) {
        // sc.challengeUrl is already the latest Location token, updated by the
        // response handler on every 302 hop.  Do NOT overwrite it here — request.url()
        // is the original navigation URL (TOKEN1), not where Chrome stopped.
        if (!(sc as any)._approvalPolling) {
          (sc as any)._approvalPolling = true;
          sc.navProtectedUntil = Date.now() + 310_000; // 5 min + buffer

          Promise.resolve().then(async () => {
            // Escape chrome-error so Chrome can navigate again.
            await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 5_000 }).catch(() => {});
            await startScreencast(profileId).catch(() => {});
            if (!(sc as any)._approvalStatusWritten) {
              (sc as any)._approvalStatusWritten = true;
              storage.getProfile(profileId).then(p => {
                if (p?.accountStatus !== "stopped") {
                  storage.updateProfile(profileId, { accountStatus: "captcha" }).catch(() => {});
                }
              }).catch(() => {});
            }

            // ── Step 1: in-Chrome hop-by-hop redirect follow ────────────────────
            // Chrome hard-limits 20 consecutive redirects per navigation.  We
            // intercept each 302 response via the _challengeRedirectInterceptor
            // hook, abort it, and re-navigate Chrome fresh — resetting the counter
            // to 0 on every hop.  Chrome follows the chain using its own HTTP stack
            // (identical TLS/HTTP2 fingerprint to a real browser), so Instagram
            // cannot distinguish it from a human clicking through.  When Instagram
            // finally returns 200, Chrome loads the actual challenge page in the EB.
            const startChallengeUrl = sessions.get(profileId)?.challengeUrl ?? url;
            sendStatus(profileId, `⚠ Instagram security check detected — loading challenge page…`);

            const inChromeResolved = await followChallengeRedirectsInChrome(
              profileId, page, startChallengeUrl, 30,
            );
            if (inChromeResolved) {
              const s2 = sessions.get(profileId);
              if (s2) {
                (s2 as any)._approvalPolling = false;
                s2.navProtectedUntil = Date.now() + 300_000;
              }
              log(`[challenge:${profileId}] URC challenge page loaded via in-Chrome hop-follow`, "browser");
              sendStatus(profileId, `⚠ Instagram verification required — complete the check shown in the browser.`);
              await startScreencast(profileId).catch(() => {});
              return;
            }
            log(`[challenge:${profileId}] in-Chrome hop-follow did not resolve (chain infinite) — falling back to phone-approval polling`, "browser");

            // ── Step 2 (fallback): phone-approval polling ────────────────────────
            // Only reached if the chain is genuinely infinite (account is aggressively
            // flagged and Instagram won't serve the page to any automated client).
            // The user must dismiss the alert on their phone; polling detects it.
            await startApprovalPolling(profileId, page);
          }).catch(() => { startApprovalPolling(profileId, page); });
        }
        return;
      }

      // ── Other challenge types — use server-side redirect-follow ───────────────
      // For captcha / checkpoint / email / phone challenges the final page IS
      // reachable after following a finite redirect chain.  Set the challengeUrl
      // from the failing request if the response listener didn't catch it first.
      if (!sc.challengeUrl) {
        const fallbackStatus = classifyEbChallengeUrl(url) ?? "login_approval";
        sc.challengeUrl = url;
        log(`[challenge:${profileId}] challengeUrl not captured from redirects — using requestfailed URL: ${url.slice(0, 120)}`, "browser");
        storage.getProfile(profileId).then(p => {
          if (p?.accountStatus !== "stopped") {
            storage.updateProfile(profileId, { accountStatus: fallbackStatus }).catch(() => {});
          }
        }).catch(() => {});
      }
      if (sc.challengeManualFollowAttempted) {
        sc.navProtectedUntil = Date.now() + 3600_000;
        log(`[challenge:${profileId}] manual redirect-follow already attempted — injecting challenge info page`, "browser");
        sendStatus(profileId, `⚠ Instagram verification page could not load. Open this link in your own browser: ${sc.challengeUrl}`);
        injectChallengePage(page, sc.challengeUrl).catch(() => {});
        return;
      }
      sc.challengeManualFollowAttempted = true;
      sc.navProtectedUntil = Date.now() + 120_000;
      log(`[challenge:${profileId}] ERR_TOO_MANY_REDIRECTS — starting manual CDP redirect-follow from: ${sc.challengeUrl.slice(0, 100)}`, "browser");
      sendStatus(profileId, `⚠ Instagram verification required. Attempting to load the challenge page…`);
      followChallengeRedirects(profileId, page, sc.challengeUrl).then(ok => {
        const s2 = sessions.get(profileId);
        if (!s2) return;
        if (ok) {
          s2.navProtectedUntil = Date.now() + 30_000;
          log(`[challenge:${profileId}] challenge page loaded successfully via manual redirect-follow`, "browser");
          sendStatus(profileId, `⚠ Instagram verification required. Complete the check shown in the browser window.`);
        } else {
          s2.navProtectedUntil = Date.now() + 3600_000;
          log(`[challenge:${profileId}] manual redirect-follow failed — injecting challenge info page`, "browser");
          sendStatus(profileId, `⚠ Instagram requires verification for this account. Open this link in your browser to complete it: ${s2.challengeUrl} — After finishing the check, click Clear EB Session here to reset and log back in.`);
          injectChallengePage(page, s2.challengeUrl ?? "").catch(() => {});
        }
      }).catch(() => {
        const s2 = sessions.get(profileId);
        if (s2) {
          s2.navProtectedUntil = Date.now() + 3600_000;
          injectChallengePage(page, s2.challengeUrl ?? "").catch(() => {});
        }
      });
    }
  });

  // ── CPU-spike diagnostics ────────────────────────────────────────────────
  // Count every network request by resourceType + path prefix in 30-second
  // buckets for the first 5 minutes of the session.  The bucket summary is
  // logged at the end of each window so the CPU-spike investigation can see
  // what Chrome is loading (and when) without relying on DevTools.
  const _diagStartMs = Date.now();
  const _diagWindow: Record<string, number> = {};

  // Monitoring-only — no req.continue/abort calls needed (Fetch.enable handles blocking).
  page.on("request", (req) => {
    if (isIgApiCall(req.url())) {
      pending.set(req.url(), { startMs: Date.now(), method: req.method() });
    }

    // ── Diag counter (first 5 minutes) ───────────────────────────────────────
    if (Date.now() - _diagStartMs < 5 * 60 * 1000) {
      const rType = req.resourceType();
      _diagWindow[rType] = (_diagWindow[rType] ?? 0) + 1;
      if (rType === "xhr" || rType === "fetch") {
        try {
          const u = new URL(req.url());
          const pathKey = u.pathname.split("/").slice(0, 4).join("/") || "/";
          _diagWindow[`xhr:${pathKey}`] = (_diagWindow[`xhr:${pathKey}`] ?? 0) + 1;
        } catch {}
      }
    }
  });

  // Monitoring-only — response events are informational (no CDP blocking).
  // The DB write is deferred via setImmediate so the synchronous better-sqlite3
  // write never blocks the Puppeteer event handler stack.  This keeps the CDP
  // message pump free to process the next incoming event immediately.
  page.on("response", (res) => {
    const url = res.url();
    const info = pending.get(url);
    if (!info) return;
    pending.delete(url);

    const opName = getOpName(url);
    if (NOISE_PATHS.has(opName)) return; // skip telemetry noise

    const durationMs = Date.now() - info.startMs;
    setImmediate(() => {
      try {
        void db.insert(instagramApiCalls).values({
          profileId,
          operationName: opName,
          date: new Date().toISOString(),
          message: url,
          source: "Browser",
          navChain: "",
          ipAddress: "",
          durationMs,
        });
      } catch { /* never crash the browser session on a log failure */ }
    });
  });
  // ────────────────────────────────────────────────────────────────────────────

  await assertLaunchNotCancelled(browser);
  const session: Session = { browser, page, pages: [page], activePage: 0, ws: null, frameLoop: null, framePending: false, screencastCdp: null, housekeepLoop: null, lastScreencastFrameAt: Date.now(), lastUrl: "", proxyKey: newProxyKey, userAgent, userAgentApi: userAgentApi ?? null, sessionToken: Symbol(), lastActivityAt: Date.now(), startedAt: Date.now(), resolvedTZ };
  sessions.set(profileId, session);
  log(`Chrome launched for profile ${profileId}`, "browser");

  // ── CPU-spike diagnostic loop ─────────────────────────────────────────────
  // Runs every 30 s for the first 5 minutes.  Each tick:
  //   1. Logs the request-type counters accumulated since last tick (network).
  //   2. Calls CDP Performance.getMetrics() and logs the DELTA so the
  //      investigation can see which Chrome metric jumps at the ~2-min mark.
  // All lines are tagged [cpudiag:N] so they are easy to grep in the log file.
  {
    let _diagTick = 0;
    let _diagPrevMetrics: Record<string, number> = {};
    let _diagCdp: any = null;

    page.createCDPSession().then((cdp: any) => {
      _diagCdp = cdp;
      return cdp.send("Performance.enable", { timeDomain: "timeTicks" });
    }).catch(() => {});

    const _diagInterval = setInterval(async () => {
      _diagTick++;
      const ageS = _diagTick * 30;

      // ── Network request summary ──────────────────────────────────────────
      const snap = { ..._diagWindow };
      Object.keys(_diagWindow).forEach(k => delete _diagWindow[k]);
      const netLines = Object.entries(snap)
        .sort(([, a], [, b]) => b - a)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ");
      log(`[cpudiag:${profileId}] t=${ageS}s NET ${netLines || "(none)"}`, "browser");

      // ── CDP Performance.getMetrics() ────────────────────────────────────
      if (_diagCdp) {
        try {
          const { metrics } = await _diagCdp.send("Performance.getMetrics");
          const cur: Record<string, number> = {};
          for (const m of metrics) cur[m.name] = m.value;

          // Log deltas for the metrics most likely to reveal a CPU spike.
          const keys = [
            "TaskDuration",       // total time on main thread tasks (seconds)
            "ScriptDuration",     // JS execution time (seconds)
            "LayoutDuration",     // layout time (seconds)
            "RecalcStyleDuration",// style recalc time (seconds)
            "JSHeapUsedSize",     // V8 live heap (bytes)
            "JSHeapTotalSize",    // V8 total heap (bytes)
            "Nodes",              // DOM node count
            "LayoutCount",        // layout operations count
            "RecalcStyleCount",   // style recalc count
          ];
          const parts: string[] = [];
          for (const k of keys) {
            if (cur[k] === undefined) continue;
            const prev = _diagPrevMetrics[k] ?? cur[k];
            const delta = cur[k] - prev;
            // Format: key=current(+delta)
            const fmt = k.includes("Size")
              ? `${Math.round(cur[k] / 1024)}KB`
              : k.includes("Duration")
                ? `${(cur[k] * 1000).toFixed(0)}ms(+${(delta * 1000).toFixed(0)}ms)`
                : `${cur[k]}(+${delta})`;
            parts.push(`${k}=${fmt}`);
          }
          _diagPrevMetrics = cur;
          log(`[cpudiag:${profileId}] t=${ageS}s CDP ${parts.join(" ")}`, "browser");
        } catch { /* CDP session may have closed */ }
      }

      // Stop after 5 minutes — diagnostics only needed for the spike window.
      if (ageS >= 300) {
        clearInterval(_diagInterval);
        if (_diagCdp) { _diagCdp.detach().catch(() => {}); _diagCdp = null; }
        log(`[cpudiag:${profileId}] diagnostic logging complete (5 min window)`, "browser");
      }
    }, 30_000);

    // Clean up if the session closes before 5 minutes.
    browser.on("disconnected", () => {
      clearInterval(_diagInterval);
      if (_diagCdp) { _diagCdp.detach().catch(() => {}); _diagCdp = null; }
    });
  }

  // ── Apply UA to every new page/popup that Chrome creates ──────────────────
  // page.setUserAgent() is per-page only. Instagram and Chrome itself can open
  // new targets (popups, service workers, etc.) that inherit Chrome's default
  // "HeadlessChrome" UA. Intercept every target and override the UA immediately
  // before any requests are made so Instagram never sees the headless fingerprint.
  browser.on("targetcreated", async (target: any) => {
    try {
      if (target.type() !== "page") return;
      const newPage = await target.page();
      if (!newPage) return;
      const tMeta = buildUAMetadata(userAgent);
      await (tMeta ? newPage.setUserAgent(userAgent, tMeta as any) : newPage.setUserAgent(userAgent));
      await newPage.setViewport(viewportForUA(userAgent));
      await applyStealthScripts(newPage, userAgent, sessions.get(profileId)?.resolvedTZ, sessions.get(profileId)?.userAgentApi);
      // Also intercept file choosers on any popup page
      (newPage as any).on("filechooser", (chooser: any) => {
        if (automatedFileChooserPages.has(newPage)) return;
        pendingFileChoosers.set(profileId, chooser);
        const s = sessions.get(profileId);
        if (s) wsWrite(s.ws, { type: "fileChooserNeeded" });
      });
    } catch { /* never crash on target creation */ }
  });

  // ── File chooser interception ─────────────────────────────────────────────
  // Puppeteer v24: 'filechooser' event fires whenever the page opens a file dialog.
  // We store the chooser and relay a "fileChooserNeeded" WS event to the frontend,
  // which shows a native <input type="file"> so the user can pick from their machine.
  (page as any).on("filechooser", (chooser: any) => {
    if (automatedFileChooserPages.has(page)) return;
    pendingFileChoosers.set(profileId, chooser);
    const s = sessions.get(profileId);
    if (s) wsWrite(s.ws, { type: "fileChooserNeeded" });
  });

  // ── Browser console log streaming ─────────────────────────────────────────
  page.on("console", (msg: any) => {
    const s = sessions.get(profileId);
    if (!s) return;
    const level: string = msg.type();
    const text: string = msg.text();
    if (!text || text.startsWith("[DOM]")) return; // skip noisy internal Chrome messages
    wsWrite(s.ws, { type: "consoleLog", level, text });
  });

  if (isDeviceBrowser) {
    // Synthetic device browsers are general-purpose Chrome instances, not
    // Instagram profile sessions. Do not run the account-cookie migration,
    // DB token assertions, or Instagram cookie pre-seeding on this path.
    session.pendingInitUrl = profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID
      ? "https://www.google.com/"
      : "about:blank";
    logLaunchPhase("skipped Instagram cookie/session bootstrap for synthetic device browser");
  } else {
  // ── Purge stale Chrome-profile cookies BEFORE loading our saved state ────────
  // Chrome's userDataDir persists between launches. It carries instagram.com
  // cookies from the previous session (expired sessionid, challenge tokens, etc.)
  // that conflict with our clean saved-cookie file and cause ERR_TOO_MANY_REDIRECTS
  // on the very first navigation. We use CDP to delete them now — before loadCookies
  // writes our known-good cookies — so Chrome starts from a clean slate.
  //
  // CRITICAL — preserve device-identity cookies (mid, ig_did, ig_nrcb, datr).
  // These are Instagram's persistent Machine ID / Device ID tokens. Deleting them
  // causes Instagram to assign new device IDs on the next request and fire
  // "Unrecognized device" security alerts. loadCookies() will restore them from
  // the saved JSON file immediately after, but we preserve them here as
  // defence-in-depth in case the JSON is absent or stale.
  // datr = Facebook/Instagram "device attribute token" — purging it causes the
  // update_risky_contactpoint challenge to redirect in an infinite loop because
  // Instagram cannot associate the challenge session with a known device.
  const DEVICE_COOKIE_NAMES_SET = new Set(["mid", "ig_did", "ig_nrcb", "datr"]);
  // ── Capture Chrome's own device tokens BEFORE loading the JSON file ─────────
  // Chrome writes device tokens to its userDataDir SQLite database in real-time
  // as Instagram issues Set-Cookie responses.  The JSON file is written by our
  // saveCookies() on a 60-second heartbeat — so in the window between ticks
  // (or after an ungraceful shutdown) the userDataDir copy is MORE CURRENT than
  // the JSON copy.  We save the userDataDir device tokens here and re-apply them
  // AFTER loadCookies() so they always override any potentially-stale JSON values.
  // Without this, loadCookies() would silently stamp a 60-second-old mid/datr
  // back in, and Instagram would see a device fingerprint mismatch on the next
  // login → "Unrecognised device" security text.
  let udirDeviceTokens: any[] = [];
  try {
    const staleCookies: any[] = await (page as any).cookies(
      "https://www.instagram.com",
      "https://i.instagram.com",
      "https://instagram.com",
    ).catch(() => []);
    if (staleCookies.length) {
      udirDeviceTokens = staleCookies.filter((c: any) => DEVICE_COOKIE_NAMES_SET.has(c.name));
      const sessionCookies = staleCookies.filter((c: any) => !DEVICE_COOKIE_NAMES_SET.has(c.name));
      if (sessionCookies.length) {
        await (page as any).deleteCookie(...sessionCookies).catch(() => null);
      }
      if (udirDeviceTokens.length) {
        await (page as any).setCookie(...udirDeviceTokens).catch(() => null);
      }
      const names = sessionCookies.map((c: any) => c.name).join(", ");
      log(`[cookies:${profileId}] Purged ${sessionCookies.length} stale session cookies before load (preserved device tokens: ${udirDeviceTokens.map((c: any) => c.name).join(", ") || "none"}): ${names}`, "browser");
    } else {
      log(`[cookies:${profileId}] No stale Chrome-profile cookies found — clean start`, "browser");
    }
  } catch (e: any) {
    log(`[cookies:${profileId}] Stale-cookie purge failed (non-fatal): ${e?.message}`, "browser");
  }

  // Determine the initial URL for this session.
  // We do NOT fire page.goto() here — that would race with attachSSE which is
  // called immediately after in the stream route, causing two concurrent gotos
  // on the same page (first gets cancelled by the second, leaving the page on
  // about:blank in some cases). Instead we store the target in session.pendingInitUrl
  // so attachSSE is the single source of truth for the initial navigation.
  let cookiesLoaded = await loadCookies(profileId, page);

  // ── ig_nrcb pre-seed ───────────────────────────────────────────────────────
  // ig_nrcb tells Instagram this device has previously accepted cookies.  On a
  // fresh or cleared session it may be absent, which triggers:
  //   scraping_warning → consent/?flow=user_cookie_choice_v2 → scraping_warning (loop)
  // Only set when absent — never overwrite a real value (device fingerprint continuity).
  try {
    const existingNrcb = ((await (page as any).cookies(
      "https://www.instagram.com",
    ).catch(() => [])) as any[]).filter((c: any) => c.name === "ig_nrcb");
    if (existingNrcb.length === 0) {
      await (page as any).setCookie({
        name:    "ig_nrcb",
        value:   "1",
        domain:  ".instagram.com",
        path:    "/",
        secure:  true,
        httpOnly: false,
        sameSite: "Lax",
        expires: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
      }).catch(() => {});
      log(`[cookies:${profileId}] ig_nrcb pre-seeded (absent on fresh/cleared session)`, "browser");
    }
  } catch { /* non-fatal */ }

  // ── DB fallback: re-seed the JSON file from igApiCookies when the file is absent ──
  // The JSON seed file can be deleted by browserAutoLogin (proxy/network error causes
  // Chrome to land on a non-Instagram page → deleteSavedCookies fires), by the Clear
  // or Clear Cookies buttons, or by a crash during a previous session.  When that
  // happens loadCookies() returns false and the EB opens on the login page — even
  // though the DB may hold a perfectly valid, unexpired session.
  //
  // Fix: if no JSON file was loaded, check DB igApiCookies.  If it contains a
  // sessionid, reconstruct the Puppeteer-format cookie file from it and retry.
  // This makes the DB the authoritative recovery source, matching how Jarvee
  // handles cookie persistence across restarts.
  if (!cookiesLoaded) {
    try {
      const dbProfile = await storage.getProfile(profileId);
      const dbCookies: string = (dbProfile as any)?.igApiCookies ?? "";
      const hasSession = dbCookies.split(";").some(s => s.trim().startsWith("sessionid=") && s.includes("=") && s.split("=")[1]?.trim());
      if (hasSession) {
        log(`[cookies:${profileId}] JSON seed missing — re-seeding from DB igApiCookies`, "browser");
        const COOKIE_META: Record<string, { httpOnly: boolean; sameSite: string }> = {
          sessionid:  { httpOnly: true,  sameSite: "Lax" },
          csrftoken:  { httpOnly: false, sameSite: "Lax" },
          ds_user_id: { httpOnly: true,  sameSite: "Lax" },
          mid:        { httpOnly: false, sameSite: "Lax" },
          ig_did:     { httpOnly: false, sameSite: "Lax" },
          ig_nrcb:    { httpOnly: false, sameSite: "Lax" },
        };
        const parsed: Record<string, string> = {};
        for (const part of dbCookies.split(";")) {
          const eqIdx = part.indexOf("=");
          if (eqIdx < 1) continue;
          const name  = part.slice(0, eqIdx).trim();
          const value = part.slice(eqIdx + 1).trim();
          if (name) parsed[name] = value;
        }
        const puppeteerCookies = Object.entries(parsed).map(([name, value]) => {
          const meta = COOKIE_META[name] ?? { httpOnly: false, sameSite: "Lax" };
          return { name, value, domain: ".instagram.com", path: "/", expires: -1,
                   httpOnly: meta.httpOnly, secure: true, sameSite: meta.sameSite, session: false };
        });
        fs.mkdirSync(COOKIES_DIR, { recursive: true });
        fs.writeFileSync(cookiePath(profileId), JSON.stringify(puppeteerCookies, null, 2), "utf8");
        cookiesLoaded = await loadCookies(profileId, page);
        log(`[cookies:${profileId}] DB re-seed ${cookiesLoaded ? "succeeded ✓" : "failed — will open login page"}`, "browser");
      }
    } catch (e: any) {
      log(`[cookies:${profileId}] DB re-seed attempt failed (non-fatal): ${e?.message}`, "browser");
    }
  }

  // ── Re-apply Chrome's userDataDir device tokens on top of the JSON load ─────
  // loadCookies() just called page.setCookie() for every cookie in the JSON file,
  // including device tokens.  If those JSON values were stale (the JSON was
  // written before Chrome last received a Set-Cookie for mid/datr), they would
  // overwrite Chrome's current values.  Stamping udirDeviceTokens back in now
  // ensures Chrome's OWN real-time values always take priority.
  if (udirDeviceTokens.length && cookiesLoaded) {
    try {
      await (page as any).setCookie(...udirDeviceTokens).catch(() => null);
      // Log any divergence so it's visible in the browser logs
      const jsonRaw = (() => { try { const p = cookiePath(profileId); return require("fs").existsSync(p) ? JSON.parse(require("fs").readFileSync(p, "utf8")) : []; } catch { return []; } })();
      for (const uc of udirDeviceTokens) {
        const jc = jsonRaw.find((c: any) => c.name === uc.name);
        if (jc && jc.value !== uc.value) {
          log(`[cookies:${profileId}] ⚠ Device token divergence — ${uc.name}: JSON had ${jc.value.slice(0, 10)}… userDataDir has ${uc.value.slice(0, 10)}… (using userDataDir)`, "browser");
        }
      }
    } catch { /* non-fatal */ }
  }

  // ── DB device token assertion — FINAL STEP, always wins ─────────────────────
  // JSON file and Chrome userDataDir can both hold stale/wrong device tokens if
  // the account was re-added, imported, or if Chrome started fresh on a previous
  // session and wrote a new mid/ig_did before we could stop it.  The DB values
  // (igApiCookies.mid, igDeviceState.igDid) are written exclusively by the verified
  // Jarvee two-stage handshake and are therefore the authoritative source of truth.
  //
  // We stamp them into Chrome's cookie jar LAST — after JSON load AND after
  // udirDeviceTokens re-application — so they always win regardless of what any
  // earlier step loaded.  If there is no DB value (brand-new account) we leave
  // whatever the earlier steps loaded untouched.
  try {
    const dbProfileForDeviceCheck = await storage.getProfile(profileId);
    const dbApiCookies: string = (dbProfileForDeviceCheck as any)?.igApiCookies ?? "";
    const dbDeviceStateRaw: string = (dbProfileForDeviceCheck as any)?.igDeviceState ?? "{}";
    const dbDeviceState = (() => { try { return JSON.parse(dbDeviceStateRaw); } catch { return {}; } })();

    const parsedDbCookies: Record<string, string> = {};
    for (const part of dbApiCookies.split(";")) {
      const eqIdx = part.indexOf("=");
      if (eqIdx < 1) continue;
      parsedDbCookies[part.slice(0, eqIdx).trim()] = part.slice(eqIdx + 1).trim();
    }

    const dbMid   = parsedDbCookies["mid"]   ?? "";
    const dbIgDid = dbDeviceState.igDid       ?? parsedDbCookies["ig_did"] ?? "";

    // Read what Chrome currently has so we can log divergences
    const nowInChrome: any[] = await (page as any).cookies(
      "https://www.instagram.com", "https://i.instagram.com", "https://instagram.com",
    ).catch(() => []);
    const chromeMid   = nowInChrome.find((c: any) => c.name === "mid")?.value    ?? "";
    const chromeIgDid = nowInChrome.find((c: any) => c.name === "ig_did")?.value ?? "";

    const toAssert: any[] = [];
    if (dbMid && dbMid !== chromeMid) {
      log(`[cookies:${profileId}] ⚠ DB mid (${dbMid.slice(0,10)}…) ≠ Chrome mid (${chromeMid.slice(0,10)||"absent"}) — asserting DB value (device fingerprint authority)`, "browser");
      toAssert.push({ name: "mid", value: dbMid, domain: ".instagram.com", path: "/", secure: true, httpOnly: false, sameSite: "Lax", expires: Math.floor(Date.now() / 1000) + 365 * 24 * 3600 * 10 });
    }
    if (dbIgDid && dbIgDid !== chromeIgDid) {
      log(`[cookies:${profileId}] ⚠ DB ig_did (${dbIgDid.slice(0,8)}…) ≠ Chrome ig_did (${chromeIgDid.slice(0,8)||"absent"}) — asserting DB value (device fingerprint authority)`, "browser");
      toAssert.push({ name: "ig_did", value: dbIgDid, domain: ".instagram.com", path: "/", secure: true, httpOnly: false, sameSite: "Lax", expires: Math.floor(Date.now() / 1000) + 365 * 24 * 3600 * 10 });
    }
    if (toAssert.length) {
      await (page as any).setCookie(...toAssert).catch(() => null);
      log(`[cookies:${profileId}] ✓ DB device tokens asserted into Chrome (${toAssert.map(c => c.name).join(", ")})`, "browser");
    } else if (dbMid || dbIgDid) {
      log(`[cookies:${profileId}] ✓ Chrome device tokens already match DB — no assertion needed`, "browser");
    }
  } catch (e: any) {
    log(`[cookies:${profileId}] DB device token assertion failed (non-fatal): ${e?.message}`, "browser");
  }

  const cachedCheckpointUrl = checkpointUrlCache.get(profileId);
  if (cachedCheckpointUrl) {
    checkpointUrlCache.delete(profileId);
    log(`[cookies:${profileId}] Checkpoint URL cached — will navigate on SSE attach`, "browser");
    session.pendingInitUrl = cachedCheckpointUrl;
  } else if (cookiesLoaded) {
    log(`[cookies:${profileId}] Cookies restored — will navigate to Instagram home on SSE attach`, "browser");
    session.pendingInitUrl = "https://www.instagram.com/";
  } else if (profileId >= 1_000_000) {
    // Device browser sessions (serialToBrowserId range: 1,000,000–9,999,999) are
    // general-purpose browsers, not Instagram profile sessions. Start on a blank
    // page so the user's homepage (e.g. google.com) can be used immediately
    // instead of waiting ~25 s for the Instagram login page to load.
    session.pendingInitUrl = "about:blank";
  } else {
    session.pendingInitUrl = "https://www.instagram.com/accounts/login/";
  }
  }

  if (isStandaloneGoogleChrome && launchWasCancelled()) {
    await closeSession(profileId, { skipCookieSave: true });
    _launchingProfiles.delete(profileId);
    appendGoogleChromeDmDebugLog(profileId, "Chrome startup was cancelled by Stop.", "stop");
    throw new Error("Google Chrome startup was cancelled by Stop.");
  }
  logLaunchPhase("session ready");
  if (isStandaloneGoogleChrome) {
    appendGoogleChromeDmDebugLog(profileId, "Google Chrome session is ready.", "ok");
  }
  _launchingProfiles.delete(profileId);
  return session;
}

/** True if the profile already has an open WS connection serving its EB session. */
export function hasActiveWS(profileId: number): boolean {
  if (IS_ELECTRON_EB && profileId < 1_000_000) {
    const s = electronSessions.get(profileId);
    return !!(s?.ws && s.ws.readyState === WebSocket.OPEN);
  }
  const s = sessions.get(profileId);
  return !!(s?.ws && s.ws.readyState === WebSocket.OPEN);
}

export function detachWS(profileId: number, ws: WebSocket) {
  if (IS_ELECTRON_EB && profileId < 1_000_000) {
    const s = electronSessions.get(profileId);
    if (s && s.ws === ws) s.ws = null;
    return;
  }
  const session = sessions.get(profileId);
  if (!session || session.ws !== ws) return;
  const isDeviceBrowser = profileId >= 1_000_000;
  session.ws = null;
  if (session.frameLoop) { clearInterval(session.frameLoop); session.frameLoop = null; }
  if (session.housekeepLoop) { clearInterval(session.housekeepLoop); session.housekeepLoop = null; }
  if ((session as any)._challengeKeepalive) { clearInterval((session as any)._challengeKeepalive); (session as any)._challengeKeepalive = null; }
  stopScreencast(profileId).catch(() => {});
  if (isDeviceBrowser) {
    // The Phone Farm Browser owns a persistent Chrome page. Switching away
    // from the Mobile Browser tab temporarily detaches only the stream; it
    // must never close Chromium or reset the user's active page.
    if ((session as any)._detachTimer) {
      clearTimeout((session as any)._detachTimer);
      (session as any)._detachTimer = null;
    }
    log(`[detachWS:${profileId}] synthetic browser stream detached — keeping Chrome and active page alive`, "browser");
    return;
  }
  // Grace period: give the client 10 s to reconnect before killing Chrome.
  // Normal drops (network blips, Replit proxy resets, HMR updates) reconnect
  // within 3 s and reuse the live Chrome session — no relaunch needed.
  // If nothing reconnects after 10 s the user has closed the panel, so we
  // kill Chrome then to prevent zombie processes.
  if ((session as any)._detachTimer) clearTimeout((session as any)._detachTimer);
  (session as any)._detachTimer = setTimeout(() => {
    const current = sessions.get(profileId);
    // This timer belongs to the session whose WebSocket detached. A scheduled
    // run can replace a closed Chrome session before the grace period expires;
    // never let the old timer close that replacement.
    if (current !== session || current.ws) return;
    closeSession(profileId).catch(() => {});
  }, 10000);
}

export function attachWS(profileId: number, ws: WebSocket) {
  const isDeviceBrowser = profileId >= 1_000_000;
  // Device-browser IDs (≥ 1_000_000) always use the Puppeteer path — skip
  // the Electron native-EB branch so startScreencast fires and frames arrive.
  if (IS_ELECTRON_EB && profileId < 1_000_000) {
    let s = electronSessions.get(profileId);
    if (!s) {
      s = { ws: null, proxyKey: "direct" };
      electronSessions.set(profileId, s);
    }
    if (s.ws && s.ws.readyState === WebSocket.OPEN) {
      try { s.ws.send(JSON.stringify({ type: "replaced" })); s.ws.close(); } catch {}
    }
    s.ws = ws;
    log(`[attachWS:${profileId}] Electron native EB: WS attached`, "browser");
    wsWrite(ws, { type: "loginStatus", message: "✓ Instagram browser is open as a native window." });
    return;
  }
  const session = sessions.get(profileId);
  if (!session) return;

  // Cancel any pending Chrome-kill timer from a previous detachWS — the client
  // reconnected within the grace window, so Chrome stays alive.
  if ((session as any)._detachTimer) {
    clearTimeout((session as any)._detachTimer);
    (session as any)._detachTimer = null;
  }

  // Close any existing WebSocket connection for this profile.
  // Before closing, send a "replaced" message so the old client's onclose
  // handler knows not to schedule a reconnect — the session is being taken
  // over by a newer connection, not dropped by a server fault.
  if (session.ws && session.ws.readyState === WebSocket.OPEN) {
    try {
      session.ws.send(JSON.stringify({ type: "replaced" }));
      session.ws.close();
    } catch {}
  }
  session.ws = ws;
  // Reset lastUrl so the very first screencast frame always emits a urlChange.
  // Without this, reconnecting to an existing session whose lastUrl already
  // equals the current page URL silently skips the urlChange message and the
  // address bar stays on the stale previous value.
  session.lastUrl = "";

  // Start the screencast BEFORE firing any navigation so Chrome receives the
  // Page.startScreencast CDP command while it is idle.  If we start it after
  // page.goto(), Chrome queues the screencast command behind the full redirect
  // chain (up to 20 hops, ~8 s) and the frontend shows "Starting browser…" for
  // that entire time.  Starting first means the ACK comes back in <200 ms and
  // the frontend shows live frames immediately.
  startScreencast(profileId).catch(() => {});

  // ── Initial / recovery navigation ─────────────────────────────────────────
  // This is the ONLY place that fires page.goto() after a session is created or
  // reconnected. getOrCreateSession stores the intended first URL in
  // session.pendingInitUrl instead of navigating itself, so we never have two
  // concurrent gotos racing on the same page.
  (async () => {
    try {
      const currentUrl = session.page.url();
      const isBlankOrError = currentUrl.startsWith("chrome-error://") || currentUrl === "about:blank" || currentUrl === "about:newtab";

      if (session.pendingInitUrl) {
        // New session — navigate to the URL determined by getOrCreateSession.
        // Protect for 15s so the frame loop doesn't fire a competing goto() while
        // Chrome is still loading (Chrome briefly shows about:blank at the start
        // of every navigation, which would otherwise trigger the error-page retry).
        // 15s is enough for Chrome to move past the initial about:blank into a real URL.
        const target = session.pendingInitUrl;
        session.pendingInitUrl = undefined;
        const alreadyAtBlank =
          isDeviceBrowser &&
          (target === "about:blank" || target === "about:newtab") &&
          (currentUrl === "about:blank" || currentUrl === "about:newtab");
        if (alreadyAtBlank) {
          // A fresh synthetic device browser already starts at about:blank.
          // Repeating page.goto("about:blank") races Page.startScreencast and
          // can delay the first frame by 20+ seconds on Chromium 138.
          log(`[attachSSE:${profileId}] already at ${target} — skipping redundant initial navigation`, "browser");
        } else {
          session.navProtectedUntil = Date.now() + 15000;
          log(`[attachSSE:${profileId}] initial navigation → ${target}`, "browser");
          session.page.goto(target, { waitUntil: "domcontentloaded", timeout: 25000 }).catch(() => {});
        }
      } else if (isBlankOrError && !isDeviceBrowser) {
        // If this account has an active Instagram challenge, inject a visible info page
        // instead of leaving Chrome parked on chrome-error:// (which appears blank/white).
        // Navigating to instagram.com would re-trigger the redirect loop, so we go to
        // about:blank first and then setContent() with a helpful error page.
        if (session.challengeUrl) {
          log(`[attachSSE:${profileId}] page is chrome-error/blank but account has challenge — injecting challenge info page`, "browser");
          const challengeMsg = `⚠ Instagram requires verification for this account. Open this link in your browser to complete it: ${session.challengeUrl} — After finishing the check, click Clear EB Session here to reset and log back in.`;
          injectChallengePage(session.page, session.challengeUrl).catch(() => {});
          setTimeout(() => {
            const s = sessions.get(profileId);
            if (s?.ws && s.ws.readyState === WebSocket.OPEN) wsWrite(s.ws, { type: "loginStatus", message: challengeMsg });
          }, 600);
        } else {
          // Reconnect after crash/error — recover by checking cookies.
          // IMPORTANT: page.cookies() with no args returns cookies for the CURRENT
          // page domain only. On chrome-error:// that returns nothing, which would
          // incorrectly send a just-logged-in account back to the login page.
          // Use explicit domain fetch instead, and also honour lastLoginSuccessAt.
          const igCookies = await session.page.cookies("https://www.instagram.com").catch(() => [] as any[]);
          const hasCookies = igCookies.some((c: any) => c.name === "sessionid");
          const recentLogin = session.lastLoginSuccessAt ? (Date.now() - session.lastLoginSuccessAt) < 90000 : false;
          const target = (hasCookies || recentLogin)
            ? "https://www.instagram.com/"
            : profileId >= 1_000_000
              ? "about:blank"
              : "https://www.instagram.com/accounts/login/";
          session.navProtectedUntil = Date.now() + 15000;
          log(`[attachSSE:${profileId}] page is "${currentUrl}" (error/blank) — recovering → ${target}`, "browser");
          session.page.goto(target, { waitUntil: "domcontentloaded", timeout: 25000 }).catch(() => {});
        }
      } else if (isBlankOrError && isDeviceBrowser) {
        // Synthetic device browsers preserve the user's current page. A
        // reconnect must never turn a deliberately blank page (or a Chrome
        // error page the user is inspecting) into a new navigation.
        log(`[attachSSE:${profileId}] synthetic browser is at ${currentUrl} — preserving current page`, "browser");
      }
      // else: user is actively browsing — leave them alone
    } catch { /* page may be closing — ignore */ }
  })();

  const nOpen = sessions.size;
  log(`[attachWS:${profileId}] WS attached — total open sessions=${nOpen}`, "browser");
  startHousekeepLoop(profileId);

  // The Replit proxy closes WebSocket connections that carry no application data
  // for ~4 s.  Static Chrome pages (challenge screens, idle IG pages) can go
  // completely silent for much longer than that, causing a constant 2–4 s
  // reconnect loop visible in the Replit preview (but not in the Windows
  // installer, which connects directly).
  // Send a WebSocket PING frame every 2 s.  This is the protocol-level keepalive
  // that Replit's proxy (and virtually every WS proxy) recognises.  A TEXT data
  // frame (the previous approach) is NOT counted as activity by some proxies that
  // only look at ping/pong for idle-timeout purposes.
  if ((session as any)._keepaliveInterval) clearInterval((session as any)._keepaliveInterval);
  (session as any)._keepaliveInterval = setInterval(() => {
    const s = sessions.get(profileId);
    if (!s?.ws || s.ws.readyState !== WebSocket.OPEN) {
      clearInterval((session as any)._keepaliveInterval);
      (session as any)._keepaliveInterval = null;
      return;
    }
    try { s.ws.ping(); } catch {}
  }, 2000);
}

// ── Auto-login trigger ─────────────────────────────────────────────────────────
// Called by the WS route immediately after attachWS. Waits 3.5 s for the initial
// navigation to settle, then checks if Chrome is sitting on the login page. If so,
// fires browserAutoLogin automatically so the user never has to click the toolbar
// button — the form is filled and submitted without any manual action.
// Guards: session must still exist, no login already in progress, page must be on
// the login URL (not just any Instagram page).
export function scheduleAutoLogin(
  profileId: number,
  username: string,
  password: string,
  twoFAKey: string,
): void {
  if (IS_ELECTRON_EB) {
    // In Electron mode the native window opens to the login page when no cookies
    // exist; we ask the ebManager to perform the login via its executeJavaScript
    // auto-login flow.  No need to check page URL — ebManager navigates itself.
    setTimeout(() => {
      if (!electronSessions.has(profileId)) return;
      log(`[autoLogin:${profileId}] Electron native EB: scheduling auto-login`, "browser");
      browserAutoLogin(profileId, username, password, twoFAKey)
        .then(result => sendLoginDone(profileId, result.ok, result.message))
        .catch(err  => sendLoginDone(profileId, false, String(err)));
    }, 3500);
    return;
  }
  setTimeout(() => {
    const s = sessions.get(profileId);
    if (!s || s.autoLoginInProgress) return;
    let url = "";
    try { url = s.page.url(); } catch { return; }
    if (!url.includes("instagram.com")) return;
    log(`[autoLogin:${profileId}] auto-trigger: Instagram page detected after initial navigation (${url.slice(0, 60)})`, "browser");
    browserAutoLogin(profileId, username, password, twoFAKey)
      .then(result => sendLoginDone(profileId, result.ok, result.message))
      .catch(err  => sendLoginDone(profileId, false, String(err)));
  }, 3500);
}

// ── CDP Screencast frame delivery ─────────────────────────────────────────────
// Chrome's Page.startScreencast API pushes JPEG frames from the compositor
// thread via a DEDICATED CDP session that is completely independent from the
// main page session used for user input (mouse.click, keyboard.type, evaluate).
//
// The old setInterval + page.screenshot() approach shared the main CDP session
// for both frames AND input. Because CDP is a serial message queue within a
// session, an in-flight screenshot (0–8 s when proxied) blocked every click and
// keystroke behind it. This was the root cause of browsers appearing "frozen"
// with 4+ EBs open: each had a screenshot in-flight, making every click wait
// up to 8 s for it to complete.
//
// With separate sessions Chrome processes them truly in parallel — a slow or
// large JPEG frame on the screencast session never delays an input command on
// the main session.
// Global serialization queue for Page.startScreencast calls.
// When multiple EBs open simultaneously, all their startScreencast calls would
// race to send CDP messages to Chrome at the same instant. Chrome uses a
// back-pressure protocol (sends frame → waits for ACK before next frame), so
// if Node's event loop is saturated processing 5+ simultaneous startScreencast
// round-trips, the ACKs for later frames arrive late → Chrome stalls → EB
// appears frozen until the user closes one and the loop drains.
// ── Manual challenge redirect follower ────────────────────────────────────────
// Chrome enforces a hard 20-redirect limit per navigation.  Instagram's
// update_risky_contactpoint challenge URL redirects to itself with a fresh
// challenge_context token on every hop — more than 20 times before resolving.
//
// Approach: follow the redirect chain entirely on the Node.js side (server-side
// HTTPS requests, no Chrome involvement) using the account's current IG cookies.
// Once we find the terminal URL (200 response), navigate Chrome directly to it
// with a single goto() — no redirect chain for Chrome to follow.
//
// Why server-side instead of CDP Fetch interception: after ERR_TOO_MANY_REDIRECTS,
// Chrome's internal state makes createCDPSession() hang indefinitely on the same
// page target, deadlocking the entire function.  Server-side HTTPS has no such
// issue.
type ProxyCfg = { host: string; port: number; user?: string; pass?: string };

// Proxy-aware HTTPS one-hop via HTTP CONNECT tunnel.
// Chrome already goes through the account proxy, so server-side hops must too —
// Instagram serves different (correct) responses when the IP matches the session.
function _httpGetOneHopViaProxy(
  url: string,
  headers: Record<string, string>,
  proxy: ProxyCfg,
): Promise<{ status: number; location?: string; setCookies: string[] }> {
  return new Promise((resolve, reject) => {
    let urlObj: URL;
    try { urlObj = new URL(url); } catch (e) { return reject(e); }

    const sock = net.connect(proxy.port, proxy.host);
    let connectBuf = "";
    let tunnelReady = false;

    sock.setTimeout(15_000, () => { sock.destroy(new Error("proxy CONNECT timeout")); });
    sock.on("error", reject);

    sock.on("connect", () => {
      const auth = proxy.user && proxy.pass
        ? `\r\nProxy-Authorization: Basic ${Buffer.from(`${proxy.user}:${proxy.pass}`).toString("base64")}`
        : "";
      sock.write(`CONNECT ${urlObj.hostname}:443 HTTP/1.1\r\nHost: ${urlObj.hostname}:443${auth}\r\n\r\n`);
    });

    sock.on("data", (chunk) => {
      if (tunnelReady) return;
      connectBuf += chunk.toString("ascii");
      const eoh = connectBuf.indexOf("\r\n\r\n");
      if (eoh < 0) return;
      const connectStatus = parseInt((connectBuf.split("\r\n")[0] ?? "").split(" ")[1] ?? "0");
      if (connectStatus !== 200) {
        sock.destroy();
        return reject(new Error(`proxy CONNECT rejected: ${connectStatus}`));
      }
      tunnelReady = true;
      sock.removeAllListeners("data");
      sock.removeAllListeners("error");

      const tlsSock = tls.connect({ socket: sock, servername: urlObj.hostname, rejectUnauthorized: false });
      tlsSock.on("error", reject);
      tlsSock.on("secureConnect", () => {
        const reqPath = urlObj.pathname + (urlObj.search || "");
        tlsSock.write([
          `GET ${reqPath} HTTP/1.1`,
          `Host: ${urlObj.hostname}`,
          ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
          "Accept-Encoding: identity",
          "Connection: close",
          "", "",
        ].join("\r\n"));

        let resBuf = "";
        let headersDone = false;
        const result = { status: 0, location: undefined as string | undefined, setCookies: [] as string[] };

        tlsSock.on("data", (c) => {
          if (headersDone) return;
          resBuf += c.toString("latin1");
          const eoh2 = resBuf.indexOf("\r\n\r\n");
          if (eoh2 < 0) return;
          headersDone = true;
          const hLines = resBuf.slice(0, eoh2).split("\r\n");
          result.status = parseInt((hLines[0] ?? "").split(" ")[1] ?? "0");
          for (let i = 1; i < hLines.length; i++) {
            const col = (hLines[i] ?? "").indexOf(":");
            if (col < 0) continue;
            const k = hLines[i]!.slice(0, col).toLowerCase().trim();
            const v = hLines[i]!.slice(col + 1).trim();
            if (k === "location") result.location = v;
            else if (k === "set-cookie") result.setCookies.push(v);
          }
          tlsSock.destroy();
          resolve(result);
        });
        tlsSock.on("end", () => { if (!headersDone) reject(new Error("TLS ended before headers")); });
        tlsSock.on("close", () => { if (headersDone) resolve(result); });
      });
    });
  });
}

function _httpGetOneHop(
  url: string,
  headers: Record<string, string>,
  proxy?: ProxyCfg,
): Promise<{ status: number; location?: string; setCookies: string[] }> {
  if (proxy) return _httpGetOneHopViaProxy(url, headers, proxy);
  return new Promise((resolve, reject) => {
    let urlObj: URL;
    try { urlObj = new URL(url); } catch (e) { return reject(e); }

    const req = https.request(
      {
        method: "GET",
        hostname: urlObj.hostname,
        port: 443,
        path: urlObj.pathname + urlObj.search,
        headers,
        rejectUnauthorized: false,
        // Instagram accumulates large Set-Cookie chains across many redirect
        // hops; 16 KB default overflows around hop 24.  128 KB gives plenty
        // of room for 80+ hops.
        maxHeaderSize: 131072,
      },
      (res) => {
        // Drain the body so the socket is released
        res.resume();
        const loc = Array.isArray(res.headers.location)
          ? res.headers.location[0]
          : res.headers.location;
        resolve({
          status: res.statusCode ?? 0,
          location: loc,
          setCookies: (res.headers["set-cookie"] as string[] | undefined) ?? [],
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(12_000, () => {
      req.destroy(new Error("_httpGetOneHop timed out"));
    });
    req.end();
  });
}


// ── In-Chrome hop-by-hop redirect follower ───────────────────────────────────
// Chrome enforces a hard limit of 20 consecutive redirects per navigation.
// Instagram's update_risky_contactpoint challenge can return chains longer than
// 20 hops before serving the 200 challenge page.  This function follows each
// hop AS A SEPARATE CHROME NAVIGATION, resetting the counter on every step:
//
//   page.goto(tokenX) → Chrome follows one hop → our _challengeRedirectInterceptor
//   intercepts the redirect request, aborts it, we page.goto(tokenX+1) → repeat.
//
// Because we use Chrome's own HTTP stack for each hop (same TLS fingerprint,
// same HTTP/2 SETTINGS frames, same sec-fetch-* headers as a real browser),
// Instagram cannot distinguish us from a human clicking through the chain.
// When Instagram finally returns 200, Chrome loads the actual challenge page.
async function followChallengeRedirectsInChrome(
  profileId: number,
  page: Page,
  startUrl: string,
  maxHops = 120,
): Promise<boolean> {
  const sc = sessions.get(profileId);
  if (!sc) return false;

  let hopCount = 0;
  let resolved = false;
  let nextHopUrl: string | null = null;

  // Wire into the existing _challengeRedirectInterceptor hook so the
  // page.on("request") handler (which is already armed for interception)
  // notifies us of each redirect URL and aborts the follow automatically.
  (sc as any)._challengeRedirectInterceptor = (capturedUrl: string) => {
    nextHopUrl = capturedUrl;
  };

  try {
    let currentUrl = startUrl;
    const deadline = Date.now() + maxHops * 4_000;

    while (hopCount <= maxHops && Date.now() < deadline) {
      nextHopUrl = null;

      // Navigate Chrome.  If Instagram 302s, the interceptor aborts the redirect
      // and sets nextHopUrl; goto() then rejects with ERR_ABORTED.
      // If Instagram 200s, goto() resolves and page.url() is the challenge page.
      await page
        .goto(currentUrl, { waitUntil: "domcontentloaded", timeout: 15_000 })
        .catch(() => {});

      // Brief pause — the interceptor callback fires async; let it settle.
      await new Promise<void>(r => setTimeout(r, 150));

      const finalUrl = page.url();

      if (
        !finalUrl.startsWith("chrome-error://") &&
        !finalUrl.startsWith("about:") &&
        finalUrl.includes("instagram.com")
      ) {
        log(
          `[challenge:${profileId}] in-Chrome hop ${hopCount}: loaded ${finalUrl.slice(0, 100)}`,
          "browser",
        );
        resolved = true;
        break;
      }

      if (!nextHopUrl) {
        log(
          `[challenge:${profileId}] in-Chrome hop ${hopCount}: no redirect captured — chain ended unexpectedly`,
          "browser",
        );
        break;
      }

      hopCount++;
      log(`[challenge:${profileId}] in-Chrome hop ${hopCount}: → ${nextHopUrl.slice(0, 100)}`, "browser");
      sc.challengeUrl = nextHopUrl;
      currentUrl = nextHopUrl;
    }

    if (hopCount > maxHops) {
      log(
        `[challenge:${profileId}] in-Chrome hop-follow: maxHops (${maxHops}) reached — chain is infinite`,
        "browser",
      );
    }
  } finally {
    delete (sc as any)._challengeRedirectInterceptor;
  }

  return resolved;
}


// ── Device-approval challenge handler ────────────────────────────────────────
// Poll for Instagram device-approval by navigating to the challenge URL every
// 5 seconds.  Between checks the EB shows a stable waiting page — giving the
// CDPSession screencast enough time to deliver frames so "Browser appears
// frozen" never fires.
//
// Why NOT the old 350 ms hop-by-hop approach:
//   The previous implementation called page.setContent() + page.goto() every
//   350 ms.  Chrome was perpetually mid-navigation, so the CDPSession never
//   delivered a complete frame — causing the EB to show "Browser appears
//   frozen" instead of any useful content.  Instagram's update_risky_
//   contactpoint URL always returns 302 until the user approves on their
//   phone, so the fast loop made no progress and only created visual chaos.
async function startApprovalPolling(profileId: number, page: Page): Promise<void> {
  const MAX_TIME_MS = 300_000;  // 5 minutes total
  const startMs = Date.now();
  let resolved = false;
  let checkCount = 0;

  log(`[challenge:${profileId}] URC: waiting for phone action (Dismiss or Approve) — polling for resolution`, "browser");
  sendStatus(profileId, `⚠ Open Instagram on your phone — if you see "We suspect automated behavior", tap Dismiss. If you see a login alert, tap Approve. This browser will update automatically once done.`);

  // Only start screencast if a viewer is actively watching — streaming JPEG frames
  // from about:blank to nobody burns Chrome renderer CPU on every open challenge
  // account simultaneously and contributes to event-loop saturation.
  {
    const sc0 = sessions.get(profileId);
    if (sc0?.ws?.readyState === WebSocket.OPEN) {
      await startScreencast(profileId).catch(() => {});
    }
  }

  // ── Stagger start to prevent N challenge accounts all polling at the same time ──
  // If multiple accounts hit URC challenge together (e.g. on app startup) they all
  // arrive here within seconds of each other.  Without a stagger every 30-second
  // poll fires simultaneously, creating a burst of 20+ CDP events per account
  // all at once.  A per-account random offset (0–20 s) spreads them out.
  const staggerMs = (profileId % 20) * 1_000 + Math.floor(Math.random() * 5_000);
  if (staggerMs > 0) {
    await new Promise<void>(r => setTimeout(r, staggerMs));
  }

  try {
    while (Date.now() - startMs < MAX_TIME_MS) {
      const sc = sessions.get(profileId);
      if (!sc || !(sc as any)._approvalPolling) {
        log(`[challenge:${profileId}] approval polling cancelled`, "browser");
        break;
      }

      checkCount++;
      const checkUrl = sessions.get(profileId)?.challengeUrl ?? "";
      if (!checkUrl?.includes("instagram.com")) break;

      log(`[challenge:${profileId}] approval check #${checkCount} — navigating Chrome to latest token`, "browser");

      // Navigate to the latest challenge URL.
      // Each call lets Chrome follow up to 20 more hops through its proxy:
      //   • Chain still unresolved → ERR_TOO_MANY_REDIRECTS → requestfailed
      //     handler updates sc.challengeUrl to the freshest token → retry
      //   • Chain resolved (ABD page) → Chrome lands on the challenge page
      //   • Device approved → Chrome lands on instagram.com feed
      // page.goto() itself blocks for the full navigation (4–6 s per batch),
      // so no explicit sleep is needed — the loop rate is self-throttled.
      await page
        .goto(checkUrl, { waitUntil: "domcontentloaded", timeout: 20_000 })
        .catch(() => {});

      const finalUrl = page.url();
      // Only chrome-error:// and about: mean Chrome truly couldn't load anything.
      // Any instagram.com URL (including update_risky_contactpoint with a 200)
      // means the page rendered — show it immediately.
      const onChromeError =
        finalUrl.startsWith("chrome-error://") ||
        finalUrl.startsWith("about:");

      if (!onChromeError && finalUrl.includes("instagram.com")) {
        const isChallengePage =
          finalUrl.includes("update_risky_contactpoint") ||
          finalUrl.includes("/challenge/");
        log(
          `[challenge:${profileId}] Chrome loaded: ${finalUrl.slice(0, 120)} — ${isChallengePage ? "challenge page rendered" : "device-approval confirmed"}`,
          "browser",
        );
        sendStatus(
          profileId,
          isChallengePage
            ? `⚠ Instagram verification required. Complete the check shown in the browser window.`
            : `✓ Device approved — browser loading Instagram.`,
        );
        resolved = true;
        const sc2 = sessions.get(profileId);
        if (sc2) {
          (sc2 as any)._approvalPolling = false;
          sc2.navProtectedUntil = Date.now() + 30_000;
        }
        await startScreencast(profileId).catch(() => {});
        break;
      }

      // ── Still on chrome-error — wait before retrying ─────────────────────
      // update_risky_contactpoint 302s to a new challenge_context token on
      // every hop. Chrome follows up to 20 hops then throws ERR_TOO_MANY_REDIRECTS
      // in < 1 second. Without a sleep here the loop hammers at ~3 req/s per
      // account, causing continuous CPU and network load.
      // The user needs to act on their phone — polling every 30 s is plenty.
      // Only restart screencast if a viewer is now watching (avoids streaming
      // about:blank JPEG frames to nobody and wasting Chrome renderer CPU).
      const scMid = sessions.get(profileId);
      if (scMid?.ws?.readyState === WebSocket.OPEN) {
        await startScreencast(profileId).catch(() => {});
      }
      log(`[challenge:${profileId}] still on chrome-error — waiting 30 s before next check`, "browser");
      await new Promise<void>(r => setTimeout(r, 30_000));
    }
  } finally {
    const scFinal = sessions.get(profileId);
    if (scFinal) delete (scFinal as any)._challengeRedirectInterceptor;
  }

  if (!resolved) {
    const sc2 = sessions.get(profileId);
    if (sc2) {
      (sc2 as any)._approvalPolling = false;
      sc2.navProtectedUntil = Date.now() + 3_600_000;
    }
    log(`[challenge:${profileId}] device-approval timed out after ${checkCount} checks`, "browser");
    sendStatus(profileId, `⚠ Verification timed out — no approval in 5 minutes. Press Clear EB Session and try again.`);
  }
}

// Navigates Chrome to about:blank (escaping chrome-error://) then injects a
// visible HTML page telling the user about the Instagram verification requirement.
// This replaces the blank/white screen that appeared when Chrome was parked on
// chrome-error:// after ERR_TOO_MANY_REDIRECTS.
async function injectChallengePage(page: Page, challengeUrl: string): Promise<void> {
  try {
    await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 5_000 }).catch(() => {});
    const safeUrl = challengeUrl.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    await page.setContent(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Instagram Verification Required</title></head>
<body style="margin:0;padding:32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#0a0a0a;color:#e0e0e0">
  <div style="max-width:600px;margin:0 auto">
    <div style="font-size:48px;margin-bottom:16px">⚠️</div>
    <h1 style="color:#f5a623;font-size:22px;margin:0 0 12px">Instagram Verification Required</h1>
    <p style="color:#aaa;line-height:1.6;margin:0 0 24px">
      Instagram has placed a security check on this account.<br>
      Open the link below in your own browser, complete the verification,
      then click <strong style="color:#fff">Clear EB Session</strong> in Equinox to reset and log back in.
    </p>
    <div style="background:#1a1a1a;border:1px solid #333;border-radius:8px;padding:16px;word-break:break-all;font-size:13px;color:#60a5fa">
      ${safeUrl}
    </div>
  </div>
</body>
</html>`, { waitUntil: "domcontentloaded" });
  } catch { /* non-fatal — Chrome may be closing */ }
}

async function followChallengeRedirects(
  profileId: number,
  page: Page,
  startUrl: string,
  proxy?: ProxyCfg,
  maxHops = 80,
): Promise<boolean> {
  const MAX_HOPS = maxHops;

  try {
    // Grab all current IG cookies from Chrome for this account
    const rawCookies = await page
      .cookies("https://www.instagram.com")
      .catch(() => [] as any[]);

    // Build cookie string and a mutable cookie map so Set-Cookie headers
    // from each hop are accumulated and forwarded to the next hop.
    const cookieMap = new Map<string, string>();
    for (const c of rawCookies as any[]) {
      cookieMap.set(c.name, c.value);
    }

    // Use the account's actual EB user-agent (never a hardcoded generic string).
    const sessionUA = sessions.get(profileId)?.userAgent ?? "";
    // Accept-Language must match the proxy's exit country — these hops go straight
    // to instagram.com over the account's proxy, so a stale en-US default here
    // creates the same locale/IP contradiction the API-header fix addressed.
    let hopAcceptLang = "en-US,en;q=0.9";
    if (proxy?.host) {
      try {
        const geo = await resolveProxyGeo(proxy.host, proxy.port, proxy.user, proxy.pass);
        if (geo.countryCode) hopAcceptLang = localeToAcceptLanguage(countryToIgLocale(geo.countryCode));
      } catch { /* non-fatal — keep default */ }
    }
    const makeHeaders = (): Record<string, string> => ({
      Cookie: [...cookieMap.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
      "User-Agent": sessionUA,
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
      "Accept-Language": hopAcceptLang,
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      "X-IG-App-ID": "936619743392459",
    });

    let currentUrl = startUrl;

    for (let hop = 1; hop <= MAX_HOPS; hop++) {
      const result = await _httpGetOneHop(currentUrl, makeHeaders(), proxy);

      // Accumulate any Set-Cookie headers for subsequent hops
      for (const sc of result.setCookies) {
        const eqIdx = sc.indexOf("=");
        if (eqIdx === -1) continue;
        const name = sc.slice(0, eqIdx).trim();
        const rest = sc.slice(eqIdx + 1);
        const val = rest.split(";")[0].trim();
        if (name) cookieMap.set(name, val);
      }

      log(
        `[challenge:${profileId}] server hop ${hop}: HTTP ${result.status} → ${(result.location ?? "").slice(0, 100)}`,
        "browser",
      );

      if (result.status >= 200 && result.status < 300) {
        // Found the final page.
        // CRITICAL: sync all cookies accumulated across server-side hops back into
        // Chrome.  Instagram issues new Set-Cookie headers on every redirect hop
        // (fresh challenge_context tokens, updated session state, etc.).  Without
        // syncing, Chrome navigates with stale cookies → Instagram sees a different
        // session → issues a brand-new 20-hop chain → ERR_TOO_MANY_REDIRECTS again.
        // Syncing first gives Chrome the exact same cookie state the server had
        // when it received the 200, so Chrome also gets a 200 (or far fewer hops).
        const cookiesToSet = [...cookieMap.entries()]
          .filter(([, v]) => v !== "")
          .map(([name, value]) => ({
            name,
            value,
            domain: ".instagram.com",
            path: "/",
          }));
        if (cookiesToSet.length > 0) {
          await page.setCookie(...(cookiesToSet as any[])).catch(() => {});
          log(
            `[challenge:${profileId}] synced ${cookiesToSet.length} accumulated cookies back to Chrome`,
            "browser",
          );
        }
        log(
          `[challenge:${profileId}] chain resolved in ${hop} hops — navigating Chrome to: ${currentUrl.slice(0, 100)}`,
          "browser",
        );
        await page
          .goto(currentUrl, { waitUntil: "domcontentloaded", timeout: 20_000 })
          .catch(() => {});
        // If Chrome still landed on chrome-error (synced cookies weren't enough),
        // treat as unresolved so the caller can fall back to polling.
        if (page.url().startsWith("chrome-error://")) {
          log(`[challenge:${profileId}] Chrome still on chrome-error after synced goto — treating as unresolved`, "browser");
          return false;
        }
        return true;
      }

      if (result.status >= 300 && result.status < 400 && result.location) {
        currentUrl = result.location.startsWith("http")
          ? result.location
          : `https://www.instagram.com${result.location}`;
        continue;
      }

      log(
        `[challenge:${profileId}] unexpected status ${result.status} on hop ${hop} — giving up`,
        "browser",
      );
      return false;
    }

    log(
      `[challenge:${profileId}] chain did not resolve in ${MAX_HOPS} hops — may be truly infinite`,
      "browser",
    );
    return false;
  } catch (err) {
    log(`[challenge:${profileId}] followChallengeRedirects error: ${err}`, "browser");
    return false;
  }
}

// Serializing startScreencast calls (one at a time, with the event loop free
// between them) prevents this starvation without any user-visible delay
// (each startScreencast takes ~10–50 ms in practice).
let _screencastStartQueue: Promise<void> = Promise.resolve();
const pausedScreencastProfiles = new Set<number>();

function startScreencast(profileId: number, _retry = 0): Promise<void> {
  if (pausedScreencastProfiles.has(profileId)) return Promise.resolve();
  // Chain onto the global queue so concurrent calls from multiple EBs opening at
  // the same time run ONE AT A TIME.  Without this, simultaneous createCDPSession()
  // calls from N EBs flood the Puppeteer WebSocket protocol queue and Chrome stalls.
  const run = _screencastStartQueue
    .catch(() => {})                          // never let a prior failure block the queue
    .then(() => _doStartScreencast(profileId, _retry));
  _screencastStartQueue = run.catch(() => {});
  return run;
}

async function _doStartScreencast(profileId: number, _retry = 0): Promise<void> {
  if (pausedScreencastProfiles.has(profileId)) return;
  const session = sessions.get(profileId);
  if (!session || !session.ws || session.ws.readyState !== WebSocket.OPEN) return;

  const nSessions = sessions.size;
  log(`[screencast:${profileId}] startScreencast called — sessions=${nSessions}`, "browser");

  // Stop any previously running screencast session first
  await stopScreencast(profileId);
  if (pausedScreencastProfiles.has(profileId)) return;

  // Re-check WS after the async stopScreencast — it may have closed during the await.
  if (!session.ws || session.ws.readyState !== WebSocket.OPEN) {
    log(`[screencast:${profileId}] WS closed during stopScreencast — aborting`, "browser");
    return;
  }

  let cdp: any;
  const t0 = Date.now();
  try {
    // 20 s timeout: with 5+ Chrome instances the Puppeteer protocol queue can back
    // up, making createCDPSession hang for the full 30 s default. Failing fast
    // lets the retry path kick in sooner instead of stacking up hung calls.
    cdp = await Promise.race([
      (session.page as any).createCDPSession(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("createCDPSession timeout (20 s)")), 20000)),
    ]);
    log(`[screencast:${profileId}] createCDPSession OK (${Date.now() - t0}ms) — sessions=${nSessions}`, "browser");
  } catch (e: any) {
    log(`[screencast:${profileId}] createCDPSession FAILED after ${Date.now() - t0}ms (attempt ${_retry + 1}/4): ${e?.message}`, "browser");
    // Schedule a retry so the 5th+ EB doesn't get permanently stuck on "Loading…".
    // Without a retry there is no watchdog (screencastStartedAt was never set) and
    // waitingFirstFrame stays true until the 45 s fallback timeout fires.
    if (_retry < 3) {
      const retryDelay = [4000, 7000, 12000][_retry] ?? 12000;
      const sRetry = sessions.get(profileId);
      if (sRetry?.ws && sRetry.ws.readyState === WebSocket.OPEN) {
        log(`[screencast:${profileId}] scheduling retry #${_retry + 2} in ${retryDelay}ms`, "browser");
        setTimeout(() => startScreencast(profileId, _retry + 1).catch(() => {}), retryDelay);
      }
    }
    return;
  }
  if (pausedScreencastProfiles.has(profileId)) {
    await cdp.detach().catch(() => {});
    return;
  }
  session.screencastCdp = cdp;

  // Adaptive JPEG quality only — resolution always stays at 1280×760.
  // Dropping maxWidth/maxHeight caused Chrome to send 720×430 frames that were
  // then stretched back to 1280×760 on the canvas, making the EB look blurry.
  // Quality reduction is enough to save bandwidth; resolution must stay full.
  const quality  = nSessions <= 1 ? 65 : nSessions <= 2 ? 55 : 45;
  const maxWidth = 1280;
  const maxHeight = 760;
  // everyNthFrame MUST stay at 1.
  // Chrome uses software compositing (--disable-gpu). In software mode Chrome
  // only generates compositor frames when page content changes — a static page
  // may produce just 1 frame at startup. If nth>1, Chrome must accumulate N
  // frames before sending the first screencast frame; on an idle page it never
  // reaches N → no frame ever arrives → watchdog loops forever.
  // Steady-state load is controlled by the serialization queue below and the
  // back-pressure protocol (Chrome only sends the next frame after Node ACKs
  // the previous one — so there is at most 1 in-flight frame per session).
  const nthFrame = 1;

  // CRITICAL: Register the frame handler BEFORE sending Page.startScreencast.
  // Chrome's screencast uses a back-pressure protocol — it sends the first frame
  // immediately upon receiving startScreencast and will NOT send another until it
  // receives a Page.screencastFrameAck. If the handler is registered AFTER the
  // await, the very first frame arrives before the listener is active, the ACK is
  // never sent, and Chrome stalls permanently. This is the root cause of the
  // 4th+ EB "Loading…" hang — system load delays event-loop execution just long
  // enough for Chrome's first frame to slip through before cdp.on() runs.
  let firstFrameLogged = false;
  cdp.on("Page.screencastFrame", (params: any) => {
    // ── Back-pressure rate control ─────────────────────────────────────────
    // Chrome will not send the next frame until it receives the ACK for this one.
    // Delaying the ACK caps Chrome's compositor frame rate at the source.
    //
    // ACK delay is computed from the number of sessions that currently have
    // BOTH a live WS connection AND an active screencast (not just any session)
    // so background sessions without a viewer don't artificially inflate the delay.
    // Jitter (0–80 ms random) desynchronises sessions so their frames don't arrive
    // simultaneously and create a burst that saturates the Node.js event loop.
    //
    // Idle throttle: when no user input has occurred for >3 s the browser is just
    // sitting there — Chrome still encodes and sends frames at the full rate, which
    // pegs CPU on Windows (software compositor encodes 1280×760 JPEGs continuously).
    // Ramping the ACK delay up as the session goes idle cuts CPU dramatically:
    //
    //   active  (< 3 s since last input)  → base 100 ms → ~10 fps
    //   idle    (3–30 s since last input) → base 500 ms → ~2 fps
    //   dormant (> 30 s since last input) → base 2000 ms → ~0.5 fps
    //
    // The idle ramp resets the moment the user touches the browser again
    // (markActive() updates lastActivityAt on every mouse/keyboard event), so
    // responsiveness is instant — the next frame ACK goes out at the active rate.
    const nActive = [...sessions.values()].filter(
      sv => sv.screencastCdp !== null && sv.ws?.readyState === WebSocket.OPEN,
    ).length;
    const sessionNow = sessions.get(profileId);
    // Macro input bypasses the manual input handler's activity stamp. Keep its
    // preview at the active rate so render progress is not hidden by idle ACKs.
    const macroActive = activeGoogleChromeDmRuns.has(profileId);
    const idleMs = macroActive ? 0 : sessionNow ? Date.now() - sessionNow.lastActivityAt : 0;
    const idleBase = idleMs < 3_000 ? 0 : idleMs < 30_000 ? 1500 : 5000;
    const jitter = Math.floor(Math.random() * 80);
    const ackDelayMs = Math.max(100, nActive * 100) + idleBase + jitter;
    const capturedCdp = cdp;
    const capturedSessionId = params.sessionId;
    setTimeout(() => {
      capturedCdp.send("Page.screencastFrameAck", { sessionId: capturedSessionId }).catch(() => {});
    }, ackDelayMs);

    const s = sessions.get(profileId);
    // Always update the timestamp even when no WS client — the crash detector
    // uses this to know Chrome is alive.
    const now = Date.now();
    if (s) s.lastScreencastFrameAt = now;

    if (!s?.ws || s.ws.readyState !== WebSocket.OPEN) return;

    // ── Drop frame if one is already pending decode ────────────────────────
    // setImmediate defers the decode+send below to the next event loop iteration.
    // If another frame arrives before that tick fires (e.g. under burst load),
    // skip it entirely. This prevents a pile-up of base64 decodes on the event
    // loop that would block Express from processing API requests.
    if (s.framePending) return;
    s.framePending = true;

    // ── Defer decode + send to next event loop tick ────────────────────────
    // Buffer.from(base64) and ws.send() are synchronous and can block the event
    // loop for ~1–3 ms per frame. Deferring via setImmediate lets Express (and
    // any other pending IO callbacks) run between frames from different sessions,
    // preventing the "whole app freezes" symptom when 3+ EBs are streaming.
    setImmediate(() => {
      const sNow = sessions.get(profileId);
      if (!sNow) { s.framePending = false; return; }
      sNow.framePending = false;

      if (!sNow.ws || sNow.ws.readyState !== WebSocket.OPEN) return;

      // Decode base64 JPEG once on the server and send as a raw binary WebSocket
      // frame. The client uses binaryType="blob" + createImageBitmap() for
      // off-thread JPEG decode + requestAnimationFrame for compositing.
      const jpegBuf = Buffer.from(params.data, "base64");

      if (!firstFrameLogged) {
        firstFrameLogged = true;
        log(`[screencast:${profileId}] first frame received (${jpegBuf.length} bytes)`, "browser");
      }

      sNow.ws.send(jpegBuf);

      // URL changes are still sent as a small JSON text frame (rare, cheap).
      let currentUrl = sNow.lastUrl;
      try { currentUrl = sNow.page.url(); } catch {}
      if (currentUrl && currentUrl !== "about:blank" && currentUrl !== sNow.lastUrl) {
        sNow.lastUrl = currentUrl;
        wsWrite(sNow.ws, { type: "urlChange", url: currentUrl });
      }
    });
  });

  // This function is already serialized by startScreencast(). Waiting on
  // _screencastStartQueue here would include this invocation itself and
  // deadlock until the queue timeout.
  let startOk = true;
  const sNow = sessions.get(profileId);
  if (!sNow?.ws || sNow.ws.readyState !== WebSocket.OPEN) return;
  const t1 = Date.now();
  try {
    // Keep the explicit timeout so one unhealthy Chromium instance cannot
    // block the shared queue indefinitely.
    await Promise.race([
      cdp.send("Page.startScreencast", {
        format: "jpeg",
        quality,
        maxWidth,
        maxHeight,
        everyNthFrame: nthFrame,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Page.startScreencast timeout (10 s)")), 10000)
      ),
    ]);
    log(`[screencast:${profileId}] Page.startScreencast ACKed in ${Date.now() - t1}ms (quality=${quality} nth=${nthFrame} sessions=${nSessions})`, "browser");
  } catch (e: any) {
    log(`[screencast:${profileId}] Page.startScreencast FAILED: ${e?.message}`, "browser");
    try { await Promise.race([cdp.detach(), new Promise(r => setTimeout(r, 3000))]); } catch {}
    sNow.screencastCdp = null;
    startOk = false;
  }
  if (!startOk) return;

  // Record when this screencast started — the watchdog below uses this to detect
  // a stalled compositor (Chrome acknowledged startScreencast but never sent a frame).
  session.screencastStartedAt = Date.now();

  // Notify the client that the screencast pipeline is confirmed active.
  // This lets the frontend clear its "Loading…" overlay immediately rather than
  // waiting up to 45 s for the first real-content frame to arrive.
  // The WS may not be open yet on the very first attach (race between Chrome
  // launch and the WS upgrade completing).  Retry once after 1.5 s to cover
  // the gap — the second attempt clears the overlay for the normal startup path.
  const trySendScreencastStarted = () => {
    const s2 = sessions.get(profileId);
    if (s2?.ws && s2.ws.readyState === WebSocket.OPEN) {
      log(`[screencast:${profileId}] sending screencast_started to client`, "browser");
      wsWrite(s2.ws, { type: "screencast_started" });
      return true;
    }
    return false;
  };
  if (!trySendScreencastStarted()) {
    log(`[screencast:${profileId}] WS not open — will retry screencast_started in 1.5 s`, "browser");
    setTimeout(trySendScreencastStarted, 1500);
  }

  // ── One-shot screenshot seed ──────────────────────────────────────────────────
  // Chrome's screencast uses a back-pressure protocol: it sends a frame and waits
  // for the ACK before sending the next one. When reconnecting to an existing
  // session where the page is already rendered (e.g. a challenge page), Chrome
  // may take several seconds to deliver the first screencast frame — and if the
  // page is static (no animations, no DOM changes), it might never send one at all.
  // Fix: capture a one-shot screenshot immediately after startScreencast confirms
  // active, and push it as an initial binary frame. The screencast then takes over
  // for subsequent frames. Also push the current URL so the address bar is correct.
  Promise.resolve().then(async () => {
    try {
      if (pausedScreencastProfiles.has(profileId)) return;
      const sShot = sessions.get(profileId);
      if (!sShot?.ws || sShot.ws.readyState !== WebSocket.OPEN) return;
      const pageUrl = (() => { try { return sShot.page.url(); } catch { return ""; } })();
      // Push current URL immediately so the address bar shows the real URL
      if (pageUrl && pageUrl !== "about:blank" && pageUrl !== "about:newtab" && pageUrl !== sShot.lastUrl) {
        sShot.lastUrl = pageUrl;
        wsWrite(sShot.ws, { type: "urlChange", url: pageUrl });
      }
      // Capture and push a screenshot to seed the canvas
      const buf = await Promise.race([
        sShot.page.screenshot({ type: "jpeg", quality: 75 }) as Promise<Buffer | Uint8Array>,
        new Promise<null>(r => setTimeout(() => r(null), 5000)),
      ]);
      if (!buf) return;
      const sNow2 = sessions.get(profileId);
      if (sNow2?.ws && sNow2.ws.readyState === WebSocket.OPEN) {
        sNow2.ws.send(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
      }
    } catch {}
  });

  // ── Watchdog: auto-restart if Chrome never delivers a first frame ────────────
  // Under heavy CPU load (5+ simultaneous EBs), Chrome's software compositor can
  // stall and not produce any screencast frames even though Page.startScreencast
  // was acknowledged. The watchdog fires 8 s after start; if no frame has arrived
  // since the screencast started, it stops and restarts the screencast.
  const watchdogStartedAt = session.screencastStartedAt;
  setTimeout(() => {
    const s = sessions.get(profileId);
    // Only act if this is still the same screencast (not replaced by a later call)
    if (!s || s.screencastCdp !== cdp) return;
    if (s.lastScreencastFrameAt >= watchdogStartedAt) return; // frame arrived — all good
    log(`[screencast:${profileId}] watchdog: no frame in 8 s — restarting screencast`, "browser");
    stopScreencast(profileId).catch(() => {}).finally(() => {
      startScreencast(profileId).catch(() => {});
    });
  }, 8000);
}

async function stopScreencast(profileId: number): Promise<void> {
  const session = sessions.get(profileId);
  if (!session?.screencastCdp) return;
  const cdp = session.screencastCdp;
  session.screencastCdp = null;
  // Both CDP calls must have explicit timeouts — without them, a hung Chrome
  // process (dead proxy, crashed renderer) causes stopScreencast to hang forever,
  // which blocks startScreencast (called first) and then the global queue.
  const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
    Promise.race([p, new Promise<undefined>(r => setTimeout(r, ms))]);
  try { await withTimeout(cdp.send("Page.stopScreencast"), 5000); } catch {}
  try { await withTimeout(cdp.detach(), 5000); } catch {}
}

// ── Lightweight housekeeping loop ─────────────────────────────────────────────
// Handles cookie save, popup dismissal, WS keep-alive ping, and error-page
// recovery — all on a slow 5-second tick. No screenshots taken here.
function startHousekeepLoop(profileId: number): void {
  const session = sessions.get(profileId);
  if (!session) return;
  const isDeviceBrowser = profileId >= 1_000_000;

  if (session.housekeepLoop) { clearInterval(session.housekeepLoop); session.housekeepLoop = null; }

  let cookieSaveTick    = 0; // increments every 5s; save at 12 (=60s)
  let popupCheckTick    = 0; // increments every 5s; dismiss at 2 (=10s)
  let bannerCheckTick   = 0; // increments every 5s; dismiss cookie banner at 2 (=10s)
  let keepAliveTick     = 0; // increments every 5s; ping at 3 (=15s)
  let errorRecoveryTick = 0; // increments every 5s; check at 2 (=10s)

  session.housekeepLoop = setInterval(async () => {
    const s = sessions.get(profileId);
    if (!s || !s.ws || s.ws.readyState !== WebSocket.OPEN) {
      if (s?.housekeepLoop) { clearInterval(s.housekeepLoop); s.housekeepLoop = null; }
      return;
    }

    // ── WS keep-alive ──────────────────────────────────────────────────────
    keepAliveTick++;
    if (keepAliveTick >= 3) {
      keepAliveTick = 0;
      try { s.ws.ping(); } catch {}
    }

    // ── Cookie banner dismissal ────────────────────────────────────────────
    // Fires every 10 s while the EB is open. Instagram renders the consent
    // dialog asynchronously — the framenavigated handler may fire before it
    // appears. The real Puppeteer click inside dismissCookieBanner() is safe
    // to call even when no banner is visible (noop if nothing matches).
    bannerCheckTick++;
    if (!isDeviceBrowser && bannerCheckTick >= 2) {
      bannerCheckTick = 0;
      dismissCookieBanner(s.page).catch(() => {});
    }

    // ── Popup dismissal ────────────────────────────────────────────────────
    popupCheckTick++;
    if (!isDeviceBrowser && popupCheckTick >= 2) {
      popupCheckTick = 0;
      dismissInstagramPopups(s.page).catch(() => {});
    }

    // ── Cookie save ────────────────────────────────────────────────────────
    cookieSaveTick++;
    if (!isDeviceBrowser && cookieSaveTick >= 12) {
      cookieSaveTick = 0;
      saveCookies(profileId, s.page).catch(() => {});
    }

    // ── Error-page recovery + challenge URL scan ───────────────────────────
    // Checks the current page URL on every other tick (every 10 s).
    // 1. If Chrome landed on chrome-error:// / about:blank, navigate back to login.
    // 2. If Chrome is on an Instagram challenge page that arrived via a 200 (not
    //    a 3xx redirect) — e.g. the user manually navigated to confirm_email —
    //    classify it and write the accountStatus to DB so the account card updates.
    errorRecoveryTick++;
    if (!isDeviceBrowser && errorRecoveryTick >= 2) {
      errorRecoveryTick = 0;
      if (!s.autoLoginInProgress && Date.now() > (s.navProtectedUntil ?? 0)) {
        let url = "";
        try { url = s.page.url(); } catch {}
        const isErrorPage = url.startsWith("chrome-error://") || url === "about:blank" || url === "about:newtab";
        if (isErrorPage) {
          const msSinceLogin = s.lastLoginSuccessAt ? Date.now() - s.lastLoginSuccessAt : Infinity;
          if (msSinceLogin > 90000) {
            if (s.challengeUrl) {
              // The challenge URL loops indefinitely in Chrome — never navigate back
              // to Instagram.  BUT chrome-error:// sends no screencast frames after
              // the first one, which triggers the "Browser appears frozen" overlay.
              // Parking on about:blank keeps the screencast alive without triggering
              // the challenge redirect loop again.
              // Chrome stays on chrome-error; the keepalive block below restarts
              // the screencast every 50 s so the frozen overlay never fires.
              log(`[housekeep:${profileId}] challenge account on error/blank page — leaving parked`, "browser");
            } else {
              log(`[housekeep:${profileId}] error page detected (${url.slice(0, 60)}) — recovering to login (cookies preserved)`, "browser");
              s.navProtectedUntil = Date.now() + 20000;
              s.page.goto("https://www.instagram.com/accounts/login/", {
                waitUntil: "domcontentloaded", timeout: 25000,
              }).catch(() => null);
            }
          }
        } else if (url) {
          // ── Consent challenge error page — navigate back to instagram.com ─────
          // When browserAutoLogin completed but left the EB parked on the consent
          // challenge error page, navigate away so the window isn't stuck there.
          // This mirrors what happens on mobile when "Try another way" navigates
          // away from the device-approval screen.
          const isConsentChallengeParked =
            url.includes("/consent/") &&
            (url.includes("user_cookie_choice") || url.includes("_ocig_challenge"));
          if (isConsentChallengeParked) {
            log(`[housekeep:${profileId}] EB parked on consent challenge error page — recovering to instagram.com`, "browser");
            sendStatus(profileId, "Browser is on a consent challenge page — navigating to instagram.com…");
            s.navProtectedUntil = Date.now() + 20000;
            s.page.goto("https://www.instagram.com/", {
              waitUntil: "domcontentloaded", timeout: 20000,
            }).catch(() => null);
          } else if (!s.challengeUrl) {
            // Scan for challenge pages that were reached without a redirect
            // (e.g. confirm_email arriving as a 200, or the user pasting a URL).
            const detectedStatus = classifyEbChallengeUrl(url);
            if (detectedStatus) {
              s.challengeUrl = url;
              log(`[housekeep:${profileId}] challenge page detected via URL scan (${detectedStatus}): ${url.slice(0, 100)}`, "browser");
              sendStatus(profileId, `⚠ Instagram security check required on this account.`);
              storage.updateProfile(profileId, { accountStatus: detectedStatus }).catch(() => {});
            }
          }
        }
      }
    }

    // ── Challenge-account screencast keepalive ─────────────────────────────
    // chrome-error:// sends one frame on startup then goes silent.  For accounts
    // parked there because of an Instagram challenge, we restart the screencast
    // every 50 s so Chrome delivers a fresh frame.  This resets the client's
    // stale-frame timer (60 s threshold) before it can fire the "Browser appears
    // frozen" overlay — no navigation needed, WS stays stable.
    if (!isDeviceBrowser && s.challengeUrl && s.screencastCdp) {
      const silentMsKeepalive = Date.now() - s.lastScreencastFrameAt;
      if (silentMsKeepalive > 50000) {
        log(`[housekeep:${profileId}] challenge keepalive — restarting screencast (silent ${Math.round(silentMsKeepalive / 1000)}s)`, "browser");
        stopScreencast(profileId).catch(() => {}).finally(() => {
          startScreencast(profileId).catch(() => {});
        });
      }
    }

    // ── Crash detector ─────────────────────────────────────────────────────
    // Frame-silence heuristics are unreliable — Chrome stops pushing frames
    // the moment a page is fully static (nothing changed on screen), so any
    // threshold based on frame silence alone will fire whenever the user is
    // reading a static page.
    //
    // We use an active ping via the MAIN Puppeteer page session (page.evaluate).
    // IMPORTANT: do NOT ping via screencastCdp — under heavy load, queued
    // screencastFrameAck calls back up in that CDP session, making it appear
    // unresponsive even when Chrome itself is perfectly fine. Using the main
    // page session gives a true health check that is fully independent of the
    // screencast pipeline.
    //
    // If the ping confirms Chrome is alive but frames are still silent, that
    // means the screencast CDPSession has stalled — restart only the screencast,
    // not the whole browser. Only kill the session if Chrome itself is dead.
    //
    // TWO recovery paths:
    //
    //   PATH A — Active-freeze: user has clicked/typed within the last 30 s but
    //   no frame arrived in 20 s.  A click always triggers a compositor frame,
    //   so 20 s of silence after activity = screencast CDPSession stalled.
    //   Restart the screencast immediately, no ping needed.
    //
    //   PATH B — Idle crash: user was active 30–120 s ago and no frame for 30 s.
    //   Ping Chrome to confirm it is alive.  If alive → stalled screencast →
    //   restart screencast.  If dead → close session.
    if (s.screencastCdp && !(s as any)._crashPingInProgress) {
      const idleMs   = Date.now() - s.lastActivityAt;
      const silentMs = Date.now() - s.lastScreencastFrameAt;

      // PATH A: active-freeze — user is clicking but screencast stalled
      if (idleMs < 30000 && silentMs > 20000
          && !s.autoLoginInProgress && Date.now() > (s.navProtectedUntil ?? 0)
          && !s.challengeUrl && !(s as any)._screencastRestartInProgress) {
        (s as any)._screencastRestartInProgress = true;
        log(`[housekeep:${profileId}] active-freeze: last input ${idleMs}ms ago, no frame for ${silentMs}ms — restarting screencast`, "browser");
        stopScreencast(profileId).catch(() => {}).finally(() => {
          (s as any)._screencastRestartInProgress = false;
          const sAfter = sessions.get(profileId);
          if (sAfter?.ws?.readyState === WebSocket.OPEN) {
            startScreencast(profileId).catch(() => {});
          }
        });
      }

      // PATH B: idle crash check
      if (idleMs > 30000 && idleMs < 120000 && silentMs > 30000
          && !s.autoLoginInProgress && Date.now() > (s.navProtectedUntil ?? 0)
          && !s.challengeUrl) {
        (s as any)._crashPingInProgress = true;
        // Ping via the main page session — completely independent of screencastCdp.
        // Use 15 s timeout: with 4+ Chrome instances the Node.js event loop is busy
        // processing ~100+ CDP frames/s, so page.evaluate() can wait >5 s for a
        // slot even when Chrome itself is perfectly healthy. 5 s caused frequent
        // false-positive "Retry" triggers on otherwise fine sessions.
        const pingStart = Date.now();
        const nAtPing = sessions.size;
        log(`[housekeep:${profileId}] crash-ping starting (idleMs=${idleMs} silentMs=${silentMs} sessions=${nAtPing})`, "browser");
        Promise.race([
          s.page.evaluate(() => 1).then(() => true),
          new Promise<boolean>(r => setTimeout(() => r(false), 15000)),
        ]).then(alive => {
          const pingMs = Date.now() - pingStart;
          (s as any)._crashPingInProgress = false;
          const sNow = sessions.get(profileId);
          if (!sNow || !sNow.ws || sNow.ws.readyState !== WebSocket.OPEN) return;
          if (!alive) {
            // Ping timed out. Before killing, check if this could be an event-loop
            // backlog false-positive (4+ sessions open). On first timeout, restart
            // the screencast CDPSession rather than killing Chrome outright — a
            // stalled CDPSession under load is far more common than a Chrome crash.
            const consecutiveTimeouts = ((sNow as any)._pingTimeouts ?? 0) + 1;
            (sNow as any)._pingTimeouts = consecutiveTimeouts;
            log(`[housekeep:${profileId}] crash-ping timed out in ${pingMs}ms (attempt ${consecutiveTimeouts}, sessions=${nAtPing})`, "browser");
            if (consecutiveTimeouts < 2) {
              // First timeout — restart screencast and give Chrome another chance.
              log(`[housekeep:${profileId}] first timeout — restarting screencast before giving up`, "browser");
              stopScreencast(profileId).catch(() => {}).finally(() => {
                startScreencast(profileId).catch(() => {});
              });
            } else {
              // Second consecutive timeout — Chrome is genuinely unresponsive.
              (sNow as any)._pingTimeouts = 0;
              const crashUrl = (() => { try { return sNow.page.url(); } catch { return "unknown"; } })();
              log(`[housekeep:${profileId}] second consecutive ping timeout on "${crashUrl.slice(0, 80)}" — closing session`, "browser");
              wsWrite(sNow.ws, { type: "error", message: "Browser page is unresponsive — likely a proxy issue. Click Retry to restart." });
              try { sNow.ws.close(); } catch {}
              sNow.ws = null;
              if (sNow.housekeepLoop) { clearInterval(sNow.housekeepLoop); sNow.housekeepLoop = null; }
              closeSession(profileId).catch(() => {});
            }
          } else {
            // Chrome is alive — reset consecutive timeout counter.
            (sNow as any)._pingTimeouts = 0;
            log(`[housekeep:${profileId}] crash-ping OK in ${pingMs}ms (sessions=${nAtPing})`, "browser");
            // Check whether the screencast CDPSession has stalled.
            const stillSilent = (Date.now() - sNow.lastScreencastFrameAt) > 20000;
            if (stillSilent && sNow.screencastCdp) {
              log(`[housekeep:${profileId}] Chrome alive but screencast silent — restarting screencast CDPSession`, "browser");
              stopScreencast(profileId).catch(() => {}).finally(() => {
                startScreencast(profileId).catch(() => {});
              });
            } else {
              // Chrome is alive and frames are flowing — reset the frame clock so
              // the next ping window starts fresh from now.
              sNow.lastScreencastFrameAt = Date.now();
            }
          }
        }).catch(() => { (s as any)._crashPingInProgress = false; });
      }
    }
  }, 5000);
}

export async function browserNavigate(profileId: number, url: string) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  try {
    wsWrite(s.ws, { type: "loading", loading: true });
    s.navProtectedUntil = Date.now() + 35000;
    await s.page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
    wsWrite(s.ws, { type: "loading", loading: false });
  } catch {
    wsWrite(s.ws, { type: "loading", loading: false });
  }
}

export async function browserStop(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  try {
    s.navProtectedUntil = 0;
    await s.page.evaluate(() => window.stop());
  } catch {}
  wsWrite(s.ws, { type: "loading", loading: false });
}

// kickFrame is a no-op now that CDP screencast handles all frame delivery.
// Chrome's compositor automatically sends a new frame after any DOM change
// triggered by a click, so there's no need to request one explicitly.
// Kept as a stub so call-sites don't need to be updated.
function kickFrame(_profileId: number): Promise<void> {
  return Promise.resolve();
}

function sendTabsUpdate(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  const tabs = s.pages.map(p => {
    let url = "";
    try { url = p.url(); } catch {}
    return { url };
  });
  wsWrite(s.ws, { type: "tabsUpdate", tabs, active: s.activePage });
}

export async function browserClick(profileId: number, x: number, y: number) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  // Fire raw mouse events first (gives visual hover/active feedback in the screenshot)
  await s.page.mouse.click(x, y);

  // The standalone Google Chrome browser must receive exactly one click. Its
  // Facebook controls can toggle open/closed, so replaying the click as
  // synthetic DOM events immediately after the real mouse click can close a
  // chat panel that the first click just opened. Keep the legacy synthetic
  // fallback for account/device browser sessions that still need it.
  if (profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID) {
    log(`[click:${profileId}] (${x},${y}) → dispatched one native browser click`, "browser");
    kickFrame(profileId).catch(() => {});
    return;
  }

  // Also dispatch a programmatic click via elementFromPoint.
  // Instagram's SPA and cookie consent banners often attach synthetic event listeners
  // that don't respond to raw mouse events alone. We also pierce shadow roots because
  // Instagram's cookie banner lives inside one on some surfaces.
  const dbg = await s.page.evaluate((cx, cy) => {
    // Helper: dispatch a full pointer+mouse+click sequence on a target element.
    // Some Instagram overlays only listen to pointerdown/up, not the raw mouse event.
    function fireClick(target: HTMLElement) {
      const opts = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy };
      target.dispatchEvent(new PointerEvent("pointerover", opts));
      target.dispatchEvent(new PointerEvent("pointerenter", { ...opts, bubbles: false }));
      target.dispatchEvent(new MouseEvent("mouseover", opts));
      target.dispatchEvent(new PointerEvent("pointerdown", opts));
      target.dispatchEvent(new MouseEvent("mousedown", opts));
      target.dispatchEvent(new PointerEvent("pointerup", opts));
      target.dispatchEvent(new MouseEvent("mouseup", opts));
      target.click();
      target.dispatchEvent(new MouseEvent("click", opts));
    }

    // Pierce shadow roots: elementFromPoint stops at shadow boundary.
    // We walk any open shadow roots to find the deepest real target.
    function deepElementFromPoint(root: Document | ShadowRoot, px: number, py: number): HTMLElement | null {
      const el = root.elementFromPoint(px, py) as HTMLElement | null;
      if (!el) return null;
      if (el.shadowRoot) {
        const deeper = deepElementFromPoint(el.shadowRoot, px, py);
        if (deeper) return deeper;
      }
      return el;
    }

    const el = deepElementFromPoint(document, cx, cy);
    if (!el) {
      return { found: false, tag: null, id: null, cls: null, clickedTag: null, shadowPierced: false };
    }

    const shadowPierced = el.getRootNode() !== document;
    const foundTag = el.tagName?.toLowerCase() ?? "?";
    const foundId = el.id ?? "";
    const foundCls = Array.from(el.classList).slice(0, 4).join(" ");

    // Walk up to 10 levels to find the nearest semantically clickable ancestor.
    let target: HTMLElement | null = el;
    for (let i = 0; i < 10 && target; i++) {
      const tag = target.tagName?.toLowerCase();
      const role = target.getAttribute("role")?.toLowerCase();
      const type = (target as HTMLInputElement).type?.toLowerCase();
      if (
        tag === "a" || tag === "button" || tag === "input" ||
        role === "button" || role === "link" || role === "checkbox" || role === "switch" ||
        type === "submit" || type === "button" || type === "checkbox"
      ) {
        fireClick(target);
        return { found: true, tag: foundTag, id: foundId, cls: foundCls, clickedTag: tag, shadowPierced };
      }
      target = target.parentElement ?? (target.getRootNode() as ShadowRoot).host as HTMLElement ?? null;
    }

    // Fallback: fire on whatever was directly under the cursor.
    fireClick(el);
    return { found: true, tag: foundTag, id: foundId, cls: foundCls, clickedTag: foundTag, shadowPierced };
  }, x, y).catch((err: Error) => {
    log(`[click:${profileId}] evaluate error: ${err?.message}`, "browser");
    return null;
  });

  if (dbg) {
    if (!dbg.found) {
      log(`[click:${profileId}] (${x},${y}) → no element found at point`, "browser");
    } else {
      log(
        `[click:${profileId}] (${x},${y}) → found <${dbg.tag}> id="${dbg.id}" cls="${dbg.cls}"` +
        ` | clicked <${dbg.clickedTag}>` +
        (dbg.shadowPierced ? " [shadow-pierced]" : ""),
        "browser"
      );
    }
  }

  kickFrame(profileId).catch(() => {});
}

export async function browserMouseMove(profileId: number, x: number, y: number) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  await s.page.mouse.move(x, y);
}

export async function browserScroll(profileId: number, x: number, y: number, deltaX: number, deltaY: number) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  // Fire the wheel event directly — mouse.move is unnecessary for page-level
  // scrolling and was halving throughput by adding an extra CDP round-trip.
  await s.page.mouse.wheel({ deltaX, deltaY });
}

export async function browserKeyDown(profileId: number, key: string) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  // Map "Space" back to the actual key name Puppeteer expects
  const k = key === "Space" ? " " : key;
  try { await s.page.keyboard.press(k as any); } catch {}
}

export async function browserKeyUp(profileId: number, key: string) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  const k = key === "Space" ? " " : key;
  try { await s.page.keyboard.up(k as any); } catch {}
}

export async function browserType(profileId: number, text: string) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  await s.page.keyboard.type(text, { delay: 30 });
}

export async function browserKeyCombo(profileId: number, modifier: string, key: string) {
  touchActivity(profileId);
  const s = sessions.get(profileId);
  if (!s) return;
  try {
    await s.page.keyboard.down(modifier as any);
    await s.page.keyboard.press(key as any);
    await s.page.keyboard.up(modifier as any);
  } catch {}
}

// Returns whatever text is currently selected in the remote browser page.
// Handles both input/textarea elements (uses selectionStart/End on .value)
// and regular page selections (window.getSelection).
export async function browserGetSelectedText(profileId: number): Promise<string> {
  const s = sessions.get(profileId);
  if (!s) return "";
  try {
    const text = await s.page.evaluate(() => {
      const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
        const start = active.selectionStart ?? 0;
        const end   = active.selectionEnd   ?? 0;
        return active.value.slice(start, end);
      }
      return window.getSelection()?.toString() ?? "";
    });
    return text ?? "";
  } catch {
    return "";
  }
}

export async function browserBack(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  wsWrite(s.ws, { type: "loading", loading: true });
  try { await s.page.goBack({ waitUntil: "domcontentloaded", timeout: 10000 }); } catch {}
  wsWrite(s.ws, { type: "loading", loading: false });
}

export async function browserForward(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  wsWrite(s.ws, { type: "loading", loading: true });
  try { await s.page.goForward({ waitUntil: "domcontentloaded", timeout: 10000 }); } catch {}
  wsWrite(s.ws, { type: "loading", loading: false });
}

export async function browserReload(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  wsWrite(s.ws, { type: "loading", loading: true });
  try { await s.page.reload({ waitUntil: "domcontentloaded", timeout: 10000 }); } catch {}
  wsWrite(s.ws, { type: "loading", loading: false });
}

// ── File upload: accept files chosen by the user in the frontend ─────────────
export async function browserSetFiles(profileId: number, fileName: string, base64Data: string) {
  const tmpPath = path.join(COOKIES_DIR, `upload_${profileId}_${Date.now()}_${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`);
  try {
    fs.mkdirSync(COOKIES_DIR, { recursive: true });
    fs.writeFileSync(tmpPath, Buffer.from(base64Data, "base64"));

    const chooser = pendingFileChoosers.get(profileId);
    if (chooser) {
      pendingFileChoosers.delete(profileId);
      await chooser.accept([tmpPath]);
    } else {
      // Fallback: find the first visible file input on the page and upload directly
      const s = sessions.get(profileId);
      if (s) {
        const handle = await s.page.$('input[type="file"]').catch(() => null);
        if (handle) await (handle as any).uploadFile(tmpPath);
      }
    }
    kickFrame(profileId).catch(() => {});
  } finally {
    setTimeout(() => { try { fs.unlinkSync(tmpPath); } catch {} }, 15000);
  }
}

// ── Tab management ────────────────────────────────────────────────────────────
export async function browserNewTab(profileId: number) {
  const s = sessions.get(profileId);
  if (!s) return;
  try {
    const newPage = await s.browser.newPage();
    // Use the profile's stored UA — same as the main page, so Instagram sees
    // a consistent device across all tabs (not "HeadlessChrome" on new tabs).
    const tabMeta = buildUAMetadata(s.userAgent);
    await (tabMeta ? newPage.setUserAgent(s.userAgent, tabMeta as any) : newPage.setUserAgent(s.userAgent));
    // New tabs must use the same fixed 1280×760 canvas dimensions as the main page.
    // viewportForUA() returns mobile dimensions (e.g. 412×915 @ 2.625x scale) for
    // mobile UAs, which causes severe stretching when drawn onto the 1280×760 canvas.
    await newPage.setViewport({ width: 1280, height: 760 });
    await applyStealthScripts(newPage, s.userAgent, s.resolvedTZ, s.userAgentApi);
    // File chooser interception for new tab
    (newPage as any).on("filechooser", (chooser: any) => {
      if (automatedFileChooserPages.has(newPage)) return;
      pendingFileChoosers.set(profileId, chooser);
      const sess = sessions.get(profileId);
      if (sess) wsWrite(sess.ws, { type: "fileChooserNeeded" });
    });
    newPage.on("console", (msg: any) => {
      const sess = sessions.get(profileId);
      if (!sess) return;
      const text: string = msg.text();
      if (!text || text.startsWith("[DOM]")) return;
      wsWrite(sess.ws, { type: "consoleLog", level: msg.type(), text });
    });
    s.pages.push(newPage);
    s.activePage = s.pages.length - 1;
    s.page = newPage;
    s.lastUrl = "";
    // Open blank — the user navigates via the address bar or the email shortcuts.
    // Previously this navigated to instagram.com which is wrong for extra tabs
    // (used to check email) and caused a stretched mobile-UA render on the desktop canvas.
    await newPage.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 10000 }).catch(() => {});
    sendTabsUpdate(profileId);
    // Screencast is tied to a specific page target — restart on the new tab.
    await stopScreencast(profileId).catch(() => {});
    startScreencast(profileId).catch(() => {});
  } catch (e: any) {
    log(`browserNewTab error: ${e?.message}`, "browser");
  }
}

export async function browserSwitchTab(profileId: number, index: number) {
  const s = sessions.get(profileId);
  if (!s || index < 0 || index >= s.pages.length) return;
  s.activePage = index;
  s.page = s.pages[index];
  s.lastUrl = "";
  sendTabsUpdate(profileId);
  // Screencast is tied to a specific page target — restart it on the new page.
  await stopScreencast(profileId).catch(() => {});
  startScreencast(profileId).catch(() => {});
}

export async function browserCloseTab(profileId: number, index: number) {
  const s = sessions.get(profileId);
  if (!s || s.pages.length <= 1) return; // never close the last tab
  if (index < 0 || index >= s.pages.length) return;
  try { await s.pages[index].close(); } catch {}
  s.pages.splice(index, 1);
  // Adjust active index
  if (s.activePage >= s.pages.length) s.activePage = s.pages.length - 1;
  s.page = s.pages[s.activePage];
  s.lastUrl = "";
  sendTabsUpdate(profileId);
  kickFrame(profileId).catch(() => {});
}

// ── Per-account API throttle for browser-path Instagram calls ────────────────
// browserSendDM and uploadPhotoViaFetch use page.evaluate + fetch() which runs
// inside Chrome — completely outside the InstagramWebClient.apiThrottle() path.
// This helper enforces the same delay before any direct Instagram fetch so
// browser-path calls obey API Controls exactly like mobile-API calls.
async function browserApiThrottle(profileId: number): Promise<void> {
  try {
    const profile = await storage.getProfile(profileId);
    const raw = profile?.apiLimits;
    if (!raw) return;
    let limits: { requestsMin: number; requestsMax: number; everySecondsMin: number; everySecondsMax: number } | null = null;
    try { limits = typeof raw === "string" ? JSON.parse(raw) : raw as any; } catch { return; }
    if (!limits) return;
    // Values < 1000 are legacy bare-seconds; ≥ 1000 are stored as ms.
    const toMs = (v: number) => (v < 1000 ? v * 1000 : v);
    const reqMin    = Math.max(1, limits.requestsMin);
    const reqMax    = Math.max(reqMin, limits.requestsMax);
    const minMs     = Math.max(0, toMs(limits.everySecondsMin));
    const maxMs     = Math.max(minMs, toMs(limits.everySecondsMax));
    // Same fixed formula as InstagramWebClient.apiThrottle() — compute the valid
    // delay range from configured bounds so extremes can never combine badly.
    const slowestMs = maxMs / reqMin;
    const fastestMs = minMs / Math.max(1, reqMax);
    const delayMs   = Math.floor(fastestMs + Math.random() * Math.max(0, slowestMs - fastestMs));
    if (delayMs > 10) {
      log(`[browserApiThrottle] profile ${profileId}: throttling ${delayMs}ms (API Controls: ${reqMin}–${reqMax} req / ${minMs}–${maxMs}ms)`, "browser");
      await new Promise<void>(r => setTimeout(r, delayMs));
    }
  } catch { /* non-fatal — proceed without delay if profile lookup fails */ }
}

type GoogleChromeDmOptions = {
  url: string;
  sourceType?: "followers" | "likes" | "groupMembers" | "groupPosts" | "search";
  messages?: string[];
  /** Legacy clients may still send one message string. */
  message?: string;
  videoPath?: string;
  amount?: number;
  delayMinSeconds?: number;
  delayMaxSeconds?: number;
  maxUsers?: number;
  stopAfterMinutes?: number;
  skipAlreadyMessaged?: boolean;
  girlsOnly?: boolean;
  alreadyMessagedUrls?: string[];
  processedUrls?: string[];
  excludedNameTokens?: string[];
  startIndex?: number;
  startScrollPasses?: number;
  preserveSourceViewport?: boolean;
  diagnosticRunId?: string;
};

type GoogleChromeDmResult = {
  notice?: string;
  totalEligible: number;
  attempted: number;
  sent: number;
  skipped: number;
  failed: number;
  attemptedUrls: string[];
  sentUrls: string[];
  processedUrls: string[];
  nextIndex: number;
  scrollPasses: number;
  stopped: boolean;
};

const activeGoogleChromeDmRuns = new Map<number, { stopped: boolean }>();

export function isGoogleChromeDmRunActive(profileId: number): boolean {
  return profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID &&
    (activeGoogleChromeDmRuns.has(profileId) || _launchingProfiles.has(profileId));
}

export function reserveGoogleChromeDmRun(profileId: number): { stopped: boolean } {
  if (profileId !== GOOGLE_CHROME_BROWSER_PROFILE_ID) {
    throw new Error("Send DMs is only available in the standalone Google Chrome browser");
  }
  if (activeGoogleChromeDmRuns.has(profileId)) {
    throw new Error("A Send DMs run is already active");
  }
  appendGoogleChromeDmDebugLog(profileId, "Run reserved; browser automation is starting.", "step");
  const run = { stopped: false };
  activeGoogleChromeDmRuns.set(profileId, run);
  return run;
}

export function releaseGoogleChromeDmRun(profileId: number, run: { stopped: boolean }): void {
  if (activeGoogleChromeDmRuns.get(profileId) === run) activeGoogleChromeDmRuns.delete(profileId);
}

async function waitForGoogleChromeDmCheckpoint(
  seconds: number,
  isStopped: () => boolean,
  onSlice?: (slice: GoogleChromeDmDelaySlice) => void | Promise<void>,
): Promise<GoogleChromeDmDelayResult> {
  return waitForGoogleChromeDmDelay(seconds, isStopped, onSlice);
}

export function stopGoogleChromeDmRun(profileId: number): boolean {
  const run = activeGoogleChromeDmRuns.get(profileId);
  const launchInProgress = profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID && _launchingProfiles.has(profileId);
  if (profileId === GOOGLE_CHROME_BROWSER_PROFILE_ID) {
    _profileLaunchGeneration.set(profileId, (_profileLaunchGeneration.get(profileId) ?? 0) + 1);
    if (launchInProgress && sessions.has(profileId)) {
      void closeSession(profileId, { skipCookieSave: true });
    }
  }
  if (!run) {
    appendGoogleChromeDmDebugLog(
      profileId,
      launchInProgress
        ? "Stop requested during Chrome startup; cancelling the pending launch."
        : "Stop requested, but no run or Chrome startup was active.",
      launchInProgress ? "stop" : "fail",
    );
    return launchInProgress;
  }
  run.stopped = true;
  appendGoogleChromeDmDebugLog(profileId, "Stop requested by the user.", "stop");
  return true;
}

/**
 * Run the standalone Chrome Send DMs action against visible Facebook profile
 * cards on the configured page. Each send requires a visible profile card,
 * a Message control in that card, and a verified recipient composer; ambiguous
 * pages are skipped rather than guessed.
 */
export async function runGoogleChromeDm(
  profileId: number,
  options: GoogleChromeDmOptions,
  reservation?: { stopped: boolean },
): Promise<GoogleChromeDmResult> {
  if (profileId !== GOOGLE_CHROME_BROWSER_PROFILE_ID) {
    throw new Error("Send DMs is only available in the standalone Google Chrome browser");
  }
  if (activeGoogleChromeDmRuns.has(profileId) && activeGoogleChromeDmRuns.get(profileId) !== reservation) {
    throw new Error("A Send DMs run is already active");
  }

  const session = sessions.get(profileId);
  if (!session) throw new Error("Open the Google Chrome browser before starting Send DMs");
  const sourceTab = session.page;
  const preserveSourceViewport = options.preserveSourceViewport === true;
  const sourceType = options.sourceType === "groupMembers" || options.sourceType === "groupPosts" ||
    options.sourceType === "likes" || options.sourceType === "search"
    ? options.sourceType
    : "followers";
  let groupSectionLocated = sourceType !== "groupMembers" ||
    Math.max(0, Math.floor(options.startScrollPasses ?? 0)) > 0;

  let targetUrl: URL;
  try {
    targetUrl = new URL(options.url);
  } catch {
    throw new Error("Enter a valid URL in Browser settings");
  }
  if (!["http:", "https:"].includes(targetUrl.protocol)) {
    throw new Error("The configured page must use HTTP or HTTPS");
  }
  if (sourceType === "groupPosts" && !isGoogleChromeGroupPostsUrl(targetUrl.href)) {
    throw new Error("Group Posts needs a Facebook group URL or a specific group post link.");
  }
  const messages = normalizeGoogleChromeDmMessages(options.messages, options.message);
  if (!hasGoogleChromeDmSendContent(messages, options.videoPath)) {
    throw new Error("Enter a message or enable a saved video before starting");
  }
  const delayMin = options.delayMinSeconds ?? 30;
  const delayMax = options.delayMaxSeconds ?? 60;
  if (!Number.isFinite(delayMin) || !Number.isFinite(delayMax) || delayMin < 0 || delayMax < delayMin) {
    throw new Error("Enter a valid minimum and maximum message delay in seconds");
  }
  const amount = Number.isFinite(options.amount) && (options.amount ?? 0) > 0
    ? Math.floor(options.amount as number)
    : 0;
  if (amount < 1) {
    throw new Error("Set a positive successful-message target before starting Send DMs");
  }

  const runStartedAt = Date.now();
  const diagnosticRunId = options.diagnosticRunId
    ?? `${process.pid}-${runStartedAt.toString(36)}-engine`;
  let reuseExistingSourceViewport = false;
  activeGoogleChromeDmDiagnosticRunIds.set(profileId, diagnosticRunId);
  const run = reservation ?? { stopped: false };
  activeGoogleChromeDmRuns.set(profileId, run);
  const emit = (message: string, kind: "step" | "ok" | "fail" | "stop" = "step") => {
    wsWrite(session.ws, { type: "googleChromeDmStatus", message, kind });
    log(`[googleChromeDm:${profileId}] ${message}`, `googleChromeDmStatus:${kind}`);
  };
  const result: GoogleChromeDmResult = {
    totalEligible: 0, attempted: 0, sent: 0, skipped: 0, failed: 0,
    attemptedUrls: [], sentUrls: [], processedUrls: [],
    nextIndex: Math.max(0, Math.floor(options.startIndex ?? 0)),
    scrollPasses: 0, stopped: false,
  };
  const pageDiagnostic = session.page as any;
  const pageDiagnosticListeners: Array<{ event: string; listener: (...args: any[]) => void }> = [];
  let detachedFrameEvents = 0;
  let suppressedFrameDetachEvents = 0;
  let pageErrorEvents = 0;
  let suppressedPageErrorEvents = 0;
  const listenForPageDiagnostic = (event: string, listener: (...args: any[]) => void) => {
    try {
      if (typeof pageDiagnostic?.on !== "function") return;
      pageDiagnostic.on(event, listener);
      pageDiagnosticListeners.push({ event, listener });
    } catch (error: any) {
      appendGoogleChromeDmDiagnostic(profileId, "page-diagnostic-listener-unavailable", {
        runId: diagnosticRunId,
        event,
        errorName: String(error?.name ?? "Error"),
        errorMessage: String(error?.message ?? error).slice(0, 250),
      });
    }
  };
  listenForPageDiagnostic("framedetached", (frame: any) => {
    detachedFrameEvents++;
    if (detachedFrameEvents > 30) {
      suppressedFrameDetachEvents++;
      return;
    }
    appendGoogleChromeDmDiagnostic(profileId, "browser-frame-detached", {
      runId: diagnosticRunId,
      frameNumber: detachedFrameEvents,
      mainFrame: frame === pageDiagnostic.mainFrame?.(),
      frameUrl: typeof frame?.url === "function" ? frame.url() : null,
      pageUrl: typeof pageDiagnostic?.url === "function" ? pageDiagnostic.url() : null,
      pageClosed: typeof pageDiagnostic?.isClosed === "function" ? pageDiagnostic.isClosed() : null,
    }, "fail");
  });
  listenForPageDiagnostic("framenavigated", (frame: any) => {
    if (frame !== pageDiagnostic.mainFrame?.()) return;
    appendGoogleChromeDmDiagnostic(profileId, "browser-main-frame-navigation", {
      runId: diagnosticRunId,
      pageUrl: typeof frame?.url === "function" ? frame.url() : null,
      frameDetachedCount: detachedFrameEvents,
    });
  });
  listenForPageDiagnostic("pageerror", (error: any) => {
    pageErrorEvents++;
    if (pageErrorEvents > 25) {
      suppressedPageErrorEvents++;
      return;
    }
    appendGoogleChromeDmDiagnostic(profileId, "browser-page-javascript-error", {
      runId: diagnosticRunId,
      eventNumber: pageErrorEvents,
      errorName: String(error?.name ?? "Error"),
      errorMessage: String(error?.message ?? error).slice(0, 500),
      pageUrl: typeof pageDiagnostic?.url === "function" ? pageDiagnostic.url() : null,
    }, "fail");
  });
  listenForPageDiagnostic("error", (error: any) => {
    appendGoogleChromeDmDiagnostic(profileId, "browser-page-crash", {
      runId: diagnosticRunId,
      errorName: String(error?.name ?? "Error"),
      errorMessage: String(error?.message ?? error).slice(0, 500),
      pageUrl: typeof pageDiagnostic?.url === "function" ? pageDiagnostic.url() : null,
    }, "error");
  });
  listenForPageDiagnostic("close", () => {
    appendGoogleChromeDmDiagnostic(profileId, "browser-page-closed-during-run", {
      runId: diagnosticRunId,
      processId: process.pid,
      durationMs: Date.now() - runStartedAt,
    }, "error");
  });
  const readPageDiagnosticState = async (): Promise<Record<string, unknown>> => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const state: Record<string, unknown> = {
      browserConnected: typeof (session as any).browser?.isConnected === "function"
        ? (session as any).browser.isConnected()
        : null,
      pageClosed: typeof pageDiagnostic?.isClosed === "function" ? pageDiagnostic.isClosed() : null,
      pageUrl: typeof pageDiagnostic?.url === "function" ? pageDiagnostic.url() : null,
    };
    if (state.pageClosed === true || typeof pageDiagnostic?.evaluate !== "function") {
      state.documentProbe = "unavailable";
      return state;
    }
    try {
      const probe = Promise.resolve(pageDiagnostic.evaluate(() => ({
        readyState: (globalThis as any).document?.readyState ?? "unavailable",
        visibilityState: (globalThis as any).document?.visibilityState ?? "unavailable",
        hidden: (globalThis as any).document?.hidden ?? null,
        hasFocus: (globalThis as any).document?.hasFocus?.() ?? null,
        frameCount: (globalThis as any).window?.frames?.length ?? null,
        iframeCount: (globalThis as any).document?.querySelectorAll?.("iframe")?.length ?? null,
        online: (globalThis as any).navigator?.onLine ?? null,
      })));
      const timeoutResult = new Promise<"timeout">(resolve => {
        timeout = setTimeout(() => resolve("timeout"), 1500);
      });
      const result = await Promise.race([probe, timeoutResult]);
      state.documentProbe = result === "timeout" ? "timed-out-after-1500ms" : result;
    } catch (error: any) {
      state.documentProbe = "failed";
      state.documentProbeError = String(error?.message ?? error).slice(0, 300);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    return state;
  };

  const cleanUrl = (value: string) => {
    try {
      const url = new URL(value);
      url.hash = "";
      return url.href;
    } catch {
      return value;
    }
  };
  const alreadyMessaged = new Set(
    (options.alreadyMessagedUrls ?? []).map(value => googleChromeDmRecipientKey(value)).filter((value): value is string => !!value),
  );
  const pendingContacts = new Set<string>();
  const historyFile = path.join(COOKIES_DIR, "google-chrome-dm-history.json");
  let senderAccount = "";
  const excludedNameTokens = new Set(
    (options.excludedNameTokens ?? []).map(value =>
      value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase(),
    ),
  );
  const shouldExcludeName = (name: string) => excludedNameTokens.size > 0
    && (name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/\p{L}+/gu) ?? [])
      .some(token => excludedNameTokens.has(token));
  // Older clients signal Girls Only by supplying their male-name list.
  // Keep those clients on the strict server rules as well.
  const strictGirlsOnly = options.girlsOnly === true ||
    (options.girlsOnly === undefined && excludedNameTokens.size > 0);
  const candidateFilterReason = (
    candidate: { url: string; name: string; photoPending?: boolean },
    options: { skipGirlsOnly?: boolean } = {},
  ):
    { filter: "girlsOnly" | "excludedName"; reason: string } | null => {
    if (strictGirlsOnly && !options.skipGirlsOnly) {
      const girlsOnlyRejection = googleChromeGirlsOnlyRejection(candidate);
      if (girlsOnlyRejection) {
        const detail = candidate.photoPending &&
          girlsOnlyRejection === "A loaded, non-placeholder profile picture is required."
          ? "A visible profile picture was still loading after the scan wait; Girls Only requires a loaded, non-placeholder profile picture."
          : girlsOnlyRejection;
        return { filter: "girlsOnly", reason: `Rejected by Girls Only: ${detail}` };
      }
    }
    if (shouldExcludeName(candidate.name)) {
      return { filter: "excludedName", reason: "Matches a configured excluded-name filter." };
    }
    return null;
  };
  let stopReasonLogged = false;
  const isStopped = () => {
    const userStopped = run.stopped;
    if (userStopped && !stopReasonLogged) {
      stopReasonLogged = true;
      result.stopped = true;
      emit("Run stopped because the user pressed Stop.", "stop");
    }
    return userStopped;
  };
  const waitAtRandomCheckpoint = async (
    minSeconds: number,
    maxSeconds: number,
    stage: string,
    onSlice?: (slice: GoogleChromeDmDelaySlice) => void | Promise<void>,
  ) => {
    const seconds = minSeconds + Math.random() * (maxSeconds - minSeconds);
    emit(`Waiting ${seconds.toFixed(1)} seconds ${stage} (randomized ${minSeconds}–${maxSeconds} seconds).`);
    const delayResult = await waitForGoogleChromeDmCheckpoint(seconds, isStopped, onSlice);
    const elapsedMs = Math.round(delayResult.elapsedMs);
    const targetMs = seconds * 1000;
    const completed = elapsedMs >= targetMs - 50;
    const status = delayResult.interrupted
      ? "interrupted by Stop"
      : completed
        ? "completed"
        : "ended early";
    log(
      `[googleChromeDm:${profileId}] Random wait ${stage} ${status} after ${elapsedMs}ms ` +
      `(target=${seconds.toFixed(2)}s, range=${minSeconds}-${maxSeconds}s, timerSlices=${delayResult.timerSlices}).`,
      "browser",
    );
    if (isStopped()) result.stopped = true;
  };
  const activeChatTraceCleanups = new Set<() => void>();
  const startChatNetworkTrace = (label = "Message chat") => {
    const page = session.page as any;
    const removePageListener = typeof page.off === "function"
      ? page.off.bind(page)
      : typeof page.removeListener === "function" ? page.removeListener.bind(page) : null;
    if (typeof page.on !== "function" || !removePageListener) return () => {};
    const pending = new Map<any, {
      startedAt: number;
      headersAt?: number;
      status?: number;
      method: string;
      type: string;
      category: string;
    }>();
    const slow: Array<{ method: string; type: string; category: string; status: number | string; ms: number }> = [];
    let headersReceived = 0;
    let completed = 0;
    let failed = 0;
    let maxHeaderMs = 0;
    let maxCompleteMs = 0;
    const describe = (request: any) => {
      try {
        const url = new URL(request.url());
        if (!/(^|\.)facebook\.com$|(^|\.)messenger\.com$|(^|\.)facebook\.net$|(^|\.)fbcdn\.net$/i.test(url.hostname)) return null;
        const type = String(request.resourceType?.() ?? "unknown");
        if (!["document", "fetch", "xhr", "script", "stylesheet", "image", "font"].includes(type)) return null;
        const path = url.pathname.toLowerCase();
        const category = /graphql/u.test(path) ? "graphql"
          : /messenger|messages|mercury/u.test(path) ? "messenger"
          : "facebook-api";
        return { method: String(request.method?.() ?? "GET"), type, category };
      } catch {
        return null;
      }
    };
    const onRequest = (request: any) => {
      const info = describe(request);
      if (info) pending.set(request, { ...info, startedAt: Date.now() });
    };
    const onResponse = (response: any) => {
      const request = response.request?.();
      const info = pending.get(request);
      if (!info) return;
      headersReceived++;
      info.headersAt = Date.now();
      info.status = Number(response.status?.() ?? 0);
      const ms = Date.now() - info.startedAt;
      maxHeaderMs = Math.max(maxHeaderMs, ms);
      const status = info.status;
      if ((ms >= 500 || status >= 400) && slow.length < 40) {
        slow.push({ method: info.method, type: info.type, category: info.category, status, ms });
      }
    };
    const onRequestFinished = (request: any) => {
      const info = pending.get(request);
      if (!info) return;
      pending.delete(request);
      completed++;
      const ms = Date.now() - info.startedAt;
      maxCompleteMs = Math.max(maxCompleteMs, ms);
      const status = info.status ?? 0;
      if ((ms >= 500 || status >= 400) && slow.length < 40) {
        slow.push({ method: info.method, type: info.type, category: info.category, status, ms });
      }
    };
    const onRequestFailed = (request: any) => {
      const info = pending.get(request);
      if (!info) return;
      pending.delete(request);
      failed++;
      const ms = Date.now() - info.startedAt;
      if (slow.length < 40) slow.push({
        method: info.method,
        type: info.type,
        category: info.category,
        status: String(request.failure?.()?.errorText ?? "failed").slice(0, 80),
        ms,
      });
    };
    page.on("request", onRequest);
    page.on("response", onResponse);
    page.on("requestfinished", onRequestFinished);
    page.on("requestfailed", onRequestFailed);
    let stopped = false;
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      removePageListener("request", onRequest);
      removePageListener("response", onResponse);
      removePageListener("requestfinished", onRequestFinished);
      removePageListener("requestfailed", onRequestFailed);
      activeChatTraceCleanups.delete(cleanup);
      log(
        `[googleChromeDm:${profileId}] ${label} network trace: ${headersReceived} responses received, ` +
        `${completed} bodies fully downloaded, ${failed} failed, ${pending.size} still downloading; ` +
        `max-to-headers=${maxHeaderMs}ms, max-full-response=${maxCompleteMs}ms; ` +
        `pending=${JSON.stringify([...pending.values()].map(info => ({
          method: info.method, type: info.type, category: info.category,
          elapsedMs: Date.now() - info.startedAt, headersReceived: info.headersAt !== undefined,
        })).slice(0, 20))}; slow/errors=${JSON.stringify(slow.slice(0, 20))}`,
        "browser",
      );
    };
    activeChatTraceCleanups.add(cleanup);
    return cleanup;
  };
  let previousRenderMetrics: Record<string, number> | null = null;
  let previousProbeAt = Date.now();
  const captureWorkflowProbe = async (stage: string, expectedName?: string): Promise<void> => {
    const probeStartedAt = Date.now();
    const diagnosticPage = session.page as any;
    let metrics: Record<string, number> | null = null;
    let composerState: any = null;
    try {
      if (typeof diagnosticPage.metrics === "function") {
        metrics = await diagnosticPage.metrics();
      }
    } catch {}
    try {
      if (expectedName) {
        composerState = await session.page.evaluate(diagnoseGoogleChromeDmComposer, expectedName);
      }
    } catch {}
    const deltaMs = (key: string) => {
      const current = metrics?.[key];
      const previous = previousRenderMetrics?.[key];
      return typeof current === "number" && typeof previous === "number" && current >= previous
        ? Math.round((current - previous) * 1000)
        : null;
    };
    log(
      `[googleChromeDm:${profileId}] Workflow render probe ${stage}: ` +
      `elapsedSincePreviousMs=${probeStartedAt - previousProbeAt}, probeMs=${Date.now() - probeStartedAt}; ` +
      `composer=${JSON.stringify(composerState)}; renderer=` +
      `${JSON.stringify(metrics ? {
        taskDeltaMs: deltaMs("TaskDuration"),
        scriptDeltaMs: deltaMs("ScriptDuration"),
        layoutDeltaMs: deltaMs("LayoutDuration"),
        styleDeltaMs: deltaMs("RecalcStyleDuration"),
        heapMB: typeof metrics.JSHeapUsedSize === "number"
          ? Math.round(metrics.JSHeapUsedSize / (1024 * 1024))
          : null,
        nodes: metrics.Nodes ?? null,
        frames: metrics.Frames ?? null,
      } : null)}`,
      "browser",
    );
    previousRenderMetrics = metrics;
    previousProbeAt = probeStartedAt;
  };
  const profileKey = (value: string) => {
    try {
      const url = new URL(value);
      if (!/(^|\.)facebook\.com$/i.test(url.hostname)) return "";
      if (url.pathname.replace(/\/+$/, "").toLowerCase() === "/profile.php") {
        const id = url.searchParams.get("id");
        return id ? `id:${id}` : "";
      }
      const peopleMatch = url.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/i);
      const groupMemberMatch = url.pathname.match(/^\/groups\/\d+\/user\/(\d+)\/?$/i);
      return peopleMatch ? `id:${peopleMatch[1]}` : groupMemberMatch ? `id:${groupMemberMatch[1]}` : "";
    } catch {
      return "";
    }
  };
  const processedUrlByKey = new Map<string, string>();
  for (const value of options.processedUrls ?? []) {
    const key = profileKey(value);
    if (key) processedUrlByKey.set(key, cleanUrl(value));
  }
  const markProcessed = (value: string) => {
    const key = profileKey(value);
    if (key) processedUrlByKey.set(key, cleanUrl(value));
    result.processedUrls = [...processedUrlByKey.values()].slice(-5000);
  };
  // Profile tab opened for the user currently being processed. Declared out here so
  // the run's finally block can always close it, even on an unexpected throw.
  let dmWorkTab: Page | null = null;
  pausedScreencastProfiles.add(profileId);
  try {
    appendGoogleChromeDmDiagnostic(profileId, "run-engine-start", {
      runId: diagnosticRunId,
      processId: process.pid,
      processUptimeMs: Math.round(process.uptime() * 1000),
      platform: process.platform,
      sourceType,
      targetUrl: targetUrl.href,
      preserveSourceViewport,
      successfulMessageTarget: amount,
      startingCursor: result.nextIndex,
      startingScrollPasses: options.startScrollPasses ?? 0,
      continueWhereLeftOff: (options.processedUrls?.length ?? 0) > 0 || (options.startIndex ?? 0) > 0,
      skipAlreadyMessaged: options.skipAlreadyMessaged !== false,
      girlsOnly: strictGirlsOnly,
      timeUserLimitsEnabled: (options.maxUsers ?? 0) > 0 || (options.stopAfterMinutes ?? 0) > 0,
      alreadyMessagedCount: alreadyMessaged.size,
      savedProcessedCount: processedUrlByKey.size,
      messageVariantCount: messages.length,
      delayMinSeconds: delayMin,
      delayMaxSeconds: delayMax,
      listenerCount: pageDiagnosticListeners.length,
    });
    await stopScreencast(profileId).catch(() => {});
    await installGoogleChromeDmBackgroundVisibility(session.page, profileId);
    appendGoogleChromeDmDiagnostic(profileId, "run-page-state-after-background-setup", {
      runId: diagnosticRunId,
      state: await readPageDiagnosticState(),
    });
    emit("Run started.");
    if (sourceType === "groupPosts") {
      emit("Group Posts source selected; collecting the post author, reactions, commenters, and reply authors.");
    } else if (sourceType === "groupMembers") {
      emit("Group Members source selected; only the “New to the group” section will be scanned.");
    } else if (sourceType === "search") {
      emit("Search source selected; only named post authors with verified Facebook profile links will be scanned.");
    }
    emit("Kept Facebook automation pages active while Chrome is minimized; paused browser screenshots.");
    if ((options.maxUsers ?? 0) > 0 || (options.stopAfterMinutes ?? 0) > 0) {
      emit(
        "Time and user limits will not end this run before its successful-message target; press Stop to end it early.",
        "step",
      );
    }
    startChatNetworkTrace("Full workflow");
    await captureWorkflowProbe("before-configured-url");
    const sourcePageMatchesConfiguredUrl = () => {
      try {
        const current = new URL(sourceTab.url());
        if (current.origin !== targetUrl.origin || current.pathname !== targetUrl.pathname) return false;
        for (const [key, value] of targetUrl.searchParams) {
          if (current.searchParams.get(key) !== value) return false;
        }
        return true;
      } catch {
        return false;
      }
    };
    reuseExistingSourceViewport = preserveSourceViewport && sourcePageMatchesConfiguredUrl();
    if (reuseExistingSourceViewport) {
      emit("Scheduled execution is continuing on the already-open source list at its current scroll position.");
      appendGoogleChromeDmDiagnostic(profileId, "source-viewport-reused", {
        runId: diagnosticRunId,
        sourceType,
        currentPageUrl: sourceTab.url(),
        configuredUrl: targetUrl.href,
        savedScrollPasses: options.startScrollPasses ?? 0,
        savedProcessedCount: options.processedUrls?.length ?? 0,
      }, "ok");
    } else {
      emit(`Opening configured page: ${targetUrl.href}`);
      session.navProtectedUntil = Date.now() + 35_000;
      await sourceTab.goto(targetUrl.href, { waitUntil: "domcontentloaded", timeout: 25_000 });
    }
    await captureWorkflowProbe("configured-url-domcontentloaded");
    const facebookCookies = await session.page.cookies("https://www.facebook.com");
    senderAccount = facebookCookies.find(cookie => cookie.name === "c_user")?.value ?? "";
    appendGoogleChromeDmDiagnostic(profileId, "facebook-authentication-check", {
      runId: diagnosticRunId,
      authenticatedAccountVerified: /^\d+$/.test(senderAccount),
      facebookCookieCount: facebookCookies.length,
      hasCsrfCookie: facebookCookies.some(cookie => cookie.name === "xs"),
      pageState: await readPageDiagnosticState(),
    }, /^\d+$/.test(senderAccount) ? "ok" : "fail");
    if (!/^\d+$/.test(senderAccount)) {
      throw new Error("The configured URL opened, but the signed-in Facebook account could not be verified; no messages were sent.");
    }
    for (const key of readGoogleChromeDmContacts(historyFile, senderAccount)) alreadyMessaged.add(key);
    for (const key of readGoogleChromeDmPendingContacts(historyFile, senderAccount)) pendingContacts.add(key);
    const importedUrls = (options.alreadyMessagedUrls ?? []).filter(value => googleChromeDmRecipientKey(value));
    recordGoogleChromeDmContacts(historyFile, senderAccount, importedUrls);
    await waitAtRandomCheckpoint(5, 10, "after the configured URL loads");
    if (isStopped()) return result;

    const collectEligibleProfiles = async () => session.page.evaluate(() => {
      const doc = (globalThis as any).document;
      const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
      const visibleCheck = (element: any) => {
        const rect = element.getBoundingClientRect();
        const style = getStyle(element);
        const viewportWidth = doc.documentElement?.clientWidth ?? (globalThis as any).innerWidth ?? 0;
        const viewportHeight = doc.documentElement?.clientHeight ?? (globalThis as any).innerHeight ?? 0;
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
          (!viewportWidth || rect.left < viewportWidth) && (!viewportHeight || rect.top < viewportHeight) &&
          style.visibility !== "hidden" && style.display !== "none";
      };
      const identity = (value: string) => {
        try {
          const parsed = new URL(value, doc.location.href);
          if (!/(^|\.)facebook\.com$/i.test(parsed.hostname)) return null;
          if (parsed.pathname.replace(/\/+$/, "").toLowerCase() === "/profile.php") {
            const id = parsed.searchParams.get("id");
            if (!id) return null;
            return { key: `id:${id}`, url: `${parsed.origin}/profile.php?id=${encodeURIComponent(id)}` };
          }
          const peopleMatch = parsed.pathname.match(/^\/people\/([^/]+)\/(\d+)\/?$/i);
          if (peopleMatch) {
            return { key: `id:${peopleMatch[2]}`, url: `${parsed.origin}/people/${peopleMatch[1]}/${peopleMatch[2]}` };
          }
          return null;
        } catch {
          return null;
        }
      };
      const main = doc.querySelector("main,[role='main']") ?? doc.body;
      if (!main) return [];
      const heading = Array.from(main.querySelectorAll("h1,h2,h3,h4,[role='heading']") as any[])
        .find(element => /^followers$/i.test((element.innerText || element.textContent || "").trim()))
        ?? (Array.from(main.querySelectorAll("span")) as any[]).reverse().find(element =>
          visibleCheck(element) && /^followers$/i.test((element.innerText || element.textContent || "").trim()));
      let section: any = null;
      for (let current: any = heading, depth = 0; current && depth < 8; current = current.parentElement, depth++) {
        if (Array.from(current.querySelectorAll("a[href]") as any[]).some(anchor =>
          visibleCheck(anchor) && identity(anchor.href),
        )) {
          section = current;
          break;
        }
      }
      // The configured URL already points at the list. Facebook can render it
      // without a standalone "Followers" heading, so search its main content.
      if (!section) section = main;

      const genericLabels = /^(sign up|log in|login|follow|message|view profile|profile|facebook)$/i;
      const candidates = new Map<string, { url: string; name: string; photoUrl?: string }>();
      const photos = new Map<string, string>();
      const pendingPhotoKeys = new Set<string>();
      for (const anchor of Array.from(section.querySelectorAll("a[href]")) as any[]) {
        if (!visibleCheck(anchor)) continue;
        const person = identity(anchor.href);
        if (!person) continue;
        for (const image of Array.from(anchor.querySelectorAll("img")) as any[]) {
          if (visibleCheck(image) && !image.complete) pendingPhotoKeys.add(person.key);
        }
        // Facebook often places the avatar and name in separate links. Match
        // pictures by exact profile identity, never from a broad card ancestor.
        for (const image of Array.from(anchor.querySelectorAll("img,image")) as any[]) {
          if (!visibleCheck(image)) continue;
          if (image.tagName.toLowerCase() === "img" && (!image.complete || image.naturalWidth <= 0)) continue;
          const source = image.currentSrc || image.getAttribute("src") ||
            image.getAttribute("href") || image.getAttribute("xlink:href");
          if (!source || /(?:default|placeholder|silhouette)/i.test(image.getAttribute("alt") || "")) continue;
          try {
            const photo = new URL(source, doc.location.href);
            if (/^https?:$/.test(photo.protocol)) photos.set(person.key, photo.href);
          } catch {}
        }
        const rawName = (anchor.innerText || anchor.textContent || anchor.getAttribute("aria-label") || "")
          .replace(/\s+/g, " ").trim();
        const name = rawName.replace(/^(?:profile picture of|profile picture for)\s+/i, "")
          .replace(/\s+(?:'s)?\s*profile$/i, "").trim();
        if (!name || name.length > 100 || genericLabels.test(name)) continue;
        const existing = candidates.get(person.key);
        if (!existing || existing.name.length < name.length) {
          candidates.set(person.key, { url: person.url, name });
        }
      }
      return [...candidates.entries()].map(([key, candidate]) => ({
        ...candidate, photoUrl: photos.get(key), photoPending: pendingPhotoKeys.has(key),
      }));
    });
    const collectGroupMembers = async () =>
      (await session.page.evaluate(inspectGoogleChromeDmGroupMembersPage)).members;
    const collectSearchProfiles = async () => session.page.evaluate(inspectGoogleChromeDmSearchPage);
    let groupPostCandidates: Array<{
      url: string;
      name: string;
      photoUrl?: string;
      photoPending?: boolean;
      isPostAuthor?: boolean;
    }> | null = null;
    let groupPostSourcePostUrl: string | undefined;
    let groupPostSourceExhausted = false;
    let groupPostRecipientStream: AsyncGenerator<GoogleChromeDmGroupPostBatch> | null = null;
    const collectGroupPostProfiles = async () => {
      if (groupPostCandidates) return groupPostCandidates;
      if (groupPostSourceExhausted) return [];
      groupPostRecipientStream ??= streamGoogleChromeDmGroupPostRecipients(sourceTab, {
        isStopped,
        onLog: message => emit(message),
        sourceUrl: targetUrl.href,
      });
      const next = await groupPostRecipientStream.next();
      groupPostSourcePostUrl = next.value?.sourcePostUrl ?? groupPostSourcePostUrl;
      groupPostCandidates = next.done ? [] : next.value.recipients;
      if (next.done || next.value?.done) groupPostSourceExhausted = true;
      return groupPostCandidates;
    };
    const collectSourceProfiles = sourceType === "groupPosts"
      ? collectGroupPostProfiles
      : sourceType === "groupMembers"
      ? collectGroupMembers
      : sourceType === "search"
        ? collectSearchProfiles
        : collectEligibleProfiles;
    const scrollSourceList = async () => sourceType === "groupPosts"
      ? { scrolled: false, target: "group-post-recipients", top: 0, maxTop: 0 }
      : sourceType === "groupMembers"
      ? sourceTab.evaluate(scrollGoogleChromeDmGroupMembersPage)
      : sourceTab.evaluate(scrollGoogleChromeDmFollowers);
    const sourceListLabel = sourceType === "groupPosts"
      ? "Group Posts"
      : sourceType === "groupMembers" ? "Group Members" : sourceType === "search" ? "Search" : "Followers";
    let chatMayBeOpen = false;
    // Closing must never depend on an element handle: Facebook's renderer can time
    // out a handle-based close lookup. This can inspect either the source list or
    // the current recipient tab, depending on the page passed by the caller.
    const closeOpenChats = async (stage: string, page: Page = session.page) => {
      let clicked = 0;
      let remaining = 0;
      let checkFailed = false;
      const closeLabels: string[] = [];
      for (let pass = 0; pass < 4; pass++) {
        const outcome = await page.evaluate(closeGoogleChromeDmChats).catch(() => null);
        if (!outcome) {
          chatMayBeOpen = true;
          checkFailed = true;
          break;
        }
        clicked += outcome.clicked ?? 0;
        remaining = outcome.remaining ?? 0;
        closeLabels.push(...(outcome.closeLabels ?? []));
        if (!remaining) break;
        if (!outcome.clicked && pass > 0) break;
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      chatMayBeOpen = remaining > 0;
      log(
        `[googleChromeDm:${profileId}] ${stage}: closed ${clicked} chat control(s); ` +
        `${remaining} chat composer(s) still open.` +
        (checkFailed ? " Chat-window check could not be verified." : "") +
        (closeLabels.length ? ` Controls offered inside the open chat(s): ${JSON.stringify(closeLabels)}` : ""),
        "browser",
      );
      return { clicked, remaining, checkFailed };
    };
    const scrollSourceListAndCheckChat = async (stage: string) => {
      const movement = await scrollSourceList();
      if (movement.scrolled) {
        const chatCheck = await closeOpenChats(`${stage}: after source-list scroll`, sourceTab);
        appendGoogleChromeDmDiagnostic(profileId, "source-list-scroll-chat-check", {
          runId: diagnosticRunId,
          sourceType,
          stage,
          scrollTarget: movement.target,
          scrollTop: movement.top,
          scrollMaxTop: movement.maxTop,
          closedChatControls: chatCheck.clicked,
          remainingChatComposers: chatCheck.remaining,
          checkFailed: chatCheck.checkFailed,
        }, chatCheck.checkFailed || chatCheck.remaining > 0 ? "fail" : "step");
        if (chatCheck.clicked > 0 || chatCheck.remaining > 0 || chatCheck.checkFailed) {
          emit(
            chatCheck.checkFailed
              ? `Could not verify whether a chat window opened after scrolling ${sourceListLabel}.`
              : `After scrolling ${sourceListLabel}, found ${chatCheck.clicked} chat close control(s); ` +
                `${chatCheck.remaining} chat window(s) remain open.`,
            chatCheck.checkFailed || chatCheck.remaining > 0 ? "fail" : "step",
          );
        } else {
          emit(`Checked for a reply chat after scrolling ${sourceListLabel}; none was open.`);
        }
      }
      return movement;
    };
    const diagnoseFollowersPage = async () => session.page.evaluate(() => {
      const doc = (globalThis as any).document;
      const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
      if (!doc) return { documentAvailable: false };
      const visible = (element: any) => {
        const rect = element.getBoundingClientRect?.();
        if (!rect || !rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0) return false;
        const style = getStyle(element);
        return style.display !== "none" && style.visibility !== "hidden";
      };
      const main = doc.querySelector("main,[role='main']") ?? doc.body;
      const headings = main
        ? Array.from(main.querySelectorAll("h1,h2,h3,h4,[role='heading'],span")) as any[]
        : [];
      const followerHeadingFound = headings.some(element =>
        visible(element) && /^followers$/i.test((element.innerText || element.textContent || "").trim()),
      );
      const facebookLinks = main
        ? (Array.from(main.querySelectorAll("a[href]")) as any[]).filter(anchor => {
          if (!visible(anchor)) return false;
          try { return /(^|\.)facebook\.com$/i.test(new URL(anchor.href, doc.location.href).hostname); }
          catch { return false; }
        })
        : [];
      const generic = /^(sign up|log in|login|follow|message|view profile|profile|facebook)$/i;
      const candidates = facebookLinks.map(anchor => {
        let parsed: URL | null = null;
        try { parsed = new URL(anchor.href, doc.location.href); } catch {}
        const path = parsed?.pathname ?? "";
        const idRoute = !!parsed && (
          (path.replace(/\/+$/, "").toLowerCase() === "/profile.php" && !!parsed.searchParams.get("id")) ||
          /^\/people\/[^/]+\/\d+\/?$/i.test(path)
        );
        const possibleVanityRoute = !!parsed && /^\/[^/]+\/?$/.test(path) &&
          !/^(?:\/(?:login|marketplace|groups|watch|reel|stories|help|settings|events|gaming|pages|about|policies|privacy|terms))\/?$/i.test(path);
        const label = String(anchor.innerText || anchor.textContent || anchor.getAttribute("aria-label") || "")
          .replace(/\s+/g, " ").trim().slice(0, 100);
        const usableLabel = !!label && label.length <= 100 && !generic.test(label);
        const photoCount = Array.from(anchor.querySelectorAll("img") as any[])
          .filter((image: any) => visible(image) && !image.complete).length;
        return {
          path,
          label,
          recognizedProfileUrl: idRoute,
          possibleVanityUrl: possibleVanityRoute,
          loadingImages: photoCount,
          reason: !idRoute
            ? possibleVanityRoute ? "possible vanity profile URL is not supported by the scanner" : "URL is not a recognized profile link"
            : !usableLabel ? "profile link has no usable visible name" : "readable profile candidate",
        };
      });
      const likelyProfiles = candidates.filter(candidate => candidate.recognizedProfileUrl || candidate.possibleVanityUrl);
      const samples = (likelyProfiles.length ? likelyProfiles : candidates).slice(0, 12);
      return {
        url: String(doc.location?.href ?? ""),
        title: String(doc.title ?? ""),
        followerHeadingFound,
        visibleFacebookLinks: facebookLinks.length,
        recognizedProfileLinks: candidates.filter(candidate => candidate.recognizedProfileUrl).length,
        readableRecognizedProfileLinks: candidates.filter(candidate =>
          candidate.recognizedProfileUrl && candidate.reason === "readable profile candidate",
        ).length,
        visibleProfileImagesStillLoading: candidates.reduce((sum, candidate) => sum + candidate.loadingImages, 0),
        samples,
      };
    }).catch((error: any) => ({ diagnosticsError: String(error?.message ?? error).slice(0, 200) }));
    const waitForGroupMembersSection = async (stage: string): Promise<void> => {
      emit(
        `${groupSectionLocated
          ? "Looking for more visible users under"
          : "Searching the Group Members page for"} “New to the group” (${stage}).`,
      );
      let stationaryChecks = 0;
      for (let check = 0; check < 80 && !isStopped(); check++) {
        const snapshot = await session.page.evaluate(inspectGoogleChromeDmGroupMembersPage);
        if (snapshot.headingVisible) groupSectionLocated = true;
        if (groupSectionLocated && snapshot.sectionFound && snapshot.members.length > 0) {
          log(
            `[googleChromeDm:${profileId}] Group Members section found: ` +
            `${snapshot.members.length} visible users; ${snapshot.matchingMembers} unique member profiles ` +
            `(${snapshot.matchingLinks} profile links loaded); ` +
            `url=${snapshot.url}`,
            "browser",
          );
          return;
        }

        const movement = await scrollSourceListAndCheckChat("Group Members section search");
        if (movement.scrolled) {
          scrollPasses++;
          result.scrollPasses = scrollPasses;
          stationaryChecks = 0;
          if (check === 0 || (check + 1) % 5 === 0) {
            emit(
              `Scrolling the Group Members page to find “New to the group” ` +
              `(step ${check + 1}, ${movement.target}, ${movement.top}/${movement.maxTop}).`,
            );
          }
        } else {
          stationaryChecks++;
        }

        if (stationaryChecks >= 6) {
          const latest = await session.page.evaluate(inspectGoogleChromeDmGroupMembersPage);
          if (!latest.headingFound || !latest.sectionFound || latest.members.length === 0) {
            throw new Error(
              "The Group Members page reached its end without a readable user in the “New to the group” section. No messages were sent.",
            );
          }
          return;
        }
        await waitForGoogleChromeDmCheckpoint(0.8, isStopped);
      }
      if (!isStopped()) {
        throw new Error(
          "Could not find a readable “New to the group” section on the Group Members page. No messages were sent.",
        );
      }
    };
    const waitForFollowerRows = async (stage: string) => {
      try {
        if (sourceType === "groupPosts") return await collectSourceProfiles();
        if (sourceType === "groupMembers") await waitForGroupMembersSection(stage);
        if (isStopped()) return [];
        return await waitForGoogleChromeDmFollowers(collectSourceProfiles, isStopped);
      } catch (error: any) {
        if (!isStopped()) {
          const diagnostics = sourceType === "groupMembers"
            ? await session.page.evaluate(inspectGoogleChromeDmGroupMembersPage)
            : sourceType === "groupPosts"
              ? { pageUrl: session.page.url() }
            : await diagnoseFollowersPage();
          log(
            `[googleChromeDm:${profileId}] ${sourceListLabel} scan failed at ${stage}: ` +
            `${String(error?.message ?? error).slice(0, 300)}; page diagnostics=${JSON.stringify(diagnostics)}`,
            "googleChromeDmStatus:fail",
          );
        }
        throw error;
      }
    };

    const targetSends = amount;
    const discovered = new Map<string, {
      url: string; name: string; photoUrl?: string; photoPending?: boolean;
    }>();
    const filterCounts = { girlsOnly: 0, excludedName: 0, alreadyMessaged: 0 };
    const previouslyProcessed = new Map<string, string>();
    const scanDecisionLogged = new Set<string>();
    const finalOutcomeLogged = new Set<string>();
    const userIdentity = (candidate: { url: string; name: string }) =>
      profileKey(candidate.url) ?? cleanUrl(candidate.url) ?? candidate.name;
    const safeLogName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 100);
    const logUserScan = (
      candidate: { url: string; name: string },
      status: string,
      reason: string,
    ) => {
      const key = userIdentity(candidate);
      if (scanDecisionLogged.has(key)) return;
      scanDecisionLogged.add(key);
      log(
        `[googleChromeDm:${profileId}] Scanned user "${safeLogName(candidate.name)}" (${key}): ` +
        `${status} — ${reason}`,
        "googleChromeDmStatus:step",
      );
    };
    const logUserOutcome = (
      candidate: { url: string; name: string },
      status: string,
      reason: string,
      kind: "step" | "ok" | "fail" | "stop" = "step",
    ) => {
      const key = userIdentity(candidate);
      if (finalOutcomeLogged.has(key)) return;
      finalOutcomeLogged.add(key);
      log(
        `[googleChromeDm:${profileId}] User outcome "${safeLogName(candidate.name)}" (${key}): ` +
        `${status} — ${reason}`,
        `googleChromeDmStatus:${kind}`,
      );
    };
    let scrollPasses = reuseExistingSourceViewport
      ? Math.max(0, Math.min(10_000, Math.floor(options.startScrollPasses ?? 0)))
      : 0;
    const startScrollPasses = Math.max(0, Math.min(10_000, Math.floor(options.startScrollPasses ?? 0)));
    result.scrollPasses = scrollPasses;
    let candidates: Array<{
      url: string;
      name: string;
      photoUrl?: string;
      photoPending?: boolean;
      isPostAuthor?: boolean;
    }> = await collectSourceProfiles();
    appendGoogleChromeDmDiagnostic(profileId, "source-initial-scan-complete", {
      runId: diagnosticRunId,
      sourceType,
      candidateCount: candidates.length,
      cursor: result.nextIndex,
      startScrollPasses,
      savedProcessedCount: processedUrlByKey.size,
      alreadyMessagedCount: alreadyMessaged.size,
      pageState: await readPageDiagnosticState(),
    }, candidates.length > 0 ? "ok" : "step");
    if (startScrollPasses > 0 && sourceType !== "groupPosts" && !reuseExistingSourceViewport && !isStopped()) {
      emit(`Restoring the saved ${sourceListLabel} position (${startScrollPasses} scrolls).`);
      for (let restored = 0; restored < startScrollPasses && !isStopped(); restored++) {
        const scrollState = await scrollSourceListAndCheckChat(`Restoring ${sourceListLabel} position`);
        if (!scrollState.scrolled) {
          appendGoogleChromeDmDiagnostic(profileId, "source-position-restore-ended", {
            runId: diagnosticRunId,
            sourceType,
            restoredScrolls: restored,
            requestedScrolls: startScrollPasses,
            scrollTarget: scrollState.target,
            scrollTop: scrollState.top,
            scrollMaxTop: scrollState.maxTop,
            visibleCandidateCount: candidates.length,
            savedProcessedCount: processedUrlByKey.size,
          });
          log(
            `[googleChromeDm:${profileId}] Saved ${sourceListLabel} position reached the list end after ` +
            `${restored} of ${startScrollPasses} scrolls ` +
            `(target=${scrollState.target}, top=${scrollState.top}/${scrollState.maxTop}, ` +
            `${candidates.length} profiles visible).`,
            "browser",
          );
          break;
        }
        scrollPasses++;
        result.scrollPasses = scrollPasses;
        candidates = await waitForFollowerRows(`restoring the saved ${sourceListLabel} position`);
      }
      log(
        `[googleChromeDm:${profileId}] Restored ${sourceListLabel} position after ${scrollPasses} scrolls; ` +
        `${candidates.length} profiles are visible.`,
        "browser",
      );
    } else if (reuseExistingSourceViewport && startScrollPasses > 0) {
      emit(`Keeping the already-open ${sourceListLabel} list position; not replaying its ${startScrollPasses} saved scrolls.`);
    } else if (!candidates.length && !isStopped() &&
      sourceType !== "groupMembers" && sourceType !== "groupPosts") {
      // Search the next Followers viewport immediately instead of waiting for
      // the empty opening viewport to time out before the first scroll.
      const initialScroll = await scrollSourceListAndCheckChat("Initial empty-list search");
      if (initialScroll.scrolled) {
        scrollPasses++;
        result.scrollPasses = scrollPasses;
        emit("Scrolled the Followers list to search the next viewport.");
        await waitAtRandomCheckpoint(5, 10, `after scrolling the configured ${sourceListLabel} page`);
      }
    }
    if (isStopped()) {
      if (sourceType === "groupPosts") result.stopped = true;
      return result;
    }
    candidates = await waitForFollowerRows("loading the initial Followers list");
    await captureWorkflowProbe("initial-followers-collected");
    let needsMessageDelay = false;
    const followersUrl = new URL(targetUrl.href);
    const isFollowersPage = () => {
      try {
        const current = new URL(session.page.url());
        if (sourceType === "groupPosts") {
          return isGoogleChromeGroupPostsSourcePage(
            followersUrl.href,
            current.href,
            groupPostSourcePostUrl,
          );
        }
        if (!/(^|\.)facebook\.com$/i.test(current.hostname) ||
            current.pathname !== followersUrl.pathname) return false;
        for (const [key, value] of followersUrl.searchParams) {
          if (current.searchParams.get(key) !== value) return false;
        }
        return true;
      } catch { return false; }
    };
    const loadSettledViewport = async () => {
      const rows = await waitForFollowerRows("loading a settled Followers viewport");
      return { rows };
    };
    const refreshFollowersPage = async (reason: string): Promise<void> => {
      appendGoogleChromeDmDiagnostic(profileId, "source-refresh-start", {
        runId: diagnosticRunId,
        reason,
        sourceType,
        currentPageUrl: session.page.url(),
        sent: result.sent,
        target: targetSends,
        attempted: result.attempted,
        cursor: result.nextIndex,
        scrollPasses,
        visibleCandidateCount: candidates.length,
        pageState: await readPageDiagnosticState(),
      });
      emit(
        `No additional ${sourceListLabel} rows became available after ${result.sent}/${targetSends} confirmed messages; ` +
        `keeping the run active and refreshing to check for more users (${reason}).`,
        "step",
      );
      await waitAtRandomCheckpoint(30, 45, "before refreshing the Followers page");
      if (isStopped()) return;
      let savedPosition = followersListPosition;
      savedPosition = isFollowersPage()
        ? await session.page.evaluate(captureGoogleChromeDmFollowersScroll).catch(() => followersListPosition)
        : followersListPosition;
      if (savedPosition && Number.isFinite(savedPosition.top)) {
        followersListPosition = savedPosition;
        log(
          `[googleChromeDm:${profileId}] Saving Followers position before refresh ` +
          `(surface=${savedPosition.target}, top=${savedPosition.top} of ${savedPosition.maxTop}, ` +
          `anchor=${savedPosition.anchor ? "yes" : "no"})`,
          "browser",
        );
      }
      try {
        session.navProtectedUntil = Date.now() + 35_000;
        await session.page.goto(targetUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
        const initialRows = await waitForFollowerRows("refreshing the Followers page");
        if (isStopped()) return;
        if (savedPosition) {
          const restoredPosition = await session.page.evaluate(restoreGoogleChromeDmFollowersScroll, savedPosition)
            .catch(() => null);
          log(
            `[googleChromeDm:${profileId}] Followers position after refresh: ` +
            (restoredPosition
              ? `restored=${restoredPosition.restored}, surface=${restoredPosition.target}, top=${restoredPosition.top}, ` +
                `anchorFound=${restoredPosition.anchorFound}, moved=${restoredPosition.delta}`
              : "unavailable"),
            "browser",
          );
          candidates = await waitForFollowerRows("restoring the Followers list after refresh");
        } else {
          candidates = initialRows;
        }
        result.scrollPasses = scrollPasses;
        await captureWorkflowProbe("followers-refresh-settled");
        emit(
          `${sourceListLabel} page refreshed with ${candidates.length} visible profiles; ` +
          `${result.sent}/${targetSends} confirmed messages so far, at the saved list position.`,
          "step",
        );
        appendGoogleChromeDmDiagnostic(profileId, "source-refresh-complete", {
          runId: diagnosticRunId,
          visibleCandidateCount: candidates.length,
          savedPositionRestored: !!savedPosition,
          cursor: result.nextIndex,
          scrollPasses,
          pageState: await readPageDiagnosticState(),
        });
      } catch (error: any) {
        if (isStopped()) return;
        const refreshError = String(error?.message ?? error);
        appendGoogleChromeDmDiagnostic(profileId, "source-refresh-error", {
          runId: diagnosticRunId,
          errorName: String(error?.name ?? "Error"),
          errorCode: error?.code ?? null,
          errorMessage: refreshError.slice(0, 800),
          stack: String(error?.stack ?? "").split("\n").slice(0, 6).join("\n"),
          frameDetachEvents: detachedFrameEvents,
          pageState: await readPageDiagnosticState(),
        }, "error");
        if (/detached Frame|Execution context was destroyed/i.test(refreshError)) {
          emit(
            "Facebook replaced a page frame during refresh; reloading the member list and resuming without repeating a message.",
            "step",
          );
          try {
            await session.page.goto(targetUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
            candidates = await waitForFollowerRows("recovering the member list after a frame change");
            if (savedPosition) {
              await session.page.evaluate(restoreGoogleChromeDmFollowersScroll, savedPosition).catch(() => null);
              candidates = await waitForFollowerRows("restoring the member list after a frame change");
            }
            result.scrollPasses = scrollPasses;
            emit(
              `Recovered the member list after a frame change; ${candidates.length} visible profiles are ready.`,
              "ok",
            );
            appendGoogleChromeDmDiagnostic(profileId, "source-refresh-frame-recovered", {
              runId: diagnosticRunId,
              visibleCandidateCount: candidates.length,
              savedPositionAvailable: !!savedPosition,
              scrollPasses,
              pageState: await readPageDiagnosticState(),
            }, "ok");
            return;
          } catch (recoveryError: any) {
            appendGoogleChromeDmDiagnostic(profileId, "source-refresh-frame-recovery-failed", {
              runId: diagnosticRunId,
              errorName: String(recoveryError?.name ?? "Error"),
              errorCode: recoveryError?.code ?? null,
              errorMessage: String(recoveryError?.message ?? recoveryError).slice(0, 800),
              stack: String(recoveryError?.stack ?? "").split("\n").slice(0, 6).join("\n"),
              frameDetachEvents: detachedFrameEvents,
              pageState: await readPageDiagnosticState(),
            }, "error");
            log(
              `[googleChromeDm:${profileId}] Member-list frame recovery did not complete: ` +
              `${String(recoveryError?.message ?? recoveryError).slice(0, 180)}`,
              "browser",
            );
          }
        }
        candidates = [];
        log(
          `[googleChromeDm:${profileId}] Followers refresh did not produce readable rows; ` +
          `the run remains active (${refreshError.slice(0, 180)})`,
          "browser",
        );
        emit("Followers are not readable yet; the run remains active and will check again.", "step");
      }
    };
    // Where the Followers list stood when the run left for a profile, so the list
    // can be put back there on the way home. Without it, closing the chat panel or
    // a Followers reload leaves the list at the top and the run scrolls the whole
    // list again before it reaches the next user.
    let followersListPosition: {
      top: number;
      maxTop: number;
      target: string;
      anchor: string | null;
      anchorOffset: number;
    } | null = null;
    const returnToFollowersViewport = async (profileName: string) => {
      // Closing the profile tab is the whole return journey when a profile tab was
      // used: the Followers tab was never navigated away from, so it still holds
      // the exact row, scroll offset and rendered rows the run was working from.
      const usedSeparateProfileTab = !!dmWorkTab && !dmWorkTab.isClosed();
      const backOnFollowersTab = await closeDmWorkTab(`after ${profileName}`);
      const sourceTabWasAlreadyOnList = isFollowersPage();
      if (!isFollowersPage()) {
        log(
          `[googleChromeDm:${profileId}] Returning from ${profileName} to the configured Followers URL` +
          (backOnFollowersTab ? " (its tab is active but on another URL)" : " (the Followers tab is not available)"),
          "browser",
        );
        // The Followers list, the profile page and the opened chat are separate
        // history entries, so one Back only returns to the profile. Step back until
        // the Followers page is active instead of reloading the URL, which throws
        // away the scroll position the run was working from.
        let backAttempts = 0;
        while (!isFollowersPage() && backAttempts < 3) {
          backAttempts++;
          try {
            await session.page.goBack({ waitUntil: "domcontentloaded", timeout: 30_000 });
          } catch (error: any) {
            log(
              `[googleChromeDm:${profileId}] Browser Back attempt ${backAttempts} did not finish ` +
              `(${String(error?.message ?? error).slice(0, 120)}); checking the current page`,
              "browser",
            );
          }
          if (!isFollowersPage()) await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (!isFollowersPage()) {
          log(
            `[googleChromeDm:${profileId}] Browser history did not reach the Followers page after ${backAttempts} Back step(s); ` +
            `reloading the configured Followers URL`,
            "browser",
          );
          await session.page.goto(targetUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
        } else {
          log(
            `[googleChromeDm:${profileId}] Returned to the configured Followers URL with browser Back after ${backAttempts} step(s)`,
            "browser",
          );
        }
        if (!isFollowersPage()) {
          throw new Error("The configured Followers URL could not be restored.");
        }
      }
      log(`[googleChromeDm:${profileId}] Followers source tab is active before the return wait`, "browser");
      // A dedicated recipient tab leaves the source page live and untouched. Do not
      // apply an anchor delta to Facebook's virtualized list in that case: the DOM
      // can move the saved anchor during rendering, and applying that delta can jump
      // the source list backwards even though its scroll position never changed.
      if (followersListPosition && !(usedSeparateProfileTab && sourceTabWasAlreadyOnList)) {
        const restoredPosition = await session.page.evaluate(restoreGoogleChromeDmFollowersScroll, followersListPosition)
          .catch(() => null);
        log(
          `[googleChromeDm:${profileId}] Followers position restore: ` +
          (restoredPosition
            ? `restored=${restoredPosition.restored}, surface=${restoredPosition.target}, top=${restoredPosition.top}, ` +
              `anchorFound=${restoredPosition.anchorFound}, moved=${restoredPosition.delta}, saved=${followersListPosition.top}`
            : "unavailable"),
          "browser",
        );
      } else if (followersListPosition && usedSeparateProfileTab && sourceTabWasAlreadyOnList) {
        log(
          `[googleChromeDm:${profileId}] Kept the live source-list scroll position after ${profileName}; ` +
          `the source tab was not navigated away from (saved top=${followersListPosition.top}).`,
          "browser",
        );
      }
      await captureWorkflowProbe("followers-return-domcontentloaded");
      await waitAtRandomCheckpoint(5, 10, "after returning to the configured Followers URL");
      if (isStopped()) {
        log(`[googleChromeDm:${profileId}] Stop requested during the return wait; browser remains on the configured Followers URL`, "browser");
        return;
      }
      const restored = await loadSettledViewport();
      candidates = restored.rows;
      await captureWorkflowProbe("followers-return-settled");
      emit("Followers viewport restored and ready before continuing.");
    };
    let messageClickMonotonicAt: bigint | null = null;
    const elapsedSinceMessageClickMs = () => messageClickMonotonicAt === null
      ? null
      : Math.round(Number(process.hrtime.bigint() - messageClickMonotonicAt) / 1_000_000);
    const skipUnavailableRecipient = async (candidate: { url: string; name: string }): Promise<boolean> => {
      const recipientKey = googleChromeDmRecipientKey(candidate.url);
      const pendingAttempt = !!recipientKey && pendingContacts.has(recipientKey);
      markProcessed(candidate.url);
      unconfirmedThisRun.add(profileKey(candidate.url) ?? candidate.url);
      result.skipped++;
      logUserOutcome(
        candidate,
        "SKIPPED",
        pendingAttempt
          ? "Facebook says this chat is unavailable until the recipient next logs into Messenger. No new message was sent; the prior unconfirmed attempt remains pending."
          : "Facebook says this chat is unavailable until the recipient next logs into Messenger. No message was sent.",
      );
      log(
        `[googleChromeDm:${profileId}] ${profileKey(candidate.url)}: chat unavailable until the recipient next logs into Messenger; skipping only this user`,
        "browser",
      );
      emit(`${candidate.name} cannot be messaged until they next log into Messenger; skipping this user and continuing.`, "step");
      try {
        await closeOpenChats(`${profileKey(candidate.url)}: chat unavailable, before returning to the Followers list`);
        await returnToFollowersViewport(candidate.name);
        return true;
      } catch (error: any) {
        result.failed++;
        emit(
          `Could not restore the Followers list after skipping ${candidate.name}; the run stopped ` +
          `(${String(error?.message ?? error).slice(0, 160)}).`,
          "fail",
        );
        return false;
      }
    };
    // The Followers tab must stay exactly where it is. Navigating it to a profile
    // and coming back re-renders the whole list from the top, which is why every
    // user used to cost a full re-scroll from the first row. Each selected profile
    // is opened in its own tab instead, and the untouched Followers tab is made
    // active again between users, so the list always resumes at the row the run
    // was working from.
    const followersTab = sourceTab;
    let stopAfterProfileIdentityMismatch = false;
    const switchActiveTab = async (page: Page) => {
      const selection = await selectGoogleChromeDmTab(page, profileId);
      const index = session.pages.indexOf(page);
      if (index >= 0) session.activePage = index;
      session.page = page;
      session.lastUrl = "";
      log(`[googleChromeDm:${profileId}] DM tab selected: ${selection}; minimized windows are not restored`, "browser");
      sendTabsUpdate(profileId);
      // The run pauses screenshots/screencast so minimized Chrome never blocks
      // its own automation on a compositor capture.
      if (!pausedScreencastProfiles.has(profileId)) {
        await stopScreencast(profileId).catch(() => {});
        startScreencast(profileId).catch(() => {});
      }
    };
    const openDmWorkTab = async (): Promise<Page | null> => {
      if (dmWorkTab && !dmWorkTab.isClosed()) {
        await switchActiveTab(dmWorkTab);
        return dmWorkTab;
      }
      try {
        // Preserve the current native window state: a visible Chrome window gets
        // a foreground recipient tab, while minimized or unreadable windows keep
        // the tab in the background so automation never restores Chrome.
        const sourceSelection = await selectGoogleChromeDmTab(followersTab, profileId);
        const background = sourceSelection !== "selected";
        log(
          `[googleChromeDm:${profileId}] Creating the recipient tab ${background ? "in the background" : "in the visible foreground"} ` +
          `(source window state=${sourceSelection})`,
          "browser",
        );
        const workTab = await (session.browser as any).newPage({ background }) as Page;
        workTab.once("close", () => {
          log(
            `[googleChromeDm:${profileId}] Recipient profile tab emitted a close event; ` +
            `elapsedSinceMessageClickMs=${elapsedSinceMessageClickMs() ?? "n/a"}.`,
            "browser",
          );
        });
        await installGoogleChromeDmBackgroundVisibility(workTab, profileId);
        const tabMeta = buildUAMetadata(session.userAgent);
        await (tabMeta ? workTab.setUserAgent(session.userAgent, tabMeta as any) : workTab.setUserAgent(session.userAgent));
        await workTab.setViewport({ width: 1280, height: 760 });
        await applyStealthScripts(workTab, session.userAgent, session.resolvedTZ, session.userAgentApi);
        (workTab as any).on("filechooser", (chooser: any) => {
          if (automatedFileChooserPages.has(workTab)) return;
          pendingFileChoosers.set(profileId, chooser);
          const current = sessions.get(profileId);
          if (current) wsWrite(current.ws, { type: "fileChooserNeeded" });
        });
        session.pages.push(workTab);
        dmWorkTab = workTab;
        await switchActiveTab(workTab);
        log(
          `[googleChromeDm:${profileId}] Opened a separate tab for the selected profile; the Followers tab keeps its scroll position`,
          "browser",
        );
        return workTab;
      } catch (error: any) {
        dmWorkTab = null;
        log(
          `[googleChromeDm:${profileId}] A separate profile tab could not be opened ` +
          `(${String(error?.message ?? error).slice(0, 160)}); working in the Followers tab instead`,
          "browser",
        );
        return null;
      }
    };
    // Closes the profile tab and makes the Followers tab active again. Returns true
    // when the session is back on the Followers tab, false when that tab is no
    // longer available (the caller then falls back to reloading the configured URL).
    const closeDmWorkTab = async (stage: string) => {
      const workTab = dmWorkTab;
      if (workTab) {
        log(
          `[googleChromeDm:${profileId}] Recipient profile tab close requested: ${stage}; ` +
          `elapsedSinceMessageClickMs=${elapsedSinceMessageClickMs() ?? "n/a"}.`,
          "browser",
        );
        // The chat belonged to the closed tab's page, so nothing is left docked
        // over the Followers list.
        chatMayBeOpen = false;
        // Keep the recipient page selected in session state until its conversation
        // and tab are closed. Only then move the session back to the Followers tab.
        try { await workTab.close(); } catch {}
        dmWorkTab = null;
        const workIndex = session.pages.indexOf(workTab);
        if (workIndex >= 0) session.pages.splice(workIndex, 1);
        const followersIndex = session.pages.indexOf(followersTab);
        if (followersIndex >= 0) {
          session.activePage = followersIndex;
          session.page = followersTab;
        }
        session.lastUrl = "";
        if (session.activePage >= session.pages.length) session.activePage = session.pages.length - 1;
        if (session.page !== followersTab) session.page = session.pages[session.activePage] ?? followersTab;
        log(
          `[googleChromeDm:${profileId}] Closed the profile tab ${stage}; the Followers list was never navigated away ` +
          `and keeps its position`,
          "browser",
        );
      }
      if (session.page === followersTab) {
        if (workTab) await switchActiveTab(followersTab);
        return true;
      }
      if (!session.pages.includes(followersTab)) {
        log(`[googleChromeDm:${profileId}] The Followers tab is no longer open; the configured Followers URL will be reloaded`, "browser");
        return false;
      }
      await switchActiveTab(followersTab);
      return true;
    };
    emit(`Followers viewport ready (${candidates.length} visible profiles).`);

    // Work one unprocessed visible profile at a time. Return to the same settled
    // follower viewport after each chat; scroll only when every visible row was handled.
    // Profiles whose conversation could not be classified are skipped for the rest of
    // this run (never sent to, never retried in a loop) without ending it.
    const unconfirmedThisRun = new Set<string>();
    while (!isStopped() && result.sent < targetSends && !stopAfterProfileIdentityMismatch) {
      let candidate: {
        url: string; name: string; photoUrl?: string; photoPending?: boolean;
        isPostAuthor?: boolean;
      } | null = null;
      for (const visibleCandidate of candidates) {
        const key = profileKey(visibleCandidate.url);
        if (!key) {
          logUserScan(visibleCandidate, "SKIPPED", "The link could not be verified as a Facebook profile.");
          continue;
        }
        if (unconfirmedThisRun.has(key)) {
          logUserScan(
            visibleCandidate,
            "SKIPPED",
            "The conversation could not be classified earlier in this run; no message was sent.",
          );
          continue;
        }
        const previous = discovered.get(key);
        discovered.set(key, {
          ...visibleCandidate,
          photoUrl: visibleCandidate.photoUrl ?? previous?.photoUrl,
        });
        const isGroupPostAuthor = sourceType === "groupPosts" && visibleCandidate.isPostAuthor === true;
        const mayRevisitUnmessagedPostAuthor = isGroupPostAuthor &&
          !alreadyMessaged.has(googleChromeDmRecipientKey(visibleCandidate.url) ?? "");
        if (processedUrlByKey.has(key) && !mayRevisitUnmessagedPostAuthor) {
          previouslyProcessed.set(key, visibleCandidate.name);
          logUserScan(
            visibleCandidate,
            "SKIPPED",
            "Already handled in saved “Continue where left off” progress; not reopened.",
          );
          continue;
        }
        const reason = candidateFilterReason(visibleCandidate, {
          skipGirlsOnly: isGroupPostAuthor,
        });
        if (reason) {
          markProcessed(visibleCandidate.url);
          result.skipped++;
          filterCounts[reason.filter]++;
          logUserScan(visibleCandidate, "SKIPPED", reason.reason);
          continue;
        }
        candidate = visibleCandidate;
        result.totalEligible++;
        logUserScan(
          visibleCandidate,
          "ELIGIBLE",
          "Passed the configured name filters; opening the profile to check Message and conversation history.",
        );
        break;
      }

      if (!candidate) {
        if (sourceType === "groupPosts") {
          groupPostCandidates = null;
          if (!groupPostSourceExhausted && !isStopped()) {
            candidates = await collectGroupPostProfiles();
            if (candidates.length) continue;
          }
          emit(
            "The current Group Posts recipients were handled; no further eligible post was found.",
            "step",
          );
          break;
        }
        if (!isFollowersPage()) {
          emit("The Followers page is not active; restoring it while keeping the message target pending.", "step");
          await refreshFollowersPage("restoring the configured page");
          continue;
        }
        const scrollState = await scrollSourceListAndCheckChat("Scanning the next source-list viewport");
        await captureWorkflowProbe("followers-scroll");
        if (!scrollState.scrolled) {
          appendGoogleChromeDmDiagnostic(profileId, "source-list-scroll-ended", {
            runId: diagnosticRunId,
            sourceType,
            scrollTarget: scrollState.target,
            scrollTop: scrollState.top,
            scrollMaxTop: scrollState.maxTop,
            visibleCandidateCount: candidates.length,
            discoveredCount: discovered.size,
            savedProcessedCount: processedUrlByKey.size,
            successfulMessages: result.sent,
            successfulMessageTarget: targetSends,
          });
          const endWaitStartedAt = Date.now();
          let endWaits = 0;
          const endState = await waitForGoogleChromeDmFollowersEnd(
            async () => {
              const nextScroll = await scrollSourceListAndCheckChat("Checking for more source-list rows");
              if (nextScroll.scrolled) {
                return {
                  scrolled: true,
                  signature: `${nextScroll.target}:${nextScroll.top}:${nextScroll.maxTop}`,
                };
              }
              const visibleRows = await collectSourceProfiles();
              return {
                scrolled: false,
                signature: JSON.stringify({
                  target: nextScroll.target,
                  top: nextScroll.top,
                  maxTop: nextScroll.maxTop,
                  profiles: visibleRows.map(row => profileKey(row.url) ?? row.name),
                }),
              };
            },
            isStopped,
            4,
            async () => {
              endWaits++;
              await waitAtRandomCheckpoint(
                12,
                15,
                `waiting for Facebook to load more ${sourceListLabel} rows (check ${endWaits})`,
              );
            },
          );
          if (isStopped()) break;
          if (endState.scrolled) {
            scrollPasses++;
            result.scrollPasses = scrollPasses;
            await waitAtRandomCheckpoint(5, 10, `after delayed ${sourceListLabel} rows became scrollable`);
            if (isStopped()) break;
            const settled = await loadSettledViewport();
            candidates = settled.rows;
            await captureWorkflowProbe("followers-delayed-load-settled");
            log(
              `[googleChromeDm:${profileId}] Facebook exposed more ${sourceListLabel} rows after ` +
              `${Date.now() - endWaitStartedAt}ms; continuing without refreshing the list.`,
              "browser",
            );
            continue;
          }
          if (!endState.exhausted) break;
          appendGoogleChromeDmDiagnostic(profileId, "source-list-exhausted", {
            runId: diagnosticRunId,
            sourceType,
            stableProbes: endState.probes,
            durationMs: Date.now() - endWaitStartedAt,
            scrollPasses,
            visibleCandidateCount: candidates.length,
            discoveredCount: discovered.size,
            eligibleCount: result.totalEligible,
            savedProcessedCount: processedUrlByKey.size,
            successfulMessages: result.sent,
            successfulMessageTarget: targetSends,
          });
          log(
            `[googleChromeDm:${profileId}] No additional ${sourceListLabel} rows became scrollable or appeared across ` +
            `${endState.probes} checks over ${Date.now() - endWaitStartedAt}ms, after ${scrollPasses} scrolls; ` +
            `${discovered.size} profiles seen, ${result.totalEligible} eligible, ` +
            `${result.sent}/${targetSends} confirmed messages.`,
            "browser",
          );
          await refreshFollowersPage("the current list stayed unchanged while Facebook had time to load more");
          continue;
        }
        scrollPasses++;
        result.scrollPasses = scrollPasses;
        await waitAtRandomCheckpoint(5, 10, "after scrolling the configured Followers page");
        if (isStopped()) break;
        const settled = await loadSettledViewport();
        candidates = settled.rows;
        await captureWorkflowProbe("followers-scroll-settled");
        log(
          `[googleChromeDm:${profileId}] Scroll ${scrollPasses} settled and refreshed; ` +
          `${candidates.length} profiles visible, ${result.totalEligible} eligible so far`,
          "browser",
        );
        continue;
      }

      const failuresBeforeCandidate = result.failed;
      const selected = [candidate];
      const startIndex = result.nextIndex;
      for (const candidate of selected) {
      if (result.sent >= amount) break;
      if (needsMessageDelay && !isStopped()) {
        await waitForGoogleChromeDmDelay(delayMin + Math.random() * (delayMax - delayMin), isStopped);
        needsMessageDelay = false;
      }
      if (isStopped()) {
        result.stopped = true;
        logUserOutcome(candidate, "STOPPED", "Stop was pressed before this profile was opened; no message was attempted.", "stop");
        break;
      }
      result.attempted++;
      result.attemptedUrls.push(cleanUrl(candidate.url));
      result.nextIndex = startIndex + 1;

      const expectedProfileKey = profileKey(candidate.url);
      if (!expectedProfileKey) {
        result.failed++;
        logUserOutcome(candidate, "FAILED", "The selected link could not be verified as a Facebook user profile.", "fail");
        emit("Skipped a candidate without a verified Facebook user profile.");
        continue;
      }

      const navigationStartedAt = Date.now();
      await captureWorkflowProbe("before-profile-navigation");
      if (chatMayBeOpen && !isStopped()) {
        // A chat left open by an earlier profile must not follow us into the next
        // one, so it is closed here instead of assumed to be gone.
        await closeOpenChats(`${expectedProfileKey}: before opening the next profile`);
      }
      // Remember the Followers row the run is working from, so the return puts the
      // list back there instead of at the top of the list.
      const savedFollowersPosition = await session.page.evaluate(captureGoogleChromeDmFollowersScroll)
        .catch(() => null);
      if (savedFollowersPosition && Number.isFinite(savedFollowersPosition.top)) {
        followersListPosition = savedFollowersPosition;
        log(
          `[googleChromeDm:${profileId}] ${expectedProfileKey}: saved the Followers position ` +
          `(surface=${savedFollowersPosition.target}, top=${savedFollowersPosition.top} of ${savedFollowersPosition.maxTop}, ` +
          `anchor=${savedFollowersPosition.anchor ? "yes" : "no"}) for the return`,
          "browser",
        );
      }
      // Work this user in its own tab so the Followers tab — and the exact row the
      // run is working through — is never navigated away from.
      const profileTab = await openDmWorkTab();
      if (!profileTab) {
        result.failed++;
        markProcessed(candidate.url);
        unconfirmedThisRun.add(profileKey(candidate.url) ?? candidate.url);
        log(
          `[googleChromeDm:${profileId}] ${expectedProfileKey}: a separate profile tab was not available; ` +
          `skipping without navigating or sending from the Followers tab`,
          "browser",
        );
        logUserOutcome(
          candidate,
          "FAILED",
          "A dedicated recipient tab could not be created; the Followers tab was left untouched and no message was sent.",
          "fail",
        );
        emit("Could not open a dedicated recipient tab; no message was sent, and the Followers tab was left untouched.", "fail");
        continue;
      }
      const recipientPage = profileTab;
      const stopForProfileIdentityMismatch = async () => {
        const recipientProfileKey = profileKey(recipientPage.url());
        const sessionProfileKey = profileKey(session.page.url());
        result.failed++;
        stopAfterProfileIdentityMismatch = true;
        result.notice =
          "Send DMs stopped because Facebook opened a different profile from the selected recipient. " +
          "No further profiles were opened.";
        log(
          `[googleChromeDm:${profileId}] profile navigation identity mismatch: ` +
          `expected=${expectedProfileKey}, recipientTab=${recipientProfileKey || "unrecognized"}, ` +
          `activeSessionTab=${sessionProfileKey || "unrecognized"}, ` +
          `recipientTabIndex=${session.pages.indexOf(recipientPage)}, activeTabIndex=${session.activePage}, ` +
          `openPageCount=${session.pages.length}`,
          "fail",
        );
        logUserOutcome(candidate, "FAILED", result.notice, "fail");
        emit(result.notice, "fail");
        await closeDmWorkTab("after a profile identity mismatch");
      };
      let navigationFailure = "";
      try {
        await recipientPage.goto(candidate.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      } catch (error: any) {
        navigationFailure = String(error?.message ?? error ?? "navigation failed").slice(0, 160);
        if (profileKey(recipientPage.url()) !== expectedProfileKey) {
          await stopForProfileIdentityMismatch();
          continue;
        }
        log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: navigation timed out after ${Date.now() - navigationStartedAt}ms, but the profile URL is active; waiting for its controls`, "browser");
      }
      if (isStopped()) {
        result.stopped = true;
        logUserOutcome(candidate, "STOPPED", "Stop was pressed while the profile was loading; no message was attempted.", "stop");
        break;
      }
      if (profileKey(recipientPage.url()) !== expectedProfileKey) {
        await stopForProfileIdentityMismatch();
        continue;
      }
      // Navigation can leave Chrome's native tab selection on the source tab,
      // even though session.page points at this recipient. Re-activate the
      // recipient after navigation and before any Message/composer interaction.
      await switchActiveTab(recipientPage);
      log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: recipient tab reselected after profile navigation; source tab stays untouched until send and chat close`, "browser");

      const navigationElapsed = Date.now() - navigationStartedAt;
      const navigationTiming = await recipientPage.evaluate(() => {
        const entry = (globalThis as any).performance?.getEntriesByType?.("navigation")?.[0];
        const elapsed = (value: number) => Number.isFinite(value) && value > 0 ? Math.round(value) : null;
        return {
          readyState: (globalThis as any).document?.readyState ?? "unknown",
          domContentLoadedMs: elapsed(entry?.domContentLoadedEventEnd - entry?.startTime),
          loadEventMs: elapsed(entry?.loadEventEnd - entry?.startTime),
        };
      }).catch(() => null);
      log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: profile navigation returned after ${navigationElapsed}ms; timing=${JSON.stringify(navigationTiming)}${navigationFailure ? "; navigation timed out but URL matched" : ""}`, "browser");
      await captureWorkflowProbe("profile-domcontentloaded");
      await waitAtRandomCheckpoint(3, 5, "after the selected profile loads");
      if (isStopped()) {
        logUserOutcome(candidate, "STOPPED", "Stop was pressed while waiting for the profile to load; no message was attempted.", "stop");
        break;
      }

      let messageButtonClicked = false;
      let messageButtonFailure = "";
      let messageButtonAttempts = 0;
      // Set when the blue primary control is a Sign up / Log in control rather
      // than Message. Facebook shows that instead of Message for users this
      // account cannot message; the run must skip just that user.
      let blueControlWasSignup = false;
      // Set when the blue primary control is a WhatsApp control instead of Message.
      // Facebook renders WhatsApp as the filled blue button on profiles that link
      // WhatsApp; clicking it opens a WhatsApp surface rather than a Messenger
      // composer, so that user is skipped and the run moves to the next one.
      let blueControlWasWhatsapp = false;
      const messageButtonWaitStartedAt = Date.now();
      const messageButtonDeadline = messageButtonWaitStartedAt + 30_000;
      let messageClickedAt = 0;
      let stopChatNetworkTrace: (() => void) | null = null;
      log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: locating the visible Message control for up to 30 seconds`, "browser");
      while (!messageButtonClicked && Date.now() < messageButtonDeadline) {
        if (isStopped()) {
          result.stopped = true;
          break;
        }
        if (profileKey(recipientPage.url()) !== expectedProfileKey) {
          messageButtonFailure = "The selected profile changed before the Message click.";
          break;
        }

        let buttonHandle: any;
        try {
          const remainingMs = Math.max(1, messageButtonDeadline - Date.now());
          messageButtonAttempts++;
          buttonHandle = await recipientPage.waitForFunction(
            findGoogleChromeDmMessageButton,
            { timeout: Math.min(1_000, remainingMs), polling: 100 },
          );
          const messageButton = buttonHandle.asElement();
          if (!messageButton) {
            messageButtonFailure = "The current Message control was not a live element.";
            await new Promise(resolve => setTimeout(resolve, Math.min(150, remainingMs)));
            continue;
          }
          if (await messageButton.evaluate(isGoogleChromeDmSignupControl).catch(() => false)) {
            blueControlWasSignup = true;
            messageButtonFailure = "The profile's blue primary control is a Sign up / Log in control, not Message.";
            break;
          }
          if (await messageButton.evaluate(isGoogleChromeDmWhatsappControl).catch(() => false)) {
            blueControlWasWhatsapp = true;
            messageButtonFailure = "The profile's blue primary control is a WhatsApp control, not Message.";
            log(
              `[googleChromeDm:${profileId}] ${expectedProfileKey}: the blue primary control is WhatsApp, not Message; ` +
              `skipping this user instead of opening a WhatsApp surface`,
              "browser",
            );
            break;
          }
          stopChatNetworkTrace ??= startChatNetworkTrace();
          await captureWorkflowProbe("before-message-click");
          await messageButton.click();
          messageButtonClicked = true;
          chatMayBeOpen = true;
          messageClickedAt = Date.now();
          messageClickMonotonicAt = process.hrtime.bigint();
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: Message control clicked after ${Date.now() - messageButtonWaitStartedAt}ms (${messageButtonAttempts} lookup attempt${messageButtonAttempts === 1 ? "" : "s"})`, "browser");
          emit("Waiting 20 seconds after clicking Message; logging PC and monotonic timing each second.");
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: 20-second Message wait started ` +
            `PC local=${new Date().toLocaleString()}, PC UTC=${new Date().toISOString()}, ` +
            `monotonicMs=${Math.round(performance.now())}`,
            "browser",
          );
          const messageWaitResult = await waitForGoogleChromeDmFixedDelay(20, tick => {
            log(
              `[googleChromeDm:${profileId}] ${expectedProfileKey}: Message wait tick ` +
              `${tick.tick}; PC local=${tick.pcLocalTime}; PC UTC=${tick.pcUtcTime}; ` +
              `wallElapsed=${tick.wallElapsedMs}ms; monotonicElapsed=${tick.monotonicElapsedMs}ms; ` +
              `wallVsMonotonicDrift=${tick.wallMonotonicDriftMs}ms`,
              "browser",
            );
          });
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: 20-second Message wait finished ` +
            `${JSON.stringify(messageWaitResult)}`,
            "browser",
          );
          if (isStopped()) {
            result.stopped = true;
            break;
          }
          await captureWorkflowProbe("message-click-plus-wait", candidate.name);
        } catch (error: any) {
          stopChatNetworkTrace?.();
          stopChatNetworkTrace = null;
          messageButtonFailure = String(error?.message ?? error ?? "browser click failed").slice(0, 180);
          const transientNode = /node is detached from document|not attached to the dom|node is either not clickable or not an element/i.test(messageButtonFailure);
          if (transientNode) {
            log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: Message click attempt ${messageButtonAttempts} hit a transient stale/non-clickable node; searching again`, "browser");
            await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, messageButtonDeadline - Date.now()))));
          } else {
            const timedOut = error?.name === "TimeoutError" || /timeout|waiting failed.*exceeded/i.test(messageButtonFailure);
            if (!timedOut) break;
            if (Date.now() >= messageButtonDeadline) break;
          }
        } finally {
          await buttonHandle?.dispose().catch(() => {});
        }
      }
      if (result.stopped) {
        stopChatNetworkTrace?.();
        logUserOutcome(candidate, "STOPPED", "Stop was pressed while checking for the Message control.", "stop");
        break;
      }
      if (!messageButtonClicked) {
        stopChatNetworkTrace?.();
        // A profile whose page offers a blue Sign up / Log in control cannot be
        // messaged by this account. Read that from the live page as well, so a
        // control this pass could not resolve is still a skipped user instead of
        // the end of the whole run.
        const targetDiagnostics = await recipientPage.evaluate(diagnoseGoogleChromeDmMessageTarget)
          .catch(() => null);
        if (targetDiagnostics?.signupControlVisible) {
          blueControlWasSignup = true;
          messageButtonFailure = "The profile page shows a blue Sign up / Log in control instead of a Message control.";
        }
        // A blue WhatsApp control is treated the same way as Sign up: the profile's
        // filled blue button is WhatsApp rather than Message, so the run must not
        // click it. This user is skipped and the next one is processed.
        if (targetDiagnostics?.whatsappControlVisible) blueControlWasWhatsapp = true;
        if (blueControlWasSignup || blueControlWasWhatsapp) {
          // Facebook offers a blue Sign up / Log in or WhatsApp control instead of
          // Message for users this account cannot message from here. Abort only this
          // user: return to the Followers list and continue with the next one.
          markProcessed(candidate.url);
          result.skipped++;
          const controlName = blueControlWasWhatsapp ? "WhatsApp" : "Sign up / Log in";
          logUserOutcome(
            candidate,
            "SKIPPED",
            `Facebook offered ${controlName} instead of Message; this account cannot open a Messenger conversation from that control.`,
          );
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: the blue primary control is a ${controlName} control, not Message; skipping only this user` +
            (targetDiagnostics ? `; primaryControl=${JSON.stringify(targetDiagnostics)}` : ""),
            "browser",
          );
          emit(`${candidate.name} shows a ${controlName} button instead of Message; skipping this user and continuing.`, "step");
          try {
            await returnToFollowersViewport(candidate.name);
          } catch (error: any) {
            result.failed++;
            emit(
              `Could not restore the Followers list after skipping ${candidate.name}, so the run stopped ` +
              `(${String(error?.message ?? error).slice(0, 160)}).`,
              "fail",
            );
            break;
          }
          if (isStopped()) break;
          continue;
        }
        const buttonDiagnostics = await recipientPage.evaluate((expectedName: string) => {
          const doc = (globalThis as any).document;
          const styleOf = (globalThis as any).getComputedStyle as (element: any) => any;
          const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
            .replace(/\s+/g, " ").trim().toLowerCase();
          const main = doc?.querySelector("main,[role='main']");
          const messageCount = main ? (Array.from(main.querySelectorAll("button,[role='button']")) as any[])
            .filter(button => {
              const rect = button.getBoundingClientRect();
              const style = styleOf(button);
              if (!rect.width || !rect.height || style.display === "none" || style.visibility === "hidden") return false;
              return [button.getAttribute("aria-label"), button.getAttribute("title"), button.innerText]
                .filter(Boolean).some((label: string) => /^message$/i.test(label.replace(/\s+/g, " ").trim()));
            }).length : 0;
          return {
            readyState: doc?.readyState ?? "unknown",
            hasMain: !!main,
            profileNameMatched: !!main && normalize(main.innerText || "").includes(normalize(expectedName)),
            visibleMessageButtons: messageCount,
          };
        }, candidate.name).catch(() => null);
        const lookupElapsed = Date.now() - messageButtonWaitStartedAt;
        log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: Message control unavailable after ${lookupElapsed}ms and ${messageButtonAttempts} lookups; diagnostics=${JSON.stringify(buttonDiagnostics)}; primaryControl=${JSON.stringify(targetDiagnostics)}`, "browser");
        result.failed++;
        logUserOutcome(
          candidate,
          "FAILED",
          `No safely clickable Message control appeared after ${lookupElapsed}ms; ${messageButtonFailure || "live diagnostics did not identify an allowed Message control."} Diagnostics: ${JSON.stringify(buttonDiagnostics)}`,
          "fail",
        );
        emit(`The selected profile's Message button did not become safely clickable within 30 seconds; no message was entered. ${messageButtonFailure}`, "fail");
        break;
      }
      log(
        `[googleChromeDm:${profileId}] ${expectedProfileKey}: polling for the recipient's composer ` +
        `for up to 30 seconds after the initial Message wait`,
        "browser",
      );
      emit("Checking for the selected user's chat; continuing as soon as its composer is ready (up to 30 more seconds).");
      if (isStopped()) {
        result.stopped = true;
        break;
      }
      const unavailableBeforeComposer = await recipientPage
        .evaluate(findGoogleChromeDmUnavailableChat, candidate.name)
        .catch(() => false);
      if (unavailableBeforeComposer) {
        await skipUnavailableRecipient(candidate);
        break;
      }

      let composerHandle: any;
      const composerWaitStartedAt = Date.now();
      const composerReadyDeadline = composerWaitStartedAt + 30_000;
      try {
        composerHandle = await recipientPage.waitForFunction(
          findGoogleChromeDmComposer,
          { timeout: Math.max(1, composerReadyDeadline - Date.now()), polling: 200 },
          candidate.name,
        );
      } catch {
        stopChatNetworkTrace?.();
        const unavailableWithoutComposer = await recipientPage
          .evaluate(findGoogleChromeDmUnavailableChat, candidate.name)
          .catch(() => false);
        if (unavailableWithoutComposer) {
          await skipUnavailableRecipient(candidate);
          break;
        }
        result.failed++;
        log(
          `[googleChromeDm:${profileId}] ${expectedProfileKey}: recipient composer was not found within ` +
          `${Date.now() - composerWaitStartedAt}ms of the additional readiness window ` +
          `(${Date.now() - messageClickedAt}ms after Message click).`,
          "browser",
        );
        const diagnostics = await recipientPage.evaluate(diagnoseGoogleChromeDmComposer, candidate.name)
          .catch(() => null);
        const detail = diagnostics
          ? ` [composer diagnostics: path=${diagnostics.path || "unknown"}, visibleEditors=${diagnostics.visibleEditors}, supportedEditors=${diagnostics.supportedEditors}, recipientLabelEditors=${diagnostics.recipientLabelEditors}, visibleCloseControls=${diagnostics.visibleCloseControls}, recipientHeaderMatched=${diagnostics.recipientHeaderMatched}]`
          : " [composer diagnostics unavailable]";
        logUserOutcome(
          candidate,
          "FAILED",
          `Facebook did not render a recipient-matched message field within the readiness window; no text was entered.${detail}`,
          "fail",
        );
        emit(
          `The selected user's message field did not finish rendering; no text was entered. ` +
          `Skipping this profile and continuing toward the ${targetSends}-message target.${detail}`,
          "fail",
        );
        break;
      }
      if (isStopped()) {
        result.stopped = true;
        logUserOutcome(candidate, "STOPPED", "Stop was pressed after the chat opened; no message was entered.", "stop");
        await composerHandle.dispose();
        break;
      }
      // Facebook can swap the page's JS execution context after the composer is
      // first found, leaving this handle in a different world ("Argument should
      // belong to the same JavaScript world"). Resolve a handle in the current
      // context right before it is used.
      await composerHandle.dispose().catch(() => {});
      const composerRecheckStartedAt = Date.now();
      try {
        composerHandle = await recipientPage.waitForFunction(
          findGoogleChromeDmComposer,
          {
            timeout: Math.max(1, Math.min(15_000, composerReadyDeadline - Date.now())),
            polling: 200,
          },
          candidate.name,
        );
      } catch {
        stopChatNetworkTrace?.();
        result.failed++;
        log(
          `[googleChromeDm:${profileId}] ${expectedProfileKey}: recipient composer recheck failed ` +
          `${Date.now() - composerRecheckStartedAt}ms after lookup began ` +
          `(${Date.now() - messageClickedAt}ms after Message click; readiness deadline reached).`,
          "browser",
        );
        logUserOutcome(
          candidate,
          "FAILED",
          "The recipient-matched message field disappeared or could not be confirmed on recheck; no text was entered.",
          "fail",
        );
        emit("The selected user's message field could not be confirmed; no text was entered.");
        await closeDmWorkTab("after an unusable chat panel");
        continue;
      }
      let composer = composerHandle.asElement();
      if (!composer) {
        stopChatNetworkTrace?.();
        await composerHandle.dispose();
        result.failed++;
        logUserOutcome(
          candidate,
          "FAILED",
          "The message field handle was not usable after it was found; no text was entered.",
          "fail",
        );
        emit("The selected user's message field could not be confirmed; no text was entered.");
        await closeDmWorkTab("after an unusable chat panel");
        continue;
      }
      log(
        `[googleChromeDm:${profileId}] ${expectedProfileKey}: recipient-specific composer confirmed ` +
        `${Date.now() - composerWaitStartedAt}ms after the initial 30-second wait ` +
        `(${Date.now() - messageClickedAt}ms after Message click).`,
        "browser",
      );
      await captureWorkflowProbe("message-chat-ready", candidate.name);

      let sendMayHaveBeenTriggered = false;
      const attachedVideoFileName = options.videoPath ? path.basename(options.videoPath) : "";
      try {
        const recipientKey = googleChromeDmRecipientKey(candidate.url);
        const pendingAttempt = !!recipientKey && pendingContacts.has(recipientKey);
        stopChatNetworkTrace?.();
        stopChatNetworkTrace = null;
        let history: "existing" | "empty" | "inaccessible" | false = false;
        const historyStartedAt = Date.now();
        // Facebook renders the new-thread notice a few seconds after the panel
        // opens, and the panel state then has to stay settled. A 3-second window
        // timed out on slower renders, which reported a genuinely empty thread as
        // unknown; give it a real window instead of failing the chat.
        const historyHandle = await recipientPage.waitForFunction(
          inspectGoogleChromeDmHistory, { timeout: 15_000, polling: 200 }, composer, candidate.name,
        ).catch(() => null);
        const historyWaitMs = Date.now() - historyStartedAt;
        history = await historyHandle?.jsonValue().catch(() => false) ?? false;
        await historyHandle?.dispose();
        await captureWorkflowProbe("chat-history-checked", candidate.name);
        if (history === false) {
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: DOM chat history unavailable; ` +
            "skipping the optional screenshot fallback so minimized Chrome cannot block the run",
            "browser",
          );
        }
        log(
          `[googleChromeDm:${profileId}] ${expectedProfileKey}: conversation state ` +
          `DOM history=${history || "unknown"}, screenshot fallback=disabled for background-safe operation; ` +
          `history wait=${historyWaitMs}ms, pending=${pendingAttempt}, saved=${alreadyMessaged.has(recipientKey ?? "")}`,
          "browser",
        );
        if (history === "inaccessible") {
          await skipUnavailableRecipient(candidate);
          break;
        }
        if (history === "existing" && (options.skipAlreadyMessaged !== false || pendingAttempt)) {
          recordGoogleChromeDmContacts(historyFile, senderAccount, [candidate.url]);
          markProcessed(candidate.url);
          if (recipientKey) {
            alreadyMessaged.add(recipientKey);
            pendingContacts.delete(recipientKey);
          }
          result.skipped++;
          filterCounts.alreadyMessaged++;
          logUserOutcome(
            candidate,
            "SKIPPED",
            pendingAttempt
              ? "A previous send is still unconfirmed and Facebook shows existing conversation messages; no duplicate was sent."
              : "Skip already messaged users is enabled (or unspecified) and Facebook showed existing conversation messages.",
          );
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: Facebook shows existing message rows; ` +
            `${pendingAttempt ? "the pending-send safety check" : "Skip already messaged users"} prevented another send`,
            "browser",
          );
          // Close the panel this Message click opened: a Messenger panel survives
          // browser Back, so it would otherwise stay docked over the next profile.
          // The close is best-effort and never fails this skipped user's step.
          await closeOpenChats(`${expectedProfileKey}: existing conversation, before returning to the Followers list`);
          await returnToFollowersViewport(candidate.name);
          break;
        }
        if (history !== "empty" && history !== "existing") {
          // Nothing was typed, so an unclassified chat is skipped and the run
          // continues. Screenshot/OCR is intentionally not required because
          // Page.captureScreenshot can block Chrome while its window is minimized.
          result.skipped++;
          unconfirmedThisRun.add(profileKey(candidate.url) ?? candidate.url);
          logUserOutcome(
            candidate,
            "SKIPPED",
            pendingAttempt
              ? "A previous send is still unconfirmed and Facebook did not prove the conversation empty; no duplicate message was sent."
              : `Facebook could not confirm that the conversation was empty (history=${history || "unknown"}); safety check skipped the send.`,
          );
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: Facebook's chat panel did not confirm an empty conversation ` +
            `(DOM=${history || "unknown"}); skipping this user`,
            "browser",
          );
          emit(
            pendingAttempt
              ? `${candidate.name} was skipped: a prior send is unconfirmed and the chat could not be confirmed empty. ` +
                "No retry was made."
              : `${candidate.name} was skipped: Facebook's chat panel could not confirm an empty conversation. ` +
                "No message was sent.",
            "step",
          );
          await closeOpenChats(`${expectedProfileKey}: unconfirmed conversation, before returning to the Followers list`);
          await returnToFollowersViewport(candidate.name);
          break;
        }
        if (history === "existing" && options.skipAlreadyMessaged === false && !pendingAttempt) {
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: existing conversation found, but Skip already messaged users is off; continuing with the configured message`,
            "browser",
          );
        }
        if (history === "empty") {
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: Facebook's chat panel confirms a new empty conversation; no screenshot OCR needed`,
            "browser",
          );
        }
        if (pendingAttempt) {
          clearGoogleChromeDmPendingContacts(historyFile, senderAccount, [candidate.url]);
          pendingContacts.delete(recipientKey!);
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: the empty chat confirms the earlier attempt is absent`, "browser");
        }
        if (recipientKey && alreadyMessaged.has(recipientKey)) {
          clearGoogleChromeDmContacts(historyFile, senderAccount, [candidate.url]);
          alreadyMessaged.delete(recipientKey);
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: cleared a stale saved-history marker because the chat is empty`, "browser");
        }
        const messageIndex = messages.length ? Math.floor(Math.random() * messages.length) : -1;
        const message = messageIndex >= 0
          ? personalizeGoogleChromeDmMessage(messages[messageIndex], candidate.name)
          : "";
        const outgoingContent = message
          ? options.videoPath ? "message text and video attachment" : "message text"
          : "video attachment";
        const sentLabel = message
          ? options.videoPath ? "Message and video" : "Message"
          : "Video";
        if (message) {
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: selected message option ${messageIndex + 1} of ${messages.length}`, "browser");
        } else {
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: no caption configured; sending the saved video alone`, "browser");
        }
        await switchActiveTab(recipientPage);
        log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: recipient tab activated immediately before composer input`, "browser");

        if (options.videoPath) {
          const attachButtonHandle = await recipientPage.waitForFunction(
            findGoogleChromeDmAttachFileControl,
            { timeout: 8_000, polling: 100 },
            composer,
          ).catch(() => null);
          const attachButton = attachButtonHandle?.asElement();
          if (!attachButton) {
            await attachButtonHandle?.dispose().catch(() => {});
            result.failed++;
            logUserOutcome(
              candidate,
              "FAILED",
              "The live file-attachment button was not found in this recipient's chat; nothing was sent.",
              "fail",
            );
            emit("No unambiguous Attach a file button appeared in the selected conversation; no message was sent.", "fail");
            break;
          }

          let attachmentError = "";
          try {
            log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: clicking Messenger's live Attach Media control and selecting saved video "${attachedVideoFileName}"`, "browser");
            await attachGoogleChromeDmVideo(
              recipientPage,
              attachButton,
              options.videoPath,
              (stage, details = {}) => {
                log(
                  `[googleChromeDm:${profileId}] ${expectedProfileKey}: video attachment macro ${stage}${Object.keys(details).length ? ` ${JSON.stringify(details)}` : ""}`,
                  "browser",
                );
              },
            );
          } catch (error: any) {
            attachmentError = String(error?.message ?? "The saved video could not be loaded into Messenger.")
              .replace(options.videoPath, "[saved video]");
            log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: Attach Media file selection failed: ${attachmentError}`, "browser");
          } finally {
            await attachButtonHandle?.dispose().catch(() => {});
          }

          if (!attachmentError) {
            log(
              `[googleChromeDm:${profileId}] ${expectedProfileKey}: video file selected; starting the fixed 20-second wait before Send`,
              "browser",
            );
            const videoWaitResult = await waitForGoogleChromeDmFixedDelay(20, tick => {
              log(
                `[googleChromeDm:${profileId}] ${expectedProfileKey}: video wait tick ` +
                `${tick.tick}; PC local=${tick.pcLocalTime}; PC UTC=${tick.pcUtcTime}; ` +
                `wallElapsed=${tick.wallElapsedMs}ms; monotonicElapsed=${tick.monotonicElapsedMs}ms; ` +
                `wallVsMonotonicDrift=${tick.wallMonotonicDriftMs}ms`,
                "browser",
              );
            });
            log(
              `[googleChromeDm:${profileId}] ${expectedProfileKey}: 20-second video wait finished ` +
              `${JSON.stringify(videoWaitResult)}`,
              "browser",
            );
          }

          if (!attachmentError) {
            const refreshedComposerHandle = await recipientPage.waitForFunction(
              findGoogleChromeDmComposer,
              { timeout: 8_000, polling: 100 },
              candidate.name,
            ).catch(() => null);
            if (!refreshedComposerHandle) {
              attachmentError = "The recipient's composer changed after video selection and could not be confirmed.";
            } else {
              await composerHandle.dispose().catch(() => {});
              composerHandle = refreshedComposerHandle;
              composer = composerHandle.asElement();
              if (!composer) attachmentError = "The recipient's composer was not usable after video selection.";
            }
          }
          if (attachmentError) {
            result.failed++;
            logUserOutcome(
              candidate,
              "FAILED",
              `${attachmentError} No message was sent.`,
              "fail",
            );
            log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: video attachment failed before message input`, "browser");
            emit(`${attachmentError} Nothing was sent to this recipient.`, "fail");
            break;
          }
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: the saved video selection was accepted and the post-attachment wait completed`, "browser");
        }

        if (message) {
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: waiting for the composer to accept focus`, "browser");
          await composer.click();
          const focusedHandle = await recipientPage.waitForFunction((element: any) => {
            const doc = (globalThis as any).document;
            const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
            if (!element?.isConnected || element.disabled || element.readOnly ||
                element.getAttribute("aria-disabled") === "true") return false;
            const rect = element.getBoundingClientRect();
            const style = getStyle(element);
            if (!rect.width || !rect.height || style.display === "none" || style.visibility === "hidden") return false;
            const focused = doc.activeElement === element || element.contains(doc.activeElement);
            const editable = element.matches("[contenteditable='true'][role='textbox']")
              ? element.isContentEditable
              : element.tagName === "TEXTAREA" && !element.readOnly;
            return focused && editable;
          }, { timeout: 8_000, polling: 100 }, composer).catch(() => null);
          const composerFocused = focusedHandle
            ? await focusedHandle.jsonValue().then((value: unknown) => value === true).catch(() => false)
            : false;
          await focusedHandle?.dispose().catch(() => {});
          if (!composerFocused) {
            result.failed++;
            logUserOutcome(
              candidate,
              "FAILED",
              "The message field did not accept focus, so no text was sent.",
              "fail",
            );
            emit(
              `The message field was not writable; no text was sent. Skipping this profile and continuing ` +
              `toward the ${targetSends}-message target.`,
            );
            break;
          }
          await composer.type(message, { delay: 0 });
          await captureWorkflowProbe("composer-typed");
          const typedTextHandle = await recipientPage.waitForFunction((element: any, expectedText: string) => {
            if (!element?.isConnected) return false;
            const actual = String(element.innerText || element.textContent || element.value || "")
              .replace(/\u200b/g, "").replace(/\r\n/g, "\n").trim();
            return actual === expectedText;
          }, { timeout: 5_000, polling: 100 }, composer, message).catch(() => null);
          const typedTextMatches = typedTextHandle
            ? await typedTextHandle.jsonValue().then((value: unknown) => value === true).catch(() => false)
            : false;
          await typedTextHandle?.dispose().catch(() => {});
          if (!typedTextMatches) {
            result.failed++;
            logUserOutcome(
              candidate,
              "FAILED",
              "The message text could not be verified in the selected user's composer; nothing was sent.",
              "fail",
            );
            emit(
              `The message text did not finish rendering; nothing was sent. Skipping this profile and continuing ` +
              `toward the ${targetSends}-message target.`,
            );
            break;
          }
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: message text verified in the matching composer`, "browser");
          await waitAtRandomCheckpoint(3, 3, "after verifying the typed message and before pressing Send");
          if (isStopped()) {
            logUserOutcome(candidate, "STOPPED", "Stop was pressed before Send; the typed message was not sent.", "stop");
            break;
          }
        }

        const sendButtonHandle = await recipientPage.waitForFunction(
          findGoogleChromeDmControl, { timeout: 5_000, polling: 100 }, composer, "send",
        ).catch(() => null);
        const sendElement = sendButtonHandle?.asElement();
        if (!sendElement) {
          await sendButtonHandle?.dispose();
          result.failed++;
          logUserOutcome(
            candidate,
            "FAILED",
            "No unambiguous Send button was found in the selected user's conversation.",
            "fail",
          );
          emit("No unambiguous Send button was found in the selected user's conversation.");
          break;
        }
        if (isStopped()) {
          result.stopped = true;
          logUserOutcome(candidate, "STOPPED", "Stop was pressed before the Send button was clicked; no message was sent.", "stop");
          await sendButtonHandle!.dispose();
          break;
        }
        const currentCookies = await recipientPage.cookies("https://www.facebook.com");
        if (currentCookies.find(cookie => cookie.name === "c_user")?.value !== senderAccount) {
          await sendButtonHandle!.dispose();
          throw new Error("The Facebook account changed during this run; sending was stopped.");
        }
        recordGoogleChromeDmPendingContacts(historyFile, senderAccount, [candidate.url]);
        if (recipientKey) pendingContacts.add(recipientKey);
        await switchActiveTab(recipientPage);
        log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: recipient tab activated immediately before Send`, "browser");
        log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: clicking Send in the matching conversation`, "browser");
        sendMayHaveBeenTriggered = true;
        await sendElement.click();
        await captureWorkflowProbe("send-clicked");
        await sendButtonHandle!.dispose();
        await waitAtRandomCheckpoint(3, 3, "after pressing Send and before closing the user's chat");
        if (isStopped()) {
          await closeOpenChats(`${expectedProfileKey}: after Stop during the post-Send wait`, recipientPage);
          logUserOutcome(
            candidate,
            "STOPPED",
            "Stop was pressed after Send; the chat was closed, but delivery was not confirmed.",
            "stop",
          );
          break;
        }

        log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: waiting for the outgoing ${outgoingContent} to render in the conversation`, "browser");
        // Poll the live document instead of an element handle: Facebook replaces
        // the composer node when a message is submitted, so a handle captured
        // before the click is often detached and the old check never confirmed
        // a delivered message. If the draft is still in the composer after a few
        // seconds the click was swallowed, so Send is clicked once more.
        const renderDeadline = Date.now() + 20_000;
        let confirmed = false;
        let sendRetried = false;
        while (!isStopped() && Date.now() < renderDeadline) {
          const textConfirmed = !message || await recipientPage
            .evaluate(inspectGoogleChromeDmSentMessage, message)
            .then((value: unknown) => value === true)
            .catch(() => false);
          const videoConfirmed = !options.videoPath || await recipientPage
            .evaluate(inspectGoogleChromeDmSentVideo, attachedVideoFileName)
            .then((value: unknown) => value === true)
            .catch(() => false);
          confirmed = textConfirmed && videoConfirmed;
          if (confirmed) break;
          const waitedMs = 20_000 - Math.max(0, renderDeadline - Date.now());
          if (!options.videoPath && !sendRetried && waitedMs >= 6_000) {
            sendRetried = true;
            const reclicked = await recipientPage.evaluate(clickGoogleChromeDmSend, message)
              .then((value: unknown) => value === true)
              .catch(() => false);
            log(
              `[googleChromeDm:${profileId}] ${expectedProfileKey}: ` +
              (reclicked
                ? "Send was clicked again because the message was still sitting in its composer"
                : "the message is no longer in its composer; waiting for Facebook to render the outgoing row"),
              "browser",
            );
          }
          await new Promise(resolve => setTimeout(resolve, 400));
        }
        if (isStopped()) {
          result.stopped = true;
          logUserOutcome(
            candidate,
            "STOPPED",
            "Stop was pressed while waiting for Facebook to confirm the outgoing message; delivery is not confirmed.",
            "stop",
          );
          emit("Stopped while waiting for the outgoing message to render. The chat remains open and the recipient will be rechecked before any retry.");
          break;
        }
        if (confirmed) {
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: Facebook rendered the outgoing ${outgoingContent} ` +
            `in the selected conversation`,
            "browser",
          );
          recordGoogleChromeDmContacts(historyFile, senderAccount, [candidate.url]);
          markProcessed(candidate.url);
          if (recipientKey) {
            pendingContacts.delete(recipientKey);
            alreadyMessaged.add(recipientKey);
          }
          result.sent++;
          needsMessageDelay = true;
          result.sentUrls.push(cleanUrl(candidate.url));
          logUserOutcome(
            candidate,
            "SENT",
            `Facebook displayed the outgoing ${outgoingContent} in this conversation.`,
            "ok",
          );
          log(`[googleChromeDm:${profileId}] ${expectedProfileKey}: outgoing message confirmation passed`, "browser");
          emit(`${sentLabel} sent to ${candidate.name}.`, "ok");
          // Close every chat window that is open, not just this one. A close
          // problem must never abort the run: returning to the Followers list
          // discards any panel that is still rendered.
          const chatClose = await closeOpenChats(`${expectedProfileKey}: after the confirmed send`);
          if (chatClose.remaining > 0) {
            emit(
              "Message sent. A chat window is still open; returning to the Followers list, which closes it.",
              "step",
            );
          }
        } else {
          result.failed++;
          const sendDiagnostics = message
            ? await recipientPage.evaluate(diagnoseGoogleChromeDmSendState, message).catch(() => null)
            : null;
          const videoVisible = options.videoPath
            ? await recipientPage.evaluate(inspectGoogleChromeDmSentVideo, attachedVideoFileName)
              .then((value: unknown) => value === true).catch(() => false)
            : undefined;
          const diagnostics = options.videoPath
            ? { ...(sendDiagnostics ?? {}), videoAttachmentVisible: videoVisible }
            : sendDiagnostics;
          logUserOutcome(
            candidate,
            "FAILED",
            `Send was clicked, but Facebook did not confirm the outgoing ${outgoingContent} within 20 seconds. Diagnostics: ${JSON.stringify(diagnostics)}`,
            "fail",
          );
          log(
            `[googleChromeDm:${profileId}] ${expectedProfileKey}: send outcome diagnostics ` +
            `${JSON.stringify(diagnostics)}`,
            "browser",
          );
          emit(
            `Send was clicked, but Facebook did not confirm the outgoing ${outgoingContent} within 20 seconds. ` +
            `Skipping this recipient without retry and continuing toward the ${targetSends}-message target.`,
            "fail",
          );
          break;
        }
      } catch (error: any) {
        result.failed++;
        if (sendMayHaveBeenTriggered) {
          logUserOutcome(
            candidate,
            "FAILED",
            `Send may have been triggered but delivery could not be verified: ${String(error?.message ?? "browser interaction failed").slice(0, 240)}.`,
            "fail",
          );
          emit(
            `Send may have been attempted but was not verified (${error?.message ?? "browser interaction failed"}). ` +
            `Skipping this recipient without retry and continuing toward the ${targetSends}-message target.`,
            "fail",
          );
          break;
        }
        logUserOutcome(
          candidate,
          "FAILED",
          `The profile's message attempt failed before delivery could be confirmed: ${String(error?.message ?? "browser interaction failed").slice(0, 240)}.`,
          "fail",
        );
        emit(`Message attempt failed: ${error?.message ?? "browser interaction failed"}`);
      } finally {
        await composerHandle.dispose().catch(() => {});
      }
      if (result.failed > failuresBeforeCandidate) {
        markProcessed(candidate.url);
        unconfirmedThisRun.add(profileKey(candidate.url) ?? candidate.url);
        logUserOutcome(
          candidate,
          "FAILED",
          "The attempt did not produce a confirmed send; this profile was marked handled for this run and will not be retried.",
          "fail",
        );
        emit(
          `${candidate.name} was not confirmed as sent; skipping this profile without retry and continuing ` +
          `toward the ${targetSends}-message target (${result.sent} confirmed).`,
          "step",
        );
        await closeDmWorkTab("after an unsuccessful profile attempt");
      }
      if (isStopped()) {
        result.stopped = true;
        break;
      }
      if (!isFollowersPage()) {
        try {
          await returnToFollowersViewport(candidate.name);
          if (isStopped()) break;
        } catch (error: any) {
          result.failed++;
          logUserOutcome(
            candidate,
            "FAILED",
            `Facebook could not restore the Followers list after this profile: ${String(error?.message ?? error).slice(0, 240)}.`,
            "fail",
          );
          emit(
            `Could not restore and fully render the Followers list after ${candidate.name}. ` +
            `Stopping without scrolling to another profile (${String(error?.message ?? error).slice(0, 160)}).`,
            "fail",
          );
          break;
        }
      }
    }
    const attemptedProfileKey = profileKey(candidate.url);
    if (
      result.failed > failuresBeforeCandidate &&
      attemptedProfileKey &&
      !processedUrlByKey.has(attemptedProfileKey)
    ) {
      // Failures can occur before the composer/send block (navigation, Message,
      // or composer readiness). Mark the profile here too, so the target loop
      // continues with another user instead of reopening the same failed profile.
      markProcessed(candidate.url);
      unconfirmedThisRun.add(attemptedProfileKey);
      emit(
        `${candidate.name} was not sent; skipping this profile and continuing toward ` +
        `the ${targetSends}-message target (${result.sent} confirmed).`,
        "step",
      );
      await closeDmWorkTab("after an unsuccessful profile attempt");
    }
    // Every exit from the loop above lands here — including the break that ends the
    // run — so the profile tab is always closed and the Followers tab is active
    // again before the next user is scanned.
    await closeDmWorkTab("when the selected user was finished");
    }

    const continuationOnly =
      result.attempted === 0 && result.totalEligible === 0 && previouslyProcessed.size > 0;
    if (isStopped()) {
      result.stopped = true;
      if (result.sent < targetSends) {
        result.notice =
          `Send target not reached because Stop was pressed: ${result.sent} of ${targetSends} messages were confirmed.` +
          (continuationOnly
            ? ` ${previouslyProcessed.size} profiles were already handled in saved “Continue where left off” progress.`
            : "");
      }
    } else if (result.sent >= targetSends) {
      emit(
        `Batch target reached: ${result.sent} messages confirmed; target was ${targetSends}.`,
        "ok",
      );
    }
    log(
      `[googleChromeDm:${profileId}] Run scan summary: ${discovered.size} profiles seen, ${result.totalEligible} eligible, ` +
      `${filterCounts.girlsOnly} rejected by Girls Only, ${filterCounts.excludedName} excluded by name, ` +
      `${filterCounts.alreadyMessaged} skipped from confirmed conversation text, ` +
      `${previouslyProcessed.size} already handled in saved continuation progress`,
      "browser",
    );
    if (continuationOnly) {
      log(
        `[googleChromeDm:${profileId}] Profiles already handled in saved continuation progress: ` +
        JSON.stringify([...previouslyProcessed.values()].slice(0, 20)),
        "browser",
      );
    }
    if (result.stopped && result.notice) {
      emit(result.notice, "stop");
    }
    if (result.sent >= targetSends) {
      emit(
        `Batch finished at target: ${result.sent} sent, ${result.failed} failed, ${result.skipped} skipped out of ${result.attempted} attempts.`,
        "ok",
      );
    } else if (result.stopped) {
      emit(
        `Run halted before target by user: ${result.sent}/${targetSends} confirmed sends, ` +
        `${result.failed} failed, ${result.skipped} skipped out of ${result.attempted} attempts.`,
        "stop",
      );
    }
    result.processedUrls = [...processedUrlByKey.values()].slice(-5000);
    result.scrollPasses = scrollPasses;
    appendGoogleChromeDmDiagnostic(profileId, "run-engine-result", {
      runId: diagnosticRunId,
      durationMs: Date.now() - runStartedAt,
      target: targetSends,
      sent: result.sent,
      attempted: result.attempted,
      skipped: result.skipped,
      failed: result.failed,
      totalEligible: result.totalEligible,
      stopped: result.stopped,
      notice: result.notice,
      cursor: result.nextIndex,
      scrollPasses: result.scrollPasses,
      processedCount: result.processedUrls.length,
      frameDetachEvents: detachedFrameEvents,
      suppressedFrameDetachEvents,
      pageErrorEvents,
      suppressedPageErrorEvents,
      pageState: await readPageDiagnosticState(),
    }, result.stopped ? "stop" : result.sent >= targetSends ? "ok" : result.failed > 0 ? "fail" : "step");
    return result;
  } catch (error: any) {
    const reason = String(error?.message ?? error ?? "unknown error").slice(0, 500);
    appendGoogleChromeDmDiagnostic(profileId, "run-engine-threw", {
      runId: diagnosticRunId,
      durationMs: Date.now() - runStartedAt,
      errorName: String(error?.name ?? "Error"),
      errorCode: error?.code ?? null,
      errorMessage: reason,
      stack: String(error?.stack ?? "").split("\n").slice(0, 8).join("\n"),
      frameDetachEvents: detachedFrameEvents,
      pageState: await readPageDiagnosticState(),
    }, "error");
    emit(`Run aborted: ${reason}`, "fail");
    throw error;
  } finally {
    if (dmWorkTab) {
      // Never leave this run's profile tab open behind the Followers list, even
      // when the run threw before it could be closed.
      const workTab = dmWorkTab;
      dmWorkTab = null;
      const survivors = session.pages.filter(page => page !== workTab);
      try { await workTab.close(); } catch {}
      if (survivors.length) {
        session.pages = survivors;
        if (session.activePage >= survivors.length) session.activePage = survivors.length - 1;
        if (session.page === workTab) session.page = survivors[session.activePage] ?? survivors[0];
        sendTabsUpdate(profileId);
      }
    }
    for (const cleanup of [...activeChatTraceCleanups]) cleanup();
    for (const { event, listener } of pageDiagnosticListeners) {
      try {
        if (typeof pageDiagnostic?.off === "function") pageDiagnostic.off(event, listener);
        else if (typeof pageDiagnostic?.removeListener === "function") pageDiagnostic.removeListener(event, listener);
      } catch {}
    }
    if (suppressedFrameDetachEvents > 0) {
      appendGoogleChromeDmDiagnostic(profileId, "browser-frame-detach-events-suppressed", {
        runId: diagnosticRunId,
        recorded: Math.min(detachedFrameEvents, 30),
        suppressed: suppressedFrameDetachEvents,
      });
    }
    if (suppressedPageErrorEvents > 0) {
      appendGoogleChromeDmDiagnostic(profileId, "browser-page-error-events-suppressed", {
        runId: diagnosticRunId,
        recorded: Math.min(pageErrorEvents, 25),
        suppressed: suppressedPageErrorEvents,
      });
    }
    appendGoogleChromeDmDiagnostic(profileId, "run-engine-cleanup", {
      runId: diagnosticRunId,
      durationMs: Date.now() - runStartedAt,
      sent: result.sent,
      attempted: result.attempted,
      skipped: result.skipped,
      failed: result.failed,
      stopped: result.stopped,
      activeRunOwnedBeforeRelease: activeGoogleChromeDmRuns.get(profileId) === run,
      sessionPageCount: session.pages.length,
      screencastWasPaused: pausedScreencastProfiles.has(profileId),
      frameDetachEvents: detachedFrameEvents,
      pageErrorEvents,
      suppressedPageErrorEvents,
      processId: process.pid,
    });
    activeGoogleChromeDmRuns.delete(profileId);
    if (activeGoogleChromeDmDiagnosticRunIds.get(profileId) === diagnosticRunId) {
      activeGoogleChromeDmDiagnosticRunIds.delete(profileId);
    }
    pausedScreencastProfiles.delete(profileId);
    startScreencast(profileId).catch(() => {});
  }
}

// ── Send a DM through the live browser session ────────────────────────────────
// Uses page.evaluate + fetch() so all cookies/CSRF are included automatically.
// This bypasses mobile-API restrictions (4415001) by sending from within the
// browser's authenticated context on www.instagram.com.
export async function browserSendDM(
  profileId: number,
  userId: string,
  text: string,
): Promise<{ threadId: string; itemId: string } | "blocked" | null> {
  const s = sessions.get(profileId);
  if (!s) {
    log(`[browserSendDM] no active session for profile ${profileId}`, "browser");
    return null;
  }

  // Apply per-account API throttle before hitting Instagram — this fetch runs
  // inside Chrome and bypasses InstagramWebClient.apiThrottle() entirely.
  await browserApiThrottle(profileId);

  try {
    const result = await s.page.evaluate(
      async (uid: string, msg: string) => {
        const csrfToken =
          document.cookie.match(/csrftoken=([^;]+)/)?.[1] ?? "";
        const body = new URLSearchParams({
          recipient_users: `[[${uid}]]`,
          client_context: String(Date.now()),
          text: msg,
        }).toString();

        const res = await fetch(
          "https://www.instagram.com/api/v1/direct_v2/threads/broadcast/text/",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "X-CSRFToken": csrfToken,
              "X-IG-App-ID": "936619743392459",
              "X-Instagram-AJAX": "1",
              "X-Requested-With": "XMLHttpRequest",
            },
            credentials: "include",
            body,
          },
        );

        let json: any = null;
        let rawText = "";
        try {
          rawText = await res.text();
          json = JSON.parse(rawText);
        } catch {}
        return { status: res.status, json, rawPreview: rawText.slice(0, 300) };
      },
      userId,
      text,
    );

    log(
      `[browserSendDM] profile ${profileId} → user ${userId}: HTTP ${result.status} json=${JSON.stringify(result.json)?.slice(0, 200)} raw=${result.rawPreview}`,
      "browser",
    );

    const j = result.json;
    if (!j) return null;
    if (j?.message === "feedback_required" || j?.feedback_required === true) {
      return "blocked";
    }
    if (j?.status === "ok") {
      const threadId: string = j?.payload?.thread_id ?? j?.thread_id ?? "";
      const itemId: string = j?.payload?.item_id ?? j?.item_id ?? "";
      return { threadId, itemId };
    }
    return null;
  } catch (err: any) {
    log(`[browserSendDM] error for profile ${profileId}: ${err?.message}`, "browser");
    return null;
  }
}

export async function closeSession(profileId: number, opts?: { skipCookieSave?: boolean }) {
  if (IS_ELECTRON_EB && profileId < 1_000_000) {
    const s = electronSessions.get(profileId);
    if (s) {
      if (s.ws && s.ws.readyState === WebSocket.OPEN) try { s.ws.close(); } catch {}
      electronSessions.delete(profileId);
    }
    // Always send /eb/close regardless of whether a server-side session entry exists.
    // The EB window may have been opened via electronAPI.openBrowserWindow() from the
    // frontend (e.g. user clicked the Browser button) which registers the window in
    // Electron's ebMap but never creates an electronSessions entry on the server side.
    // Without this unconditional IPC the window stays open after profile deletion.
    // The IPC handler is a no-op if no window is open, so this is always safe.
    await ebIpc("POST", "/eb/close", { profileId })
      .catch(err => log(`[closeSession:${profileId}] EB close failed: ${err?.message}`, "browser"));
    log(`EB window closed for profile ${profileId}`, "browser");
    return;
  }
  const s = sessions.get(profileId);
  if (!s) return;
  if ((s as any)._detachTimer) {
    clearTimeout((s as any)._detachTimer);
    (s as any)._detachTimer = null;
  }
  if ((s as any)._keepaliveInterval) {
    clearInterval((s as any)._keepaliveInterval);
    (s as any)._keepaliveInterval = null;
  }
  if (s.frameLoop) clearInterval(s.frameLoop);
  if (s.housekeepLoop) { clearInterval(s.housekeepLoop); s.housekeepLoop = null; }
  await stopScreencast(profileId).catch(() => {});
  if (s.ws && s.ws.readyState === WebSocket.OPEN) try { s.ws.close(); } catch {}
  // Save cookies before closing so the next open restores the latest session state.
  // Skipped by clearSession / wipeEbSession which deliberately discard cookies.
  // A 10 s timeout guards against saveCookies hanging on a challenged or
  // mid-navigation page (Puppeteer's default CDP timeout is 30 s — without the
  // cap that freezes the event loop and delays the profile-list refetch that
  // drives the delete UI update).
  if (!opts?.skipCookieSave) {
    try {
      await Promise.race([
        saveCookies(profileId, s.page),
        new Promise<void>(r => setTimeout(r, 10_000)),
      ]);
    } catch {}
  }
  // Hard cap on browser.close() too — if Chrome is unresponsive the SIGKILL
  // path in Puppeteer can take up to 30 s; we only wait 8 s then move on.
  try {
    await Promise.race([
      s.browser.close(),
      new Promise<void>(r => setTimeout(r, 8_000)),
    ]);
  } catch {}
  // Cookie saving and browser shutdown await CDP operations. Do not erase a
  // newer session that may have replaced this one while those operations ran.
  if (sessions.get(profileId) === s) sessions.delete(profileId);
  log(`Chrome closed for profile ${profileId}`, "browser");
}

export async function clearSession(profileId: number, userAgent: string, proxy?: ProxyConfig) {
  // Delete the saved cookies file so the new Chrome session starts on the login
  // page with a clean jar. If cookies were valid the user wouldn't be pressing
  // Clear — preserving stale cookies creates an unbreakable ERR_TOO_MANY_REDIRECTS
  // loop because every new session loads them and immediately hits chrome-error://.
  // After a successful login, saveCookies() writes fresh cookies so the NEXT open
  // after a good login still gets the direct-to-feed navigation.
  deleteSavedCookies(profileId);
  await closeSession(profileId, { skipCookieSave: true });
  await getOrCreateSession(profileId, userAgent, proxy);
  log(`Session cleared for profile ${profileId}`, "browser");
}

// Wipe everything — used by Reset Device IDs so the EB starts as a clean
// new device with no stored cookies. Unlike clearSession, does NOT reopen
// the browser, and also deletes the Puppeteer user-data-dir so Chrome's own
// internal cookie database is erased (not just the app's saved JSON file).
export async function wipeEbSession(profileId: number): Promise<void> {
  if (IS_ELECTRON_EB) {
    electronSessions.delete(profileId);
    await ebIpc("POST", "/eb/wipe", { profileId })
      .catch(err => log(`[wipeEbSession:${profileId}] EB wipe failed: ${err?.message}`, "browser"));
    log(`EB session wiped for profile ${profileId}`, "browser");
    return;
  }
  deleteSavedCookies(profileId);
  await closeSession(profileId, { skipCookieSave: true });
  // Same Windows file-handle race as clearEbSessionCookies — wait for Chrome to
  // fully release its locks before attempting the delete, with retries.
  const userDataDir = path.join(COOKIES_DIR, `userdata-${profileId}`);
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  for (let attempt = 1; attempt <= 3; attempt++) {
    await sleep(500);
    if (!fs.existsSync(userDataDir)) break;
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
      log(`Deleted userDataDir for profile ${profileId} (attempt ${attempt}): ${userDataDir}`, "browser");
      break;
    } catch (e: any) {
      console.warn(`[browserSession] wipeEbSession rmSync attempt ${attempt}/3 failed for profile ${profileId}: ${e?.message}`);
    }
  }
  log(`EB session wiped for profile ${profileId}`, "browser");
}

/**
 * Clears ALL Instagram session state for a profile from the embedded browser.
 *
 * Used by the "Clear Cookies" button.  Behaviour is a complete wipe — nothing
 * is written back afterward:
 *   1. Closes the live EB session (skipCookieSave so no heartbeat write races in).
 *   2. Deletes Chrome's entire userdata directory — cookies, localStorage,
 *      IndexedDB, and Instagram's "saved login" bubble are all gone.
 *   3. Deletes the JSON cookie seed file.
 *
 * After this call, igApiCookies is null in the DB (set by the caller before
 * invoking this function) and accountStatus is "pending".  The next EB open
 * will show the Instagram login page with a completely blank slate.
 *
 * The optional igApiCookies parameter is kept for API compatibility but is no
 * longer used — device tokens are NOT written back.
 */
/**
 * Clears the Electron session (cookies + storage) for the given profile and
 * navigates the open EB window to the Instagram login page.
 * No-op when not running in Electron mode (EB_IPC_PORT not set).
 */
export async function navigateEbToLogin(profileId: number): Promise<void> {
  if (!IS_ELECTRON_EB) return;
  await ebIpc("POST", "/eb/clear-session", { profileId }).catch((e: any) =>
    console.warn(`[browserSession] navigateEbToLogin IPC failed for ${profileId}: ${e?.message}`)
  );
}

export async function clearEbSessionCookies(profileId: number, igApiCookies?: string): Promise<void> {
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  // 1. While Chrome is still running, use CDP to wipe cookies + storage in-process.
  //    This is the most reliable wipe path on Windows: even if the userDataDir file
  //    deletion fails (Chrome holds SQLite locks), Chrome will flush empty storage to
  //    disk before it exits because the in-memory state is already cleared.
  //    Without this, rmSync silently partially-deletes the directory, Chrome relaunches
  //    reading its own Cookies database, and the account appears still logged in.
  const liveSession = sessions.get(profileId);
  if (liveSession?.page) {
    try {
      const cdp = await (liveSession.page as any).createCDPSession();
      // Clear every cookie Chrome holds (all origins).
      await cdp.send("Network.clearBrowserCookies").catch(() => null);
      // Clear cookies + localStorage + IndexedDB + cache + service workers for IG.
      for (const origin of ["https://www.instagram.com", "https://i.instagram.com"]) {
        await cdp.send("Storage.clearDataForOrigin", {
          origin,
          storageTypes: "cookies,local_storage,indexedDB,service_workers,cache_storage",
        }).catch(() => null);
      }
      await cdp.detach().catch(() => null);
      log(`[clear:${profileId}] CDP wipe complete — cookies + localStorage + IndexedDB cleared in Chrome before close`, "browser");
    } catch (e: any) {
      console.warn(`[browserSession] CDP wipe failed for ${profileId} (non-fatal — will still delete files): ${e?.message}`);
    }
  }

  // 2. Close the running EB session without saving cookies back to disk.
  await closeSession(profileId, { skipCookieSave: true });

  // 3. Delete the ENTIRE Chrome userdata directory so ALL stored Instagram
  //    state is wiped — cookies, localStorage, IndexedDB, and the "saved login"
  //    account bubble that Instagram stores in localStorage.
  //
  //    On Windows, Chrome holds file handles open for 1–3 s after browser.close()
  //    resolves (Cookies SQLite WAL, localStorage LevelDB journal, etc.).
  //    We retry for up to 6 s (6 × 1 000 ms) to give the OS time to release locks.
  //    The CDP wipe above is the primary defence; the file deletion is belt-and-
  //    suspenders — even a partial delete removes the SQLite Cookies file.
  const userDataDir = path.join(COOKIES_DIR, `userdata-${profileId}`);
  let deleted = false;
  for (let attempt = 1; attempt <= 6; attempt++) {
    await sleep(1000);
    if (!fs.existsSync(userDataDir)) { deleted = true; break; }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
      deleted = true;
      log(`Wiped Chrome userDataDir for profile ${profileId} (attempt ${attempt})`, "browser");
      break;
    } catch (e: any) {
      console.warn(`[browserSession] rmSync attempt ${attempt}/6 failed for profile ${profileId}: ${e?.message}`);
    }
  }
  if (!deleted && fs.existsSync(userDataDir)) {
    console.warn(`[browserSession] Could not fully delete userDataDir for profile ${profileId} after 6 s — CDP wipe already cleared cookies in-process`);
  }

  // 4. Delete the JSON cookie seed file (it contained the old session cookies).
  deleteSavedCookies(profileId);

  // 4. Write back ONLY the device tokens (mid, ig_did, ig_nrcb) to a fresh
  //    JSON seed file so Chrome picks them up on next open and the device
  //    fingerprint is preserved.  Without this Chrome would be assigned a
  //    brand-new mid/ig_did on first visit, which Instagram treats as a new
  //    device and can trigger security prompts.
  if (igApiCookies) {
    const DEVICE_NAMES = new Set(["mid", "ig_did", "ig_nrcb"]);
    const deviceCookies = igApiCookies
      .split(";")
      .map(s => s.trim())
      .filter(Boolean)
      .filter(s => DEVICE_NAMES.has(s.split("=")[0]?.trim().toLowerCase()))
      .map(pair => {
        const eqIdx = pair.indexOf("=");
        const name  = pair.slice(0, eqIdx).trim();
        const value = pair.slice(eqIdx + 1);
        return {
          name, value,
          domain: ".instagram.com",
          path: "/",
          secure: true,
          httpOnly: false,
          sameSite: "Lax" as const,
          session: false,
          expires: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
        };
      });

    if (deviceCookies.length > 0) {
      try {
        fs.mkdirSync(COOKIES_DIR, { recursive: true });
        fs.writeFileSync(
          cookiePath(profileId),
          JSON.stringify(deviceCookies, null, 2),
          "utf8",
        );
        log(
          `Wrote ${deviceCookies.length} device token(s) back to cookie seed file for profile ${profileId}`,
          "browser",
        );
      } catch (e: any) {
        console.warn(
          `[browserSession] Could not write device cookie seed file for profile ${profileId}: ${e?.message}`,
        );
      }
    }
  }

  log(`EB session fully cleared for profile ${profileId} — all Chrome state wiped, device tokens preserved in seed file`, "browser");
}

// ── Auto-login via Puppeteer ─────────────────────────────────────────────────

// ── Cookie consent auto-dismissal ────────────────────────────────────────────
// Tries every known Instagram cookie banner selector and clicks Accept.
// Safe to call any time — silently does nothing if no banner is visible.
async function dismissCookieBanner(page: Page): Promise<void> {
  // Instagram's cookie consent buttons are React-controlled — a plain JS .click()
  // inside page.evaluate() fires a synthetic click that React's event delegation
  // may not pick up.  Instead, get the button's bounding rect from the DOM and
  // send a real Puppeteer mouse click (CDP Input.dispatchMouseEvent) which the
  // browser treats identically to a real user interaction.
  // Exact whitelist only — never txt.includes(t) which would match cookie
  // category toggles ("Functional cookies", "Analytics cookies", etc.)
  const ACCEPT_TEXTS = [
    "allow all cookies",
    "accept all cookies",
    "allow essential and optional cookies",
    "accept all",
    "accept cookies",
    "allow cookies",
    "allow all",
    "akzeptieren",           // German
    "accepter tout",         // French
    "aceptar todo",          // Spanish
    "accetta tutto",         // Italian
    "alle cookies akzeptieren",
    "tillåt alla",           // Swedish
    "alle accepteren",       // Dutch
  ];
  try {
    const btnRect = await page.evaluate((texts: string[]) => {
      function isCookieAcceptBtn(btn: HTMLElement): boolean {
        const r = btn.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();
        return texts.indexOf(txt) !== -1;
      }
      // 1. Try Instagram's own data attribute first
      const attrBtn = document.querySelector<HTMLElement>('[data-cookiebanner="accept_button"]');
      if (attrBtn) {
        const r = attrBtn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
      // 2. Try known container selectors
      const container = document.querySelector<HTMLElement>(
        '[data-cookiebanner], [class*="CookieBanner"], [class*="cookie-banner"], [id*="cookie"]'
      );
      if (container) {
        const btn = Array.from(container.querySelectorAll<HTMLElement>('button, [role="button"], a'))
          .find(isCookieAcceptBtn);
        if (btn) {
          const r = btn.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
      }
      // 3. Walk all buttons/links looking for known accept text
      // Instagram renders "Allow all cookies" as an <a> link, not a <button>
      const allBtns = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a'));
      for (const btn of allBtns) {
        if (isCookieAcceptBtn(btn)) {
          const r = btn.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }
      }
      return null;
    }, ACCEPT_TEXTS).catch(() => null);

    if (btnRect) {
      await page.mouse.click(btnRect.x, btnRect.y);
    }
  } catch {
    // Page navigating or closed — ignore
  }
}

// ── Instagram post-login popup auto-dismissal ─────────────────────────────────
// Handles all common Instagram popups/dialogs that appear after login or browsing.
// Safe to call repeatedly — does nothing when no matching popup is visible.
async function dismissInstagramPopups(page: Page): Promise<void> {
  try {
    await page.evaluate(() => {
      // Texts that mean "accept / confirm / save" — click these
      const ACCEPT_TEXTS = new Set([
        "save info", "save login info", "ok", "got it", "continue",
        "i agree", "agree", "allow", "accept", "confirm", "done",
      ]);

      // Texts that mean "dismiss without saving / not now" — click these
      // Instagram uses "Not Now" for notifications, 2FA prompts, home-screen prompts, etc.
      const DISMISS_TEXTS = new Set([
        "not now", "maybe later", "skip", "dismiss", "close",
        "not interested", "no thanks", "cancel",
      ]);

      const allBtns = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'));

      for (const btn of allBtns) {
        const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();

        // Priority 1: "Save your login info?" → always save
        if (ACCEPT_TEXTS.has(txt) && (txt === "save info" || txt === "save login info")) {
          btn.click();
          return;
        }
      }

      // Check every visible dialog/sheet for known patterns
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>(
        '[role="dialog"], [role="alertdialog"], ._a9-z, ._ab8w'
      ));

      for (const dialog of dialogs) {
        const body = (dialog.innerText || dialog.textContent || "").toLowerCase();
        const btns = Array.from(dialog.querySelectorAll<HTMLElement>('button, [role="button"]'));

        // "Save your login info?" → click "Save Info"
        if (body.includes("save your login info") || body.includes("save login info")) {
          const btn = btns.find(b => ACCEPT_TEXTS.has((b.innerText || b.textContent || "").trim().toLowerCase()));
          if (btn) { btn.click(); return; }
        }

        // "Turn on Notifications" / "Never Miss a Moment" → click "Not Now"
        if (body.includes("turn on notifications") || body.includes("never miss") || body.includes("stay notified")) {
          const btn = btns.find(b => DISMISS_TEXTS.has((b.innerText || b.textContent || "").trim().toLowerCase()));
          if (btn) { btn.click(); return; }
        }

        // "Add Instagram to your Home Screen" → dismiss
        if (body.includes("home screen") || body.includes("add to home")) {
          const btn = btns.find(b => DISMISS_TEXTS.has((b.innerText || b.textContent || "").trim().toLowerCase()));
          if (btn) { btn.click(); return; }
        }

        // Instagram TOS / Privacy Policy consent flow (web equivalent of consent_required).
        // Step 1: Instagram shows a dialog with "Review Now" — click it.
        // Step 2: On the next tick (10 s later) the review page is visible — click "I Agree".
        // Both steps run inside the same polling loop so the full flow completes automatically.
        if (body.includes("terms") || body.includes("privacy policy") || body.includes("privacy and cookies")) {
          // Confirmation step — "I Agree" / "I Accept" (shown after clicking Review Now)
          const confirmBtn = btns.find(b => {
            const t = (b.innerText || b.textContent || "").trim().toLowerCase();
            return t === "i agree" || t === "i accept" || t === "agree and continue" || t === "accept and continue";
          });
          if (confirmBtn) { confirmBtn.click(); return; }
          // Initial prompt step — "Review Now" CTA
          const reviewBtn = btns.find(b => {
            const t = (b.innerText || b.textContent || "").trim().toLowerCase();
            return t === "review now" || t === "review" || t === "review and accept";
          });
          if (reviewBtn) { reviewBtn.click(); return; }
        }

        // Age / date-of-birth verification prompt → click the primary CTA
        if (body.includes("date of birth") || body.includes("birthday") || body.includes("how old are you") || body.includes("age verification")) {
          const ageBtn = btns.find(b => {
            const t = (b.innerText || b.textContent || "").trim().toLowerCase();
            return t === "continue" || t === "confirm" || t === "submit" || t === "next" || t === "done";
          });
          if (ageBtn) { ageBtn.click(); return; }
        }

        // "The messaging tab has a new look" → click "OK"
        if (body.includes("messaging tab") || body.includes("new look")) {
          const btn = btns.find(b => (b.innerText || b.textContent || "").trim().toLowerCase() === "ok");
          if (btn) { btn.click(); return; }
        }

        // "See photos, videos and more from X" / login wall (shown on public profiles) →
        // find and click the X close button in the top-right corner.
        // Detects: "sign up and never miss" / "see photos" / "see videos and more".
        if (
          body.includes("sign up") &&
          (body.includes("see photos") || body.includes("see videos") || body.includes("never miss") || body.includes("log in"))
        ) {
          const closeBtn = dialog.querySelector<HTMLElement>('[aria-label="Close"], [aria-label="close"]');
          if (closeBtn) { (closeBtn as HTMLElement).click(); return; }
          const svgOnlyBtn = btns.find(b => {
            const txt = (b.innerText || b.textContent || "").trim();
            return txt === "" && b.querySelector("svg");
          });
          if (svgOnlyBtn) { svgOnlyBtn.click(); return; }
        }

        // Generic: any dialog with ONLY a "Not Now" / dismiss button → click it
        if (btns.length <= 3) {
          const dismissBtn = btns.find(b => DISMISS_TEXTS.has((b.innerText || b.textContent || "").trim().toLowerCase()));
          if (dismissBtn) { dismissBtn.click(); return; }
        }
      }

      // Final pass: standalone "Not Now" buttons outside dialogs (e.g. notification bar)
      for (const btn of allBtns) {
        const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();
        if (txt === "not now") { btn.click(); return; }
      }

      // Global close pass: catch login-wall / sign-up modal by aria-label when
      // Instagram renders it outside [role="dialog"] (some builds do this).
      const globalClose = document.querySelector<HTMLElement>('[aria-label="Close"], [aria-label="close"]');
      if (globalClose) { (globalClose as HTMLElement).click(); return; }
    });
  } catch {
    // Page navigating or closed — ignore
  }
}

function sendStatus(profileId: number, message: string) {
  const ws = IS_ELECTRON_EB
    ? (electronSessions.get(profileId)?.ws ?? null)
    : (sessions.get(profileId)?.ws ?? null);
  wsWrite(ws, { type: "loginStatus", message });
  log(`[autoLogin:${profileId}] ${message}`, "browser");
}

export function sendLoginDone(profileId: number, ok: boolean, message: string) {
  const ws = IS_ELECTRON_EB
    ? (electronSessions.get(profileId)?.ws ?? null)
    : (sessions.get(profileId)?.ws ?? null);
  wsWrite(ws, { type: "loginDone", ok, message });
  log(`[loginDone:${profileId}] ${ok ? "✅" : "❌"} ${message}`, "browser");
}

// Extract raw cookies from the active browser session page.
// Used by the verify route to hand browser-authenticated cookies to the API client.
export async function getSessionPageCookies(profileId: number): Promise<Array<{ name: string; value: string }>> {
  if (IS_ELECTRON_EB) {
    try {
      const res = await ebIpc("GET", `/eb/cookies?profileId=${profileId}`);
      return Array.isArray(res.cookies) ? res.cookies : [];
    } catch (err: any) {
      log(`[getSessionPageCookies:${profileId}] EB IPC error: ${err?.message}`, "browser");
      return [];
    }
  }
  const s = sessions.get(profileId);
  if (!s) return [];
  try {
    // Explicitly request instagram.com cookies by URL — page.cookies() without args
    // returns nothing when the page is on chrome-error:// (ERR_TOO_MANY_REDIRECTS
    // after post-login redirects). CDP returns cookies for any URL regardless of
    // what page is currently loaded.
    return await s.page.cookies(
      "https://www.instagram.com",
      "https://i.instagram.com",
      "https://instagram.com",
    );
  } catch { return []; }
}

// Silent EB verify — runs the full login cycle in a hidden Electron BrowserWindow.
// Called by the /verify route in Electron mode so Verify never shows a visible EB window.
export async function electronSilentVerify(opts: {
  profileId: number;
  username: string;
  password: string;
  twoFAKey: string;
  proxy?: { host: string; port: number; user?: string; pass?: string };
  userAgent?: string;
}): Promise<{ ok: boolean; message: string; cookies: Array<{ name: string; value: string }> }> {
  if (!IS_ELECTRON_EB) {
    return { ok: false, message: "electronSilentVerify called outside Electron mode", cookies: [] };
  }

  // ARCHITECTURE: /eb/silent-verify now returns 202 immediately and runs
  // doAutoLogin in the background. We poll /eb/silent-verify-status until the
  // result is ready. This means NO single HTTP connection is ever held open for
  // more than a few milliseconds — the previous design held it open for the full
  // doAutoLogin duration (up to several minutes), and Node.js HTTP server
  // timeouts killed the connection mid-verify causing "fetch failed".
  try {
    const startRes = await ebIpc("POST", "/eb/silent-verify", opts);

    // Fast path: existing session was found — server returned 200 with result directly.
    if (!startRes.pending) {
      return {
        ok:      startRes.ok      ?? false,
        message: startRes.message ?? "",
        cookies: Array.isArray(startRes.cookies) ? startRes.cookies : [],
      };
    }

    // Slow path: doAutoLogin is running in the background — poll for result.
    const deadline = Date.now() + 10 * 60_000; // 10-minute overall cap
    const pollStart = Date.now();
    let pollCount = 0;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 3000));
      pollCount++;
      const elapsed = ((Date.now() - pollStart) / 1000).toFixed(0);
      log(`[electronSilentVerify:${opts.profileId}] poll #${pollCount} at +${elapsed}s`, "browser");
      const status = await ebIpc("GET", `/eb/silent-verify-status?profileId=${opts.profileId}`);
      log(`[electronSilentVerify:${opts.profileId}] poll #${pollCount} response: done=${status.done}${status.done ? ` ok=${status.ok}` : ""}${status.error ? ` error=${status.error}` : ""}`, "browser");
      if (status.done) {
        log(`[electronSilentVerify:${opts.profileId}] completed after ${pollCount} polls (+${elapsed}s) ok=${status.ok} msg="${status.message}"`, "browser");
        return {
          ok:      status.ok      ?? false,
          message: status.message ?? "",
          cookies: Array.isArray(status.cookies) ? status.cookies : [],
        };
      }
    }
    log(`[electronSilentVerify:${opts.profileId}] timed out after 10 minutes (${pollCount} polls)`, "browser");
    return { ok: false, message: "Silent verify timed out (10 minutes)", cookies: [] };
  } catch (err: any) {
    log(`[electronSilentVerify:${opts.profileId}] IPC error: ${err?.message}`, "browser");
    return { ok: false, message: err?.message ?? "Silent verify IPC failed", cookies: [] };
  }
}

// ── Silent browser-based leak test ───────────────────────────────────────────
// Runs the full leak page (WebRTC, Bot, Canvas, Audio, Timezone, Hardware, etc.)
// inside an invisible background context so Instagram never sees it.
// In Electron mode: opens a hidden BrowserWindow on the account's partition
//   (proxy already configured) via /eb/run-leak-test IPC.
// In Puppeteer mode: opens a background page in the existing browser session.
//
// ACCOUNT.profileId is set to null in the injected data so the auto-save fetch
// inside runAll() is skipped — caller is responsible for persisting RESULTS.
//
// Returns the RESULTS map on success, null on timeout / error.
export async function runSilentLeakTest(
  profileId: number,
  accountData: {
    proxy?:     string | null;
    proxyType?: string | null;
    ebUA?:      string | null;
    apiUA?:     string | null;
  },
): Promise<Record<string, { status: string; label: string }> | null> {

  const acctJson = JSON.stringify({
    profileId: null,            // disable auto-save fetch inside runAll()
    proxy:     accountData.proxy     ?? null,
    proxyType: accountData.proxyType ?? "http",
    ebUA:      accountData.ebUA      ?? null,
    apiUA:     accountData.apiUA     ?? null,
  });
  const html = LEAKS_PAGE_HTML
    .replace("__LEAK_TEST_TITLE__", "Silent Leak Test")
    .replace('"__ACCOUNT_DATA__"', acctJson)
    .replace("__ACCOUNT_DATA__",   acctJson);

  if (IS_ELECTRON_EB) {
    // Electron mode — pass the prepared HTML to ebManager which creates a
    // hidden BrowserWindow on the account's partition (proxy already set).
    try {
      const resp = await ebIpc("POST", "/eb/run-leak-test", { profileId, html });
      return resp?.results ?? null;
    } catch (err: any) {
      log(`[silentLeakTest:${profileId}] Electron IPC error: ${err?.message}`, "browser");
      return null;
    }
  }

  // Puppeteer mode — open a background page in the existing browser.
  const session = sessions.get(profileId);
  if (!session?.browser) {
    log(`[silentLeakTest:${profileId}] no browser session — skipping`, "browser");
    return null;
  }

  let bgPage: Page | null = null;
  try {
    bgPage = await session.browser.newPage();
    if (accountData.ebUA) await bgPage.setUserAgent(accountData.ebUA);
    await bgPage.setContent(html, { waitUntil: "domcontentloaded" });
    await bgPage.waitForFunction(
      () => (window as any)._leakTestDone === true,
      { timeout: 38_000 },
    );
    const results: Record<string, { status: string; label: string }> =
      await bgPage.evaluate(() => (window as any).RESULTS ?? {});
    log(`[silentLeakTest:${profileId}] Puppeteer done — ${Object.keys(results).length} tests`, "browser");
    return results;
  } catch (err: any) {
    log(`[silentLeakTest:${profileId}] Puppeteer error: ${err?.message}`, "browser");
    return null;
  } finally {
    if (bgPage && !bgPage.isClosed()) bgPage.close().catch(() => {});
  }
}

// Fill a field using real keyboard events so React's controlled inputs update correctly.
async function fillField(page: Page, selector: string, text: string) {
  await page.click(selector);
  // Select all existing text then delete it
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  // Type using Android IME simulation (rawKeyDown key="Unidentified" VK=229 + insertText per char).
  // This avoids Puppeteer's page.type() which dispatches real Shift+key combos for special
  // characters like @ (Shift+2) and & (Shift+7). Those Shift modifiers can accidentally trigger
  // cursor-movement shortcuts inside Instagram's React input (e.g. Shift+Home jumps cursor to
  // position 0 mid-type), causing the password to be entered in the wrong order.
  const _delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  let cdpSession: any = null;
  try {
    cdpSession = await page.createCDPSession();
    const IME_DOWN = { type: "rawKeyDown", key: "Unidentified", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 };
    const IME_UP   = { type: "keyUp",      key: "Unidentified", windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 };
    for (const char of text) {
      try {
        await cdpSession.send("Input.dispatchKeyEvent", IME_DOWN);
        await cdpSession.send("Input.insertText", { text: char });
        await cdpSession.send("Input.dispatchKeyEvent", IME_UP);
      } catch {
        await page.keyboard.type(char, { delay: 0 });
      }
      await _delay(55 + Math.random() * 45);
    }
  } catch {
    // CDP unavailable — fall back to page.type (may have cursor issues with special chars)
    await page.type(selector, text, { delay: 55 });
  } finally {
    if (cdpSession) await cdpSession.detach().catch(() => {});
  }
}

// Click at real mouse coordinates — same path as a manual canvas click.
async function realClick(page: Page, selector: string): Promise<boolean> {
  const el = await page.$(selector).catch(() => null);
  if (!el) return false;
  const box = await el.boundingBox().catch(() => null);
  if (!box) return false;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await new Promise(r => setTimeout(r, 120));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return true;
}

export async function browserAutoLogin(
  profileId: number,
  username: string,
  password: string,
  twoFAKey: string,
): Promise<{ ok: boolean; message: string }> {
  if (IS_ELECTRON_EB) {
    sendStatus(profileId, "⟳ Starting auto-login in native browser window…");
    try {
      const result = await ebIpc("POST", "/eb/auto-login", {
        profileId, username, password, twoFAKey,
      });
      if (result.ok) sendStatus(profileId, "✅ Login successful");
      else           sendStatus(profileId, `❌ ${result.message}`);
      return result;
    } catch (err: any) {
      const msg = `Auto-login IPC error: ${err?.message}`;
      sendStatus(profileId, `❌ ${msg}`);
      return { ok: false, message: msg };
    }
  }
  const s = sessions.get(profileId);
  if (!s) return { ok: false, message: "No active browser session" };
  // If a challenge was detected in THIS session, bail immediately — do not
  // navigate anywhere or retry credentials. The update_risky_contactpoint URL
  // cannot be loaded in the embedded browser (20-redirect loop). Further attempts
  // only deepen the account lock. The user must resolve the challenge in their
  // own browser, then press Clear to start a fresh session.
  if (s.challengeUrl) {
    const chalMsg = `Instagram has placed a security lock on this account. Open this link in your own browser to complete the verification: ${s.challengeUrl}`;
    sendStatus(profileId, `🔒 ${chalMsg}`);
    return { ok: false, message: chalMsg };
  }

  // Capture the session's unique token. If the user presses Clear while this
  // login is running, clearSession replaces the entry in the sessions map with a
  // brand-new Session (new token). We check below before returning ok:true so a
  // stale autoLogin from the dead session never fires a phantom "✅ Login
  // successful" event on the newly-launched Chrome session.
  const mySessionToken = s.sessionToken;

  // Guard: suppress screenshot-timeout kills while login is running so the page
  // isn't destroyed mid-flow (which would produce a spurious ok:false result).
  s.autoLoginInProgress = true;
  const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

  try {
    // ── Step 0: Pre-flight navigation for verify-without-EB-panel ──────────────
    // When the user presses Verify without the EB panel open, getOrCreateSession
    // starts Chrome on about:blank with cookies loaded from JSON but pendingInitUrl
    // not yet consumed (that URL is normally consumed by attachWS, which is only
    // called when the EB panel WebSocket connects).
    //
    // Without this step, browserAutoLogin sees about:blank, concludes Chrome is
    // not on Instagram, PURGES the freshly-loaded sessionid, then navigates to
    // the login page and submits credentials — an unnecessary fresh login that
    // triggers Instagram's update_risky_contactpoint challenge on many accounts.
    //
    // Fix: if Chrome is on a blank page AND we have saved cookies, navigate to
    // instagram.com first and give the session a chance to restore.  All existing
    // logic below then runs normally against the real post-navigation URL.
    {
      let preFlightUrl = "";
      try { preFlightUrl = s.page.url(); } catch {}
      const isBlankStart = preFlightUrl === "about:blank"
        || preFlightUrl === "about:newtab"
        || preFlightUrl === ""
        || preFlightUrl === "chrome://newtab/";
      if (isBlankStart && hasSavedCookies(profileId)) {
        sendStatus(profileId, "Opening Instagram with saved session…");
        log(`[autoLogin:${profileId}] Chrome on blank page — navigating instagram.com before checking session`, "browser");
        s.pendingInitUrl = undefined; // consume so attachWS doesn't re-navigate
        s.navProtectedUntil = Date.now() + 20000;
        await s.page.goto("https://www.instagram.com/", {
          waitUntil: "domcontentloaded",
          timeout: 25000,
        }).catch(() => null);
        await delay(2000); // let instagram.com settle + cookies take effect
      }
    }

    // ── Step 1: Check if already logged in; navigate to login only if needed ──
    let currentUrl = s.page.url();
    sendStatus(profileId, `Current URL: ${currentUrl.slice(0, 80)}`);

    // If the browser is already on Instagram and NOT on the login page,
    // the session is valid — save cookies and return immediately.
    // IMPORTANT: this check comes BEFORE the challengeUrl check so that a stale
    // challengeUrl from a previous challenge (that the user already resolved in the
    // EB) does not cause a false "account locked" when the account is in fact live.
    const onInstagram = currentUrl.includes("instagram.com") && !currentUrl.startsWith("chrome-error://");
    const onLoginPage = currentUrl.includes("accounts/login");
    if (onInstagram && !onLoginPage) {
      // Instagram's home URL (/) is identical whether logged in or not — when NOT logged in
      // it shows a marketing page with an embedded login form at the same URL.
      // Check for a username input to detect that case before declaring "already logged in".
      const hasLoginForm = await s.page.$('input[name="username"], input[autocomplete="username"]').catch(() => null);
      if (!hasLoginForm) {
        // Check for the Instagram splash page ("Log In / Sign Up") that appears at
        // instagram.com/ before the login form — this is NOT a logged-in state.
        // Instagram has changed the splash DOM several times:
        //   v1: <a href="/accounts/login/"> link → use $() querySelector
        //   v2: <button> or [role="button"] with "Log in" text → need evaluate()
        // Check both forms so the click-through works regardless of DOM version.
        const splashLoginLink = await s.page.$('a[href*="accounts/login"], a[href*="/login"]').catch(() => null);
        const splashBtnClicked = !splashLoginLink && await s.page.evaluate(() => {
          const candidates = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"], a'));
          const btn = candidates.find(el => {
            const txt = (el.textContent || '').trim().toLowerCase();
            return txt === 'log in' || txt === 'login' || txt === 'log in or sign up';
          });
          if (btn) { btn.click(); return true; }
          return false;
        }).catch(() => false);

        if (splashLoginLink || splashBtnClicked) {
          sendStatus(profileId, "Instagram splash page detected — clicking Log In, waiting for login form…");
          if (splashLoginLink) await splashLoginLink.click().catch(() => null);
          await delay(2500);
          // Fall through to the login form detection below — credentials will be
          // filled automatically, no manual button click required.
        } else {
          // ── Consent challenge redirect (step-1 interception) ─────────────────
          // Instagram routes Chrome through consent/?flow=user_cookie_choice_v2&
          // ...__coig_challenge_redirected when it wants device approval / cookie
          // consent before continuing.  The page shows "Sorry, something went wrong"
          // in headless Chrome, and there is no sessionid yet.
          //
          // Fix: navigate to the login page WITHOUT clearing device cookies
          // (mid, ig_did, ig_nrcb).  Preserving device cookies means Instagram
          // recognises the device and will present TOTP entry (step 7 auto-fills it)
          // rather than a fresh new-device challenge.  Fall through to step 2 so
          // credentials are submitted normally — same path as mobile "Try another
          // way" → Authenticator App.
          const isConsentChallengePage =
            currentUrl.includes("/consent/") &&
            currentUrl.includes("user_cookie_choice");
          if (isConsentChallengePage) {
            sendStatus(profileId, `⚠ Consent challenge page detected (${currentUrl.slice(0, 100)}) — navigating to login to trigger TOTP entry…`);
            log(`[autoLogin:${profileId}] Consent challenge at step 1 — navigating to login page`, "browser");
            s.navProtectedUntil = Date.now() + 25000;
            await s.page.goto("https://www.instagram.com/accounts/login/", {
              waitUntil: "domcontentloaded",
              timeout: 25000,
            }).catch(() => null);
            await delay(2000);
            await dismissCookieBanner(s.page);
            // ↓ fall through to step 2 (login form detection) — do NOT return here
          } else {
            // Clear any stale challenge flag — the account is visibly logged in so
            // whatever challenge existed has been resolved in the browser.
            s.challengeUrl = undefined;
            // Ground-truth: verify a real sessionid cookie exists before declaring success.
            // The page may be on a challenge/error URL that has no login form but also
            // has no session (e.g. instagram.com/challenge/).
            const earlyCheck = await s.page.cookies(
              "https://www.instagram.com",
              "https://i.instagram.com",
              "https://instagram.com",
            ).catch(() => [] as { name: string; value: string }[]);
            if (!earlyCheck.some(c => c.name === "sessionid" && c.value.length > 5)) {
              const msg = `Browser is on ${currentUrl.slice(0, 80)} but no sessionid cookie found — Instagram may be showing a challenge. Open the embedded browser and complete any verification shown, then try Verify again.`;
              sendStatus(profileId, `⚠ ${msg}`);
              return { ok: false, message: msg };
            }
            await saveCookies(profileId, s.page);
            sendStatus(profileId, "✓ Already logged in — browser shows your account.");
            return { ok: true, message: "Already logged in" };
          }
        }
      }
      // Login form is visible at the home URL — treat as not logged in, fall through to fill it.
      sendStatus(profileId, "Login form detected — filling credentials…");
    }

    // ── STOP: Security challenge already detected for this session ────────────
    // The response interceptor sets session.challengeUrl the moment Instagram
    // issues a redirect to update_risky_contactpoint / /challenge/ / /suspended.
    // If that flag is set we must NOT clear cookies and re-submit credentials —
    // that is exactly the hammering loop that caused Instagram to lock the account
    // in the first place. Return a hard error so the verify route marks the account
    // as locked/captcha and stops retrying automatically.
    // (Only reached here if the account is NOT already logged in — see check above.)
    if (s.challengeUrl) {
      const chalMsg = `Instagram has placed a security lock on this account. You must log in from a regular browser at instagram.com and complete the verification check shown there. Once done, click Clear in the embedded browser to start a fresh session.`;
      sendStatus(profileId, `🔒 ${chalMsg}`);
      return { ok: false, message: chalMsg };
    }
    if (!onLoginPage && !onInstagram) {
      // Wipe session/auth cookies from Chrome's jar BEFORE navigating to the
      // login page. Stale or expired cookies (loaded from the saved-cookie file
      // on session start) cause ERR_TOO_MANY_REDIRECTS when Chrome tries to load
      // accounts/login/ — Instagram redirects to home, home bounces back to login,
      // and the loop never breaks.
      //
      // CRITICAL — preserve device-identity cookies (mid, ig_did, ig_nrcb, datr).
      // These are Instagram's persistent Machine ID / Device ID tokens. If we
      // delete them, Instagram generates brand-new ones during login and fires an
      // "Unrecognized device" security notification to the account owner. Only
      // clear the session/auth cookies; keep the device tokens intact.
      // datr = Facebook/Instagram "device attribute token" — purging it causes
      // update_risky_contactpoint to infinite-redirect (Instagram can't match the
      // challenge session to a known device without it).
      const DEVICE_COOKIE_NAMES = new Set(["mid", "ig_did", "ig_nrcb", "datr"]);
      try {
        const allIgCookies: any[] = await (s.page as any).cookies(
          "https://www.instagram.com",
          "https://i.instagram.com",
          "https://instagram.com",
        ).catch(() => []);
        const deviceCookies = allIgCookies.filter(c => DEVICE_COOKIE_NAMES.has(c.name));
        const sessionCookies = allIgCookies.filter(c => !DEVICE_COOKIE_NAMES.has(c.name));
        if (sessionCookies.length) {
          await (s.page as any).deleteCookie(...sessionCookies).catch(() => null);
          log(`[autoLogin:${profileId}] Cleared ${sessionCookies.length} session cookies before login (preserved device tokens: ${deviceCookies.map((c: any) => c.name).join(", ") || "none"})`, "browser");
        }
        // Restore device-identity cookies immediately so they survive the navigation
        if (deviceCookies.length) {
          await (s.page as any).setCookie(...deviceCookies).catch(() => null);
        }
      } catch {}
      deleteSavedCookies(profileId);
      sendStatus(profileId, "Navigating to Instagram login…");
      s.navProtectedUntil = Date.now() + 35000;
      await s.page.goto("https://www.instagram.com/accounts/login/", {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      }).catch(() => null);

      // Immediately check if Chrome hit an error page — no point waiting 12 seconds
      // for a login form that will never appear on chrome-error://.
      // ERR_HTTP_RESPONSE_CODE_FAILURE means an HTTP 4xx/5xx was returned — this
      // can come from the proxy (407 auth), Instagram's CDN (403/429), or the
      // network path.  The browser window will show exactly what error occurred.
      const afterGotoUrl = s.page.url();
      if (afterGotoUrl.startsWith("chrome-error://") || afterGotoUrl.startsWith("chrome-error:")) {
        const errMsg = `Chrome hit an error page loading Instagram (ERR_HTTP_RESPONSE_CODE_FAILURE). Open the embedded browser for this account to see the exact error — it may be a proxy authentication issue, an Instagram block on this IP, or a network problem. Resolve it and try Verify again.`;
        sendStatus(profileId, `⚠ ${errMsg}`);
        return { ok: false, message: errMsg };
      }
    }

    // Dismiss cookie banner if present
    await delay(1500);
    await dismissCookieBanner(s.page);
    await delay(400);

    // ── Step 2: Check for login form ─────────────────────────────────────────
    sendStatus(profileId, "Looking for login form…");

    // Instagram has used several different name/autocomplete attributes over time.
    // Try each in order so we're resilient to DOM changes.
    const USERNAME_SELECTORS = [
      'input[name="username"]',
      'input[autocomplete="username"]',
      'input[name="email"]',
      'input[type="text"]:not([name="password"])',
    ];
    let usernameSelector = '';
    let usernameInput = null;
    for (const sel of USERNAME_SELECTORS) {
      const el = await s.page.waitForSelector(sel, { timeout: sel === USERNAME_SELECTORS[0] ? 12000 : 2000 }).catch(() => null);
      if (el) { usernameInput = el; usernameSelector = sel; break; }
    }

    if (!usernameInput) {
      const postWaitUrl = s.page.url();
      // chrome-error:// means the proxy returned an HTTP error when the browser
      // tried to load Instagram.  No login form exists on an error page, but that
      // does NOT mean the account is logged in.  Return a clear proxy error message.
      if (postWaitUrl.startsWith("chrome-error://") || postWaitUrl.startsWith("chrome-error:")) {
        const errMsg = `Chrome hit an error page loading Instagram (ERR_HTTP_RESPONSE_CODE_FAILURE). Open the embedded browser for this account to see the exact error — it may be a proxy authentication issue, an Instagram block on this IP, or a network problem. Resolve it and try Verify again.`;
        sendStatus(profileId, `⚠ ${errMsg}`);
        return { ok: false, message: errMsg };
      }
      if (!postWaitUrl.includes("accounts/login")) {
        // Not on login page and not on chrome-error — might be logged in already
        // (e.g. trusted-device auto-login fired mid-wait).  Guard with sessionid check.
        const afterWaitCheck = await s.page.cookies(
          "https://www.instagram.com",
          "https://i.instagram.com",
          "https://instagram.com",
        ).catch(() => [] as { name: string; value: string }[]);
        if (afterWaitCheck.some(c => c.name === "sessionid" && c.value.length > 5)) {
          await saveCookies(profileId, s.page);
          sendStatus(profileId, "✓ Already logged in — browser shows your account.");
          return { ok: true, message: "Already logged in" };
        }
        // No sessionid — probably a challenge or unsupported page
        const msg = `Login form not found and browser is on ${postWaitUrl.slice(0, 80)} — Instagram may be showing a challenge. Open the embedded browser and complete any verification shown, then try Verify again.`;
        sendStatus(profileId, `⚠ ${msg}`);
        return { ok: false, message: msg };
      }
      // Can't find the form — leave browser open showing whatever Instagram has
      sendStatus(profileId, "⚠ Login form not found — check the browser window for what Instagram is showing.");
      return { ok: false, message: "Login form not found. Check the browser window." };
    }
    log(`[autoLogin:${profileId}] Found username input via: ${usernameSelector}`, 'browser');

    // ── Step 3: Fill credentials ─────────────────────────────────────────────
    // Wrap entire fill+submit in a try/catch — Instagram's SPA can navigate
    // mid-fill (e.g. trusted-device auto-login), destroying the execution context.
    try {
    sendStatus(profileId, "Filling username…");
    await delay(500 + Math.random() * 300);
    await fillField(s.page, usernameSelector, username);

    await delay(300 + Math.random() * 200);

    sendStatus(profileId, "Filling password…");
    // Wait for the password field with fallback selectors (same resilience as username)
    const PASSWORD_SELECTORS = [
      'input[name="password"]',
      'input[type="password"]',
      'input[autocomplete="current-password"]',
    ];
    let passwordSelector = '';
    for (const sel of PASSWORD_SELECTORS) {
      const el = await s.page.waitForSelector(sel, { timeout: sel === PASSWORD_SELECTORS[0] ? 6000 : 2000 }).catch(() => null);
      if (el) { passwordSelector = sel; break; }
    }
    if (!passwordSelector) {
      sendStatus(profileId, "⚠ Password field not found — Instagram may have changed its login page layout.");
      return { ok: false, message: "Password field not found. Check the browser window." };
    }
    await fillField(s.page, passwordSelector, password);

    // ── Step 4: Submit ───────────────────────────────────────────────────────
    sendStatus(profileId, "Waiting for login button…");
    await delay(500);

    // Dump every button/role=button on the page so we know the real DOM
    const allBtns = await s.page.evaluate(() =>
      Array.from(document.querySelectorAll('button, [role="button"]')).map((el) => {
        const r = (el as HTMLElement).getBoundingClientRect();
        return {
          tag: el.tagName,
          type: (el as HTMLButtonElement).type || '',
          text: (el as HTMLElement).innerText?.trim().slice(0, 40),
          disabled: (el as HTMLButtonElement).disabled ?? false,
          x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
        };
      })
    ).catch(() => []);
    log(`[autoLogin:${profileId}] All buttons: ${JSON.stringify(allBtns)}`, 'browser');

    // Find the login button — match "Log in" / "Login" in text (ignore disabled state,
    // real mouse clicks can activate buttons regardless of HTML disabled attribute).
    const loginBtn = allBtns.find(b =>
      b.w > 50 && /log.?in/i.test(b.text)
    ) || allBtns.find(b => b.w > 100 && b.h > 20 && b.text.length > 0);

    sendStatus(profileId, "Submitting login…");

    if (loginBtn && loginBtn.w > 0) {
      log(`[autoLogin:${profileId}] Clicking: ${JSON.stringify(loginBtn)}`, 'browser');
      const cx = loginBtn.x + loginBtn.w / 2;
      const cy = loginBtn.y + loginBtn.h / 2;
      await s.page.mouse.move(cx, cy);
      await delay(120);
      await s.page.mouse.click(cx, cy);
    } else {
      // Last resort: Tab from password field to button, then press Enter
      log(`[autoLogin:${profileId}] No button found — using Tab+Enter`, 'browser');
      await s.page.focus('input[name="password"]');
      await s.page.keyboard.press('Tab');
      await delay(200);
      await s.page.keyboard.press('Enter');
    }
    } catch (fillErr: any) {
      // Instagram's SPA sometimes navigates mid-fill (e.g. trusted-device push
      // notification auto-logs in), destroying the JS execution context.
      if (/Execution context was destroyed|Target closed|detached Frame/i.test(fillErr?.message ?? "")) {
        log(`[autoLogin:${profileId}] Context destroyed during fill — checking if page navigated to login success`, 'browser');
        await delay(2500);
        const navUrl = s.page.url().catch?.(() => "") ?? s.page.url();
        const onIG = typeof navUrl === "string" && navUrl.includes("instagram.com") && !navUrl.includes("accounts/login");
        if (onIG) {
          await saveCookies(profileId, s.page);
          sendStatus(profileId, "✓ Logged in (page navigated automatically during form fill).");
          return { ok: true, message: "Logged in automatically" };
        }
        sendStatus(profileId, "⚠ Page context was destroyed during login — Instagram may be showing a challenge. Check the browser.");
        return { ok: false, message: "Login interrupted — check the browser window for any challenge." };
      }
      throw fillErr;
    }

    // ── Step 5: Wait for Instagram to respond ────────────────────────────────
    sendStatus(profileId, "Login submitted — waiting for Instagram…");

    // Wait up to 20 s for the login form to be replaced by something else.
    // IMPORTANT: do NOT use Instagram's UI copy strings here — they change over
    // time and across locales.  Use a DOM check instead so this is resilient.
    // Also detect chrome-error:// (ERR_TOO_MANY_REDIRECTS): that IS a successful
    // login — Instagram's post-login redirect chain collides with proxy cookies
    // and Chrome shows the error page instead of the feed.  On slow proxies this
    // can take 10-15 s after the button click, so the timeout must be long enough.
    await Promise.race([
      s.page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 20000 }).catch(() => null),
      s.page.waitForFunction(() => {
        const url = window.location.href;
        // ERR_TOO_MANY_REDIRECTS = successful login via proxy (handled below)
        if (url.startsWith("chrome-error://")) return true;
        // Login form gone from DOM = Instagram processed the credentials
        if (!document.querySelector('input[name="username"]')) return true;
        return false;
      }, { timeout: 20000 }).catch(() => null),
    ]);

    // Wait for the new page content to actually render (2FA page loads after form goes)
    await s.page.waitForFunction(() =>
      (document.body?.innerText || "").length > 80, { timeout: 6000 }
    ).catch(() => null);

    // Give Instagram's SPA up to 8 s to either navigate away from the login page
    // (logged in) OR mount the 2FA overlay (which renders asynchronously on top of
    // the login form). Without this wait, is2FAByDom evaluates before the 2FA input
    // appears in the DOM and returns false — causing step 7 to be skipped entirely.
    await s.page.waitForFunction(() => {
      const url = window.location.href;
      // Navigated away from login entirely — done waiting
      if (!url.includes("/accounts/login") && !url.includes("challenge")) return true;
      // ERR_TOO_MANY_REDIRECTS — treat as success (handled in step 6)
      if (url.startsWith("chrome-error://")) return true;
      // Still on login page — wait for a visible non-login input (the 2FA code field)
      const SKIP_N = new Set(["username", "email", "pass", "password", "search", "q"]);
      const SKIP_T = new Set(["password", "submit", "button", "hidden", "checkbox", "radio", "file"]);
      return Array.from(document.querySelectorAll("input")).some((el: any) => {
        const name = (el.name || "").toLowerCase();
        const type = (el.type || "text").toLowerCase();
        if (SKIP_N.has(name) || SKIP_T.has(type)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
    }, { timeout: 8000 }).catch(() => null);

    await delay(300);
    await dismissCookieBanner(s.page);

    // Dismiss post-login popups BEFORE evaluating page state — new accounts often
    // see "Save your login info", "Turn on notifications", or other overlays that
    // can obscure the real page state and trigger false 2FA / checkpoint detection.
    await dismissInstagramPopups(s.page);
    await delay(600);

    // ── New-account onboarding page bypass ───────────────────────────────────
    // Freshly bought accounts frequently land on full-page interstitials after
    // login: "Add your phone number" (/accounts/phone-add/), "Onetap save login"
    // (/accounts/onetap/), "Add birthday" (/accounts/birthday/), etc.
    // These pages have numeric/tel inputs that the 2FA detector flags as TOTP
    // code fields, causing verify to fail with "2FA screen — no TOTP key stored".
    // The sessionid cookie is already set at this point — navigate to the feed.
    const postLoginUrl = s.page.url();
    const isOnboardingPage =
      /\/accounts\/(phone-add|email-add|manage-account|onetap|birthday|nametag|avatar)/i.test(postLoginUrl);
    if (isOnboardingPage) {
      sendStatus(profileId, `Post-login setup page detected (${postLoginUrl.slice(0, 70)}) — navigating to home feed…`);
      await s.page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 20000 }).catch(() => null);
      await delay(2000);
      await dismissInstagramPopups(s.page);
    }

    // ── Step 5.5: Cookie-consent challenge redirect → navigate to 2FA page ──────
    // When Instagram's login triggers device-approval it sometimes routes Chrome
    // through consent/?flow=user_cookie_choice_v2&..._ocig_challenge_redirected
    // which shows "Sorry, something went wrong" in headless Chrome.  On mobile
    // the user can tap "Try another way" → Authenticator App → enter TOTP code.
    // We replicate that by navigating directly to the two-factor login page so
    // the existing TOTP auto-fill in Step 7 can handle it automatically.
    // Safe to call even if the consent page doesn't show an error — the two_factor
    // URL will just redirect back to instagram.com if there is no pending 2FA session.
    {
      const consentCheckUrl = s.page.url();
      const isConsentChallengeRedirect =
        consentCheckUrl.includes("/consent/") &&
        (consentCheckUrl.includes("user_cookie_choice") || consentCheckUrl.includes("_ocig_challenge"));
      if (isConsentChallengeRedirect) {
        const consentBodyText = await s.page.evaluate(
          () => (document.body?.innerText || "").toLowerCase()
        ).catch(() => "");
        const isConsentError =
          consentBodyText.includes("sorry") ||
          consentBodyText.includes("something went wrong") ||
          consentBodyText.trim().length < 80;
        if (isConsentError) {
          sendStatus(profileId, `⚠ Cookie-consent challenge error detected (URL: ${consentCheckUrl.slice(0, 80)}) — navigating to 2FA entry page (equivalent to "Try another way" → TOTP on mobile)…`);
          log(`[autoLogin:${profileId}] Consent challenge redirect error — navigating to two_factor page`, "browser");
          await s.page.goto("https://www.instagram.com/accounts/login/two_factor/", {
            waitUntil: "domcontentloaded",
            timeout: 15000,
          }).catch(() => null);
          await delay(2500);
          await dismissCookieBanner(s.page);
          await dismissInstagramPopups(s.page);
        }
      }
    }

    // ── Step 6: Detect what's on screen by content, not URL ──────────────────
    // The 2FA hash-route URL still contains "/accounts/login" — can't use URL alone.
    // Also check dialogs/modals separately — Instagram renders "Incorrect password"
    // as an overlay portal that may not appear in the first 600 chars of body text.
    // Use full body text (not sliced) so the 2FA overlay text isn't cut off behind
    // the background login form text.
    const [pageText, dialogText, fullBodyText] = await Promise.all([
      s.page.evaluate(() => (document.body?.innerText || "").slice(0, 600).trim()).catch(() => ""),
      s.page.evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll<HTMLElement>(
          '[role="dialog"], [role="alertdialog"], [aria-modal="true"]'
        ));
        return dialogs.map(d => (d.innerText || d.textContent || "").trim()).join(" ").slice(0, 300);
      }).catch(() => ""),
      s.page.evaluate(() => (document.body?.innerText || "").trim()).catch(() => ""),
    ]);
    const allText = `${fullBodyText} ${dialogText}`;
    const pageUrl = s.page.url();
    sendStatus(profileId, `After submit → URL: ${pageUrl.slice(0, 80)}`);
    sendStatus(profileId, `Page text snippet: "${pageText.slice(0, 120)}"`);
    if (dialogText) sendStatus(profileId, `Dialog text: "${dialogText.slice(0, 120)}"`);
    log(`[autoLogin:${profileId}] Page after submit: "${pageText.slice(0, 150)}"`, 'browser');

    // Check for "Incorrect password" or "wrong password" in any dialog/overlay
    const isWrongPassword = /incorrect.{0,20}password|wrong.{0,20}password|password.{0,20}incorrect|bad.?password/i.test(allText);
    if (isWrongPassword) {
      sendStatus(profileId, "⚠ Instagram says the password is incorrect. Update the password in Account Details and try again.");
      return { ok: false, message: "Incorrect password — update it in Account Details." };
    }

    // ── Step 6a: Detect security checkpoint BEFORE 2FA check ─────────────────
    // Challenge/checkpoint pages contain "challenge" in the URL and should never
    // trigger TOTP auto-fill — they need a different resolution (browser, SMS, etc.)
    const isCheckpoint = pageUrl.includes("/challenge") ||
                         /verify.{0,30}(identity|phone|email)|unusual.{0,20}activity|suspicious.{0,20}activity|confirm.{0,20}(phone|email|identity)/i.test(allText);
    if (isCheckpoint) {
      sendStatus(profileId, `⚠ Instagram security checkpoint detected — URL: ${pageUrl.slice(0, 80)}`);
      return { ok: false, message: "Instagram is showing a security checkpoint — handle it in the browser." };
    }

    // DOM-based 2FA detection: only fire on inputs that are specifically OTP/code
    // inputs — not just any visible non-login field. Challenge pages and other screens
    // can have visible text inputs that are NOT TOTP code fields.
    const is2FAByDom = await s.page.evaluate(() => {
      const CODE_NAMES = new Set(["verificationcode", "verification_code", "security_code", "totp_code", "code"]);
      const hasCodeInput = Array.from(document.querySelectorAll("input")).some(el => {
        const name  = ((el as HTMLInputElement).name || "").toLowerCase();
        const type  = ((el as HTMLInputElement).type || "text").toLowerCase();
        const imode = (el.getAttribute("inputmode") || "").toLowerCase();
        const ac    = ((el as HTMLInputElement).autocomplete || "").toLowerCase();
        const ph    = ((el as HTMLInputElement).placeholder || "").toLowerCase();
        const ml    = parseInt(el.getAttribute("maxlength") || "0", 10);
        if (["password","submit","button","hidden","checkbox","radio","file","image"].includes(type)) return false;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        // imode === "numeric" alone is NOT enough — phone-number inputs on Instagram's
        // "Add your phone number" onboarding page also use inputmode="numeric" with no
        // maxlength. Only treat it as a code input when combined with a short maxlength
        // (6-8) or an explicit OTP autocomplete attribute.
        const isNumericOtp = imode === "numeric" && (ml >= 6 && ml <= 8);
        return CODE_NAMES.has(name) ||
               ac === "one-time-code" ||
               isNumericOtp ||
               (ml >= 6 && ml <= 8) ||
               ph.includes("code") || ph.includes("digit") || ph.includes("otp");
      });
      const bodyText = document.body?.innerText || "";
      const hasTrustDevice = /trust.this.device|try.another.way|two-factor/i.test(bodyText);
      return hasCodeInput || hasTrustDevice;
    }).catch(() => false);

    const is2FA = is2FAByDom ||
                  /authentication.app|6.digit|two.factor|security.code|confirmation.code|backup.code|enter.the.code/i.test(allText) ||
                  pageUrl.includes("/two_factor");

    // chrome-error:// after submit — check for sessionid FIRST.
    // A banned or restricted account: Instagram accepts the credentials, sets the
    // sessionid cookie, then immediately redirects the browser to a restriction/ban
    // page that returns HTTP 4xx → ERR_HTTP_RESPONSE_CODE_FAILURE → chrome-error://.
    // The login DID succeed.  We must extract the cookie and return ok:true so the
    // verify flow can proceed to the mobile API and set the correct final status
    // (banned / checkpoint / valid).  The old "never ok on chrome-error" rule was
    // correct when there were no cookies, but wrong when there IS a sessionid.
    const isErrorPage = pageUrl.startsWith("chrome-error://");
    if (isErrorPage) {
      const postSubmitCookies = await s.page.cookies(
        "https://www.instagram.com",
        "https://i.instagram.com",
        "https://instagram.com",
      ).catch(() => [] as { name: string; value: string }[]);
      if (postSubmitCookies.some(c => c.name === "sessionid" && c.value.length > 5)) {
        await saveCookies(profileId, s.page);
        sendStatus(profileId, "✓ Logged in — Instagram accepted credentials (browser was redirected to a restriction page after login; this is normal for accounts with active bans or challenges).");
        return { ok: true, message: "Logged in" };
      }
      // No sessionid — chrome-error without a session means a genuine proxy/network
      // or rate-limit error.  Fall through so isLoggedIn remains false.
    }
    // Consent challenge error page — Instagram redirects through
    // consent/?flow=user_cookie_choice_v2&..._ocig_challenge_redirected after a
    // device-approval trigger.  The page shows "Sorry, something went wrong" and
    // must NOT be treated as a successful login (no sessionid is set at this point).
    const isConsentChallengeErrorPage =
      pageUrl.includes("/consent/") &&
      (pageUrl.includes("user_cookie_choice") || pageUrl.includes("_ocig_challenge")) &&
      (fullBodyText.toLowerCase().includes("sorry") ||
       fullBodyText.toLowerCase().includes("something went wrong") ||
       fullBodyText.trim().length < 80);

    const isLoggedIn = !isErrorPage &&
                       !isConsentChallengeErrorPage &&
                       !pageText.includes("Username, email or mobile number") &&
                       !pageText.includes("Create new account") &&
                       !pageUrl.includes("/accounts/login");

    sendStatus(profileId, `2FA detected: ${is2FA} (dom=${is2FAByDom}) | Logged in: ${isLoggedIn}`);

    // ── Step 7: Auto-fill TOTP if 2FA screen detected ────────────────────────
    if (is2FA) {
      const keyClean = twoFAKey.replace(/\s+/g, "");
      sendStatus(profileId, `TOTP key present: ${!!keyClean} (length ${keyClean.length})`);
      if (keyClean) {
        sendStatus(profileId, "2FA screen — entering TOTP code automatically…");
        let code: string;
        try {
          code = generateTotp(keyClean);
          sendStatus(profileId, `TOTP code generated: ${code.slice(0, 2)}****`);
        } catch (totpErr: any) {
          sendStatus(profileId, `⚠ Invalid 2FA secret key — ${totpErr?.message ?? "check your TOTP key in Account Details"}`);
          return { ok: false, message: `Invalid 2FA secret: ${totpErr?.message}` };
        }

        // Wait up to 3s for the 2FA overlay to fully render in the DOM
        // Wait until a NEW text input appears that is NOT the login page's email/password fields.
        // Instagram's SPA mounts the 2FA form asynchronously — the old inputs linger.
        sendStatus(profileId, "Waiting for 2FA input to appear in DOM…");
        await s.page.waitForFunction(() => {
          const SKIP_NAMES  = new Set(["username", "email", "pass", "password"]);
          const SKIP_TYPES  = new Set(["password", "submit", "button", "hidden", "checkbox", "radio"]);
          return Array.from(document.querySelectorAll("input")).some(el => {
            const name = (el as HTMLInputElement).name?.toLowerCase() || "";
            const type = (el as HTMLInputElement).type?.toLowerCase() || "text";
            if (SKIP_NAMES.has(name) || SKIP_TYPES.has(type)) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
        }, { timeout: 12000 }).catch(() => null);

        // Dump ALL inputs so we can diagnose exactly what's in the DOM
        const allInputs = await s.page.evaluate(() =>
          Array.from(document.querySelectorAll("input")).map(el => ({
            name: (el as HTMLInputElement).name,
            type: (el as HTMLInputElement).type,
            inputmode: el.getAttribute("inputmode"),
            autocomplete: (el as HTMLInputElement).autocomplete,
            placeholder: (el as HTMLInputElement).placeholder.slice(0, 20),
            visible: el.getBoundingClientRect().width > 0,
            y: Math.round(el.getBoundingClientRect().top),
          }))
        ).catch(() => []);
        sendStatus(profileId, `DOM inputs after wait: ${JSON.stringify(allInputs)}`);

        const frames = s.page.frames();
        sendStatus(profileId, `Frames: ${frames.length} — ${frames.map(f => f.url().slice(0, 50)).join(" | ")}`);

        // Instagram has used many different attributes for the TOTP input over time.
        // Cast a wide net — newer layouts use plain name="code" or just a visible numeric input.
        const NAMED_SELECTORS = [
          'input[name="verificationCode"]',
          'input[name="verification_code"]',
          'input[name="security_code"]',
          'input[name="totp_code"]',
          'input[name="code"]',
          'input[inputmode="numeric"]',
          'input[autocomplete="one-time-code"]',
          'input[type="tel"]',
          'input[type="number"]',
          'input[maxlength="6"]',
        ];

        let codeInput: any = null;
        let codeSelector = '';

        // 1. Named selectors across all frames
        outer: for (const frame of frames) {
          for (const sel of NAMED_SELECTORS) {
            const el = await frame.$(sel).catch(() => null);
            if (el) { codeInput = el; codeSelector = `${sel} [frame: ${frame.url().slice(0, 30)}]`; break outer; }
          }
        }

        // 2. Placeholder-text fallback — evaluate() inside all frames
        //    Catches inputs whose placeholder contains "code" / "Code" regardless of other attrs
        if (!codeInput) {
          for (const frame of frames) {
            const handle = await frame.evaluateHandle(() => {
              const SKIP_NAMES = new Set(["username", "email", "pass", "password", "search", "q"]);
              const SKIP_TYPES = new Set(["password", "submit", "button", "hidden", "checkbox", "radio", "file"]);
              return Array.from(document.querySelectorAll("input")).find(el => {
                const name = (el as HTMLInputElement).name?.toLowerCase() || "";
                const type = (el as HTMLInputElement).type?.toLowerCase() || "text";
                const ph   = ((el as HTMLInputElement).placeholder || "").toLowerCase();
                if (SKIP_NAMES.has(name) || SKIP_TYPES.has(type)) return false;
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) return false;
                return ph.includes("code") || ph.includes("digit") || ph.includes("otp");
              }) ?? null;
            }).catch(() => null);
            const el = handle && (handle as any).asElement ? (handle as any).asElement() : null;
            if (el) { codeInput = el; codeSelector = `placeholder~"code" [frame: ${frame.url().slice(0, 30)}]`; break; }
          }
        }

        // 3. Type=text fallback in all frames — closest to viewport centre, skipping login fields
        if (!codeInput) {
          for (const frame of frames) {
            const handle = await frame.evaluateHandle(() => {
              const SKIP_NAMES = new Set(["username", "email", "pass", "password", "search", "q"]);
              const candidates = Array.from(document.querySelectorAll('input[type="text"], input:not([type])'))
                .map(el => {
                  const r = el.getBoundingClientRect();
                  return { el, name: (el as HTMLInputElement).name?.toLowerCase() || "", r };
                })
                .filter(({ r, name }) => r.width > 0 && r.height > 0 && !SKIP_NAMES.has(name));
              if (!candidates.length) return null;
              const mid = window.innerHeight / 2;
              candidates.sort((a, b) => Math.abs(a.r.top - mid) - Math.abs(b.r.top - mid));
              return candidates[0].el;
            }).catch(() => null);
            const el = handle && (handle as any).asElement ? (handle as any).asElement() : null;
            if (el) { codeInput = el; codeSelector = `type=text nearest centre [frame: ${frame.url().slice(0, 30)}]`; break; }
          }
        }

        // 4. Final brute-force — ANY visible non-login input across all frames
        //    Last resort so the code always has a chance to type into something
        if (!codeInput) {
          for (const frame of frames) {
            const handle = await frame.evaluateHandle(() => {
              const SKIP_NAMES  = new Set(["username", "email", "pass", "password", "search", "q"]);
              const SKIP_TYPES  = new Set(["password", "submit", "button", "hidden", "checkbox", "radio", "file", "image"]);
              return Array.from(document.querySelectorAll("input")).find(el => {
                const name = (el as HTMLInputElement).name?.toLowerCase() || "";
                const type = (el as HTMLInputElement).type?.toLowerCase() || "text";
                if (SKIP_NAMES.has(name) || SKIP_TYPES.has(type)) return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
              }) ?? null;
            }).catch(() => null);
            const el = handle && (handle as any).asElement ? (handle as any).asElement() : null;
            if (el) { codeInput = el; codeSelector = `brute-force any-visible-input [frame: ${frame.url().slice(0, 30)}]`; break; }
          }
        }

        sendStatus(profileId, `2FA input: ${codeSelector || "NONE FOUND"}`);

        if (codeInput) {
          // Scroll input into view first — it may be near the bottom of the viewport
          await codeInput.evaluate((el: Element) => el.scrollIntoView({ block: "center" })).catch(() => null);
          await delay(150);
          const box = await codeInput.boundingBox().catch(() => null);
          sendStatus(profileId, `Input bounding box: ${JSON.stringify(box)}`);
          // Use ElementHandle.click() — auto-scrolls into view and focuses the element
          await codeInput.click({ clickCount: 3 }).catch(() => null);
          await delay(200);
          // Use ElementHandle.type() — dispatches proper keyboard events that React hears
          await codeInput.evaluate((el: Element) => { (el as HTMLInputElement).value = ""; }).catch(() => null);
          await (codeInput as any).type(code, { delay: 80 });
          // Verify the value was actually received
          const typedVal = await codeInput.evaluate((el: Element) => (el as HTMLInputElement).value).catch(() => "?");
          sendStatus(profileId, `Typed TOTP code — input now contains: "${typedVal}"`);
          await delay(400);

          // Find and click the Continue/Confirm button using an ElementHandle so Puppeteer
          // automatically scrolls it into view — getBoundingClientRect + page.mouse.click fails
          // silently when the button is below the visible viewport fold.
          const btnHandle = await s.page.evaluateHandle(() => {
            const all = Array.from(document.querySelectorAll('button, [role="button"]'));
            return (all.find(b => /confirm|continue|verify|submit/i.test((b as HTMLElement).innerText?.trim() || "")) ?? null) as Element | null;
          }).catch(() => null);
          const btnEl = btnHandle && (btnHandle as any).asElement ? (btnHandle as any).asElement() : null;
          if (btnEl) {
            const btnText = await btnEl.evaluate((b: Element) => (b as HTMLElement).innerText?.trim()).catch(() => "?");
            sendStatus(profileId, `Submit button: "${btnText}" — clicking via ElementHandle`);
            await btnEl.evaluate((b: Element) => b.scrollIntoView({ block: "center" })).catch(() => null);
            await delay(100);
            await btnEl.click().catch(() => null);
          } else {
            sendStatus(profileId, `No submit button found — pressing Enter`);
            await s.page.keyboard.press("Enter");
          }

          // Wait up to 12s for Instagram to accept the 2FA code.
          // Instagram's SPA often does NOT change the URL after accepting 2FA —
          // it removes the overlay in-place while the URL stays /accounts/login/.
          // So we must detect success via DOM state, not URL alone.
          sendStatus(profileId, "2FA code submitted — waiting for Instagram…");
          await Promise.race([
            s.page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12000 }).catch(() => null),
            s.page.waitForFunction(() => {
              const url = window.location.href;
              // Hard navigation away from login = success
              if (!url.includes("/two_factor") && !url.includes("/accounts/login")) return true;
              // SPA case: 2FA overlay removed and login form gone = success
              const hasLoginForm = !!document.querySelector('input[name="username"], input[autocomplete="username"]');
              const has2FAInput  = Array.from(document.querySelectorAll("input")).some((el: any) => {
                const imode = el.getAttribute("inputmode");
                const ac    = el.autocomplete || "";
                const ml    = parseInt(el.getAttribute("maxlength") || "0", 10);
                const nm    = (el.name || "").toLowerCase();
                return imode === "numeric" || ac === "one-time-code" || (ml >= 6 && ml <= 8) ||
                       ["verificationcode","verification_code","security_code","totp_code","code"].includes(nm);
              });
              // Both forms gone → accepted (or rejected with a different overlay)
              return !hasLoginForm && !has2FAInput;
            }, { timeout: 12000 }).catch(() => null),
          ]);

          // Dismiss any post-login popups (save login info, notifications, etc.)
          await delay(1000);
          await dismissCookieBanner(s.page);
          await dismissInstagramPopups(s.page);

          let afterUrl = "";
          try { afterUrl = s.page.url(); } catch { /* page context may have been destroyed during navigation */ }
          const afterText = await s.page.evaluate(
            () => (document.body?.innerText || "").slice(0, 300).trim()
          ).catch(() => "");
          sendStatus(profileId, `After 2FA: URL="${afterUrl.slice(0, 80)}" text="${afterText.slice(0, 80)}"`);
          log(`[autoLogin:${profileId}] After 2FA submit: url="${afterUrl}" text="${afterText.slice(0, 100)}"`, "browser");

          // Check URL AND DOM — SPA keeps /accounts/login in URL even after success
          const urlAccepted = !afterUrl.includes("/two_factor") && !afterUrl.includes("/accounts/login");
          const domAccepted = await s.page.evaluate(() => {
            const hasLoginForm = !!document.querySelector('input[name="username"], input[autocomplete="username"]');
            const has2FAInput  = Array.from(document.querySelectorAll("input")).some((el: any) => {
              const imode = el.getAttribute("inputmode");
              const ac    = el.autocomplete || "";
              const ml    = parseInt(el.getAttribute("maxlength") || "0", 10);
              const nm    = (el.name || "").toLowerCase();
              return imode === "numeric" || ac === "one-time-code" || (ml >= 6 && ml <= 8) ||
                     ["verificationcode","verification_code","security_code","totp_code","code"].includes(nm);
            });
            return !hasLoginForm && !has2FAInput;
          }).catch(() => false);
          // Use sessionid cookie as ground-truth override — if it exists, we're logged in.
          // Must use explicit IG domain URLs; page.cookies() without args returns only
          // cookies for the current page domain (returns nothing on chrome-error://).
          const hasCookieSession = await s.page.cookies(
            "https://www.instagram.com",
            "https://i.instagram.com",
            "https://instagram.com",
          ).then(cs => cs.some(c => c.name === "sessionid" && c.value.length > 5))
            .catch(() => false);
          const twoFaAccepted = urlAccepted || domAccepted || hasCookieSession;
          sendStatus(profileId, `2FA result: url=${urlAccepted} dom=${domAccepted} cookie=${hasCookieSession}`);
          // Check for disabled/suspended BEFORE declaring success — a disabled account
          // can still pass 2FA and get a sessionid, but Instagram redirects to /accounts/disabled/
          if (afterUrl.includes("/accounts/disabled") || afterUrl.includes("/disabled/")) {
            sendStatus(profileId, `⚠ Account has been permanently disabled by Instagram (URL: ${afterUrl.slice(0, 80)})`);
            storage.updateProfile(profileId, { accountStatus: "account_disabled" }).catch(() => {});
            return { ok: false, message: "Account permanently disabled by Instagram" };
          }
          if (afterUrl.includes("/accounts/suspended") || afterUrl.includes("/suspended")) {
            sendStatus(profileId, `⚠ Instagram is asking this account to confirm it is human (URL: ${afterUrl.slice(0, 80)})`);
            storage.updateProfile(profileId, { accountStatus: "confirm_human" }).catch(() => {});
            return { ok: false, message: "Account requires human verification on Instagram" };
          }
          if (twoFaAccepted) {
            // ── Post-TOTP consent challenge redirect ─────────────────────────
            // After 2FA is accepted Instagram sometimes redirects through
            // consent/?flow=user_cookie_choice_v2&...__coig_challenge_redirected
            // which shows "Sorry, something went wrong" in headless Chrome.
            // Navigate to instagram.com — if Instagram issued a sessionid before
            // the consent redirect the browser will load the feed and we save the
            // cookies normally.  This is the programmatic equivalent of the user
            // clicking away from the consent page on mobile.
            const isPostTotpConsentRedirect =
              afterUrl.includes("/consent/") &&
              afterUrl.includes("user_cookie_choice");
            if (isPostTotpConsentRedirect) {
              sendStatus(profileId, "⚠ Post-2FA consent redirect detected — navigating to instagram.com to confirm session…");
              log(`[autoLogin:${profileId}] Post-TOTP consent redirect — navigating to instagram.com`, "browser");
              await s.page.goto("https://www.instagram.com/", {
                waitUntil: "domcontentloaded",
                timeout: 20000,
              }).catch(() => null);
              await delay(2000);
              await dismissCookieBanner(s.page);
              await dismissInstagramPopups(s.page);
              // Re-check sessionid after navigating away from the consent error page
              const postConsentSessionCookies = await s.page.cookies(
                "https://www.instagram.com",
                "https://i.instagram.com",
                "https://instagram.com",
              ).catch(() => [] as { name: string; value: string }[]);
              const hasSessionAfterConsent = postConsentSessionCookies.some(c => c.name === "sessionid" && c.value.length > 5);
              if (!hasSessionAfterConsent) {
                const msg = "Instagram showed a cookie-consent page after 2FA but did not issue a session. Click Fill Credentials again to retry — Instagram may need another attempt to accept the TOTP code.";
                sendStatus(profileId, `⚠ ${msg}`);
                return { ok: false, message: msg };
              }
              sendStatus(profileId, "✓ Session confirmed after consent page — sessionid present.");
            }
            await saveCookies(profileId, s.page);
            s.lastLoginSuccessAt = Date.now();
            if (sessions.get(profileId)?.sessionToken !== mySessionToken) {
              log(`[autoLogin:${profileId}] session replaced during 2FA login — suppressing loginDone to avoid phantom success on new session`, "browser");
              return { ok: false, message: "session replaced" };
            }
            sendStatus(profileId, "✓ 2FA accepted — logged in successfully!");
            return { ok: true, message: "Login successful" };
          }

          // Still on the 2FA / login page — code was likely rejected
          const errSnippet = afterText.slice(0, 100);
          sendStatus(profileId, `⚠ 2FA code not accepted — ${errSnippet || "check the browser window"}`);
          return { ok: false, message: "2FA code rejected" };
        } else {
          sendStatus(profileId, "⚠ 2FA screen — NO input field found. Cannot type code.");
          return { ok: false, message: "2FA screen — input field not found. Open the browser and enter the code manually." };
        }
      } else {
        sendStatus(profileId, "⚠ 2FA screen — no TOTP secret stored for this account. Go to Account Details and paste the 16-character TOTP secret key from your authenticator app, then try Fill Credentials again. You can also type the code manually in the browser window.");
        return { ok: false, message: "2FA screen — no TOTP key stored. Add the TOTP secret in Account Details and retry." };
      }
    }

    // ── Chrome error page after credential submit ─────────────────────────────
    // ERR_TOO_MANY_REDIRECTS immediately after submitting credentials means
    // Instagram's post-login redirect chain hit a security challenge loop.
    // The session.challengeUrl check at the top of this function covers the case
    // where the challenge was already known before submit. This branch covers the
    // case where the first-ever login just triggered the challenge (challengeUrl
    // was set by the response interceptor during this very submit attempt).
    // ── Consent challenge error — step 5.5 navigation did not resolve it ─────
    // Step 5.5 navigated to the two_factor page.  If we're STILL on the consent
    // page (e.g. the pending 2FA session had already expired), return a clear
    // message so the user knows to add their TOTP key and retry.
    if (isConsentChallengeErrorPage) {
      const keyClean = twoFAKey.replace(/\s+/g, "");
      if (keyClean) {
        sendStatus(profileId, "⚠ Cookie-consent challenge bypass could not complete — the 2FA session may have expired. Click Fill Credentials again to retry, or open the browser and log in manually.");
        return { ok: false, message: "Cookie-consent challenge — 2FA session expired. Click Fill Credentials again to retry." };
      }
      sendStatus(profileId, "⚠ Instagram showed a cookie-consent challenge. Add your TOTP secret key in Account Details (the 16-character code from your authenticator app), then click Fill Credentials again.");
      return { ok: false, message: "Cookie-consent challenge — add your TOTP secret key in Account Details and retry." };
    }

    if (isErrorPage) {
      const knownChallenge = sessions.get(profileId)?.challengeUrl;
      if (knownChallenge) {
        const chalMsg = `Instagram has placed a security lock on this account. Log in at instagram.com in a regular browser and complete the verification check shown. Then click Clear here to start a fresh session.`;
        sendStatus(profileId, `🔒 ${chalMsg}`);
        return { ok: false, message: chalMsg };
      }
      const errMsg = `Chrome hit an error page after login (likely ERR_TOO_MANY_REDIRECTS). This usually means Instagram requires a security check. Visit instagram.com in a regular browser to resolve it, then click Clear here.`;
      sendStatus(profileId, `⚠ ${errMsg}`);
      return { ok: false, message: errMsg };
    }

    if (isLoggedIn) {
      const currentUrl = s.page.url();
      if (currentUrl.includes("/accounts/disabled") || currentUrl.includes("/disabled/")) {
        sendStatus(profileId, `⚠ Account has been permanently disabled by Instagram`);
        storage.updateProfile(profileId, { accountStatus: "account_disabled" }).catch(() => {});
        return { ok: false, message: "Account permanently disabled by Instagram" };
      }
      if (currentUrl.includes("/accounts/suspended") || currentUrl.includes("/suspended")) {
        sendStatus(profileId, `⚠ Instagram is asking this account to confirm it is human`);
        storage.updateProfile(profileId, { accountStatus: "confirm_human" }).catch(() => {});
        return { ok: false, message: "Account requires human verification on Instagram" };
      }
      // Ground-truth guard: confirm a real sessionid cookie exists before declaring
      // success.  isLoggedIn can go true when the page navigated away from
      // /accounts/login (e.g. proxy returned an HTTP error mid-redirect, leaving
      // the browser on chrome-error without ever setting a session cookie).
      // Using explicit IG domain URLs mirrors what getSessionPageCookies does so
      // the two checks are always in agreement.
      const sessionCheck = await s.page.cookies(
        "https://www.instagram.com",
        "https://i.instagram.com",
        "https://instagram.com",
      ).catch(() => [] as { name: string; value: string }[]);
      const hasSessionId = sessionCheck.some(c => c.name === "sessionid" && c.value.length > 5);
      if (!hasSessionId) {
        const msg = `Browser navigated away from the login page but no sessionid cookie was issued — Instagram may have shown a challenge or the proxy blocked the redirect. Open the embedded browser for this account, complete any challenge shown, then try Verify again.`;
        sendStatus(profileId, `⚠ ${msg}`);
        log(`[autoLogin:${profileId}] isLoggedIn=true but no sessionid cookie — proxy/challenge false-positive`, "browser");
        return { ok: false, message: msg };
      }
      await saveCookies(profileId, s.page);
      s.lastLoginSuccessAt = Date.now();
      if (sessions.get(profileId)?.sessionToken !== mySessionToken) {
        log(`[autoLogin:${profileId}] session replaced during login — suppressing loginDone to avoid phantom success on new session`, "browser");
        return { ok: false, message: "session replaced" };
      }
      sendStatus(profileId, "✓ Logged in — browser is showing your Instagram.");
      return { ok: true, message: "Login successful" };
    }

    // Still appears to be on the login page — report what's visible
    const snippet = pageText.slice(0, 150);
    const msg = snippet
      ? `Instagram is showing: "${snippet}" — handle it in the browser window.`
      : "Instagram is showing a challenge — check the browser window.";
    sendStatus(profileId, `⚠ ${msg}`);
    return { ok: false, message: msg };

  } catch (err: any) {
    const msg = err?.message || "Unknown error during login";
    sendStatus(profileId, `Error: ${msg}`);
    return { ok: false, message: msg };
  } finally {
    // Always clear the guard — whether the login succeeded, failed, or threw.
    s.autoLoginInProgress = false;
  }
}

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── Browser-based photo upload via Instagram's own create-post UI ─────────────
// Drives the Instagram web post-creation flow (the "+" button) using Puppeteer.
// This is the only reliable approach since the rupload endpoint returns HTML SPA
// to browser-context fetch() calls (it's only accessible to mobile native clients).
export async function uploadPhotoViaBrowser(
  profileId: number,
  imageBuffer: Buffer,
  caption: string,
): Promise<string | null> {
  const s = sessions.get(profileId);
  if (!s) {
    log(`uploadPhotoViaBrowser: no browser session for profile ${profileId}`);
    return null;
  }

  const tmpPath = path.join(COOKIES_DIR, `upload_${profileId}_${Date.now()}.jpg`);
  let capturedMediaId: string | null = null;

  // Response listener — captures the media ID published by Instagram
  const onResponse = async (resp: any) => {
    const url: string = resp.url();
    if (
      url.includes("/creation_flow/") ||
      url.includes("/api/v1/media/configure") ||
      url.includes("/api/v1/media/upload_finish")
    ) {
      try {
        const text = await resp.text().catch(() => "");
        const json = JSON.parse(text);
        if (json?.media?.id) capturedMediaId = String(json.media.id);
        if (json?.upload_id && !capturedMediaId) capturedMediaId = String(json.upload_id);
      } catch { /* non-JSON or empty */ }
    }
  };

  try {
    fs.mkdirSync(COOKIES_DIR, { recursive: true });
    fs.writeFileSync(tmpPath, imageBuffer);

    const page = s.page;
    page.on("response", onResponse);

    // ── Switch to mobile viewport for the create-post flow ──────────────────
    // The main EB page is permanently set to 1280×760 so the frame-stream canvas
    // doesn't stretch. But at 1280 px, Instagram's mobile-web CSS (@media rules)
    // never fires, so the create-post UI renders in a broken half-desktop layout
    // where the "Next" button is either display:none or off-screen.
    // Temporarily setting viewportForUA() here makes Chromium's layout engine see
    // the correct mobile width (e.g. 412 px) so Instagram's responsive CSS kicks
    // in and the full create-post flow renders as expected. We restore the original
    // viewport in the finally block regardless of success or failure.
    const mobileVp = viewportForUA(s.userAgent);
    await page.setViewport(mobileVp);
    log(`uploadPhotoViaBrowser [${profileId}]: viewport set to ${mobileVp.width}×${mobileVp.height} for create-post flow`);

    // Do NOT call page.goto() here — the session-init already navigates to Instagram
    // home after restoring cookies. A second navigation triggers Instagram's recaptcha.
    // Instead, wait for the session-init navigation to settle on the feed.
    log(`uploadPhotoViaBrowser [${profileId}]: waiting for Instagram feed page`);
    let feedReady = false;
    for (let i = 0; i < 60; i++) {
      const cur = page.url();
      if (
        cur.includes("instagram.com") &&
        !cur.includes("/accounts/login") &&
        !cur.includes("/auth_platform/") &&
        cur !== "about:blank"
      ) {
        feedReady = true;
        log(`uploadPhotoViaBrowser [${profileId}]: page ready at ${cur}`);
        break;
      }
      await delay(500);
    }
    if (!feedReady) {
      const cur = page.url();
      throw new Error(`Instagram page not ready (url=${cur})`);
    }
    // Let React finish rendering after navigation settles
    await delay(2500);

    // ── Click the "New post" / "+" create button ─────────────────────────────
    log(`uploadPhotoViaBrowser [${profileId}]: clicking create button`);
    const clicked = await page.evaluate((): boolean => {
      // Match any element whose aria-label contains "new post" or equals "create"
      const allWithLabel = [...document.querySelectorAll("[aria-label]")] as HTMLElement[];
      const target = allWithLabel.find(el => {
        const lbl = (el.getAttribute("aria-label") ?? "").toLowerCase();
        return lbl.includes("new post") || lbl === "create" || lbl.includes("new post");
      });
      if (target) {
        const btn = target.closest<HTMLElement>('[role="button"], button, a') ?? target;
        btn.click();
        return true;
      }
      // Fallback: look for a nav link to /create/
      const createLink = document.querySelector<HTMLElement>('a[href*="/create"]');
      if (createLink) { createLink.click(); return true; }
      return false;
    });
    if (!clicked) throw new Error("Could not find the create/new-post button");
    await delay(2000);

    // ── If Instagram shows a format picker (Post / Story / Reel), pick "Post" ─
    await page.evaluate((): void => {
      const items = [...document.querySelectorAll<HTMLElement>("button, [role='menuitem'], li")];
      const postItem = items.find(el => el.textContent?.trim() === "Post");
      if (postItem) postItem.click();
    });
    await delay(1000);

    // ── Wait for file input and upload the image ──────────────────────────────
    log(`uploadPhotoViaBrowser [${profileId}]: waiting for file input`);
    const fileInput = await page.waitForSelector("input[type='file']", { timeout: 12000 });
    if (!fileInput) throw new Error("File input not found");
    await fileInput.uploadFile(tmpPath);
    log(`uploadPhotoViaBrowser [${profileId}]: file uploaded — waiting for crop view`);
    await delay(2500);

    // ── Crop step → click "Next" ──────────────────────────────────────────────
    log(`uploadPhotoViaBrowser [${profileId}]: clicking Next (crop)`);
    await clickBtnByText(page, "Next", 12000);
    await delay(2000);

    // ── Filter/Edit step → click "Next" ──────────────────────────────────────
    log(`uploadPhotoViaBrowser [${profileId}]: clicking Next (filter)`);
    await clickBtnByText(page, "Next", 12000);
    await delay(2000);

    // ── Caption step → type caption ───────────────────────────────────────────
    if (caption) {
      log(`uploadPhotoViaBrowser [${profileId}]: setting caption`);
      const captionEl = await page.$("textarea[aria-label*='caption'], textarea[aria-label*='Caption']")
        ?? await page.$("div[aria-label*='caption'] textarea")
        ?? await page.$("div[contenteditable='true']")
        ?? await page.$("textarea");
      if (captionEl) {
        await captionEl.click();
        await page.keyboard.type(caption.slice(0, 2200));
      }
    }
    await delay(800);

    // ── Click "Share" ─────────────────────────────────────────────────────────
    log(`uploadPhotoViaBrowser [${profileId}]: clicking Share`);
    await clickBtnByText(page, "Share", 15000);
    log(`uploadPhotoViaBrowser [${profileId}]: Share clicked — waiting for confirmation`);

    // Wait up to 15 s for the response listener to capture the media ID,
    // or for the modal to close (indicating success)
    for (let i = 0; i < 30; i++) {
      if (capturedMediaId) break;
      await delay(500);
    }

    const result = capturedMediaId ?? String(Date.now());
    log(`uploadPhotoViaBrowser [${profileId}]: done — mediaId=${result}`);
    return result;

  } catch (e: any) {
    log(`uploadPhotoViaBrowser [${profileId}] error: ${e?.message}`);
    return null;
  } finally {
    s.page.off("response", onResponse);
    try { fs.unlinkSync(tmpPath); } catch { /* already removed */ }
    // Restore the permanent 1280×760 canvas viewport so frame-streaming
    // continues without distortion after the create-post flow finishes.
    await s.page.setViewport({ width: 1280, height: 760 }).catch(() => {});
  }
}

/** Click the first button/role=button whose visible text matches `text` exactly */
async function clickBtnByText(page: Page, text: string, timeout: number): Promise<void> {
  const handle = await page.waitForFunction(
    (t: string) => {
      const all = [
        ...document.querySelectorAll<HTMLElement>('button, [role="button"], [type="submit"]'),
      ];
      return all.find(el => el.textContent?.trim() === t) ?? null;
    },
    { timeout },
    text,
  );
  if (handle) {
    const el = handle.asElement() as any;
    if (el) await el.click();
  }
}

// ── Browser-fetch photo upload (same-origin fetch, no UI automation) ──────────
// Uses the existing browser session to make a rupload fetch() directly from the
// browser page context.  Same TLS fingerprint + cookies as Chrome, no new
// session created, no UI interaction that could trigger recaptcha.
export async function uploadPhotoViaFetch(
  profileId: number,
  imageBuffer: Buffer,
  caption: string,
): Promise<string | null> {
  // The browser session is launched asynchronously after engine start.
  // Wait up to 90s for it to become available before giving up.
  let s = sessions.get(profileId);
  if (!s) {
    log(`uploadPhotoViaFetch [${profileId}]: waiting for browser session...`);
    for (let i = 0; i < 90; i++) {
      await delay(1000);
      s = sessions.get(profileId);
      if (s) { log(`uploadPhotoViaFetch [${profileId}]: browser session ready after ${i + 1}s`); break; }
    }
  }
  if (!s) {
    log(`uploadPhotoViaFetch [${profileId}]: timeout — no browser session available`);
    return null;
  }

  // Apply per-account API throttle before hitting Instagram — these fetches run
  // inside Chrome and bypass InstagramWebClient.apiThrottle() entirely.
  await browserApiThrottle(profileId);

  const uploadId = String(Date.now());
  const b64 = imageBuffer.toString("base64");
  const ruploadParams = JSON.stringify({
    media_type: 1,
    upload_id: uploadId,
    upload_media_height: 1080,
    upload_media_width: 1080,
    upload_media_duration_ms: 0,
    xsharing_user_ids: [],
  });

  try {
    // Step 1 — rupload via browser fetch (same-origin, chrome TLS + cookies)
    const ruploadResult = await s.page.evaluate(async (b64img: string, uid: string, rparams: string) => {
      const bytes = Uint8Array.from(atob(b64img), c => c.charCodeAt(0));
      const blob = new Blob([bytes], { type: "image/jpeg" });

      const csrfCookie = document.cookie.split(";").find(c => c.trim().startsWith("csrftoken="));
      const csrf = csrfCookie ? csrfCookie.split("=")[1].trim() : "";

      const resp = await fetch(`https://www.instagram.com/rupload/igphoto/${uid}`, {
        method: "POST",
        credentials: "include",
        headers: {
          "X-IG-App-ID": "936619743392459",
          "X-CSRFToken": csrf,
          "X-IG-Capabilities": "3brTvwE=",
          "X-IG-Connection-Type": "WIFI",
          "Content-Type": "image/jpeg",
          "X-Entity-Type": "image/jpeg",
          "X-Entity-Name": `photo_${uid}`,
          "Offset": "0",
          "X-Entity-Length": String(bytes.length),
          "X-Instagram-Rupload-Params": rparams,
        },
        body: blob,
      });

      const text = await resp.text();
      return { status: resp.status, text };
    }, b64, uploadId, ruploadParams);

    log(`uploadPhotoViaFetch [${profileId}]: rupload status=${ruploadResult.status} body=${ruploadResult.text.slice(0, 200)}`);

    let uploadJson: any = null;
    try { uploadJson = JSON.parse(ruploadResult.text); } catch {}
    const uploaded = uploadJson?.upload_id != null || uploadJson?.status === "ok";
    if (!uploaded) {
      log(`uploadPhotoViaFetch [${profileId}]: rupload failed`);
      return null;
    }

    // Step 2 — configure via browser fetch
    const configureResult = await s.page.evaluate(async (uid: string, cap: string) => {
      const csrfCookie = document.cookie.split(";").find(c => c.trim().startsWith("csrftoken="));
      const csrf = csrfCookie ? csrfCookie.split("=")[1].trim() : "";

      const body = new URLSearchParams({
        upload_id: uid,
        caption: cap,
        source_type: "4",
        timezone_offset: "0",
        date_time_original: new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14),
      });

      const resp = await fetch("https://i.instagram.com/api/v1/media/configure/", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-IG-App-ID": "936619743392459",
          "X-CSRFToken": csrf,
          "X-IG-Capabilities": "3brTvwE=",
          "X-IG-Connection-Type": "WIFI",
        },
        body: body.toString(),
      });

      const text = await resp.text();
      return { status: resp.status, text };
    }, uploadId, caption);

    log(`uploadPhotoViaFetch [${profileId}]: configure status=${configureResult.status} body=${configureResult.text.slice(0, 200)}`);

    let confJson: any = null;
    try { confJson = JSON.parse(configureResult.text); } catch {}
    const mediaId: string | null = confJson?.media?.id ? String(confJson.media.id) : null;
    if (!mediaId && confJson?.status === "ok") return uploadId;
    return mediaId;
  } catch (err: any) {
    log(`uploadPhotoViaFetch [${profileId}]: error: ${err?.message}`);
    return null;
  }
}

// ── Cookie baker EB helpers ──────────────────────────────────────────────────

export function hasBrowserSession(profileId: number): boolean {
  return sessions.has(profileId);
}

export async function borrowEbPageForCookieBaker(profileId: number): Promise<any | null> {
  const s = sessions.get(profileId);
  if (!s) return null;
  try {
    const page = await s.browser.newPage();
    await page.setViewport(viewportForUA(s.userAgent));
    s.pages.push(page);
    s.activePage = s.pages.length - 1;
    s.page = page;
    s.lastUrl = "";
    sendTabsUpdate(profileId);
    kickFrame(profileId).catch(() => {});
    return page;
  } catch (e: any) {
    log(`borrowEbPageForCookieBaker [${profileId}]: ${e?.message}`, "browser");
    return null;
  }
}

export async function releaseEbCookieBakerPage(profileId: number): Promise<void> {
  const s = sessions.get(profileId);
  if (!s || s.pages.length <= 1) return;
  const lastIdx = s.pages.length - 1;
  try { await s.pages[lastIdx].close(); } catch {}
  s.pages.splice(lastIdx, 1);
  s.activePage = s.pages.length - 1;
  s.page = s.pages[s.activePage];
  s.lastUrl = "";
  sendTabsUpdate(profileId);
  kickFrame(profileId).catch(() => {});
}

// ── Signup Browser Live Stream — exported API ─────────────────────────────────

async function _startSignupScreencast(): Promise<void> {
  if (!_signupPage || !_signupWs || _signupWs.readyState !== WebSocket.OPEN) return;
  if (_signupCdp) {
    try { await _signupCdp.send("Page.stopScreencast"); } catch {}
    _signupCdp = null;
  }
  let cdp: any;
  try {
    cdp = await (_signupPage as any).createCDPSession();
  } catch (e: any) {
    log(`[signup-screencast] createCDPSession failed: ${e?.message}`);
    return;
  }
  _signupCdp = cdp;
  cdp.on("Page.screencastFrame", (params: any) => {
    setTimeout(() => {
      cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }).catch(() => {});
    }, 120);
    const ws = _signupWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    setImmediate(() => {
      try { ws.send(Buffer.from(params.data, "base64")); } catch {}
    });
  });
  try {
    await cdp.send("Page.startScreencast", { format: "jpeg", quality: 65, maxWidth: 1280, maxHeight: 760, everyNthFrame: 1 });
    try { _signupWs?.send(JSON.stringify({ type: "screencast_started" })); } catch {}
  } catch (e: any) {
    log(`[signup-screencast] startScreencast failed: ${e?.message}`);
  }
}

export async function signupBrowserInput(msg: { type: string; [key: string]: any }): Promise<void> {
  const page = _signupPage;
  if (!page) return;
  try {
    switch (msg.type) {
      case "navigate":
        if (_signupWs) wsWrite(_signupWs, { type: "loading", loading: true });
        await page.goto(msg.url as string, { waitUntil: "domcontentloaded", timeout: 20000 });
        if (_signupWs) wsWrite(_signupWs, { type: "loading", loading: false });
        break;
      case "click": {
        // Fire raw mouse click first, then dispatch a full synthetic event sequence
        // with shadow DOM piercing — same logic as browserClick() for regular accounts.
        // This ensures cookie banners and React-driven overlays respond in the ghost browser too.
        const cx = msg.x as number, cy = msg.y as number;
        await page.mouse.click(cx, cy);
        await page.evaluate((px, py) => {
          function fireClick(target: HTMLElement) {
            const opts = { bubbles: true, cancelable: true, composed: true, clientX: px, clientY: py };
            target.dispatchEvent(new PointerEvent("pointerover", opts));
            target.dispatchEvent(new PointerEvent("pointerenter", { ...opts, bubbles: false }));
            target.dispatchEvent(new MouseEvent("mouseover", opts));
            target.dispatchEvent(new PointerEvent("pointerdown", opts));
            target.dispatchEvent(new MouseEvent("mousedown", opts));
            target.dispatchEvent(new PointerEvent("pointerup", opts));
            target.dispatchEvent(new MouseEvent("mouseup", opts));
            target.click();
            target.dispatchEvent(new MouseEvent("click", opts));
          }
          function deepEl(root: Document | ShadowRoot, x: number, y: number): HTMLElement | null {
            const el = root.elementFromPoint(x, y) as HTMLElement | null;
            if (!el) return null;
            if (el.shadowRoot) { const d = deepEl(el.shadowRoot, x, y); if (d) return d; }
            return el;
          }
          const el = deepEl(document, px, py);
          if (!el) return;
          let t: HTMLElement | null = el;
          for (let i = 0; i < 10 && t; i++) {
            const tag = t.tagName?.toLowerCase();
            const role = t.getAttribute("role")?.toLowerCase();
            if (tag === "a" || tag === "button" || tag === "input" || role === "button" || role === "link") {
              fireClick(t); return;
            }
            t = t.parentElement ?? (t.getRootNode() as ShadowRoot).host as HTMLElement ?? null;
          }
          fireClick(el);
        }, cx, cy).catch(() => {});
        break;
      }
      case "mousemove":   await page.mouse.move(msg.x as number, msg.y as number); break;
      case "scroll":
        await page.mouse.move(msg.x as number, msg.y as number);
        await page.mouse.wheel({ deltaX: (msg.deltaX as number) ?? 0, deltaY: (msg.deltaY as number) ?? 0 });
        break;
      case "keydown":     await page.keyboard.down(msg.key as string); break;
      case "keyup":       await page.keyboard.up(msg.key as string); break;
      case "type": {
        const text = (msg.text as string) ?? "";
        await page.keyboard.type(text, { delay: 30 });
        // Fire a React-compatible synthetic input event on the currently focused element.
        // Instagram's React-controlled inputs (including OTP fields) need this to register
        // the value change in React state — keyboard.type() alone sometimes only updates
        // the DOM value without triggering React's onChange handler.
        await page.evaluate(() => {
          const el = document.activeElement as HTMLInputElement | null;
          if (!el || !["INPUT", "TEXTAREA"].includes(el.tagName)) return;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          if (setter) {
            setter.call(el, el.value);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }).catch(() => {});
        break;
      }
      case "fill": {
        // Select-all → delete → type: fills whatever field is focused in the EB
        const d = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
        await page.keyboard.down("Control"); await page.keyboard.press("a"); await page.keyboard.up("Control");
        await d(40); await page.keyboard.press("Backspace"); await d(40);
        await page.keyboard.type((msg.text as string) ?? "", { delay: 35 });
        // Fire React-compatible event after fill so controlled inputs register the value.
        await page.evaluate(() => {
          const el = document.activeElement as HTMLInputElement | null;
          if (!el || !["INPUT", "TEXTAREA"].includes(el.tagName)) return;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          if (setter) {
            setter.call(el, el.value);
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }).catch(() => {});
        break;
      }
      case "keycombo":
        await page.keyboard.down(msg.modifier as string);
        await page.keyboard.press(msg.key as string);
        await page.keyboard.up(msg.modifier as string);
        break;
      case "back":        await page.goBack(); break;
      case "forward":     await page.goForward(); break;
      case "reload":      await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 }); break;
    }
  } catch { /* ignore individual input errors */ }
}

export async function attachSignupWS(ws: WebSocket): Promise<void> {
  if (_signupWs && _signupWs !== ws && _signupWs.readyState === WebSocket.OPEN) {
    try { _signupWs.close(); } catch {}
  }
  _signupWs = ws;
  if (_signupPage) {
    await _startSignupScreencast();
  } else {
    try { ws.send(JSON.stringify({ type: "waiting", message: "Waiting for browser to start\u2026" })); } catch {}
  }
}

export function detachSignupWS(ws: WebSocket): void {
  if (_signupWs !== ws) return;
  _signupWs = null;
  if (_signupCdp) {
    try { _signupCdp.send("Page.stopScreencast").catch(() => {}); } catch {}
    _signupCdp = null;
  }
}

// ── Standalone signup browser — open/close/reset ──────────────────────────────
// Launched when the user clicks "Open Browser" on the Create Account page.
// Unlike harvestSignupCookiesFromEB this browser stays open so the user can
// manually sign up. The page is streamed via the existing _signupPage / _signupWs
// pipeline — the BrowserPanel canvas shows the live Chrome tab.

export function isSignupBrowserOpen(): boolean {
  return !!_signupBrowser && !!_signupPage;
}

export async function openSignupBrowser(opts?: {
  proxyHost?: string;
  proxyPort?: number;
  proxyUsername?: string;
  proxyPassword?: string;
  userAgent?: string;
  initialUrl?: string;
}): Promise<{ ok: boolean; error?: string }> {
  // Always close any existing browser and wipe its data dir before launching a
  // fresh one.  This guarantees every attempt starts as a brand-new device with
  // no cookies, cache, or history carried over from the previous attempt.
  await closeSignupBrowser();

  let puppeteerLib: any;
  try {
    puppeteerLib = (await import("puppeteer-core")).default;
  } catch {
    try { puppeteerLib = (await import("puppeteer")).default; }
    catch (e: any) { return { ok: false, error: `Cannot load puppeteer: ${e?.message}` }; }
  }

  if (!CHROMIUM_PATH) return { ok: false, error: "No Chromium executable found" };

  // Per-attempt unique data dir — same pattern as createInstagramAccountViaEBForm.
  // A unique dir means Chrome never inherits cookies/cache from a previous attempt.
  const dataDir = path.join(COOKIES_DIR, `signup-browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  _signupDataDir = dataDir;
  fs.mkdirSync(dataDir, { recursive: true });

  // Use the full LAUNCH_ARGS set (same as the regular per-account EB) so the signup browser
  // gets all memory/performance flags: --renderer-process-limit=1, --js-flags heap cap,
  // --aggressive-cache-discard, etc.  Without these the heap can grow to 1.5 GB and
  // Chrome spawns extra processes — both cause the freezing the user sees.
  // We intentionally do NOT use HARVEST_ARGS here: those are for throwaway harvest sessions
  // where memory optimisation is irrelevant.
  const args: string[] = [...LAUNCH_ARGS, `--user-data-dir=${dataDir}`];
  if (opts?.proxyHost) args.push(`--proxy-server=${opts.proxyHost}:${opts.proxyPort ?? 80}`);

  let browser: any;
  try {
    browser = await puppeteerLib.launch({
      headless: true,
      executablePath: CHROMIUM_PATH,
      args,
      ignoreHTTPSErrors: true,
    });
  } catch (e: any) {
    return { ok: false, error: `Browser launch failed: ${e?.message}` };
  }

  _signupBrowser = browser;
  try {
    const [page] = await browser.pages();
    if (opts?.userAgent) await page.setUserAgent(opts.userAgent);
    // Use a mobile-matched viewport when a mobile UA is provided so Instagram's
    // JS sees correct screen dimensions and touch capabilities — a 1280×760 desktop
    // viewport against a mobile UA is an immediate detection signal.
    const vp = opts?.userAgent ? viewportForUA(opts.userAgent) : { width: 412, height: 915, deviceScaleFactor: 2.625, isMobile: true as const, hasTouch: true };
    await page.setViewport(vp);
    if (opts?.proxyUsername) {
      await page.authenticate({ username: opts.proxyUsername, password: opts.proxyPassword ?? "" });
    }
    // ── HTTP-level headers — must be set BEFORE the first navigation ─────────
    // Headless Chrome omits Accept-Language entirely — a glaring bot tell.
    // Instagram also validates all three sec-ch-ua Client-Hint headers together;
    // if any are absent the CDN scores the session as non-browser and the
    // registration gets rejected server-side before any code is even evaluated.
    // Derived from the proxy's exit country — a static en-US default here would
    // contradict the proxy-geo-resolved locale the API-side signup call sends
    // (same class of leak as the API Accept-Language fix).
    let signupBrowserAcceptLang = "en-US,en;q=0.9";
    if (opts?.proxyHost) {
      try {
        const geo = await resolveProxyGeo(opts.proxyHost, opts.proxyPort ?? 80, opts.proxyUsername, opts.proxyPassword);
        if (geo.countryCode) signupBrowserAcceptLang = localeToAcceptLanguage(countryToIgLocale(geo.countryCode));
      } catch { /* non-fatal — keep default */ }
    }
    await page.setExtraHTTPHeaders({ "Accept-Language": signupBrowserAcceptLang });
    try {
      const _cdp = await page.createCDPSession();
      const _chrVer = (opts?.userAgent ?? "").match(/Chrome\/(\d+)/)?.[1] ?? "130";
      await _cdp.send("Network.setExtraHTTPHeaders", {
        headers: {
          "Accept-Language":    signupBrowserAcceptLang,
          "sec-ch-ua":          `"Chromium";v="${_chrVer}", "Google Chrome";v="${_chrVer}", "Not?A_Brand";v="99"`,
          "sec-ch-ua-mobile":   "?1",
          "sec-ch-ua-platform": '"Android"',
        },
      });
    } catch { /* non-fatal — CDP may not be available on every Chromium build */ }

    // Apply full JS-layer stealth BEFORE the first navigation so all
    // evaluateOnNewDocument hooks are registered: WebGL spoofing, canvas noise,
    // WebRTC lockdown, battery, screen dims, platform, etc.
    await applyStealthScripts(page, opts?.userAgent ?? "", undefined, undefined).catch(() => {});

    // ── Per-session Ghost Browser fingerprint uniqueness ─────────────────────
    // applyStealthScripts seeds its canvas/audio noise from the UA string, so
    // reusing the same UA across multiple account creation attempts would produce
    // an identical fingerprint each time — a clear linking signal for Instagram.
    // This layer injects an additional per-session random salt so every Ghost
    // Browser launch gets a statistically unique fingerprint even with the same UA.
    const _ghostSalt = (Date.now() ^ (Math.random() * 0xFFFFFFFF | 0)) >>> 0;
    await page.evaluateOnNewDocument(`
      (() => {
        const _gS = ${_ghostSalt};
        const _frac = (_gS & 0xFFFF) / 0x10000; // 0 – 0.9999…

        // ── Performance timing precision reduction ─────────────────────────
        // Headless Puppeteer exposes full sub-microsecond timer precision
        // (<0.001 ms), a clear bot signal that leak-check pages report as
        // "Precision Reduced: No".  Real browsers round performance.now()
        // to ~1 ms.  We round to nearest ms here, then add a small
        // per-session bias (0–0.5 ms) so every session gets a unique
        // distribution without restoring the high-precision tell.
        const _origNow = performance.now.bind(performance);
        const _bias    = _frac * 0.5; // 0 – 0.5 ms per-session offset
        performance.now = () => Math.round(_origNow()) + _bias;

        // ── Audio fingerprint noise ────────────────────────────────────────
        // The OscillatorNode → AnalyserNode fingerprinting technique reads
        // tiny floating-point imprecision from the audio render graph.
        // A session-unique gain offset shifts that value into a distinct bucket.
        // Wrapped safely: if gain-node insertion fails for any reason the
        // original connect() is called unchanged so Instagram's JS never throws.
        const _patchAC = (Ctor) => {
          if (!Ctor) return;
          const _origCreateOsc = Ctor.prototype.createOscillator;
          Ctor.prototype.createOscillator = function(...args) {
            const osc = _origCreateOsc.apply(this, args);
            const _origConn = osc.connect.bind(osc);
            osc.connect = function(dest, outIdx, inIdx) {
              try {
                const g = this.context.createGain();
                g.gain.value = 1 + (_gS % 997) * 1e-7;
                _origConn(g);
                return (inIdx !== undefined)
                  ? g.connect(dest, outIdx, inIdx)
                  : (outIdx !== undefined ? g.connect(dest, outIdx) : g.connect(dest));
              } catch {
                return _origConn.call(this, dest, outIdx, inIdx);
              }
            };
            return osc;
          };
        };
        _patchAC(window.AudioContext);
        _patchAC(window.webkitAudioContext);

        // ── Canvas extra noise salt ────────────────────────────────────────
        // applyStealthScripts already overrides toDataURL/getImageData to add
        // UA-seeded noise.  Wrapping fillText here appends session-unique pixels
        // so even accounts sharing the same UA diverge at the canvas level.
        // IMPORTANT: all canvas state (fillStyle AND globalAlpha) must be saved
        // and restored — failing to restore fillStyle was corrupting subsequent
        // draws on the same canvas element (e.g. Instagram's signup form text).
        const _ctx2d = CanvasRenderingContext2D.prototype;
        const _origFillText = _ctx2d.fillText;
        const _applied = new WeakSet();
        _ctx2d.fillText = function(text, x, y, maxWidth) {
          const ret = maxWidth !== undefined
            ? _origFillText.call(this, text, x, y, maxWidth)
            : _origFillText.call(this, text, x, y);
          if (!_applied.has(this.canvas)) {
            _applied.add(this.canvas);
            const px = (_gS & 0xFF);
            const py = ((_gS >> 8) & 0xFF);
            const prevAlpha = this.globalAlpha;
            const prevFill  = this.fillStyle;
            this.globalAlpha = 0.004 + (_frac * 0.002); // nearly invisible
            this.fillStyle = \`rgb(\${px},\${py},\${(_gS >> 16) & 0xFF})\`;
            this.fillRect(px % 3, py % 3, 1, 1);
            this.globalAlpha = prevAlpha;
            this.fillStyle   = prevFill;
          }
          return ret;
        };

        // ── navigator.buildID ──────────────────────────────────────────────
        // Some detection scripts probe for this Mozilla-only property; ensure
        // it is absent (Chrome standard) rather than undefined which can itself
        // be a signal when explicitly accessed.
        try {
          Object.defineProperty(navigator, 'buildID', { get: () => undefined, configurable: true });
        } catch {}

        // ── Randomise mimeTypes / plugins iteration order ──────────────────
        // A consistent ordering is a low-entropy clustering signal.
        try {
          const _ptypes = Array.from(navigator.plugins);
          if (_ptypes.length > 1) {
            const _seed = _gS % _ptypes.length;
            Object.defineProperty(navigator, 'plugins', {
              get: () => {
                const arr = [..._ptypes.slice(_seed), ..._ptypes.slice(0, _seed)];
                Object.defineProperty(arr, 'item', { value: (i) => arr[i] });
                Object.defineProperty(arr, 'namedItem', { value: (n) => arr.find(p => p.name === n) || null });
                return arr;
              },
              configurable: true,
            });
          }
        } catch {}
      })();
    `).catch(() => {});

    _signupPage = page;

    // Forward URL changes to the BrowserPanel address bar so the user can see
    // which page Instagram has navigated to (login, signup, challenge, etc.).
    // Also restart the screencast after every main-frame navigation: when Instagram
    // does a full-page navigation (signup form → email verification, etc.) the old
    // CDP session is tied to the previous renderer and stops delivering frames.
    // Creating a fresh CDP session after navigation keeps the stream alive.
    page.on("framenavigated", (frame: any) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (url && url !== "about:blank" && _signupWs && _signupWs.readyState === WebSocket.OPEN) {
        try { _signupWs.send(JSON.stringify({ type: "urlChange", url })); } catch {}
      }
      // Wait 500 ms for the new renderer to settle, then restart the screencast.
      // The delay prevents createCDPSession() from racing against an in-progress
      // renderer swap and keeps frame delivery continuous across navigations.
      setTimeout(() => { _startSignupScreencast().catch(() => {}); }, 500);
      // Auto-dismiss cookie banner after every navigation: wait 2.5 s for React
      // to render the dialog before probing for it.  The 2.5 s gap also ensures
      // we never fire mid-redirect (the old "constantly refreshing" bug was caused
      // by clicking a random element while Instagram was still navigating).
      // Only auto-dismiss cookie banner while warmup is running. Once warmup
      // is complete (_ghostWarmupDone = true) the user is interacting with
      // signup dialogs — do NOT auto-close anything.
      if (url && url.includes("instagram.com") && !_ghostWarmupDone) {
        setTimeout(() => { dismissCookieBanner(page as any).catch(() => {}); }, 2500);
      }
    });

    // Notify the frontend when Chrome disconnects unexpectedly (OOM crash, force
    // kill, etc.) so the BrowserPanel can update its status rather than showing
    // a frozen canvas forever.
    browser.on("disconnected", () => {
      _signupPage = null;
      _signupCdp  = null;
      _signupBrowser = null;
      if (_signupWs && _signupWs.readyState === WebSocket.OPEN) {
        try { _signupWs.send(JSON.stringify({ type: "waiting", message: "Browser disconnected unexpectedly. Click Open Ghost Browser to restart." })); } catch {}
      }
    });

    // Navigate first — wait until the DOM is ready so Chrome is in a stable state.
    // Starting the screencast BEFORE page.goto() was causing createCDPSession() to
    // fail silently on the second and subsequent attempts (Chrome is in a transitional
    // state during launch), which meant no frames ever arrived and the EB appeared
    // to constantly refresh or showed a frozen/blank canvas.
    await page.goto(opts?.initialUrl || "https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 30000 });

    // Auto-dismiss cookie banner on initial load.  Wait 2.5 s so React has time
    // to paint the dialog before we probe for it — the framenavigated handler
    // will take care of subsequent navigations with the same 2.5 s guard.
    setTimeout(() => { dismissCookieBanner(page as any).catch(() => {}); }, 2500);

    // Start screencast AFTER goto() — page is now in a stable state and
    // createCDPSession() will not conflict with an in-progress navigation.
    if (_signupWs && _signupWs.readyState === WebSocket.OPEN) {
      _startSignupScreencast().catch(() => {});
    }

    return { ok: true };
  } catch (e: any) {
    await closeSignupBrowser();
    return { ok: false, error: e?.message };
  }
}

export async function closeSignupBrowser(): Promise<void> {
  _signupPage = null;
  _ghostWarmupDone = false; // reset so next session starts fresh
  if (_signupCdp) {
    try { _signupCdp.send("Page.stopScreencast").catch(() => {}); } catch {}
    _signupCdp = null;
  }
  const wasOpen = !!_signupBrowser;
  if (_signupBrowser) {
    try { await _signupBrowser.close(); } catch {}
    _signupBrowser = null;
  }
  // Only notify the BrowserPanel when the browser was actually running.
  // Spurious "Browser closed." messages (from no-op calls when _signupBrowser
  // is already null) were confusing the WS state on the second attempt.
  if (wasOpen && _signupWs && _signupWs.readyState === WebSocket.OPEN) {
    try { _signupWs.send(JSON.stringify({ type: "waiting", message: "Browser closed." })); } catch {}
  }
  // Wipe the per-attempt data dir so no cookies/cache survive into the next attempt.
  // Chrome can still be flushing to disk after close(), so retry a few times.
  if (_signupDataDir) {
    const dirToDelete = _signupDataDir;
    _signupDataDir = null;
    await new Promise(r => setTimeout(r, 600));
    for (let attempt = 0; attempt < 3; attempt++) {
      try { fs.rmSync(dirToDelete, { recursive: true, force: true }); break; }
      catch { if (attempt < 2) await new Promise(r => setTimeout(r, 400)); }
    }
  }
}

export async function resetSignupBrowser(): Promise<void> {
  // closeSignupBrowser now handles both the browser teardown and the data dir wipe.
  await closeSignupBrowser();
}

// ── Electron EB — push arbitrary WS message to the BrowserPanel ──────────────
// Called by the /api/profiles/:id/eb-nav route so ebManager can push urlChange
// messages when the native BrowserWindow navigates.
export function sendEbWsMessage(profileId: number, msg: object): void {
  if (!IS_ELECTRON_EB) return;
  const s = electronSessions.get(profileId);
  if (!s?.ws) return;
  wsWrite(s.ws, msg);
}

// ── 2FA code fill + auto-submit ───────────────────────────────────────────────
// Finds the OTP code input on the current page, fills it with the supplied code,
// then finds and clicks the Continue / Submit button.  Safe to call at any time —
// does nothing if no OTP input is visible.
// ── EB-form account creation ──────────────────────────────────────────────────
// Fills and submits the Instagram web signup form in a real Chrome browser
// instead of calling the mobile API. Avoids signup_block rejections that the
// mobile API receives on datacenter/residential proxy traffic.

interface _EBSignupSession {
  browser: any;
  page: any;
  tmpDataDir: string;
  steps: string[];
}
const _pendingEBSignups = new Map<string, _EBSignupSession>();

async function _fillSignupInput(page: any, selectors: string[], value: string): Promise<boolean> {
  const d = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  for (const sel of selectors) {
    try {
      const el = await page.$(sel);
      if (!el) continue;
      const box = await el.boundingBox();
      if (!box || box.width === 0 || box.height === 0) continue;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await d(150);
      await page.keyboard.down("Control");
      await page.keyboard.press("a");
      await page.keyboard.up("Control");
      await d(80);
      await page.keyboard.press("Backspace");
      await d(100);
      await page.keyboard.type(value, { delay: 55 + Math.random() * 45 });
      await d(200);
      return true;
    } catch { continue; }
  }
  return false;
}

/** Returns true if sessionId is a pending EB signup (vs API-based signup). */
export function isEBSignupSession(sessionId: string): boolean {
  return _pendingEBSignups.has(sessionId);
}

// ── Pre-signup session warm-up ────────────────────────────────────────────────
// Browses instagram.com as a guest for 30-50 s before touching the signup form.
// A fresh IP with no prior Instagram session history is heavily penalised on
// signup — Instagram's web anti-bot scores it far below threshold before the
// form is even filled.  Spending time on the homepage + public content pages
// lets Instagram's tracking cookies (mid, ig_did, csrftoken, rur, etc.) build
// up natural session history for that IP/device combination.
//
// If a HikerAPI token is configured, real post/reel shortcodes from popular
// public accounts are used as browsing targets, which triggers actual video/
// image CDN requests and makes the session look indistinguishable from a human
// browsing their feed before deciding to sign up.
//
// All steps are best-effort: a nav timeout or HikerAPI error silently falls
// back to the next URL in the list.  The warm-up never blocks the signup.
async function warmupSignupSession(page: Page, opts: {
  reelsMin?: number;
  reelsMax?: number;
  // Legacy params kept for backward-compat but no longer used:
  postsMin?: number; postsMax?: number;
  profilesMin?: number; profilesMax?: number;
  reelsIdleMin?: number;
  reelsIdleMax?: number;
  postsIdleMin?: number; postsIdleMax?: number;
  profilesIdleMin?: number; profilesIdleMax?: number;
  postClicksPerProfileMin?: number; postClicksPerProfileMax?: number;
  postBrowseTimeMin?: number; postBrowseTimeMax?: number;
  onStep?: (msg: string) => void;
}): Promise<void> {
  const step = opts.onStep ?? (() => {});
  const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  const jitter = (base: number, range: number) => base + Math.floor(Math.random() * range);
  const randBetween = (lo: number, hi: number) => lo + Math.floor(Math.random() * Math.max(1, hi - lo + 1));

  const reelsCount  = randBetween(opts.reelsMin ?? 1, opts.reelsMax ?? 3);
  const reelsIdleMs = () => randBetween(opts.reelsIdleMin ?? 5, opts.reelsIdleMax ?? 12) * 1000;

  if (reelsCount === 0) {
    step("EB warmup: reels count is 0 — skipping warm-up");
    return;
  }

  // ── 1. Fetch trending reel URLs via HikerAPI before navigating anywhere ───────
  //       The EB will land directly on the first reel — no homepage stop.
  const reelUrls: string[] = [];

  let hikerApiToken: string | undefined;
  try {
    const s = await storage.getGlobalSettings();
    if (s.hikerApiEnabled === "true" && s.hikerApiToken) hikerApiToken = s.hikerApiToken;
  } catch { /* non-fatal */ }

  if (hikerApiToken) {
    try {
      const { HikerApiClient } = await import("./hikerApiClient");
      const hiker = new HikerApiClient(hikerApiToken);
      step("EB warmup: fetching trending reels via HikerAPI...");
      const shortcodes = await hiker.getTrendingReelShortcodes(reelsCount + 2);
      for (const sc of shortcodes.slice(0, reelsCount)) {
        reelUrls.push(`https://www.instagram.com/reel/${sc}/`);
      }
      if (reelUrls.length > 0) step(`EB warmup: got ${reelUrls.length} trending reel(s) via HikerAPI ✓`);
    } catch (e: any) {
      step(`EB warmup: HikerAPI fetch warning: ${e?.message?.slice(0, 60)}`);
    }
  }

  if (reelUrls.length === 0) {
    if (!hikerApiToken) step("EB warmup: no HikerAPI token — using Reels feed fallback");
    reelUrls.push("https://www.instagram.com/reels/");
  }

  // ── 2. Navigate directly to each trending reel — no homepage stop ─────────────
  for (let i = 0; i < reelsCount; i++) {
    const url = reelUrls[i] ?? reelUrls[reelUrls.length - 1];
    const label = url.replace("https://www.instagram.com", "ig.com");
    step(`EB warmup: viewing trending reel ${i + 1}/${reelsCount} — ${label}...`);
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
      await delay(jitter(1500, 1000));
      await dismissCookieBanner(page);
      await dismissInstagramPopups(page).catch(() => {});

      // Poll every 3 s during idle so the sign-up wall is dismissed within 1-10 s
      const reelIdle = reelsIdleMs();
      const pollMs   = 3000;
      const polls    = Math.max(1, Math.floor(reelIdle / pollMs));
      for (let p = 0; p < polls; p++) {
        await delay(pollMs);
        // Detect if Instagram redirected away from the reel (login wall redirect).
        // When this happens, break out of idle and move to the next reel rather
        // than polling a page we're no longer on.
        try {
          const nowUrl = page.url();
          if (nowUrl && nowUrl.includes("instagram.com") &&
              !nowUrl.includes("/reel/") && !nowUrl.includes("/p/") &&
              !nowUrl.includes("/reels/") && !nowUrl.includes("/explore")) {
            const shortUrl = nowUrl.split("?")[0].replace("https://www.instagram.com", "ig.com");
            step(`EB warmup: redirected to ${shortUrl} — moving to next reel`);
            break;
          }
        } catch { /* non-fatal */ }
        await dismissInstagramPopups(page).catch(() => {});
        try { await page.evaluate(() => window.scrollBy(0, 80 + Math.random() * 120)); } catch { /* non-fatal */ }
      }
      const remainder = reelIdle - polls * pollMs;
      if (remainder > 100) await delay(remainder);
    } catch (e: any) {
      step(`EB warmup: reel nav warning: ${e?.message?.slice(0, 60)}`);
    }
  }

  step("EB warmup: session warm-up complete ✓");
}

/** Run the warm-up session on the already-open Ghost Browser (_signupPage).
 *  Throws if the Ghost Browser is not currently open. */
export async function runWarmupOnOpenBrowser(opts: {
  reelsMin?: number; reelsMax?: number;
  postsMin?: number; postsMax?: number;
  profilesMin?: number; profilesMax?: number;
  reelsIdleMin?: number; reelsIdleMax?: number;
  postsIdleMin?: number; postsIdleMax?: number;
  profilesIdleMin?: number; profilesIdleMax?: number;
  postClicksPerProfileMin?: number; postClicksPerProfileMax?: number;
  postBrowseTimeMin?: number; postBrowseTimeMax?: number;
  onStep?: (msg: string) => void;
}): Promise<void> {
  if (!_signupPage) throw new Error("Ghost Browser is not open");
  _ghostWarmupDone = false; // re-enable auto-dismissal for this warmup run
  await warmupSignupSession(_signupPage as any, opts);
  _ghostWarmupDone = true;  // warmup done — user can now interact with dialogs freely
}

export async function createInstagramAccountViaEBForm(params: {
  username: string;
  password: string;
  email: string;
  firstName: string;
  month: number;
  day: number;
  year: number;
  proxyHost?: string;
  proxyPort?: number;
  proxyUsername?: string;
  proxyPassword?: string;
  userAgent?: string;
  onStep?: (s: string) => void;
}): Promise<{
  status: "success" | "email_verification" | "phone_verification" | "error";
  message?: string;
  steps: string[];
  sessionCookies?: string[];
  sessionId?: string;
}> {
  const { username, password, email, firstName, month, day, year,
    proxyHost, proxyPort, proxyUsername, proxyPassword, userAgent, onStep } = params;
  const steps: string[] = [];
  const step = (msg: string) => { steps.push(msg); onStep?.(msg); console.log(`[ebSignup] ${msg}`); };
  const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  if (!proxyHost) {
    const msg = "[IP-LEAK BLOCKED] No proxy configured — a proxy is required for EB-form account creation";
    step(msg);
    return { status: "error", message: msg, steps };
  }

  let puppeteerLib: any;
  try {
    puppeteerLib = (await import("puppeteer-core")).default;
  } catch {
    try { puppeteerLib = (await import("puppeteer")).default; }
    catch (e: any) { return { status: "error", message: `Cannot load Puppeteer: ${e?.message}`, steps }; }
  }
  if (!CHROMIUM_PATH) return { status: "error", message: "No Chromium executable found", steps };

  const tmpDataDir = path.join(COOKIES_DIR, `signup-eb-form-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(tmpDataDir, { recursive: true });

  const browserArgs = [...HARVEST_ARGS, `--user-data-dir=${tmpDataDir}`, `--proxy-server=${proxyHost}:${proxyPort ?? 80}`];

  let browser: any;
  try {
    browser = await puppeteerLib.launch({ headless: "new" as any, executablePath: CHROMIUM_PATH, args: browserArgs, ignoreHTTPSErrors: true });
    step("EB: Chrome launched ✓");
  } catch (e: any) {
    try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
    return { status: "error", message: `Browser launch failed: ${e?.message}`, steps };
  }

  const cleanup = async () => {
    try { await browser.close(); } catch {}
    try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
  };

  try {
    const [page] = await browser.pages();
    // Default to Android Chrome mobile UA so the browser-layer device identity
    // (mid, ig_did, cookies) matches what the mobile API will use during verification.
    // A Windows desktop UA paired with mobile API calls is a device-type mismatch —
    // one of the clearest signals that the session did not originate on a real phone.
    const GHOST_DEFAULT_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro Build/AD1A.240530.047) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.7258.66 Mobile Safari/537.36";
    const effectiveUA = userAgent || GHOST_DEFAULT_UA;
    await page.setUserAgent(effectiveUA);
    // Viewport must match the UA — a 1280×760 desktop viewport against a mobile UA
    // exposes window.innerWidth / screen.width mismatch and missing touch points.
    await page.setViewport(viewportForUA(effectiveUA));
    // Inject Accept-Language on all outgoing HTTP requests, derived from the proxy's
    // exit country. Headless Chrome sends no Accept-Language by default — a bot tell —
    // and a static en-US default here would contradict the proxy-geo-resolved locale
    // the API-side signup call sends (same class of leak as the API Accept-Language fix).
    let ebFormAcceptLang = "en-US,en;q=0.9";
    try {
      const geo = await resolveProxyGeo(proxyHost, proxyPort ?? 80, proxyUsername, proxyPassword);
      if (geo.countryCode) ebFormAcceptLang = localeToAcceptLanguage(countryToIgLocale(geo.countryCode));
    } catch { /* non-fatal — keep default */ }
    await page.setExtraHTTPHeaders({ "Accept-Language": ebFormAcceptLang });
    if (proxyUsername) await page.authenticate({ username: proxyUsername, password: proxyPassword ?? "" });

    // Inject sec-ch-ua client-hint headers via CDP on all Instagram requests.
    // Chrome sends these automatically on real Android but headless Puppeteer needs
    // explicit injection — without them Instagram sees UA-Hints mismatch and flags
    // the session as inconsistent.
    // CDP session — reused for all taps and text inserts throughout the signup flow
    let cdp: any = null;
    try {
      cdp = await page.createCDPSession();
      await cdp.send("Network.setExtraHTTPHeaders", {
        headers: {
          "Accept-Language":    ebFormAcceptLang,
          "sec-ch-ua-mobile":   "?1",
          "sec-ch-ua-platform": '"Android"',
        },
      });
    } catch { /* non-fatal */ }

    // dispatchTouchEvent — real finger physics: non-zero pressure, elliptical contact
    // area, slight rotation angle, and a 1–3px wobble via touchMove before lift-off.
    // synthesizeTapGesture doesn't expose force/radius so we use the lower-level CDP
    // call instead.  touchStart → touchMove (wobble) → touchEnd [] is the correct CDP
    // sequence; touchEnd MUST have touchPoints:[] (empty = finger lifted, non-empty is
    // invalid and causes silent failures that break EB form focus).
    const tap = async (x: number, y: number) => {
      if (!cdp) return;
      try {
        const force         = 0.35 + Math.random() * 0.37;           // 0.35–0.72
        const radiusX       = 8 + Math.random() * 6;                 // 8–14px
        const radiusY       = radiusX - 1 + Math.random() * 2;       // slightly elliptical
        const rotationAngle = Math.random() * 25;                    // 0–25°
        const touchPoint    = { x, y, radiusX, radiusY, rotationAngle, force, id: 0 };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touchPoint] });
        await delay(40 + Math.floor(Math.random() * 30));            // 40–70ms contact time
        // Tiny finger wobble (1–3px) via touchMove — stationary taps don't exist on real devices
        const wobbleX = x + (Math.random() - 0.5) * 2;
        const wobbleY = y + (Math.random() - 0.5) * 2;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...touchPoint, x: wobbleX, y: wobbleY }] });
        // touchEnd MUST be empty: CDP spec — touchPoints:[] means the finger lifted
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await delay(100 + Math.floor(Math.random() * 40));           // 100–140ms post-tap pause
      } catch {}
    };

    // Tap to focus → JS clear via React-safe native setter → select-all → Input.insertText.
    // The select-all step (Ctrl+A) is essential: Instagram's email field re-populates with a
    // domain suggestion (e.g. " @gmx.com") in the gap between the JS clear and insertText.
    // Without select-all, insertText inserts at cursor position 0 and the re-populated
    // suggestion remains at the end, producing "nosov-pavel@gmx.com @gmx.com".
    // Ctrl+A selects whatever React re-populated, then insertText replaces it entirely.
    const clearAndType = async (x: number, y: number, text: string) => {
      await tap(x, y);
      await delay(400);
      try {
        await page.evaluate(() => {
          const el = document.activeElement as HTMLInputElement;
          if (!el) return;
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
          if (setter?.set) setter.set.call(el, "");
          else (el as HTMLInputElement).value = "";
          el.dispatchEvent(new Event("input",  { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        });
      } catch {}
      await delay(150);
      // Select-all then insertText — replaces any content React re-populated after the clear
      try {
        if (cdp) {
          await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 }); // Ctrl+A
          await cdp.send("Input.dispatchKeyEvent", { type: "keyUp",      key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
          await delay(50);
          await cdp.send("Input.insertText", { text });
        }
      } catch {}
    };

    // Apply stealth patches BEFORE any navigation so Instagram never sees the
    // headless fingerprint (navigator.webdriver, canvas, WebGL, battery, etc.)
    await applyStealthScripts(page, effectiveUA).catch((e: any) =>
      step(`EB: stealth warn: ${e?.message?.slice(0, 60)}`),
    );
    step("EB: stealth scripts applied ✓");

    // ── Session warm-up: browse instagram.com as a guest before the signup form ─
    // A fresh IP/device with zero Instagram session history is heavily penalised
    // on signup — Instagram's web anti-bot scores it well below threshold before
    // the form is even filled.  warmupSignupSession() spends ~35-55 s visiting the
    // homepage + public content (real reels via HikerAPI if available, otherwise
    // popular public profiles) so that mid/ig_did/csrftoken/rur cookies accumulate
    // natural session history before the signup URL is touched.
    await warmupSignupSession(page, { onStep: step });

    const EMAIL_FORM_SELECTORS = 'input[aria-label="Email"], input[name="emailOrPhone"], input[type="email"], input[placeholder*="email" i], input[autocomplete="email"], input[name="email"], input[name="emailAddress"]';
    const PHONE_GATE_LABELS = ["sign up with email address", "sign up with email", "use email address", "use email", "use your email address"];

    // ── Navigate to homepage — same starting point as ebManager.ts ───────────
    step("EB: navigating to Instagram homepage...");
    try { await page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded", timeout: 30000 }); }
    catch (e: any) { step(`EB: homepage nav warning: ${e?.message?.slice(0, 80)}`); }
    await delay(1500);

    // ── Cookie banner — tap only (synthesizeTapGesture) ──────────────────────
    const COOKIE_ACCEPT_LABELS = [
      "allow all cookies", "accept all cookies", "allow all", "accept all",
      "allow essential and optional cookies", "accept cookies",
      "allow cookies", "alle cookies akzeptieren", "accepter tout",
      "aceptar todo", "accetta tutto", "tillåt alla", "alle accepteren",
    ];
    for (let att = 0; att < 6; att++) {
      const cPos = await page.evaluate((labels: string[]) => {
        const a = document.querySelector<HTMLElement>("[data-cookiebanner='accept_button']");
        if (a) { const r = a.getBoundingClientRect(); if (r.width > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("button,[role='button'],a"))) {
          const t = (el.innerText || el.textContent || "").trim().toLowerCase();
          if (labels.indexOf(t) !== -1) { const r = el.getBoundingClientRect(); if (r.width > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }
        }
        return null;
      }, COOKIE_ACCEPT_LABELS).catch(() => null);
      if (!cPos) break;
      step(`EB: tapping cookie banner (attempt ${att + 1})...`);
      await tap(cPos.x, cPos.y);
      await delay(1500);
      const stillUp = await page.evaluate((labels: string[]) => {
        for (const el of Array.from(document.querySelectorAll<HTMLElement>("button,[role='button'],a"))) {
          if (labels.indexOf((el.innerText || el.textContent || "").trim().toLowerCase()) !== -1) return true;
        }
        return false;
      }, COOKIE_ACCEPT_LABELS).catch(() => false);
      if (!stillUp) { step("EB: cookie banner dismissed ✓"); break; }
    }
    await delay(1000);

    // ── Tap "Sign up" on the homepage — same as ebManager.ts ────────────────
    // Find via CSS href selector, fall back to text match. scrollIntoView before tap.
    // Poll for navigation OR phone gate appearing in DOM (same-URL modal).
    let signupNavigated = false;
    const homepageUrl = page.url();
    for (let att = 0; att < 4 && !signupNavigated; att++) {
      const sPos = await page.evaluate(() => {
        let el: HTMLElement | null = document.querySelector<HTMLElement>("a[href*='/accounts/signup']");
        if (!el) {
          const all = Array.from(document.querySelectorAll<HTMLElement>("a,button,[role='button']"));
          el = all.find(e => (e.textContent || "").trim().toLowerCase() === "sign up") ?? null;
          if (!el) el = all.find(e => (e.textContent || "").trim().toLowerCase().includes("sign up")) ?? null;
        }
        if (el) {
          el.scrollIntoView({ behavior: "instant", block: "center" });
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        return null;
      }).catch(() => null);

      if (sPos) {
        step(`EB: tapping 'Sign up' at (${sPos.x}, ${sPos.y}) — attempt ${att + 1}...`);
        await tap(sPos.x, sPos.y);
        await delay(400);
        // JS .click() fallback — fires no mouse events, coordinate-independent
        await page.evaluate(() => {
          let el: HTMLElement | null = document.querySelector<HTMLElement>("a[href*='/accounts/signup']");
          if (!el) {
            const all = Array.from(document.querySelectorAll<HTMLElement>("a,button,[role='button']"));
            el = all.find(e => (e.textContent || "").trim().toLowerCase().includes("sign up")) ?? null;
          }
          if (el) el.click();
        }).catch(() => {});
      } else {
        step(`EB: 'Sign up' link not found (attempt ${att + 1}) — waiting 2 s for page to settle...`);
        await delay(2000);
        continue;
      }

      // Poll for URL change OR phone gate appearing in DOM (Instagram sometimes shows modal at same URL)
      for (let poll = 0; poll < 10 && !signupNavigated; poll++) {
        await delay(500);
        const nowUrl = page.url();
        if (nowUrl !== homepageUrl) { signupNavigated = true; step(`EB: navigated → ${nowUrl.replace("https://www.instagram.com", "ig.com")} ✓`); break; }
        const pgVisible = await page.evaluate((labels: string[]) => {
          const all = Array.from(document.querySelectorAll<HTMLElement>("button,a,[role='button']"));
          return all.some(e => {
            const t = (e.textContent || "").trim().toLowerCase();
            return labels.some(l => t === l || t.includes(l));
          }) || !!document.querySelector("input[name='phoneNumber'],input[name='phone'],input[type='tel']");
        }, PHONE_GATE_LABELS).catch(() => false);
        if (pgVisible) { signupNavigated = true; step("EB: phone gate visible in DOM ✓"); break; }
      }

      if (!signupNavigated && att < 3) {
        step(`EB: navigation not detected after attempt ${att + 1} — retrying...`);
        await delay(1000);
      }
    }

    if (!signupNavigated) {
      const diagText = await page.evaluate(() => document.body.innerText.slice(0, 200)).catch(() => "");
      step(`EB: could not navigate past homepage — page: "${diagText}"`);
      await cleanup();
      return { status: "error", message: "Could not navigate past Instagram homepage — 'Sign up' tap did not trigger navigation. Check proxy and try again.", steps };
    }
    await delay(1500);

    // ── Tap "Sign up with email" on the phone gate ───────────────────────────
    let emailFormReady = await page.evaluate((sel: string) => !!document.querySelector(sel), EMAIL_FORM_SELECTORS).catch(() => false);

    if (!emailFormReady) {
      step("EB: looking for 'Sign up with email' on phone gate...");
      for (let att = 0; att < 4; att++) {
        const ePos = await page.evaluate((labels: string[]) => {
          for (const el of Array.from(document.querySelectorAll<HTMLElement>("a,button,[role='button'],span,div"))) {
            const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
            if (labels.some(l => txt === l || txt.includes(l))) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          return null;
        }, PHONE_GATE_LABELS).catch(() => null);

        if (ePos) {
          step(`EB: tapping 'Sign up with email' at (${ePos.x}, ${ePos.y}) — attempt ${att + 1}...`);
          await tap(ePos.x, ePos.y);
          await delay(1800);
          emailFormReady = await page.waitForSelector(EMAIL_FORM_SELECTORS, { timeout: 6000 }).then(() => true).catch(() => false);
          if (emailFormReady) { step("EB: email form ready ✓"); break; }
          step(`EB: email form not ready after tap ${att + 1} — retrying...`);
        } else {
          step(`EB: 'Sign up with email' not found (attempt ${att + 1}) — waiting 2 s...`);
          await delay(2000);
        }
      }
    } else {
      step("EB: already on email form (phone gate skipped) ✓");
    }

    if (!emailFormReady) {
      const diagUrl = page.url();
      const diagText = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => "");
      step(`EB: email form not found — url=${diagUrl} page="${diagText}"`);
      await cleanup();
      return { status: "error", message: "Could not reach the email signup form — Instagram may have changed their signup flow", steps };
    }

    // Final diagnostic
    try { await page.screenshot({ path: "/tmp/eb-diag-final.png", fullPage: true }); } catch {}
    await delay(300);
    step("EB: filling signup form...");

    // ── Fill each field: tap (synthesizeTapGesture) → JS clear → Input.insertText ──
    const getFieldCoords = async (selectors: string[]) => {
      return page.evaluate((sels: string[]) => {
        for (const sel of sels) {
          const el = document.querySelector<HTMLInputElement>(sel);
          if (el) { const r = el.getBoundingClientRect(); if (r.width > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }
        }
        return null;
      }, selectors).catch(() => null);
    };

    const emailCoords = await getFieldCoords(['input[aria-label="Email"]', 'input[name="emailOrPhone"]', 'input[type="email"]', 'input[placeholder*="email" i]', 'input[name="email"]']);
    if (!emailCoords) {
      step("EB: could not find email input — Instagram may have changed their form layout");
      await cleanup();
      return { status: "error", message: "Could not find email field on Instagram's signup page — the form layout may have changed", steps };
    }
    await clearAndType(emailCoords.x, emailCoords.y, email);
    // Blur to trigger Instagram's validation — no Tab key, JS blur only
    await page.evaluate(() => { if (document.activeElement) (document.activeElement as HTMLElement).blur(); }).catch(() => {});
    await delay(600);
    step("EB: email filled ✓");

    const nameCoords = await getFieldCoords(['input[name="fullName"]', 'input[placeholder*="full name" i]', 'input[placeholder*="name" i]']);
    if (nameCoords) {
      await clearAndType(nameCoords.x, nameCoords.y, firstName);
      await page.evaluate(() => { if (document.activeElement) (document.activeElement as HTMLElement).blur(); }).catch(() => {});
      step("EB: full name filled ✓");
      await delay(400);
    }

    const usernameCoords = await getFieldCoords(['input[name="username"]', 'input[placeholder*="username" i]']);
    if (usernameCoords) {
      await clearAndType(usernameCoords.x, usernameCoords.y, username);
      await page.evaluate(() => { if (document.activeElement) (document.activeElement as HTMLElement).blur(); }).catch(() => {});
      step("EB: username filled ✓");
      await delay(400);
    }

    const passwordCoords = await getFieldCoords(['input[name="password"]', 'input[type="password"]', 'input[placeholder*="password" i]']);
    if (passwordCoords) {
      await clearAndType(passwordCoords.x, passwordCoords.y, password);
      await page.evaluate(() => { if (document.activeElement) (document.activeElement as HTMLElement).blur(); }).catch(() => {});
      step("EB: password filled ✓");
      await delay(800);
    }

    // ── Next button — synthesizeTapGesture only, no mouse events ────────────
    await delay(500);
    const nextBtnCoords = await page.evaluate(() => {
      const LABELS = ["next", "sign up", "register", "create account", "continue"];
      for (const btn of Array.from(document.querySelectorAll<HTMLElement>("button, [role='button']"))) {
        const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();
        if (LABELS.some(l => txt === l || txt.startsWith(l))) {
          const r = btn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
      const sub = document.querySelector<HTMLElement>("button[type='submit']");
      if (sub) { const r = sub.getBoundingClientRect(); if (r.width > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }
      return null;
    });
    const signUpClicked = !!nextBtnCoords;
    if (nextBtnCoords) {
      await tap(nextBtnCoords.x, nextBtnCoords.y);
    }
    if (!signUpClicked) {
      step("EB: could not find Sign Up button");
      await cleanup();
      return { status: "error", message: "Could not find Sign Up button on Instagram's signup form", steps };
    }
    step("EB: clicked Sign Up ✓ — waiting for next page...");
    // Poll for birthday form, verification step, or any sign of progress (up to 15 s)
    for (let _i = 0; _i < 30; _i++) {
      await delay(500);
      const nextReady = await page.evaluate(() => {
        const t = document.body.innerText.toLowerCase();
        return t.includes("birthday") || t.includes("date of birth") || t.includes("your age") ||
               t.includes("confirmation code") || t.includes("verify your email") ||
               t.includes("welcome") || t.includes("check your email") ||
               t.includes("we sent a code");
      }).catch(() => false);
      if (nextReady) break;
    }

    const onBirthday = await page.evaluate(() => {
      const t = document.body.innerText.toLowerCase();
      return t.includes("birthday") || t.includes("date of birth") || t.includes("your age");
    }).catch(() => false);

    if (onBirthday) {
      step("EB: filling birthday form...");
      // Wait for React to fully mount the DOB form before interacting
      await delay(1000);
      const MONTHS = ["", "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      const mName = MONTHS[month] ?? "";

      // ── React-safe value setter ────────────────────────────────────────────
      // Plain el.value = x is ignored by React controlled components because React
      // overrides the native value property. We must call the *native prototype*
      // setter (which React's override does not intercept) and then fire both the
      // `input` and `change` events — React's synthetic onChange fires on `change`
      // but reads the value from `input`, so both events are required.
      //
      // Strategy:
      //  1. Try labelled <select> elements (aria-label / title containing month/day/year)
      //  2. Fall back to positional order (Instagram always renders month=0, day=1, year=2)
      //  3. If no <select> elements exist, fall back to <input> fields (some IG flows)
      // ─────────────────────────────────────────────────────────────────────────

      // ── DOB form: wait for any input or select to mount ───────────────────
      // Instagram renders the birthday form in React — we must wait for the DOM
      // to be ready before querying it. Use a broad selector so we don't miss
      // any variant of the form (selects, text inputs, custom pickers).
      await page.waitForSelector(
        'input:not([type="hidden"]):not([type="submit"]):not([type="button"]), select',
        { timeout: 8000, visible: true }
      ).catch(() => { step("EB: DOB waitForSelector timed out — form may not have loaded"); });

      await delay(800); // extra settle time for React to finish rendering

      // ── Diagnostic: dump every input/select on the page to the log ─────────
      const dobDiag = await page.evaluate(() => {
        const selects = Array.from(document.querySelectorAll<HTMLSelectElement>("select")).map(s => ({
          tag: "select", name: s.name, aria: s.getAttribute("aria-label"), title: s.title, optCount: s.options.length,
        }));
        const inputs = Array.from(document.querySelectorAll<HTMLInputElement>("input")).map(i => ({
          tag: "input", type: i.type, name: i.name, placeholder: i.placeholder,
          aria: i.getAttribute("aria-label"), value: i.value, hidden: i.type === "hidden",
        }));
        return { selects, inputs };
      });
      step(`EB: DOB page DOM — selects:[${dobDiag.selects.map(s => `${s.aria||s.name||s.title}(${s.optCount}opts)`).join(",")}] inputs:[${dobDiag.inputs.map(i => `${i.type}:ph="${i.placeholder}":aria="${i.aria}":val="${i.value}"`).join(",")}]`);

      // Instagram date format is MM/DD/YYYY
      const mm = String(month).padStart(2, "0");
      const dd = String(day).padStart(2, "0");
      const yyyy = String(year);
      const dateStr = `${mm}/${dd}/${yyyy}`;

      let dobFilled = false;

      // ── Path A: three <select> dropdowns (older signup flow) ───────────────
      if (dobDiag.selects.length >= 2) {
        const dobResult = await page.evaluate((m: number, mn: string, d: number, y: number) => {
          function setSelectNative(sel: HTMLSelectElement, value: string) {
            const ns = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
            if (ns) ns.call(sel, value); else sel.value = value;
            sel.dispatchEvent(new Event("input",  { bubbles: true }));
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
          function findOpt(sel: HTMLSelectElement, num: number, name: string): string | null {
            const ns = String(num);
            for (const opt of Array.from(sel.options)) {
              if (opt.value === ns || opt.text === name || opt.text.trim().startsWith(name.slice(0, 3)) || opt.text === ns) return opt.value;
            }
            return null;
          }
          const all = Array.from(document.querySelectorAll<HTMLSelectElement>("select"));
          let mf = false, df = false, yf = false;
          for (const sel of all) {
            const lbl = (sel.title || sel.getAttribute("aria-label") || sel.getAttribute("name") || "").toLowerCase();
            if (!mf && lbl.includes("month")) { const v = findOpt(sel, m, mn); if (v !== null) { setSelectNative(sel, v); mf = true; } }
            else if (!df && lbl.includes("day")) { const v = findOpt(sel, d, String(d)); if (v !== null) { setSelectNative(sel, v); df = true; } }
            else if (!yf && (lbl.includes("year") || lbl.includes("yr"))) { const v = findOpt(sel, y, String(y)); if (v !== null) { setSelectNative(sel, v); yf = true; } }
          }
          if ((!mf || !df || !yf) && all.length >= 3) {
            // Filter out non-date selects (e.g. language selectors) before positional fallback.
            // A date-related select will have at least one option whose value is numeric
            // OR whose text matches a month name prefix — language selects have neither.
            function isDateSelect(sel: HTMLSelectElement): boolean {
              const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
              return Array.from(sel.options).some(opt => {
                const v = opt.value.trim();
                const t = opt.text.trim().toLowerCase();
                return /^\d+$/.test(v) || MONTHS.some(mo => t.startsWith(mo));
              });
            }
            const dateAll = all.filter(isDateSelect);
            const pos = dateAll.length >= 3 ? dateAll : all;
            if (!mf) { const v = findOpt(pos[0], m, mn); if (v !== null) { setSelectNative(pos[0], v); mf = true; } }
            if (!df) { const v = findOpt(pos[1], d, String(d)); if (v !== null) { setSelectNative(pos[1], v); df = true; } }
            if (!yf) { const v = findOpt(pos[2], y, String(y)); if (v !== null) { setSelectNative(pos[2], v); yf = true; } }
          }
          return { mf, df, yf };
        }, month, mName, day, year);
        dobFilled = dobResult.mf && dobResult.df && dobResult.yf;
        step(`EB: select DOB fill — month:${dobResult.mf} day:${dobResult.df} year:${dobResult.yf} → filled:${dobFilled}`);
      }

      // ── Path B: Mobile drum/wheel picker ──────────────────────────────────
      // Instagram's mobile web signup shows a 3-column scroll-wheel picker for
      // date of birth (Day | Month | Year). Each column is a scrollable container
      // whose children are role="option" items. We find each column, calculate how
      // far we need to scroll to centre the target value, then use CDP
      // synthesizeScrollGesture so Instagram's touch listeners fire correctly.
      if (!dobFilled) {
        const MONTHS_WHEEL = ["", "January", "February", "March", "April", "May", "June",
                              "July", "August", "September", "October", "November", "December"];

        // Step 1: Collect info about each listbox column from the DOM
        const colInfo = await page.evaluate((targetM: number, targetD: number, targetY: number, monthNames: string[]) => {
          const listboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]'))
            .filter(lb => { const r = lb.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
          if (listboxes.length < 2) return [];

          return listboxes.map(lb => {
            const r = lb.getBoundingClientRect();
            const opts = Array.from(lb.querySelectorAll<HTMLElement>('[role="option"]'));
            const texts = opts.map(o => (o.textContent || "").trim()).filter(Boolean);

            // Determine column type by label or content
            const ariaLabel = (lb.getAttribute("aria-label") || "").toLowerCase();
            const isMonth = ariaLabel.includes("month") || texts.some(t => monthNames.slice(1).some(mn => t.startsWith(mn.slice(0, 3))));
            const isYear  = ariaLabel.includes("year")  || texts.some(t => /^(19|20)\d{2}$/.test(t));
            const isDay   = !isMonth && !isYear;

            const targetText = isMonth ? monthNames[targetM] : isDay ? String(targetD) : String(targetY);
            // Find the target option element and compute how far the column must scroll
            let scrollDelta = 0;
            let found = false;
            const centerY = r.top + r.height / 2;
            for (const opt of opts) {
              const ot = (opt.textContent || "").trim();
              const matches = isMonth
                ? monthNames[targetM] && ot.startsWith(monthNames[targetM].slice(0, 3))
                : ot === targetText;
              if (matches) {
                const or = opt.getBoundingClientRect();
                scrollDelta = Math.round((or.top + or.height / 2) - centerY);
                found = true;
                break;
              }
            }

            return {
              cx: Math.round(r.left + r.width / 2),
              cy: Math.round(centerY),
              scrollDelta,
              found,
              isMonth, isDay, isYear,
            };
          });
        }, month, day, year, MONTHS_WHEEL).catch(() => [] as any[]);

        if (Array.isArray(colInfo) && colInfo.length >= 2) {
          step(`EB: wheel picker detected — ${colInfo.length} column(s), scrolling to target values...`);
          for (const col of colInfo) {
            if (!col.found || col.scrollDelta === 0) continue;
            const which = col.isMonth ? "Month" : col.isDay ? "Day" : "Year";
            step(`EB: scrolling ${which} wheel by ${col.scrollDelta}px...`);
            try {
              // synthesizeScrollGesture fires real touch scroll events that Instagram's
              // wheel picker reacts to. Positive scrollDelta means the target is below
              // centre — we scroll the content UP (yDistance negative) to bring it up.
              await cdp?.send("Input.synthesizeScrollGesture", {
                x: col.cx, y: col.cy,
                xDistance: 0,
                yDistance: -col.scrollDelta,
                speed: 250,
                gestureSourceType: "touch",
              });
            } catch { /* non-fatal */ }
            await delay(700);
          }
          dobFilled = true;
          step("EB: wheel picker columns scrolled ✓");
        }
      }

      // ── Path C: single text input (older / desktop fallback flow) ──────────
      // Instagram sometimes shows ONE combined text field for the birthday date.
      // We tap to focus (touch event), then insert via IME — no keyboard codes.
      if (!dobFilled) {
        const dobInputHandle = await page.$([
          'input[placeholder*="Birthday" i]',
          'input[aria-label*="Birthday" i]',
          'input[placeholder*="birth" i]',
          'input[aria-label*="birth" i]',
          'input[placeholder*="MM/DD" i]',
          'input[placeholder*="DD/MM" i]',
          'input[placeholder*="date" i]',
          'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="password"])',
        ].join(", ")).catch(() => null);

        if (dobInputHandle) {
          const dobBox = await dobInputHandle.boundingBox().catch(() => null);
          if (dobBox) {
            // Touch tap to focus
            await tap(Math.round(dobBox.x + dobBox.width / 2), Math.round(dobBox.y + dobBox.height / 2));
            await delay(300);
            // JS clear via native setter
            await page.evaluate(() => {
              const el = document.activeElement as HTMLInputElement | null;
              if (!el) return;
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
              if (setter) { setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
            }).catch(() => {});
            await delay(120);
            // Insert date via IME (no key codes)
            try { if (cdp) await cdp.send("Input.insertText", { text: dateStr }); } catch {}
            await delay(400);
            const actualVal = await page.evaluate(el => (el as HTMLInputElement).value, dobInputHandle).catch(() => "?");
            step(`EB: inserted date "${dateStr}" into text input — field shows "${actualVal}"`);
            dobFilled = true;
          }
        } else {
          step("EB: WARNING — no DOB input element found on birthday page");
        }
      }

      await delay(400);
      step("EB: birthday filled ✓");

      await page.evaluate(() => {
        for (const btn of Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
          const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();
          if (["next", "continue", "done", "confirm"].some(l => txt.includes(l))) {
            const r = btn.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) { btn.click(); return; }
          }
        }
      });
      step("EB: clicked Next on birthday ✓ — waiting for result...");
      // Poll for URL change or verification/welcome content (up to 20 s)
      const _preUrl = page.url();
      for (let _i = 0; _i < 40; _i++) {
        await delay(500);
        if (page.url() !== _preUrl) break;
        const nextReady = await page.evaluate(() => {
          const t = document.body.innerText.toLowerCase();
          return t.includes("confirmation code") || t.includes("verify your email") ||
                 t.includes("we sent a code") || t.includes("check your email") ||
                 t.includes("welcome") || t.includes("phone number");
        }).catch(() => false);
        if (nextReady) break;
      }
    }

    const finalUrl = page.url();
    const finalText = await page.evaluate(() => document.body.innerText).catch(() => "");
    step(`EB: result URL: ${finalUrl}`);

    if (finalUrl.includes("instagram.com") && !finalUrl.includes("/accounts/") && !finalUrl.includes("emailsignup")) {
      const allCookies = await page.cookies("https://www.instagram.com", "https://i.instagram.com") as Array<{ name: string; value: string }>;
      const cookieStrings = allCookies.map((c: any) => `${c.name}=${c.value}`);
      step(`EB: signup successful ✓ — ${cookieStrings.length} cookies extracted`);
      await cleanup();
      return { status: "success", steps, sessionCookies: cookieStrings };
    }

    const lowerText = finalText.toLowerCase();
    const needsEmailVerify = lowerText.includes("confirmation code") || lowerText.includes("confirm your email") ||
      lowerText.includes("we sent") || lowerText.includes("enter the code") || lowerText.includes("verification code") ||
      finalUrl.includes("confirm") || finalUrl.includes("verification");
    const needsPhoneVerify = !needsEmailVerify && lowerText.includes("phone") && (lowerText.includes("verify") || lowerText.includes("sms") || lowerText.includes("confirm"));

    if (needsEmailVerify || needsPhoneVerify) {
      const kind = needsEmailVerify ? "email" : "phone";
      step(`EB: ${kind} verification required`);
      const { randomUUID } = await import("node:crypto");
      const sessionId = randomUUID();
      _pendingEBSignups.set(sessionId, { browser, page, tmpDataDir, steps: [...steps] });
      setTimeout(async () => {
        const s = _pendingEBSignups.get(sessionId);
        if (s) {
          _pendingEBSignups.delete(sessionId);
          try { await s.browser.close(); } catch {}
          try { fs.rmSync(s.tmpDataDir, { recursive: true, force: true }); } catch {}
        }
      }, 15 * 60 * 1000);
      const msg = needsEmailVerify ? `Check ${email} for a 6-digit code` : "Enter the SMS code sent to your phone";
      return { status: needsEmailVerify ? "email_verification" : "phone_verification", steps, sessionId, message: msg };
    }

    const errEl = await page.evaluate(() => {
      for (const sel of ['[role="alert"]', 'p[id*="error"]', 'span[id*="error"]', 'div[class*="error" i] p']) {
        const el = document.querySelector<HTMLElement>(sel);
        if (el?.innerText?.trim()) return el.innerText.trim();
      }
      return null;
    }).catch(() => null);

    const errMsg = errEl ?? finalText.slice(0, 400);
    step(`EB: signup did not complete — ${errMsg.slice(0, 200)}`);
    await cleanup();
    return { status: "error", message: errMsg.slice(0, 400), steps };
  } catch (e: any) {
    step(`EB: unhandled exception — ${e?.message}`);
    await cleanup();
    return { status: "error", message: e?.message ?? "Unknown EB error", steps };
  }
}

export async function submitSignupCodeViaEB(sessionId: string, code: string): Promise<{
  status: "success" | "error";
  message?: string;
  steps: string[];
  sessionCookies?: string[];
}> {
  const session = _pendingEBSignups.get(sessionId);
  if (!session) return { status: "error", steps: [], message: "EB session not found — it may have expired" };

  const { browser, page, tmpDataDir, steps: prevSteps } = session;
  const steps = [...prevSteps];
  const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
  const step = (msg: string) => { steps.push(msg); console.log(`[ebSignup] ${msg}`); };

  step(`EB: entering verification code...`);
  try {
    // CDP session for touch events — same approach as the main signup form
    let cdp: any = null;
    try { cdp = await page.createCDPSession(); } catch { /* non-fatal */ }

    const tapTouch = async (x: number, y: number) => {
      if (!cdp) return;
      try {
        const force         = 0.35 + Math.random() * 0.37;
        const radiusX       = 8 + Math.random() * 6;
        const radiusY       = radiusX - 1 + Math.random() * 2;
        const rotationAngle = Math.random() * 25;
        const touchPoint    = { x, y, radiusX, radiusY, rotationAngle, force, id: 0 };
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touchPoint] });
        await delay(40 + Math.floor(Math.random() * 30));
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...touchPoint, x: x + (Math.random() - 0.5) * 2, y: y + (Math.random() - 0.5) * 2 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); // empty = finger lifted
      } catch {}
      await delay(120);
    };

    let filled = false;
    for (const sel of [
      'input[name="email_confirmation_code"]', 'input[autocomplete="one-time-code"]',
      'input[inputmode="numeric"]', 'input[name="verificationCode"]', 'input[name="code"]',
    ]) {
      const el = await page.$(sel).catch(() => null);
      if (!el) continue;
      const box = await el.boundingBox().catch(() => null);
      if (!box || box.width === 0) continue;

      // Count visible inputs matching this selector — mobile Instagram shows 6 separate boxes
      const visibleCount = await page.evaluate((selector: string) => {
        const inputs = Array.from(document.querySelectorAll<HTMLInputElement>(selector));
        return inputs.filter(i => { const r = i.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length;
      }, sel).catch(() => 1);

      if (visibleCount > 1) {
        // ── Multi-box OTP (6 separate digit boxes) ───────────────────────────
        // Each box accepts exactly one digit. Tap the box (touch event, not mouse),
        // then insert the digit via IME (Input.insertText — no key codes at all).
        // Instagram auto-advances focus to the next box after each digit; we do NOT
        // press Tab or Enter between digits. When the 6th digit lands, Instagram
        // auto-submits — we do NOT click any Confirm button.
        const inputs = await page.$$(sel);
        for (let i = 0; i < inputs.length && i < code.length; i++) {
          const b = await inputs[i].boundingBox().catch(() => null);
          if (!b) continue;
          // Touch tap to focus this box
          await tapTouch(Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2));
          await delay(150);
          // Clear any stale value via native setter so React sees the change
          await page.evaluate(() => {
            const el = document.activeElement as HTMLInputElement | null;
            if (!el) return;
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
            if (setter) { setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); }
          }).catch(() => {});
          await delay(80);
          // Insert digit via IME (mobile keyboard style — no keyDown/keyUp codes)
          if (cdp) {
            try { await cdp.send("Input.insertText", { text: code[i] }); } catch {}
          }
          await delay(100 + Math.random() * 80);
        }
        step("EB: 6-digit code tapped into separate boxes ✓ — waiting for auto-submit...");
        filled = true;
        break;
      }

      // ── Single input box ─────────────────────────────────────────────────────
      // Touch tap to focus → JS clear → IME insert full code.
      // No Ctrl+A, no keyboard events. Instagram auto-submits when it sees a valid
      // 6-digit value — we wait up to 5 s before falling back to a confirm tap.
      await tapTouch(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
      await delay(300);
      await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement | null;
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        if (setter) { setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
      }).catch(() => {});
      await delay(120);
      if (cdp) { try { await cdp.send("Input.insertText", { text: code }); } catch {} }
      // Fire React-compatible events so the controlled input registers the value
      await page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement | null;
        if (!el) return;
        el.dispatchEvent(new Event("input",  { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }).catch(() => {});
      step("EB: code inserted into single input ✓ — waiting for auto-submit...");
      filled = true;
      break;
    }
    if (!filled) return { status: "error", steps, message: "Could not find the verification code input on the page" };

    // ── Wait for Instagram to auto-submit (up to 6 s) ──────────────────────
    // On mobile, filling the last digit triggers immediate auto-submission.
    // Only fall back to a manual confirm tap if no navigation is detected.
    const preCodeUrl = page.url();
    let autoSubmitted = false;
    for (let _i = 0; _i < 12; _i++) {
      await delay(500);
      if (page.url() !== preCodeUrl) { autoSubmitted = true; break; }
      const done = await page.evaluate(() => {
        const t = (document.body?.innerText || "").toLowerCase();
        return t.includes("welcome") || t.includes("your account") || t.includes("set up") || t.includes("add a photo");
      }).catch(() => false);
      if (done) { autoSubmitted = true; break; }
    }

    if (!autoSubmitted) {
      // Fallback: tap the Confirm/Next button (desktop-style flow)
      const confirmPos = await page.evaluate(() => {
        for (const btn of Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))) {
          const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();
          if (["confirm", "next", "continue", "verify", "submit"].some(l => txt.includes(l))) {
            const r = btn.getBoundingClientRect();
            if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          }
        }
        return null;
      }).catch(() => null);
      if (confirmPos) {
        await tapTouch(confirmPos.x, confirmPos.y);
        step("EB: tapped Confirm button (auto-submit did not fire) ✓");
      }
      await delay(5000);
    } else {
      step("EB: auto-submitted ✓");
      await delay(2000);
    }

    const url = page.url();
    const allCookies = await page.cookies("https://www.instagram.com", "https://i.instagram.com") as Array<{ name: string; value: string }>;
    const cookieStrings = allCookies.map((c: any) => `${c.name}=${c.value}`);
    const hasSession = cookieStrings.some(c => c.startsWith("sessionid="));

    if (hasSession || (url.includes("instagram.com") && !url.includes("/accounts/"))) {
      step(`EB: verification successful ✓ — ${cookieStrings.length} cookies extracted`);
      _pendingEBSignups.delete(sessionId);
      try { await browser.close(); } catch {}
      try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch {}
      return { status: "success", steps, sessionCookies: cookieStrings };
    }

    const pageText = await page.evaluate(() => document.body.innerText).catch(() => "");
    step(`EB: code submission did not complete — ${pageText.slice(0, 200)}`);
    return { status: "error", steps, message: `Verification failed — ${pageText.slice(0, 200)}` };
  } catch (e: any) {
    step(`EB: exception during code submit: ${e?.message}`);
    return { status: "error", steps, message: e?.message };
  }
}

// ─────────────────────────────────────────────────────────────────────────────

export async function browserFill2fa(profileId: number, code: string): Promise<void> {
  const s = sessions.get(profileId);
  if (!s) return;
  const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  // Try each selector in priority order
  const OTP_SELECTORS = [
    'input[autocomplete="one-time-code"]',
    'input[name="verificationCode"]',
    'input[name="verification_code"]',
    'input[name="security_code"]',
    'input[name="totp_code"]',
    'input[name="code"]',
    'input[inputmode="numeric"]',
  ];

  let filled = false;
  for (const sel of OTP_SELECTORS) {
    const el = await s.page.$(sel).catch(() => null);
    if (!el) continue;
    const box = await el.boundingBox().catch(() => null);
    if (!box || box.width === 0 || box.height === 0) continue;
    // Click the field to focus it
    await s.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await delay(120);
    // Select all existing content and replace with the code
    await s.page.keyboard.down("Control");
    await s.page.keyboard.press("a");
    await s.page.keyboard.up("Control");
    await delay(60);
    await s.page.keyboard.press("Backspace");
    await delay(80);
    await s.page.keyboard.type(code, { delay: 70 });
    filled = true;
    break;
  }
  if (!filled) return;

  await delay(350);

  // Find and click the Continue / Submit button
  const submitRect = await s.page.evaluate(() => {
    const SUBMIT = ["confirm", "continue", "submit", "verify", "next", "done", "ok"];
    const btns = Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'));
    for (const btn of btns) {
      const txt = (btn.innerText || btn.textContent || "").trim().toLowerCase();
      if (SUBMIT.some(t => txt.includes(t))) {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
    }
    // Fallback: any visible submit-type input
    const submits = Array.from(document.querySelectorAll<HTMLElement>('button[type="submit"], input[type="submit"]'));
    for (const el of submits) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return null;
  }).catch(() => null);

  if (submitRect) {
    await s.page.mouse.click(submitRect.x, submitRect.y);
  }
}
