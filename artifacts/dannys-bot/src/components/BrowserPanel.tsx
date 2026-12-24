import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ChevronLeft, ChevronRight, RefreshCw, Home, Globe, Shield,
  Trash2, Loader2, WifiOff, LogIn, CheckCircle2, AlertCircle, MonitorPlay, X, Upload, Phone, Mail, KeyRound, ShieldAlert, Sparkles, Download, Settings, Send, Inbox, Play, Square,
} from "lucide-react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useBrowserWindows } from "@/contexts/BrowserWindowsContext";
import { recordLoginEvent } from "@/lib/ipLoginTracker";
import { BrowserAddressHistory, useBrowserAddressHistory } from "@/components/BrowserAddressHistory";
import { DEFAULT_GOOGLE_CHROME_SEARCH_URL } from "@/components/googleChromeSourceDefaults";
import {
  getLegacyGoogleChromeDmMessage,
  getLegacyGoogleChromeDmMessageEnabled,
  googleChromeDmMessagesForSource,
  googleChromeDmSourceMessageKey,
  GoogleChromeSourceMessageField,
} from "@/components/GoogleChromeSourceMessageField";

function usePersistentBrowserSetting<T extends string | boolean>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === null) return initialValue;
      const parsed: unknown = JSON.parse(saved);
      return typeof parsed === typeof initialValue ? parsed as T : initialValue;
    } catch (error) {
      console.warn(`[BrowserPanel] Could not load saved setting "${key}"`, error);
      return initialValue;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn(`[BrowserPanel] Could not save setting "${key}"`, error);
    }
  }, [key, value]);

  return [value, setValue] as const;
}

function cleanLoginError(msg: string): string {
  const m = (msg ?? "").toLowerCase();
  if (m.includes("incorrect") || m.includes("wrong password") || m.includes("bad_password")) return "Incorrect password";
  if (m.includes("checkpoint") || m.includes("challenge_required")) return "Checkpoint required";
  if (m.includes("two_factor") || m.includes("2fa") || m.includes("otp") || m.includes("verification code")) return "2FA code required";
  if (m.includes("rate") || m.includes("too many") || m.includes("flood")) return "Rate limited try again later";
  if (m.includes("disabled") || m.includes("banned") || m.includes("suspended")) return "Account disabled";
  if (m.includes("timeout") || m.includes("timed out")) return "Login timed out";
  if (m.includes("network") || m.includes("connect") || m.includes("unreachable")) return "Network error";
  if (m.includes("proxy")) return "Proxy error";
  if (m.includes("not found") || m.includes("no user")) return "Account not found";
  return "Login failed";
}

interface BrowserPanelProps {
  profileId: number;
  userAgent: string;
  username: string;
  /** When true, renders as a fixed-height panel inside a page (no h-full). */
  embedded?: boolean;
  /** Override the WebSocket stream URL (default: /api/browser/:profileId/stream). */
  streamUrl?: string;
  /** Override the input POST URL (default: /api/browser/:profileId/input). */
  inputUrl?: string;
  /** Force canvas stream mode even in Electron (use for server-side Puppeteer streams like signup browser). */
  forceStream?: boolean;
  /** Called for every non-binary WS message (after internal handling). Use to receive signupStep / signupPaused / signupDone events. */
  onMessage?: (msg: any) => void;
  /** Override canvas/stream width in CSS pixels (default 1280). */
  browserWidth?: number;
  /** Override canvas/stream height in CSS pixels (default 760). */
  browserHeight?: number;
  /** Hide the isolation banner and address-bar toolbar (use when embedding inside a phone frame). */
  noToolbar?: boolean;
  /** Use a general-purpose local browser rather than an account-linked browser. */
  genericBrowser?: boolean;
  /** Proxy host for this profile — used by the IP login rate limit warning. */
  proxyHost?: string | null;
  /** Proxy port for this profile — used together with proxyHost for the rate limit key. */
  proxyPort?: number | null;
}

type SSEStatus = "idle" | "connecting" | "connected" | "error";
type LoginState = "idle" | "running" | "ok" | "fail";

interface LogEntry {
  ts: string;
  text: string;
  kind: "step" | "ok" | "fail" | "error";
}

interface ConsoleEntry {
  ts: string;
  level: string;
  text: string;
}

interface TabInfo {
  url: string;
}

const BROWSER_W = 1280;
const BROWSER_H = 760;
const MOBILE_W  = 393;
const MOBILE_H  = 851;

function nowTs() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}:${String(d.getSeconds()).padStart(2,"0")}`;
}

// Detect Electron native EB mode (window.electronAPI exposed by preload)
const IS_ELECTRON = typeof (window as any).electronAPI !== "undefined";

export function BrowserPanel({ profileId, userAgent, username, embedded, streamUrl, inputUrl, forceStream, onMessage, browserWidth, browserHeight, noToolbar, genericBrowser, proxyHost, proxyPort }: BrowserPanelProps) {
  const bW = browserWidth ?? BROWSER_W;
  const bH = browserHeight ?? BROWSER_H;
  const bWRef = useRef(bW);
  const bHRef = useRef(bH);
  bWRef.current = bW;
  bHRef.current = bH;
  const { windows, clearPendingUrl } = useBrowserWindows();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const esRef = useRef<WebSocket | null>(null);
  const addressFocusedRef = useRef(false);
  const logEndRef = useRef<HTMLDivElement>(null);

  const [status, setStatus] = useState<SSEStatus>("idle");
  const statusRef = useRef<SSEStatus>("idle");
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Monotonically-increasing counter, incremented on every connect() call.
  // Every ws.onclose and reconnect timer captures its own generation number;
  // stale callbacks bail out if the counter has moved on, preventing multiple
  // parallel reconnect loops from fighting each other.
  const wsGenRef = useRef(0);
  const firstFrameFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFrameTimeRef = useRef<number>(0);
  const hasReceivedFirstFrameRef = useRef(false);
  const [isFrozen, setIsFrozen] = useState(false);
  // Ref mirror of isFrozen — lets the onmessage handler skip calling setIsFrozen(false)
  // when it's already false, avoiding 80+ redundant React state updates per second.
  const isFrozenRef = useRef(false);
  // Binary frame pipeline: JPEG arrives → createImageBitmap (off-thread) → RAF draw.
  // pendingBitmapRef holds the latest decoded bitmap; RAF drains it once per paint.
  const pendingBitmapRef = useRef<ImageBitmap | null>(null);
  const rafIdRef = useRef<number | null>(null);

  const setStatusSafe = useCallback((s: SSEStatus) => {
    statusRef.current = s;
    setStatus(s);
  }, []);

  const [isLoading, setIsLoading] = useState(false);
  const [addressBar, setAddressBar] = useState("https://www.google.com/");
  const { addresses: visitedAddresses, recordVisitedAddress } = useBrowserAddressHistory(genericBrowser === true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [loginState, setLoginState] = useState<LoginState>("idle");
  const [loginLog, setLoginLog] = useState<LogEntry[]>([]);
  const [consoleLogs, setConsoleLogs] = useState<ConsoleEntry[]>([]);
  const [totpCode, setTotpCode] = useState<string | null>(null);
  const [totpCopied, setTotpCopied] = useState(false);
  const [totpNoKey, setTotpNoKey] = useState(false);
  const cachedTwoFASecretRef = useRef<string | null | undefined>(undefined);
  const [showLog, setShowLog] = useState(false);
  const [logTab, setLogTab] = useState<"login" | "console">("login");
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeTab, setActiveTab] = useState(0);
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  const [elapsedSecs, setElapsedSecs] = useState(0);
  const [pendingNavUrl, setPendingNavUrl] = useState<string | null>(null);
  const [waitingFirstFrame, setWaitingFirstFrame] = useState(true);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [fileChooserPending, setFileChooserPending] = useState(false);
  const [showBrowserSettings, setShowBrowserSettings] = useState(false);
  const [activeBrowserSettingsSection, setActiveBrowserSettingsSection] = useState<string | null>("send-dms");
  const [sendDmToolActive, setSendDmToolActive] = useState(false);
  const [sendDmUrlEnabled, setSendDmUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.urlEnabled", false);
  const [sendDmUrl, setSendDmUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.url", "");
  const [sendDmLikesUrlEnabled, setSendDmLikesUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.likesUrlEnabled", false);
  const [sendDmLikesUrl, setSendDmLikesUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.likesUrl", "");
  const [sendDmGroupMembersUrlEnabled, setSendDmGroupMembersUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.groupMembersUrlEnabled", false);
  const [sendDmGroupMembersUrl, setSendDmGroupMembersUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.groupMembersUrl", "");
  const [sendDmGroupPostsUrlEnabled, setSendDmGroupPostsUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.groupPostsUrlEnabled", false);
  const [sendDmGroupPostsUrl, setSendDmGroupPostsUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.groupPostsUrl", "");
  const [sendDmSearchUrlEnabled, setSendDmSearchUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.searchUrlEnabled", false);
  const [sendDmSearchUrl, setSendDmSearchUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.searchUrl", DEFAULT_GOOGLE_CHROME_SEARCH_URL);
  const legacySendDmMessage = getLegacyGoogleChromeDmMessage();
  const legacySendDmMessageEnabled = getLegacyGoogleChromeDmMessageEnabled();
  const [sendDmFollowersMessageEnabled, setSendDmFollowersMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("followers", "enabled"), legacySendDmMessageEnabled,
  );
  const [sendDmFollowersMessage, setSendDmFollowersMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("followers", "text"), legacySendDmMessage,
  );
  const [sendDmLikesMessageEnabled, setSendDmLikesMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("likes", "enabled"), legacySendDmMessageEnabled,
  );
  const [sendDmLikesMessage, setSendDmLikesMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("likes", "text"), legacySendDmMessage,
  );
  const [sendDmGroupMembersMessageEnabled, setSendDmGroupMembersMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("groupMembers", "enabled"), legacySendDmMessageEnabled,
  );
  const [sendDmGroupMembersMessage, setSendDmGroupMembersMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("groupMembers", "text"), legacySendDmMessage,
  );
  const [sendDmGroupPostsMessageEnabled, setSendDmGroupPostsMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("groupPosts", "enabled"), legacySendDmMessageEnabled,
  );
  const [sendDmGroupPostsMessage, setSendDmGroupPostsMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("groupPosts", "text"), legacySendDmMessage,
  );
  const [sendDmSearchMessageEnabled, setSendDmSearchMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("search", "enabled"), legacySendDmMessageEnabled,
  );
  const [sendDmSearchMessage, setSendDmSearchMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("search", "text"), legacySendDmMessage,
  );
  const [skipAlreadyMessaged, setSkipAlreadyMessaged] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.skipAlreadyMessaged", false);
  const [continueWhereLeftOff, setContinueWhereLeftOff] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.continueWhereLeftOff", false);
  const [sendDmGirlsOnly, setSendDmGirlsOnly] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.girlsOnly", false);
  const [sendDmStopLimitsEnabled, setSendDmStopLimitsEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.stopLimitsEnabled", false);
  const [sendDmStopMinutes, setSendDmStopMinutes] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.stopMinutes", "");
  const [sendDmMaxUsers, setSendDmMaxUsers] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.maxUsers", "");
  const [sendDmScheduleEnabled, setSendDmScheduleEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.scheduleEnabled", false);
  const [sendDmIntervalMin, setSendDmIntervalMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.intervalMin", "");
  const [sendDmIntervalMax, setSendDmIntervalMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.intervalMax", "");
  const [sendDmAmountMin, setSendDmAmountMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.amountMin", "");
  const [sendDmAmountMax, setSendDmAmountMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.amountMax", "");
  const [sendDmDelayMin, setSendDmDelayMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.delayMinSeconds", "30");
  const [sendDmDelayMax, setSendDmDelayMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.delayMaxSeconds", "60");
  const [sendDmProgress, setSendDmProgress] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.progress", "");
  const [sendDmNextRunAt, setSendDmNextRunAt] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.nextRunAt", "");
  const sendDmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sendDmRunLockRef = useRef(false);
  const sendDmUserStoppedRef = useRef(false);
  const runSendDmRef = useRef<() => Promise<void>>(async () => {});
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiElapsed, setAiElapsed] = useState(0);
  const [aiResult, setAiResult] = useState<{ imageBase64: string; fileName: string; metadata: { make: string; model: string; shotAt: string; iso: number } } | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // ── Debug strip state ─────────────────────────────────────────────────────
  const [dbgFrameCount,  setDbgFrameCount]  = useState(0);
  const [dbgWsError,     setDbgWsError]     = useState<string | null>(null);
  const [dbgLastMsg,     setDbgLastMsg]     = useState<string | null>(null);
  const [dbgConnects,    setDbgConnects]    = useState(0);
  const [dbgExpanded,    setDbgExpanded]    = useState(false);
  const dbgFrameCountRef = useRef(0);

  // F12 on the canvas toggles the log panel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F12") {
        e.preventDefault();
        setShowLog(prev => !prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const appendLog = useCallback((text: string, kind: LogEntry["kind"] = "step") => {
    setLoginLog(prev => [...prev, { ts: nowTs(), text, kind }]);
  }, []);

  const generateTotp = useCallback(async (onCode?: (code: string) => void) => {
    setTotpNoKey(false);
    let secret = cachedTwoFASecretRef.current;
    if (secret === undefined) {
      try {
        const res = await fetch(`/api/profiles/${profileId}`);
        const p = await res.json();
        secret = (p.twoFASecretKey as string | null) ?? null;
        cachedTwoFASecretRef.current = secret;
      } catch { return; }
    }
    if (!secret?.trim()) { setTotpNoKey(true); setTimeout(() => setTotpNoKey(false), 3000); return; }
    try {
      const b32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
      const cleaned = secret.toUpperCase().replace(/\s+/g, "").replace(/=/g, "");
      let bits = 0, val = 0;
      const bytes: number[] = [];
      for (const ch of cleaned) {
        const idx = b32.indexOf(ch);
        if (idx < 0) continue;
        val = (val << 5) | idx; bits += 5;
        if (bits >= 8) { bytes.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
      }
      if (!bytes.length) { setTotpNoKey(true); setTimeout(() => setTotpNoKey(false), 3000); return; }
      const key = await crypto.subtle.importKey(
        "raw", new Uint8Array(bytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
      );
      const counter = Math.floor(Date.now() / 1000 / 30);
      const buf = new Uint8Array(8);
      let c = counter;
      for (let i = 7; i >= 0; i--) { buf[i] = c & 0xff; c = Math.floor(c / 256); }
      const hmac = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf));
      const offset = hmac[19] & 0xf;
      const code = ((hmac[offset] & 0x7f) << 24 | hmac[offset+1] << 16 | hmac[offset+2] << 8 | hmac[offset+3]) % 1_000_000;
      const codeStr = code.toString().padStart(6, "0");
      setTotpCode(codeStr);
      navigator.clipboard.writeText(codeStr).catch(() => {});
      setTotpCopied(true);
      onCode?.(codeStr);
      setTimeout(() => { setTotpCopied(false); setTotpCode(null); }, 4000);
    } catch { setTotpNoKey(true); setTimeout(() => setTotpNoKey(false), 3000); }
  }, [profileId]);

  // Auto-scroll log to bottom on new entries
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [loginLog]);

  // ── Input sender: POST to /api/browser/:id/input ─────────────────────────
  const mouseMoveQueueRef = useRef<{ inFlight: boolean; latest: object | null }>({
    inFlight: false,
    latest: null,
  });
  const send = useCallback((msg: object) => {
    // Electron mode: commands always go to the native window — no WS required.
    // Puppeteer mode: require an active WebSocket connection.
    if (!(IS_ELECTRON && !forceStream) && statusRef.current !== "connected") return;
    const url = (IS_ELECTRON && !forceStream)
      ? `/api/profiles/${profileId}/eb-input`
      : (inputUrl ?? `/api/browser/${profileId}/input`);
    const post = (payload: object) => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if ((msg as { type?: string }).type === "mousemove") {
      const queue = mouseMoveQueueRef.current;
      queue.latest = msg;
      if (queue.inFlight) return;
      queue.inFlight = true;
      const flushLatestMove = async () => {
        while (queue.latest) {
          const latest = queue.latest;
          queue.latest = null;
          try { await post(latest); } catch {}
        }
        queue.inFlight = false;
        if (queue.latest) {
          queue.inFlight = true;
          void flushLatestMove();
        }
      };
      void flushLatestMove();
      return;
    }

    post(msg).catch(() => {});
  }, [profileId, inputUrl, forceStream]);

  // ── Non-passive wheel listener (throttled) ───────────────────────────────
  // Wheel events fire at up to 60/s on a trackpad. Each one was spawning a
  // separate fetch → 2 Puppeteer CDP commands (move + wheel) that queue serially,
  // jamming the CDP pipeline and blocking screenshots → the "frozen" scroll.
  // Fix: accumulate all deltas in an 80 ms window and send one batched scroll,
  // capping scroll throughput at ~12/s regardless of device scroll speed.
  const scrollBufRef = useRef<{ x: number; y: number; dX: number; dY: number } | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const x = Math.round((e.clientX - rect.left) * (bWRef.current / rect.width));
      const y = Math.round((e.clientY - rect.top) * (bHRef.current / rect.height));
      if (scrollBufRef.current) {
        scrollBufRef.current.dX += e.deltaX;
        scrollBufRef.current.dY += e.deltaY;
        scrollBufRef.current.x = x;
        scrollBufRef.current.y = y;
      } else {
        scrollBufRef.current = { x, y, dX: e.deltaX, dY: e.deltaY };
      }
      if (!scrollTimerRef.current) {
        scrollTimerRef.current = setTimeout(() => {
          scrollTimerRef.current = null;
          if (!scrollBufRef.current) return;
          const { x, y, dX, dY } = scrollBufRef.current;
          scrollBufRef.current = null;
          send({ type: "scroll", x, y, deltaX: dX, deltaY: dY * 3 });
        }, 80);
      }
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      if (scrollTimerRef.current) { clearTimeout(scrollTimerRef.current); scrollTimerRef.current = null; }
      scrollBufRef.current = null;
    };
  }, [send]);

  // ── WebSocket connection lifecycle ────────────────────────────────────────
  // WebSocket connections use a separate socket pool in Chromium and do NOT count
  // against the 6-connection-per-origin HTTP/1.1 limit. This means 10+ EBs can
  // be open simultaneously without the click POST requests (sent via HTTP) being
  // queued behind the frame streams. With SSE, 5+ EBs saturated the pool and
  // clicks never reached the server — hence the "login button does nothing" bug.
  const connect = useCallback(() => {
    // Electron mode: no Puppeteer / WebSocket stream. Mark as "connected"
    // immediately so all toolbar buttons are enabled. URL updates come from polling.
    // Exception: forceStream=true means a server-side Puppeteer browser is streaming
    // even inside Electron (e.g. signup browser) — fall through to WebSocket path.
    if (IS_ELECTRON && !forceStream) {
      setStatusSafe("connected");
      return;
    }

    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (esRef.current) {
      (esRef.current as WebSocket).close();
      esRef.current = null;
    }
    // Stamp this connection attempt with a unique generation number.
    // All callbacks created below capture `myGen`; they bail out immediately
    // if wsGenRef.current has advanced past it, meaning a newer connect() call
    // already took over.  This prevents stale onclose events (from WSes that
    // were closed by a later connect()) from scheduling phantom reconnects that
    // fight the active connection in an infinite loop.
    const myGen = ++wsGenRef.current;
    if (firstFrameFallbackRef.current) {
      clearTimeout(firstFrameFallbackRef.current);
      firstFrameFallbackRef.current = null;
    }
    setStatusSafe("connecting");
    setIsFrozen(false);
    setErrorMsg(null);
    setIsLoading(true);
    setWaitingFirstFrame(true);
    hasReceivedFirstFrameRef.current = false;
    dbgFrameCountRef.current = 0;
    setDbgFrameCount(0);
    setDbgWsError(null);
    setDbgLastMsg(null);
    setDbgConnects(prev => prev + 1);

    // Safety net: if Chrome only ever sends blank frames (e.g. very slow proxy),
    // dismiss the overlay after 45 s so the user isn't stuck staring at the spinner.
    firstFrameFallbackRef.current = setTimeout(() => {
      if (!hasReceivedFirstFrameRef.current) {
        hasReceivedFirstFrameRef.current = true;
        setWaitingFirstFrame(false);
      }
    }, 45000);

    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const resolvedStreamUrl = streamUrl ?? `/api/browser/${profileId}/stream`;
    const ws = new WebSocket(`${wsProto}//${window.location.host}${resolvedStreamUrl}`);
    // Binary frames carry raw JPEG bytes (no base64/JSON wrapping).
    // All other messages are still JSON text frames.
    ws.binaryType = "blob";
    esRef.current = ws as any;

    ws.onopen = () => {
      if (wsGenRef.current !== myGen) return;
      setStatusSafe("connected");
      setIsLoading(false);
    };

    ws.onmessage = (evt) => {
      if (wsGenRef.current !== myGen) return;
      // ── Binary frame = raw JPEG from screencast ──────────────────────────
      // The server sends Buffer (raw JPEG) for every screencast frame.
      // Receiving it as a Blob and piping through createImageBitmap() keeps
      // JPEG decode off the renderer main thread entirely.  A requestAnimationFrame
      // gate then batches all draws to one per paint cycle, dropping intermediate
      // frames if they arrive faster than the display refreshes.
      if (evt.data instanceof Blob) {
        lastFrameTimeRef.current = Date.now();
        // Increment frame counter — only trigger React re-render every 30 frames
        // to avoid 80+ redundant state updates per second on the debug strip.
        dbgFrameCountRef.current += 1;
        if (dbgFrameCountRef.current % 30 === 1) setDbgFrameCount(dbgFrameCountRef.current);
        // Only flip state (→ React re-render) when actually transitioning out of frozen.
        if (isFrozenRef.current) { isFrozenRef.current = false; setIsFrozen(false); }
        // Any blob frame — even a blank/white checkpoint page — counts as first frame.
        // This ensures the "Starting browser…" overlay always clears the moment Chrome
        // renders anything, including Instagram lock/challenge pages.
        if (!hasReceivedFirstFrameRef.current) {
          hasReceivedFirstFrameRef.current = true;
          setWaitingFirstFrame(false);
          if (firstFrameFallbackRef.current) {
            clearTimeout(firstFrameFallbackRef.current);
            firstFrameFallbackRef.current = null;
          }
        }
        createImageBitmap(evt.data).then(bitmap => {
          // Keep only the latest bitmap; discard any not-yet-drawn older one.
          pendingBitmapRef.current?.close();
          pendingBitmapRef.current = bitmap;
          // Schedule one canvas draw per animation frame — skip if already scheduled.
          if (rafIdRef.current === null) {
            rafIdRef.current = requestAnimationFrame(() => {
              rafIdRef.current = null;
              const bmp = pendingBitmapRef.current;
              if (!bmp) return;
              pendingBitmapRef.current = null;
              const canvas = canvasRef.current;
              if (!canvas) { bmp.close(); return; }
              const ctx = canvas.getContext("2d");
              if (!ctx) { bmp.close(); return; }
              ctx.drawImage(bmp, 0, 0, bWRef.current, bHRef.current);
              bmp.close();
            });
          }
        }).catch(() => {});
        return;
      }

      // ── Text frame = JSON for all other message types ────────────────────
      try {
        const msg = JSON.parse(evt.data as string);
        switch (msg.type) {
          case "loading":
            setIsLoading(msg.loading);
            break;
          case "urlChange":
            recordVisitedAddress(msg.url);
            if (msg.url && msg.url !== "about:blank" && !addressFocusedRef.current) setAddressBar(msg.url);
            if (msg.url && (msg.url.includes("instagram.com/accounts/login") || msg.url.includes("instagram.com/login"))) {
              setLoginState(prev => prev === "ok" ? "idle" : prev);
            }
            break;
          case "screencast_started":
            // Server confirmed the CDP screencast pipeline is active (either
            // initial start or a silent-stream restart). Clear both the
            // "Loading…" overlay and the "Browser appears frozen" overlay —
            // Chrome is alive and frames will arrive shortly.
            // Also reset the stale-frame timer so the frozen detector doesn't
            // fire again immediately after the restart.
            lastFrameTimeRef.current = Date.now();
            isFrozenRef.current = false;
            setIsFrozen(false);
            if (!hasReceivedFirstFrameRef.current) {
              hasReceivedFirstFrameRef.current = true;
              setWaitingFirstFrame(false);
              if (firstFrameFallbackRef.current) {
                clearTimeout(firstFrameFallbackRef.current);
                firstFrameFallbackRef.current = null;
              }
            }
            break;
          case "launching":
            // Server confirmed it received the open request and is launching Chrome.
            // Keep waitingFirstFrame=true (spinner stays) but update the overlay
            // label so the user sees meaningful feedback instead of a blank spinner.
            setWaitingFirstFrame(true);
            break;
          case "error":
            setErrorMsg(msg.message ?? "Unknown error");
            setDbgWsError(msg.message ?? "Unknown error");
            setStatusSafe("error");
            setIsLoading(false);
            ws.close();
            esRef.current = null;
            break;
          case "loginStatus": {
            const text = msg.message ?? "";
            const isErr = text.startsWith("⚠") || text.startsWith("Error");
            appendLog(text, isErr ? "error" : "step");
            break;
          }
          case "loginDone":
            if (msg.ok) {
              recordLoginEvent(proxyHost, proxyPort);
              setLoginState("ok");
              appendLog(msg.message || "Done", "ok");
            } else {
              // Only show the red button when Instagram itself rejected the login
              // (wrong password, checkpoint, 2FA, disabled, etc.). Technical failures
              // that happen after a successful auth — screenshot timeout, session capture
              // error, network blip — should NOT brand the button red.
              const em = (msg.message ?? "").toLowerCase();
              const isInstagramErr =
                em.includes("incorrect") || em.includes("bad_password") ||
                em.includes("checkpoint") || em.includes("challenge_required") ||
                em.includes("two_factor") || em.includes("2fa") ||
                em.includes("disabled") || em.includes("banned") ||
                em.includes("not found") || em.includes("no user") ||
                em.includes("rate") || em.includes("flood") ||
                em.includes("feedback_required") || em.includes("proxy") ||
                em.includes("login failed") || em.includes("bad credentials");
              if (isInstagramErr) {
                setLoginState("fail");
                appendLog(msg.message || "Login failed", "fail");
                setTimeout(() => setLoginState("idle"), 12000);
              } else {
                setLoginState("idle");
                appendLog(msg.message || "Login flow ended", "step");
              }
            }
            break;
          case "fileChooserNeeded":
            setFileChooserPending(true);
            break;
          case "consoleLog": {
            const entry: ConsoleEntry = { ts: nowTs(), level: msg.level ?? "log", text: msg.text ?? "" };
            setConsoleLogs(prev => [...prev.slice(-199), entry]);
            break;
          }
          case "tabsUpdate":
            setTabs(msg.tabs ?? []);
            setActiveTab(msg.active ?? 0);
            break;
          case "replaced":
            // Server is closing this WS because a newer connection has taken
            // over the same EB session.  Advance wsGenRef so the upcoming
            // onclose handler sees a generation mismatch and bails instead of
            // scheduling a phantom reconnect that would fight the new WS.
            wsGenRef.current++;
            break;
          case "already-connected":
            // Server rejected this WS because the session already has an open
            // connection from another view. There is nothing to reconnect to —
            // stop the loading overlay and explain the conflict instead of
            // leaving the user with a permanent "Starting browser…" spinner.
            wsGenRef.current++;
            hasReceivedFirstFrameRef.current = true;
            if (firstFrameFallbackRef.current) {
              clearTimeout(firstFrameFallbackRef.current);
              firstFrameFallbackRef.current = null;
            }
            setWaitingFirstFrame(false);
            setIsLoading(false);
            setErrorMsg("This browser is already open in another view. Close the other view, then retry.");
            setStatusSafe("error");
            break;
        }
        setDbgLastMsg(msg.type ?? "unknown");
        try { onMessage?.(msg); } catch {}
      } catch {}
    };

    ws.onclose = () => {
      // Generation guard: bail if a newer connect() call has already taken over.
      // This handles two failure modes:
      //   1. connect() closes the old WS and immediately sets esRef to the new one;
      //      the old onclose fires asynchronously and must not clobber the new ref.
      //   2. Two stale onclose callbacks from an earlier reconnect loop both fire
      //      after a server restart; only the one whose generation matches the
      //      current counter should schedule a reconnect — the others are silently
      //      dropped, breaking the multi-loop cascade.
      if (wsGenRef.current !== myGen) return;
      esRef.current = null;
      setIsLoading(false);
      if (statusRef.current !== "error") {
        setStatusSafe("idle");
        reconnectTimerRef.current = setTimeout(() => {
          // Double-check generation inside the timer too: if connect() was called
          // from somewhere else before this timer fired, skip the extra reconnect.
          if (wsGenRef.current !== myGen) return;
          if (statusRef.current === "idle") connect();
        }, 3000);
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  }, [profileId, streamUrl, forceStream, setStatusSafe, appendLog, recordVisitedAddress]);

  useEffect(() => () => {
    // Invalidate callbacks BEFORE close: its asynchronous onclose must not
    // create an orphan reconnect after this panel has unmounted.
    wsGenRef.current++;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    if (firstFrameFallbackRef.current) {
      clearTimeout(firstFrameFallbackRef.current);
      firstFrameFallbackRef.current = null;
    }
    if (esRef.current) { esRef.current.close(); esRef.current = null; }
    // Cancel any in-flight RAF and release the pending ImageBitmap GPU resource.
    if (rafIdRef.current !== null) { cancelAnimationFrame(rafIdRef.current); rafIdRef.current = null; }
    pendingBitmapRef.current?.close();
    pendingBitmapRef.current = null;
  }, []);

  useEffect(() => { connect(); }, [connect]);

  // ── Electron mode: poll native window state for address bar updates ───────
  useEffect(() => {
    if (!IS_ELECTRON || forceStream) return;
    const poll = async () => {
      try {
        const r = await fetch(`/api/profiles/${profileId}/eb-state`);
        const data: { open: boolean; url: string } = await r.json();
        if (data.url && data.url !== "about:blank" && !addressFocusedRef.current) {
          setAddressBar(data.url);
        }
      } catch { /* ignore */ }
    };
    poll();
    const id = setInterval(poll, 2000);
    return () => clearInterval(id);
  }, [profileId]);

  // Track how long the EB has been open (since first connection)
  useEffect(() => {
    if (status === "connected" && openedAt === null) {
      setOpenedAt(Date.now());
      setElapsedSecs(0);
    }
    if (status !== "connected" && status !== "connecting") {
      // Reset timer when browser fully disconnects (not just reconnecting)
    }
  }, [status, openedAt]);

  useEffect(() => {
    if (openedAt === null) return;
    const interval = setInterval(() => {
      setElapsedSecs(Math.floor((Date.now() - openedAt) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [openedAt]);

  const elapsedLabel = useMemo(() => {
    const h = Math.floor(elapsedSecs / 3600);
    const m = Math.floor((elapsedSecs % 3600) / 60);
    const s = elapsedSecs % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }, [elapsedSecs]);

  // Stale-frame detector: if connected AND at least one frame was received but then
  // no new frame arrives for 10 minutes, flag as frozen.
  // A 10-minute threshold means an idle browser (e.g. waiting for user input on a
  // cookie banner or login form) will never trigger this overlay during normal use.
  // hasReceivedFirstFrameRef prevents false "frozen" during Chrome's startup window
  // (the SSE stream opens before Chrome has launched, so there's a gap before first frame).
  useEffect(() => {
    if (status !== "connected") { isFrozenRef.current = false; setIsFrozen(false); return; }
    lastFrameTimeRef.current = Date.now();
    const timer = setInterval(() => {
      if (
        statusRef.current === "connected" &&
        hasReceivedFirstFrameRef.current &&
        Date.now() - lastFrameTimeRef.current > 600000
      ) {
        isFrozenRef.current = true;
        setIsFrozen(true);
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [status]);

  useEffect(() => {
    const entry = windows.find(w => w.profileId === profileId);
    if (!entry?.pendingUrl) return;
    const url = entry.pendingUrl;
    clearPendingUrl(profileId);
    if (statusRef.current === "connected") {
      setAddressBar(url);
      setIsLoading(true);
      send({ type: "navigate", url });
    } else {
      setPendingNavUrl(url);
    }
  }, [windows, profileId, clearPendingUrl, send]);

  useEffect(() => {
    if (status !== "connected" || !pendingNavUrl) return;
    const url = pendingNavUrl;
    setPendingNavUrl(null);
    setAddressBar(url);
    setIsLoading(true);
    send({ type: "navigate", url });
  }, [status, pendingNavUrl, send]);

  // ── Canvas rendering ──────────────────────────────────────────────────────
  // Frame drawing is handled by the binary ws.onmessage path above:
  // Blob → createImageBitmap (off-thread) → requestAnimationFrame → drawImage.

  const scale = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - r.left) * (bWRef.current / r.width)),
      y: Math.round((e.clientY - r.top)  * (bHRef.current / r.height)),
    };
  };

  const onCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    const { x, y } = scale(e);
    send({ type: "click", x, y });
    canvasRef.current?.focus();
  };

  const lastMouseMoveRef = useRef<number>(0);
  const onCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    const now = Date.now();
    if (now - lastMouseMoveRef.current < 50) return;
    lastMouseMoveRef.current = now;
    const { x, y } = scale(e);
    send({ type: "mousemove", x, y });
  };

  // Fetches whatever text is selected in the remote browser, then writes it
  // to the local Windows clipboard.  Called after sending a Ctrl+C or Ctrl+X
  // keycombo to give the remote browser ~100 ms to process the selection.
  const copySelectionToClipboard = useCallback(async () => {
    await new Promise(r => setTimeout(r, 100));
    try {
      const res = await fetch(`/api/browser/${profileId}/selection`);
      const { text } = await res.json() as { text: string };
      if (text) await navigator.clipboard.writeText(text);
    } catch {}
  }, [profileId]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    e.preventDefault();
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.key.toLowerCase() === "v") {
      navigator.clipboard.readText().then(text => {
        if (text) send({ type: "type", text });
      }).catch(() => {});
      return;
    }
    if (ctrl && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x")) {
      send({ type: "keycombo", modifier: "Control", key: e.key.toLowerCase() });
      copySelectionToClipboard();
      return;
    }
    if (ctrl) {
      const k = e.key.toLowerCase();
      if (k.length === 1) send({ type: "keycombo", modifier: "Control", key: k });
      return;
    }
    const special: Record<string, string> = {
      Enter: "Enter", Backspace: "Backspace", Tab: "Tab", Escape: "Escape",
      ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight",
      ArrowUp: "ArrowUp", ArrowDown: "ArrowDown",
      Delete: "Delete", Home: "Home", End: "End",
      " ": "Space",
    };
    if (special[e.key]) {
      send({ type: "keydown", key: special[e.key] });
    } else if (e.key.length === 1) {
      send({ type: "type", text: e.key });
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLCanvasElement>) => {
    if (status !== "connected") return;
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    if (text) send({ type: "type", text });
  };

  const onContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (status !== "connected") return;
    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  const ctxPaste = async () => {
    setCtxMenu(null);
    if (status !== "connected") return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) send({ type: "type", text });
    } catch {
      // Clipboard access denied nothing to do
    }
  };

  const ctxCopy = useCallback(async () => {
    setCtxMenu(null);
    send({ type: "keycombo", modifier: "Control", key: "c" });
    await copySelectionToClipboard();
  }, [send, copySelectionToClipboard]);

  const ctxCut = useCallback(async () => {
    setCtxMenu(null);
    send({ type: "keycombo", modifier: "Control", key: "x" });
    await copySelectionToClipboard();
  }, [send, copySelectionToClipboard]);

  const ctxSelectAll = () => {
    setCtxMenu(null);
    send({ type: "keycombo", modifier: "Control", key: "a" });
  };

  const onAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let url = addressBar.trim();
    if (!url.startsWith("http://") && !url.startsWith("https://")) url = `https://${url}`;
    setIsLoading(true);
    send({ type: "navigate", url });
  };

  const scheduleNextSendDmRun = (minMinutes: number, maxMinutes: number) => {
    if (sendDmTimerRef.current) clearTimeout(sendDmTimerRef.current);
    const delay = (minMinutes + Math.random() * Math.max(0, maxMinutes - minMinutes)) * 60_000;
    const dueAt = Date.now() + delay;
    setSendDmNextRunAt(String(dueAt));
    sendDmTimerRef.current = setTimeout(() => {
      sendDmTimerRef.current = null;
      setSendDmNextRunAt("");
      void runSendDmRef.current();
    }, delay);
  };

  const startSendDmTool = async () => {
    if (sendDmRunLockRef.current) return;
    if (!connected) {
      appendLog("Send DMs: open the browser connection before starting.", "fail");
      return;
    }
    const enabledSources: Array<{
      type: "followers" | "likes" | "groupMembers" | "groupPosts" | "search";
      name: string;
      value: string;
      messageEnabled: boolean;
      message: string;
    }> = [
      ...(sendDmUrlEnabled ? [{
        type: "followers" as const, name: "Followers", value: sendDmUrl,
        messageEnabled: sendDmFollowersMessageEnabled, message: sendDmFollowersMessage,
      }] : []),
      ...(sendDmLikesUrlEnabled ? [{
        type: "likes" as const, name: "Likes", value: sendDmLikesUrl,
        messageEnabled: sendDmLikesMessageEnabled, message: sendDmLikesMessage,
      }] : []),
      ...(sendDmGroupMembersUrlEnabled
        ? [{
          type: "groupMembers" as const, name: "Group Members", value: sendDmGroupMembersUrl,
          messageEnabled: sendDmGroupMembersMessageEnabled, message: sendDmGroupMembersMessage,
        }]
        : []),
      ...(sendDmGroupPostsUrlEnabled
        ? [{
          type: "groupPosts" as const, name: "Group Posts", value: sendDmGroupPostsUrl,
          messageEnabled: sendDmGroupPostsMessageEnabled, message: sendDmGroupPostsMessage,
        }]
        : []),
      ...(sendDmSearchUrlEnabled
        ? [{
          type: "search" as const, name: "Search", value: sendDmSearchUrl,
          messageEnabled: sendDmSearchMessageEnabled, message: sendDmSearchMessage,
        }]
        : []),
    ];
    if (!enabledSources.length) {
      appendLog("Send DMs: enable at least one source in Browser settings.", "fail");
      return;
    }
    if (enabledSources.some(source => !source.value.trim())) {
      appendLog("Send DMs: enter a URL for each enabled source in Browser settings.", "fail");
      return;
    }
    if (enabledSources.some(source => !source.messageEnabled || !source.message.trim())) {
      appendLog("Send DMs: enter a Message to DM for every enabled source in Browser settings.", "fail");
      return;
    }
    const selectedSource = enabledSources[Math.floor(Math.random() * enabledSources.length)];
    const configuredUrl = selectedSource.value.trim();
    const url = /^https?:\/\//i.test(configuredUrl) ? configuredUrl : `https://${configuredUrl}`;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
      if (!["http:", "https:"].includes(parsedUrl.protocol)) throw new Error("unsupported protocol");
    } catch {
      appendLog("Send DMs: enter a valid web URL in Browser settings.", "fail");
      return;
    }
    const parsePositive = (value: string) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    };
    const amountMin = parsePositive(sendDmAmountMin);
    const delayMinSeconds = Number(sendDmDelayMin);
    const delayMaxSeconds = Number(sendDmDelayMax);
    if (!sendDmDelayMin.trim() || !sendDmDelayMax.trim() ||
      !Number.isFinite(delayMinSeconds) || !Number.isFinite(delayMaxSeconds) ||
      delayMinSeconds < 0 || delayMaxSeconds < delayMinSeconds) {
      appendLog("Send DMs: enter a valid minimum and maximum message delay in seconds.", "fail");
      return;
    }
    const amountMax = parsePositive(sendDmAmountMax);
    if (amountMin === null || amountMax === null || amountMax < amountMin) {
      appendLog("Send DMs: set a valid minimum and maximum amount in Browser settings.", "fail");
      return;
    }
    const intervalMin = parsePositive(sendDmIntervalMin);
    const intervalMax = parsePositive(sendDmIntervalMax);
    if (sendDmScheduleEnabled && (intervalMin === null || intervalMax === null || intervalMax < intervalMin)) {
      appendLog("Send DMs: set a valid minimum and maximum interval in Browser settings.", "fail");
      return;
    }

    const messageOptions = googleChromeDmMessagesForSource(
      selectedSource.messageEnabled,
      selectedSource.message,
    );
    if (!messageOptions.length) {
      appendLog(`Send DMs: enable a message for the selected ${selectedSource.name} source.`, "fail");
      return;
    }
    const amount = Math.floor(amountMin + Math.random() * (amountMax - amountMin + 1));
    let savedProgress: {
      url?: string; sourceType?: string; cursor?: number; messagedUrls?: string[]; processedUrls?: string[]; scrollPasses?: number;
    } = {};
    try {
      savedProgress = JSON.parse(sendDmProgress || "{}");
    } catch {
      savedProgress = {};
    }
    const sameTarget = savedProgress.url === parsedUrl.href &&
      (savedProgress.sourceType === selectedSource.type ||
        (savedProgress.sourceType === undefined && selectedSource.type === "followers"));
    const alreadyMessagedUrls = Array.isArray(savedProgress.messagedUrls)
      ? savedProgress.messagedUrls.filter(value => typeof value === "string").slice(-5000)
      : [];
    const continuing = continueWhereLeftOff && sameTarget;
    const processedUrls = continuing
      ? [...new Set([
        ...(Array.isArray(savedProgress.processedUrls)
          ? savedProgress.processedUrls.filter(value => typeof value === "string")
          : []),
        ...(skipAlreadyMessaged ? alreadyMessagedUrls : []),
      ])].slice(-5000)
      : [];
    const startScrollPasses = continuing && Number.isFinite(savedProgress.scrollPasses)
      ? Math.max(0, Math.floor(Number(savedProgress.scrollPasses)))
      : 0;
    const startIndex = continuing
      ? Math.max(0, Math.floor(Number(savedProgress.cursor) || 0))
      : 0;
    const stopAfterMinutes = sendDmStopLimitsEnabled ? parsePositive(sendDmStopMinutes) ?? undefined : undefined;
    const maxUsers = sendDmStopLimitsEnabled ? parsePositive(sendDmMaxUsers) ?? undefined : undefined;

    if (sendDmTimerRef.current) {
      clearTimeout(sendDmTimerRef.current);
      sendDmTimerRef.current = null;
    }
    setSendDmNextRunAt("");
    sendDmUserStoppedRef.current = false;
    sendDmRunLockRef.current = true;
    setSendDmToolActive(true);
    setAddressBar(parsedUrl.href);
    setIsLoading(true);
    appendLog(`Send DMs: selected ${selectedSource.name} source for this run.`, "step");
    try {
      const response = await fetch(`/api/browser/${profileId}/send-dms/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: parsedUrl.href,
          sourceType: selectedSource.type,
          messages: messageOptions,
          amount,
          delayMinSeconds,
          delayMaxSeconds,
          maxUsers,
          stopAfterMinutes,
          skipAlreadyMessaged,
          alreadyMessagedUrls,
          processedUrls,
          startIndex,
          startScrollPasses,
          girlsOnly: sendDmGirlsOnly,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error ?? `Send DMs failed (${response.status})`);
      }
      if (typeof data.notice === "string" && data.notice) {
        appendLog(`Send DMs: ${data.notice}`, "fail");
      }
      const newMessagedUrls = Array.isArray(data.sentUrls)
        ? data.sentUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      const processedThisRun = Array.isArray(data.processedUrls)
        ? data.processedUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      const progress = {
        url: parsedUrl.href,
        sourceType: selectedSource.type,
        cursor: Number.isFinite(data.nextIndex) ? Math.max(0, data.nextIndex) : 0,
        messagedUrls: [...new Set([...alreadyMessagedUrls, ...newMessagedUrls])].slice(-5000),
        processedUrls: [...new Set([...(continuing ? processedUrls : []), ...processedThisRun])].slice(-5000),
        scrollPasses: Number.isFinite(data.scrollPasses) ? Math.max(0, data.scrollPasses) : startScrollPasses,
      };
      setSendDmProgress(JSON.stringify(progress));
    } catch (error: any) {
      const messageText = error?.message ?? "Send DMs run failed";
      appendLog(`Send DMs: ${messageText}`, "fail");
    } finally {
      setIsLoading(false);
      sendDmRunLockRef.current = false;
      if (sendDmUserStoppedRef.current) {
        setSendDmToolActive(false);
      } else if (sendDmScheduleEnabled && intervalMin !== null && intervalMax !== null) {
        scheduleNextSendDmRun(intervalMin, intervalMax);
      } else {
        setSendDmToolActive(false);
      }
    }
  };
  runSendDmRef.current = startSendDmTool;

  const stopSendDmTool = () => {
    sendDmUserStoppedRef.current = true;
    setSendDmToolActive(false);
    setIsLoading(false);
    if (sendDmTimerRef.current) {
      clearTimeout(sendDmTimerRef.current);
      sendDmTimerRef.current = null;
    }
    setSendDmNextRunAt("");
    fetch(`/api/browser/${profileId}/send-dms/stop`, { method: "POST" }).catch(() => {});
    send({ type: "stop" });
  };

  useEffect(() => {
    if (!genericBrowser) return;
    if (!sendDmScheduleEnabled) {
      if (sendDmTimerRef.current) {
        clearTimeout(sendDmTimerRef.current);
        sendDmTimerRef.current = null;
      }
      if (sendDmNextRunAt) setSendDmNextRunAt("");
      return;
    }
    if (status !== "connected" || !sendDmNextRunAt) return;
    const dueAt = Number(sendDmNextRunAt);
    if (!Number.isFinite(dueAt)) return;
    if (sendDmTimerRef.current) clearTimeout(sendDmTimerRef.current);
    const delay = Math.max(0, dueAt - Date.now());
    sendDmTimerRef.current = setTimeout(() => {
      sendDmTimerRef.current = null;
      setSendDmNextRunAt("");
      void runSendDmRef.current();
    }, delay);
  }, [genericBrowser, status, sendDmScheduleEnabled, sendDmNextRunAt]);

  const clearSession = async () => {
    try {
      if (IS_ELECTRON) {
        // Clear cookies from the EB session partition via the profile wipe endpoint
        await fetch(`/api/profiles/${profileId}/wipe-eb-session`, { method: "POST" });
      } else {
        await fetch(`/api/browser/${profileId}/session`, { method: "DELETE" });
        setTimeout(connect, 800);
      }
      setLoginState("idle");
    } catch {
      console.error("Could not clear session.");
    }
  };

  const _doLoginCore = () => {
    setLoginLog([]);
    setLoginState("running");
    setLogTab("login");
    appendLog("Starting auto-login…", "step");
    if (IS_ELECTRON) {
      // Electron mode: eb-auto-login returns a synchronous {ok, message} result.
      fetch(`/api/profiles/${profileId}/eb-auto-login`, { method: "POST" })
        .then(r => r.json())
        .then((data: { ok: boolean; message: string }) => {
          if (data.ok) {
            recordLoginEvent(proxyHost, proxyPort);
            setLoginState("ok");
            appendLog(data.message || "Login successful", "ok");
          } else {
            setLoginState("fail");
            appendLog(data.message || "Login failed", "fail");
            setTimeout(() => setLoginState("idle"), 12000);
          }
        })
        .catch(() => {
          setLoginState("fail");
          appendLog("Could not reach server", "fail");
          setTimeout(() => setLoginState("idle"), 4000);
        });
    } else {
      // Non-Electron mode: fire-and-forget; result comes back via WebSocket messages.
      fetch(`/api/browser/${profileId}/login`, { method: "POST" }).catch(() => {
        setLoginState("fail");
        appendLog("Could not reach server", "fail");
        setTimeout(() => setLoginState("idle"), 4000);
      });
    }
  };

  const doLogin = () => {
    if (loginState === "running") {
      setLoginState("idle");
      return;
    }
    _doLoginCore();
  };


  const lastEntry = loginLog[loginLog.length - 1];
  const statusColor = { idle: "text-slate-400", connecting: "text-amber-500", connected: "text-green-600", error: "text-red-500" }[status];
  const statusDot   = { idle: "bg-slate-300", connecting: "bg-amber-400 animate-pulse", connected: "bg-green-500 animate-pulse", error: "bg-red-500" }[status];
  const statusLabel = { idle: "Not started", connecting: "Starting browser…", connected: "Browser active", error: "Error" }[status];
  const connected   = status === "connected";

  return (
    <div className={`flex flex-col bg-background rounded-xl border border-border overflow-hidden shadow-sm ${embedded ? "" : "h-full"}`}>

      {/* Isolation banner */}
      {!noToolbar && <div className="flex items-center gap-2 px-4 py-2 bg-background border-b border-border/60 text-xs shrink-0">
        <Shield className="w-3.5 h-3.5 text-primary shrink-0" />
        <span className="text-muted-foreground truncate">
          {genericBrowser ? "Google Chrome · no proxy" : "Isolated session"}
        </span>
        <span className={`ml-auto flex items-center gap-1.5 font-medium shrink-0 ${statusColor}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${statusDot}`} />
          {statusLabel}
        </span>
      </div>}

      {/* Toolbar */}
      {!noToolbar && <div className="flex items-center gap-1.5 px-3 py-2 border-b border-border bg-background shrink-0">
        <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" onClick={() => send({ type: "back" })}    disabled={!connected} title="Back">
          <ChevronLeft className="w-5 h-5" />
        </Button>
        <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" onClick={() => send({ type: "forward" })} disabled={!connected} title="Forward">
          <ChevronRight className="w-5 h-5" />
        </Button>
        <Button variant="ghost" size="icon" className="h-12 w-12 shrink-0"
          onClick={() => { setIsLoading(true); send({ type: "reload" }); }} disabled={!connected} title="Refresh">
          {isLoading && connected ? <Loader2 className="w-6 h-6 animate-spin text-primary" /> : <RefreshCw className="w-6 h-6" />}
        </Button>
        <Button variant="ghost" size="icon" className="h-12 w-12 shrink-0"
          onClick={() => { setIsLoading(true); send({ type: "navigate", url: "https://www.google.com/" }); }}
          disabled={!connected} title="Home">
          <Home className="w-6 h-6" />
        </Button>
        {genericBrowser && (
          <>
            <Button
              variant="ghost"
              size="icon"
              className="h-12 w-12 shrink-0"
              onClick={() => {
                setActiveBrowserSettingsSection("send-dms");
                setShowBrowserSettings(true);
              }}
              disabled={!connected}
              title="Browser settings"
              aria-label="Browser settings"
            >
              <Settings className="w-6 h-6" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className={`h-12 w-12 shrink-0 text-green-600 hover:text-green-700 transition-opacity ${sendDmToolActive ? "opacity-35" : "opacity-100"}`}
              onClick={startSendDmTool}
              title="Play"
              aria-label="Play"
              aria-pressed={sendDmToolActive}
            >
              <Play className="w-6 h-6" fill="currentColor" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className={`h-12 w-12 shrink-0 text-red-600 hover:text-red-700 transition-opacity ${sendDmToolActive ? "opacity-100" : "opacity-35"}`}
              onClick={stopSendDmTool}
              title="Stop"
              aria-label="Stop"
              aria-pressed={!sendDmToolActive}
            >
              <Square className="w-5 h-5" fill="currentColor" />
            </Button>
          </>
        )}
        <form onSubmit={onAddressSubmit} className="flex-1 min-w-0">
          <div className="relative">
            <Globe className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={addressBar}
              onChange={e => setAddressBar(e.target.value)}
              onFocus={() => { addressFocusedRef.current = true; }}
              onBlur={() => { addressFocusedRef.current = false; }}
              className={`pl-8 ${genericBrowser ? "pr-9" : ""} h-8 text-sm font-mono bg-muted/50 border-muted focus:bg-background`}
              placeholder="https://www.instagram.com/"
              disabled={!connected}
            />
            {genericBrowser && (
              <BrowserAddressHistory addresses={visitedAddresses} disabled={!connected}
                onSelect={url => {
                  setAddressBar(url);
                  setIsLoading(true);
                  send({ type: "navigate", url });
                }} />
            )}
          </div>
        </form>

        {!genericBrowser && <Button
          variant="outline"
          size="sm"
          className={`h-8 px-3 text-xs gap-1.5 shrink-0 font-semibold transition-colors ${
            loginState === "ok"      ? "cursor-default pointer-events-none opacity-70" :
            ""
          }`}
          onClick={loginState === "ok" ? undefined : doLogin}
          disabled={!connected}
          title={
            loginState === "ok"      ? "Logged in" :
            loginState === "running" ? "Logging in…" :
            "Auto-fill credentials and login"
          }
          data-testid="button-browser-login"
        >
          {loginState === "running" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> :
           loginState === "ok"      ? <CheckCircle2 className="w-3.5 h-3.5" /> :
           loginState === "fail"    ? <AlertCircle className="w-3.5 h-3.5" /> :
                                      <LogIn className="w-3.5 h-3.5" />}
          {loginState === "running" ? "Logging In" :
           loginState === "ok"      ? "Logged In" :
                                      "Login"}
        </Button>}

        {!genericBrowser && <Button variant="ghost" size="sm" className="h-8 px-2 text-xs text-muted-foreground hover:text-destructive gap-1 shrink-0"
          onClick={clearSession} title="Clear session">
          <Trash2 className="w-3.5 h-3.5" /> Clear
        </Button>}
        {IS_ELECTRON && !forceStream && (
          <Button
            variant="outline"
            size="sm"
            className="h-8 px-2 text-xs gap-1 shrink-0"
            disabled={!connected}
            title="Bring the native browser window to the front"
            onClick={() => (window as any).electronAPI?.focusBrowserWindow?.(profileId)}
          >
            <MonitorPlay className="w-3.5 h-3.5" /> Bring to Front
          </Button>
        )}
      </div>}


      {/* ── Debug strip (always visible when forceStream / device browser) ── */}
      {forceStream && !IS_ELECTRON && !genericBrowser && (
        <div
          className="shrink-0 border-b border-border bg-slate-950 text-[10px] font-mono cursor-pointer select-none"
          onClick={() => setDbgExpanded(prev => !prev)}
        >
          {/* Collapsed summary row */}
          <div className="flex items-center gap-3 px-3 py-1 text-slate-400">
            <span className={dbgFrameCountRef.current === 0 ? "text-red-400" : "text-green-400"}>
              frames: {dbgFrameCount}
            </span>
            <span className={status === "connected" ? "text-green-400" : status === "error" ? "text-red-400" : "text-amber-400"}>
              ws: {status}
            </span>
            {dbgWsError && <span className="text-red-300 truncate max-w-[240px]">err: {dbgWsError}</span>}
            <span className="ml-auto text-slate-600">{dbgExpanded ? "▲" : "▼"} debug</span>
          </div>
          {/* Expanded detail */}
          {dbgExpanded && (
            <div className="px-3 pb-2 space-y-0.5 text-slate-400 border-t border-slate-800 pt-1">
              <div>mode: forceStream (server-side Puppeteer)</div>
              <div>connect attempts: {dbgConnects}</div>
              <div>last msg type: {dbgLastMsg ?? "—"}</div>
              <div>stream url: {streamUrl ?? `/api/browser/${profileId}/stream`}</div>
              <div>first-frame overlay cleared: {!waitingFirstFrame ? "yes" : "no"}</div>
              {dbgWsError && <div className="text-red-300 break-all">error: {dbgWsError}</div>}
            </div>
          )}
        </div>
      )}

      {/* Debug panel (F12) shows login log + browser console */}
      {showLog && (
        <div className="shrink-0 border-b border-border bg-slate-950 text-xs">
          {/* Panel header with tabs */}
          <div className="flex items-center border-b border-slate-800">
            <button
              onClick={() => setLogTab("login")}
              className={`px-3 py-1 font-mono font-semibold tracking-wide uppercase text-[10px] transition-colors ${logTab === "login" ? "text-slate-200 border-b-2 border-primary" : "text-slate-500 hover:text-slate-300"}`}
            >
              Login {loginLog.length > 0 ? `(${loginLog.length})` : ""}
            </button>
            <button
              onClick={() => setLogTab("console")}
              className={`px-3 py-1 font-mono font-semibold tracking-wide uppercase text-[10px] transition-colors ${logTab === "console" ? "text-slate-200 border-b-2 border-primary" : "text-slate-500 hover:text-slate-300"}`}
            >
              Console {consoleLogs.length > 0 ? `(${consoleLogs.length})` : ""}
            </button>
            <div className="ml-auto flex items-center gap-2 pr-2">
              {loginState === "running" && <Loader2 className="w-3 h-3 animate-spin text-amber-400" />}
              {loginState === "ok"      && <CheckCircle2 className="w-3 h-3 text-green-400" />}
              {loginState === "fail"    && <AlertCircle className="w-3 h-3 text-red-400" />}
              <button onClick={() => setShowLog(false)} className="text-slate-500 hover:text-slate-300" title="Hide (F12)">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Login tab */}
          {logTab === "login" && (
            <>
              <div className="max-h-36 overflow-y-auto px-3 py-1.5 space-y-0.5 font-mono">
                {loginLog.length === 0 ? (
                  <div className="text-slate-600 italic py-1">No login activity yet click "Fill Credentials" to start.</div>
                ) : loginLog.map((e, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <span className="text-slate-600 shrink-0 select-none">{e.ts}</span>
                    <span className={e.kind === "ok" ? "text-green-400" : e.kind === "fail" ? "text-red-400" : e.kind === "error" ? "text-amber-400" : "text-slate-300"}>
                      {e.kind === "ok" ? "✓ " : e.kind === "fail" ? "✗ " : e.kind === "error" ? "⚠ " : "· "}{e.text}
                    </span>
                  </div>
                ))}
                <div ref={logEndRef} />
              </div>
              {loginState === "running" && lastEntry && (
                <div className="px-3 py-1 border-t border-slate-800 text-amber-300 truncate">{lastEntry.text}</div>
              )}
            </>
          )}

          {/* Console tab */}
          {logTab === "console" && (
            <div className="max-h-36 overflow-y-auto px-3 py-1.5 space-y-0.5 font-mono">
              {consoleLogs.length === 0 ? (
                <div className="text-slate-600 italic py-1">No browser console output yet.</div>
              ) : consoleLogs.map((e, i) => (
                <div key={i} className="flex items-start gap-2">
                  <span className="text-slate-600 shrink-0 select-none">{e.ts}</span>
                  <span className={`shrink-0 text-[9px] uppercase font-bold ${e.level === "error" ? "text-red-400" : e.level === "warn" ? "text-amber-400" : e.level === "info" ? "text-blue-400" : "text-slate-500"}`}>{e.level}</span>
                  <span className={`break-all ${e.level === "error" ? "text-red-300" : e.level === "warn" ? "text-amber-300" : "text-slate-300"}`}>{e.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}


      {/* Loading bar */}
      {isLoading && connected && (
        <div className="h-0.5 bg-muted shrink-0 overflow-hidden">
          <div className="h-full bg-primary animate-pulse w-full opacity-60" />
        </div>
      )}

      {/* Viewport */}
      <div className="flex-1 relative bg-white min-h-0 overflow-hidden flex items-center justify-center">

        {/* ── Electron native EB mode — viewport shows info; toolbar above has all controls ── */}
        {IS_ELECTRON && !forceStream ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-50 select-none">
            <div className="w-12 h-12 rounded-2xl bg-primary/10 flex items-center justify-center">
              <MonitorPlay className="w-6 h-6 text-primary" />
            </div>
            <div className="text-center space-y-1">
              <p className="text-sm font-semibold text-foreground">Native browser window</p>
              <p className="text-xs text-muted-foreground max-w-xs">
                Instagram is open in a dedicated OS window — no streaming delay, no canvas lag.
                Use the toolbar above to navigate, login, fill 2FA, type phone numbers, etc.
              </p>
            </div>
            {connected && loginLog.length > 0 && (
              <div className="w-full max-w-sm rounded-md border border-border bg-background px-3 py-2 space-y-0.5 max-h-28 overflow-y-auto font-mono text-xs">
                {loginLog.map((e, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <span className="text-muted-foreground shrink-0 select-none">{e.ts}</span>
                    <span className={e.kind === "ok" ? "text-green-600" : e.kind === "fail" ? "text-red-500" : e.kind === "error" ? "text-amber-500" : "text-foreground"}>
                      {e.kind === "ok" ? "✓ " : e.kind === "fail" ? "✗ " : e.kind === "error" ? "⚠ " : "· "}{e.text}
                    </span>
                  </div>
                ))}
                <div ref={logEndRef} />
              </div>
            )}
          </div>
        ) : (
          <>
            {status === "idle" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-50 z-10">
                <MonitorPlay className="w-10 h-10 text-slate-400" />
                <p className="text-sm font-medium text-foreground">Browser disconnected</p>
                {errorMsg ? (
                  <div className="flex flex-col items-center gap-2 max-w-sm">
                    <p className="text-xs text-red-500 text-center font-medium">Last error: {errorMsg}</p>
                    <button
                      onClick={() => navigator.clipboard?.writeText(errorMsg ?? "").catch(() => {})}
                      className="text-[10px] text-slate-400 hover:text-slate-600 underline"
                    >
                      Copy error
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">Reconnecting in a moment…</p>
                )}
                <Button onClick={connect} variant="outline" size="sm">Connect now</Button>
              </div>
            )}

            {status === "connecting" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-50 z-10">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground">Starting browser…</p>
              </div>
            )}

            {status === "error" && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-50 z-10">
                <WifiOff className="w-10 h-10 text-red-400" />
                <p className="text-sm font-medium text-foreground">
                  {errorMsg?.includes("already open") ? "Browser already open in another view" : "Browser failed to start"}
                </p>
                {errorMsg && <p className="max-w-sm text-center text-xs text-muted-foreground">{errorMsg}</p>}
                <Button onClick={connect} variant="outline" size="sm">Retry</Button>
              </div>
            )}

            <canvas
              ref={canvasRef}
              width={bW}
              height={bH}
              className="outline-none"
              style={{
                display: connected ? "block" : "none",
                maxWidth: "100%",
                maxHeight: "100%",
                width: "auto",
                height: "auto",
                aspectRatio: `${bW} / ${bH}`,
                cursor: "default",
                touchAction: "none",
              }}
              tabIndex={0}
              onClick={onCanvasClick}
              onMouseMove={onCanvasMouseMove}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onContextMenu={onContextMenu}
            />

            {/* First-frame overlay — connected but Chrome hasn't rendered anything yet */}
            {connected && waitingFirstFrame && !isFrozen && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-50 z-10">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="text-sm font-medium text-foreground">Starting browser…</p>
                <p className="text-xs text-muted-foreground">Starting browser, please wait</p>
              </div>
            )}

            {/* Frozen overlay — no frame received for 60 s while connected */}
            {isFrozen && connected && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900/80 z-20 backdrop-blur-sm">
                <Loader2 className="w-8 h-8 text-slate-300 animate-spin" />
                <p className="text-sm font-semibold text-white">Browser appears frozen</p>
                <p className="text-xs text-slate-400 text-center max-w-xs">The page stopped sending frames. If it just logged in or navigated to a new page, give it more time — Instagram can be slow to load.</p>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" className="gap-1.5 border-slate-500 text-slate-200 hover:bg-slate-700" onClick={() => { lastFrameTimeRef.current = Date.now(); setIsFrozen(false); }}>
                    Keep Waiting
                  </Button>
                  <Button size="sm" variant="destructive" onClick={clearSession} className="gap-1.5">
                    <Trash2 className="w-3.5 h-3.5" /> Clear &amp; Reset
                  </Button>
                </div>
              </div>
            )}

            {genericBrowser && showBrowserSettings && (
              <div
                className="absolute inset-0 z-30 flex items-center justify-center bg-black/35 p-4"
                onMouseDown={(event) => {
                  if (event.target === event.currentTarget) setShowBrowserSettings(false);
                }}
              >
                <section
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="browser-settings-title"
                  className="w-[65%] h-[85%] min-w-[320px] min-h-[240px] rounded-xl border border-border bg-background shadow-2xl flex flex-col overflow-hidden"
                >
                  <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-4 shrink-0">
                    <div className="flex items-center gap-2">
                      <Settings className="w-4 h-4 text-muted-foreground" />
                      <h2 id="browser-settings-title" className="text-sm font-semibold">Browser settings</h2>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => setShowBrowserSettings(false)}
                      title="Close browser settings"
                      aria-label="Close browser settings"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </header>
                  <div className="flex flex-1 min-h-0">
                    <nav aria-label="Browser settings sections" className="w-44 shrink-0 border-r border-border flex flex-col gap-2 p-3">
                      {[
                        { id: "send-dms", title: "Send DMs", Icon: Send },
                        { id: "check-dms", title: "Check DMs", Icon: Inbox },
                        { id: "unassigned-1", title: "Unassigned", Icon: Sparkles },
                        { id: "unassigned-2", title: "Unassigned", Icon: MonitorPlay },
                        { id: "unassigned-3", title: "Unassigned", Icon: Download },
                      ].map(({ id, title, Icon }) => (
                        <button
                          key={id}
                          type="button"
                          aria-label={title}
                          title={title}
                          onClick={() => setActiveBrowserSettingsSection(id)}
                          className={`h-10 w-full rounded-md flex items-center gap-3 px-3 text-left text-sm transition-colors ${
                            activeBrowserSettingsSection === id
                              ? "bg-muted text-foreground"
                              : "text-muted-foreground hover:text-foreground hover:bg-muted"
                          }`}
                        >
                          <Icon className="w-5 h-5 shrink-0" />
                          <span className="truncate">{title}</span>
                        </button>
                      ))}
                    </nav>
                    <div className="flex-1 min-w-0 overflow-auto p-5">
                      {activeBrowserSettingsSection === "send-dms" && (
                        <div className="space-y-4">
                          <h3 className="text-sm font-semibold">Send DMs</h3>
                          <div className="space-y-4">
                            <div className="flex items-center gap-3">
                              <Checkbox
                                id="browser-dm-schedule-enabled"
                                checked={sendDmScheduleEnabled}
                                onCheckedChange={(checked) => setSendDmScheduleEnabled(checked === true)}
                              />
                              <label htmlFor="browser-dm-schedule-enabled" className="text-sm whitespace-nowrap">
                                Run every
                              </label>
                              <Input
                                type="number"
                                min={0}
                                value={sendDmIntervalMin}
                                onChange={(event) => setSendDmIntervalMin(event.target.value)}
                                disabled={!sendDmScheduleEnabled}
                                className="w-20"
                                aria-label="Minimum minutes between runs"
                                placeholder="X"
                              />
                              <span className="text-sm text-muted-foreground whitespace-nowrap">min and</span>
                              <Input
                                type="number"
                                min={0}
                                value={sendDmIntervalMax}
                                onChange={(event) => setSendDmIntervalMax(event.target.value)}
                                disabled={!sendDmScheduleEnabled}
                                className="w-20"
                                aria-label="Maximum minutes between runs"
                                placeholder="Y"
                              />
                              <span className="text-sm text-muted-foreground whitespace-nowrap">max minutes</span>
                            </div>
                            <div className="flex items-center gap-3">
                              <span className="text-sm whitespace-nowrap">Successful messages per run (required)</span>
                              <Input
                                type="number"
                                min={1}
                                value={sendDmAmountMin}
                                onChange={(event) => setSendDmAmountMin(event.target.value)}
                                className="w-20"
                                aria-label="Minimum successful messages per run"
                                placeholder="X"
                              />
                              <span className="text-sm text-muted-foreground whitespace-nowrap">min and</span>
                              <Input
                                type="number"
                                min={1}
                                value={sendDmAmountMax}
                                onChange={(event) => setSendDmAmountMax(event.target.value)}
                                className="w-20"
                                aria-label="Maximum successful messages per run"
                                placeholder="Y"
                              />
                              <span className="text-sm text-muted-foreground whitespace-nowrap">max</span>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              The run stays active until this many messages are confirmed. Use Stop to end early.
                            </p>
                            <div className="flex items-center gap-3">
                              <span className="text-sm whitespace-nowrap">Delay between messages</span>
                              <Input type="number" min="0" step="any" value={sendDmDelayMin}
                                onChange={(event) => setSendDmDelayMin(event.target.value)}
                                className="w-20" aria-label="Minimum delay between messages in seconds" />
                              <span className="text-sm text-muted-foreground whitespace-nowrap">min seconds</span>
                              <Input type="number" min="0" step="any" value={sendDmDelayMax}
                                onChange={(event) => setSendDmDelayMax(event.target.value)}
                                className="w-20" aria-label="Maximum delay between messages in seconds" />
                              <span className="text-sm text-muted-foreground whitespace-nowrap">max seconds</span>
                            </div>
                            <div className="space-y-2">
                              <h4 className="text-sm font-medium">Source</h4>
                              <div className="flex items-center gap-3">
                                <Checkbox
                                  id="browser-dm-url-enabled"
                                  checked={sendDmUrlEnabled}
                                  onCheckedChange={(checked) => setSendDmUrlEnabled(checked === true)}
                                />
                                <label htmlFor="browser-dm-url-enabled" className="text-sm whitespace-nowrap">Followers</label>
                                <Input
                                  type="url"
                                  value={sendDmUrl}
                                  onChange={(event) => setSendDmUrl(event.target.value)}
                                  placeholder="https://www.facebook.com/…"
                                  disabled={!sendDmUrlEnabled}
                                  aria-label="Followers URL"
                                  className="min-w-0 flex-1"
                                />
                              </div>
                              <GoogleChromeSourceMessageField
                                id="browser-dm-followers-message"
                                sourceName="Followers"
                                enabled={sendDmFollowersMessageEnabled}
                                onEnabledChange={setSendDmFollowersMessageEnabled}
                                value={sendDmFollowersMessage}
                                onValueChange={setSendDmFollowersMessage}
                              />
                              <div className="flex items-center gap-3">
                                <Checkbox
                                  id="browser-dm-likes-url-enabled"
                                  checked={sendDmLikesUrlEnabled}
                                  onCheckedChange={(checked) => setSendDmLikesUrlEnabled(checked === true)}
                                />
                                <label htmlFor="browser-dm-likes-url-enabled" className="text-sm whitespace-nowrap">Likes</label>
                                <Input
                                  type="url"
                                  value={sendDmLikesUrl}
                                  onChange={(event) => setSendDmLikesUrl(event.target.value)}
                                  placeholder="https://www.facebook.com/…"
                                  disabled={!sendDmLikesUrlEnabled}
                                  aria-label="Likes URL"
                                  className="min-w-0 flex-1"
                                />
                              </div>
                              <GoogleChromeSourceMessageField
                                id="browser-dm-likes-message"
                                sourceName="Likes"
                                enabled={sendDmLikesMessageEnabled}
                                onEnabledChange={setSendDmLikesMessageEnabled}
                                value={sendDmLikesMessage}
                                onValueChange={setSendDmLikesMessage}
                              />
                              <div className="flex items-center gap-3">
                                <Checkbox
                                  id="browser-dm-group-members-url-enabled"
                                  checked={sendDmGroupMembersUrlEnabled}
                                  onCheckedChange={(checked) => setSendDmGroupMembersUrlEnabled(checked === true)}
                                />
                                <label htmlFor="browser-dm-group-members-url-enabled" className="text-sm whitespace-nowrap">
                                  Group Members
                                </label>
                                <Input
                                  type="url"
                                  value={sendDmGroupMembersUrl}
                                  onChange={(event) => setSendDmGroupMembersUrl(event.target.value)}
                                  placeholder="https://www.facebook.com/groups/…/members"
                                  disabled={!sendDmGroupMembersUrlEnabled}
                                  aria-label="Group Members URL"
                                  className="min-w-0 flex-1"
                                />
                              </div>
                              <GoogleChromeSourceMessageField
                                id="browser-dm-group-members-message"
                                sourceName="Group Members"
                                enabled={sendDmGroupMembersMessageEnabled}
                                onEnabledChange={setSendDmGroupMembersMessageEnabled}
                                value={sendDmGroupMembersMessage}
                                onValueChange={setSendDmGroupMembersMessage}
                              />
                              <div className="flex items-center gap-3">
                                <Checkbox
                                  id="browser-dm-group-posts-enabled"
                                  checked={sendDmGroupPostsUrlEnabled}
                                  onCheckedChange={(checked) => setSendDmGroupPostsUrlEnabled(checked === true)}
                                />
                                <label htmlFor="browser-dm-group-posts-enabled" className="text-sm whitespace-nowrap">
                                  Group Posts
                                </label>
                                <Input
                                  type="url"
                                  value={sendDmGroupPostsUrl}
                                  onChange={(event) => setSendDmGroupPostsUrl(event.target.value)}
                                  placeholder="https://www.facebook.com/groups/…/permalink/…"
                                  disabled={!sendDmGroupPostsUrlEnabled}
                                  aria-label="Group Posts URL"
                                  className="min-w-0 flex-1"
                                />
                              </div>
                              <GoogleChromeSourceMessageField
                                id="browser-dm-group-posts-message"
                                sourceName="Group Posts"
                                enabled={sendDmGroupPostsMessageEnabled}
                                onEnabledChange={setSendDmGroupPostsMessageEnabled}
                                value={sendDmGroupPostsMessage}
                                onValueChange={setSendDmGroupPostsMessage}
                              />
                              <div className="flex items-center gap-3">
                                <Checkbox
                                  id="browser-dm-search-url-enabled"
                                  checked={sendDmSearchUrlEnabled}
                                  onCheckedChange={(checked) => setSendDmSearchUrlEnabled(checked === true)}
                                />
                                <label htmlFor="browser-dm-search-url-enabled" className="text-sm whitespace-nowrap">
                                  Search
                                </label>
                                <Input
                                  type="url"
                                  value={sendDmSearchUrl}
                                  onChange={(event) => setSendDmSearchUrl(event.target.value)}
                                  placeholder="https://www.facebook.com/search/top?…"
                                  disabled={!sendDmSearchUrlEnabled}
                                  aria-label="Search URL"
                                  className="min-w-0 flex-1"
                                />
                              </div>
                              <GoogleChromeSourceMessageField
                                id="browser-dm-search-message"
                                sourceName="Search"
                                enabled={sendDmSearchMessageEnabled}
                                onEnabledChange={setSendDmSearchMessageEnabled}
                                value={sendDmSearchMessage}
                                onValueChange={setSendDmSearchMessage}
                              />
                              <p className="text-xs text-muted-foreground">
                                Uses the post author’s name, whether it appears below a group name or as the post heading.
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Group Members scans only users under the “New to the group” heading.
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Group Posts scans the post author, people who reacted, commenters, and reply authors.
                              </p>
                              <p className="text-xs text-muted-foreground">If multiple sources are enabled, one is selected at random for each run.</p>
                              <p className="text-xs text-muted-foreground">
                                Each enabled source needs its own message configured above.
                              </p>
                            </div>
                            <div className="flex items-center gap-3">
                              <Checkbox
                                id="browser-dm-skip-messaged"
                                checked={skipAlreadyMessaged}
                                onCheckedChange={(checked) => setSkipAlreadyMessaged(checked === true)}
                              />
                              <label htmlFor="browser-dm-skip-messaged" className="text-sm">
                                Skip already messaged users
                              </label>
                            </div>
                            <div className="flex items-center gap-3">
                              <Checkbox
                                id="browser-dm-continue"
                                checked={continueWhereLeftOff}
                                onCheckedChange={(checked) => setContinueWhereLeftOff(checked === true)}
                              />
                              <label htmlFor="browser-dm-continue" className="text-sm">
                                Continue where I left off
                              </label>
                            </div>
                            <div className="flex items-center gap-3">
                              <Checkbox
                                id="browser-dm-girls-only"
                                checked={sendDmGirlsOnly}
                                onCheckedChange={(checked) => setSendDmGirlsOnly(checked === true)}
                              />
                              <label htmlFor="browser-dm-girls-only" className="text-sm shrink-0">
                                Girls Only
                              </label>
                              <span className="text-xs text-muted-foreground">
                                1–2 name parts and a profile picture. Letters-only single-word usernames can contain a recognised female name.
                              </span>
                            </div>
                            <div className="flex items-center gap-3">
                              <Checkbox
                                id="browser-dm-stop-limits"
                                checked={sendDmStopLimitsEnabled}
                                onCheckedChange={(checked) => setSendDmStopLimitsEnabled(checked === true)}
                              />
                              <label htmlFor="browser-dm-stop-limits" className="text-sm whitespace-nowrap">
                                Additional time/user limits
                              </label>
                              <Input
                                type="number"
                                min={0}
                                value={sendDmStopMinutes}
                                onChange={(event) => setSendDmStopMinutes(event.target.value)}
                                disabled={!sendDmStopLimitsEnabled}
                                className="w-20"
                                aria-label="Stop after minutes"
                              />
                              <span className="text-sm text-muted-foreground">min or</span>
                              <Input
                                type="number"
                                min={0}
                                value={sendDmMaxUsers}
                                onChange={(event) => setSendDmMaxUsers(event.target.value)}
                                disabled={!sendDmStopLimitsEnabled}
                                className="w-20"
                                aria-label="Maximum users"
                              />
                              <span className="text-sm text-muted-foreground">max users</span>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              These do not end a run before its successful-message target.
                            </p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* Right-click context menu */}
            {ctxMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setCtxMenu(null)} />
                <div
                  className="fixed z-50 min-w-[120px] rounded-md border border-border bg-popover shadow-md py-1 text-sm"
                  style={{ left: ctxMenu.x, top: ctxMenu.y }}
                >
                  <button onClick={ctxCut}       className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground">Cut</button>
                  <button onClick={ctxCopy}      className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground">Copy</button>
                  <button onClick={ctxPaste}     className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground">Paste</button>
                  <div className="my-1 border-t border-border" />
                  <button onClick={ctxSelectAll} className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground">Select All</button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* File chooser overlay requires a real user click so the browser allows the file picker */}
      {fileChooserPending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="bg-background rounded-xl border border-border shadow-2xl p-6 max-w-sm w-full mx-4 flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <MonitorPlay className="w-5 h-5 text-primary shrink-0" />
              <h3 className="text-base font-semibold">File Upload Requested</h3>
            </div>
            <p className="text-sm text-muted-foreground">
              The page is asking you to choose a file. Click the button below to open your file browser.
            </p>
            <label className="cursor-pointer w-full">
              <div className="w-full flex items-center justify-center gap-2 h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors">
                Browse Files…
              </div>
              <input
                type="file"
                accept="image/*,video/*,*/*"
                className="sr-only"
                onChange={async e => {
                  setFileChooserPending(false);
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = async ev => {
                    const base64 = (ev.target?.result as string)?.split(",")[1];
                    if (!base64) return;
                    await fetch(`/api/browser/${profileId}/files`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ fileName: file.name, data: base64 }),
                    }).catch(() => {});
                  };
                  reader.readAsDataURL(file);
                }}
              />
            </label>
            <button
              className="text-xs text-muted-foreground hover:text-foreground transition-colors"
              onClick={() => setFileChooserPending(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ── AI Selfie Generator ─────────────────────────────────────── */}
      <Dialog open={aiModalOpen} onOpenChange={setAiModalOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Sparkles className="w-4 h-4 text-purple-500" />
              AI Selfie Generator
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-[11px] text-muted-foreground">
              Generates a realistic smartphone selfie with randomised camera EXIF metadata (phone model, date, ISO). No AI watermarks or detectable AI artifacts.
            </p>
            <Button
              className="w-full gap-2 bg-purple-600 hover:bg-purple-700 text-white"
              size="sm"
              disabled={aiLoading}
              onClick={async () => {
                setAiLoading(true);
                setAiElapsed(0);
                setAiError(null);
                setAiResult(null);
                const timer = setInterval(() => setAiElapsed(s => s + 1), 1000);
                try {
                  const res = await fetch(`/api/ai/generate-selfie`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
                  const data = await res.json();
                  if (!res.ok) { setAiError(data.error ?? "Generation failed"); }
                  else { setAiResult(data); }
                } catch (e: any) {
                  setAiError(e?.message ?? "Network error");
                } finally {
                  clearInterval(timer);
                  setAiLoading(false);
                }
              }}
            >
              {aiLoading ? <><Loader2 className="w-3.5 h-3.5 animate-spin" /> Generating… {aiElapsed}s</> : <><Sparkles className="w-3.5 h-3.5" /> Generate Selfie</>}
            </Button>

            {aiError && (
              <div className="text-[11px] text-destructive bg-destructive/10 rounded p-2 break-words">{aiError}</div>
            )}

            {aiResult && (
              <div className="space-y-2">
                <img
                  src={`data:image/jpeg;base64,${aiResult.imageBase64}`}
                  alt="Generated selfie"
                  className="w-full rounded-lg border border-border object-contain max-h-72"
                />
                <div className="text-[10px] text-muted-foreground space-y-0.5">
                  <div>📱 {aiResult.metadata.make} {aiResult.metadata.model}</div>
                  <div>📅 {new Date(aiResult.metadata.shotAt).toLocaleDateString()} · ISO {aiResult.metadata.iso}</div>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm" variant="outline" className="flex-1 gap-1 text-xs"
                    onClick={() => {
                      const link = document.createElement("a");
                      link.href = `data:image/jpeg;base64,${aiResult.imageBase64}`;
                      link.download = aiResult.fileName;
                      link.click();
                    }}
                  >
                    <Download className="w-3.5 h-3.5" /> Save
                  </Button>
                  <Button
                    size="sm" className="flex-1 gap-1 text-xs bg-gradient-to-r from-pink-500 to-orange-400 hover:from-pink-600 hover:to-orange-500 text-white border-0"
                    disabled={!connected}
                    title={connected ? "Upload this selfie to the active Instagram file chooser" : "Open Instagram in the browser first"}
                    onClick={async () => {
                      try {
                        await fetch(`/api/browser/${profileId}/files`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ fileName: aiResult.fileName, data: aiResult.imageBase64 }),
                        });
                        setAiModalOpen(false);
                      } catch {}
                    }}
                  >
                    <Upload className="w-3.5 h-3.5" /> Upload to Instagram
                  </Button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

    </div>
  );
}
