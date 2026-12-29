import { Switch, Route, Redirect } from "wouter";
import { QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import { lazy, Suspense, useState, useEffect, Component, type ReactNode, type ErrorInfo } from "react";
import { startHstLoop, stopHstLoop, routeHstToggle } from "@/lib/hstRunner";
import { writeUiSpeedLog } from "@/lib/uiSpeedLog";

const Dashboard = lazy(() => import("@/pages/Dashboard").then((module) => ({ default: module.Dashboard })));
const StatsPage = lazy(() => import("@/pages/StatsPage").then((module) => ({ default: module.StatsPage })));
const ProfilesPage = lazy(() => import("@/pages/ProfilesPage").then((module) => ({ default: module.ProfilesPage })));
const ProfileDetailsPage = lazy(() => import("@/pages/ProfileDetailsPage").then((module) => ({ default: module.ProfileDetailsPage })));
const ProxiesPage = lazy(() => import("@/pages/ProxiesPage").then((module) => ({ default: module.ProxiesPage })));
const SettingsPage = lazy(() => import("@/pages/SettingsPage").then((module) => ({ default: module.SettingsPage })));
const StandaloneBrowserPage = lazy(() => import("@/pages/StandaloneBrowserPage").then((module) => ({ default: module.StandaloneBrowserPage })));
const ReadmePage = lazy(() => import("@/pages/ReadmePage").then((module) => ({ default: module.ReadmePage })));
const MobilePage = lazy(() => import("@/pages/MobilePage").then((module) => ({ default: module.MobilePage })));
const MobileDevicesPage = lazy(() => import("@/pages/MobileDevicesPage").then((module) => ({ default: module.MobileDevicesPage })));
const TrustScoresPage = lazy(() => import("@/pages/TrustScoresPage").then((module) => ({ default: module.TrustScoresPage })));
const TrustScoreDetailPage = lazy(() => import("@/pages/TrustScoreDetailPage").then((module) => ({ default: module.TrustScoreDetailPage })));
const ToolsPage = lazy(() => import("@/pages/ToolsPage").then((module) => ({ default: module.ToolsPage })));
const EbAuditPage = lazy(() => import("@/pages/EbAuditPage").then((module) => ({ default: module.EbAuditPage })));
const JarveeBinaryViewerPage = lazy(() => import("@/pages/JarveeBinaryViewerPage"));
const GoogleChromePage = lazy(() => import("@/pages/GoogleChromePage").then((module) => ({ default: module.GoogleChromePage })));
import { BrowserWindowsProvider, useBrowserWindows } from "@/contexts/BrowserWindowsContext";
import { SidebarSlotProvider } from "@/contexts/SidebarSlotContext";
import { NavigationHistoryProvider } from "@/contexts/NavigationHistoryContext";
import { SelectedProfilesProvider } from "@/contexts/SelectedProfilesContext";
import { DeviceLogProvider } from "@/contexts/DeviceLogContext";
import { JarveeImportSessionProvider } from "@/contexts/JarveeImportSessionContext";
import { BrowserTaskbar } from "@/components/BrowserTaskbar";
const BrowserWindow = lazy(() => import("@/components/BrowserWindow").then((module) => ({ default: module.BrowserWindow })));
const AuraFarmingBot = lazy(() => import("@/components/EquinoxBot").then((module) => ({ default: module.AuraFarmingBot })));
import { queryClient } from "@/lib/queryClient";
import { useStatusEvents } from "@/hooks/use-profiles";
import { Loader2 } from "lucide-react";

// ── Top-level Error Boundary ─────────────────────────────────────────────────
// React 18 in production mode: if ANY component throws during render and there
// is no error boundary, React unmounts the ENTIRE tree → blank white screen.
// This boundary catches those crashes and shows a readable error report instead.
class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[AppErrorBoundary] Render crash:", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      const msg = this.state.error?.message ?? "Unknown error";
      const stack = this.state.error?.stack ?? "";
      return (
        <div style={{
          position: "fixed", inset: 0, background: "#0f172a", color: "#f1f5f9",
          fontFamily: "monospace", padding: "32px", overflowY: "auto",
          display: "flex", flexDirection: "column", gap: "16px",
        }}>
          <div style={{ fontSize: "20px", fontWeight: 700, color: "#f87171" }}>
            ⚠ Aura Farming failed to start
          </div>
          <div style={{ fontSize: "13px", color: "#94a3b8" }}>
            A component crashed on startup. Please copy this error and report it.
          </div>
          <div style={{
            background: "#1e293b", borderRadius: "8px", padding: "16px",
            fontSize: "12px", whiteSpace: "pre-wrap", wordBreak: "break-all",
            color: "#fca5a5", lineHeight: "1.6",
          }}>
            {msg}
          </div>
          {stack && (
            <div style={{
              background: "#1e293b", borderRadius: "8px", padding: "16px",
              fontSize: "11px", whiteSpace: "pre-wrap", wordBreak: "break-all",
              color: "#94a3b8", lineHeight: "1.5",
            }}>
              {stack}
            </div>
          )}
          <button
            onClick={() => this.setState({ error: null })}
            style={{
              alignSelf: "flex-start", padding: "8px 20px", borderRadius: "6px",
              background: "#2563eb", color: "#fff", border: "none",
              fontSize: "13px", cursor: "pointer", fontWeight: 600,
            }}
          >
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const SAVED_LOGIN_KEY = "equinox:savedLogin";

function Router() {
  return (
    <Suspense
      fallback={
        <div className="fixed inset-0 flex items-center justify-center bg-background">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <Switch>
        <Route path="/">
          <Redirect to="/dashboard" />
        </Route>
        <Route path="/dashboard" component={Dashboard} />
        <Route path="/profiles" component={ProfilesPage} />
        <Route path="/stats/images"><Redirect to="/settings?tab=fix%20images" /></Route>
        <Route path="/stats" component={StatsPage} />
        <Route path="/profiles/:id" component={ProfileDetailsPage} />
        <Route path="/proxies" component={ProxiesPage} />
        <Route path="/fb-outreach" component={GoogleChromePage} />
        <Route path="/settings" component={SettingsPage} />
        <Route path="/luna-test"><Redirect to="/settings?tab=prompt%20test" /></Route>
        <Route path="/prompt-test"><Redirect to="/settings?tab=prompt%20test" /></Route>
        <Route path="/create-ghost"><Redirect to="/settings?tab=ghost%20browser" /></Route>
        <Route path="/settings/jarvee-binary" component={JarveeBinaryViewerPage} />
        <Route path="/settings/jarvee-binary-viewer" component={JarveeBinaryViewerPage} />
        <Route path="/browser/:id" component={StandaloneBrowserPage} />
        <Route path="/bulk-import"><Redirect to="/settings" /></Route>
        <Route path="/mobile" component={MobileDevicesPage} />
        <Route path="/mobile/farm/:serial" component={MobilePage} />
        <Route path="/mobile/farm" component={MobilePage} />
        <Route path="/trust-scores" component={TrustScoresPage} />
        <Route path="/trust-scores/:trustScoreId" component={TrustScoreDetailPage} />
        <Route path="/tools" component={ToolsPage} />
        <Route path="/eb-audit" component={EbAuditPage} />
        <Route path="/ban-analytics"><Redirect to="/tools" /></Route>
        <Route path="/readme" component={ReadmePage} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function BrowserLayer() {
  const { windows } = useBrowserWindows();
  return (
    <>
      <Suspense fallback={null}>
        {windows.map(w => <BrowserWindow key={w.profileId} window={w} />)}
      </Suspense>
      <BrowserTaskbar />
    </>
  );
}

/**
 * Restores enabled slots on app startup and watches for ADB devices that
 * return after going offline. It stays mounted across routes, so reconnect
 * recovery does not depend on the Mobile Farm page being open.
 *
 * Slots are staggered 5 s apart while their first run is scheduled inside
 * each slot's configured Run-every interval.  The stagger only prevents
 * identical scheduling timestamps; it must never replace the interval.
 */
function HstAutoRestart() {
  useEffect(() => {
    let cancelled = false;
    let initialized = false;
    let startupRecoveryComplete = false;
    let pollInFlight = false;
    let lastPollError: string | null = null;
    let lastEnabledSlotsError: string | null = null;
    const knownDeviceStates = new Map<string, string>();
    const pendingTimers = new Set<number>();

    const readEnabledSlots = async (): Promise<{ serial: string; slotIdx: number; slotId?: string }[] | null> => {
      try {
        const response = await fetch("/api/mobile/enabled-hst-slots", { cache: "no-store" });
        if (!response.ok) {
          const error = `Enabled-slot request returned HTTP ${response.status}`;
          if (lastEnabledSlotsError !== error) {
            writeUiSpeedLog("usb-hst-enabled-slots-read-failed", { error });
          }
          lastEnabledSlotsError = error;
          return null;
        }
        const body = await response.json() as { slots?: { serial?: unknown; slotIdx?: unknown; slotId?: unknown }[] };
        if (!Array.isArray(body?.slots)) {
          const error = "Enabled-slot response did not include a slot list";
          if (lastEnabledSlotsError !== error) {
            writeUiSpeedLog("usb-hst-enabled-slots-read-failed", { error });
          }
          lastEnabledSlotsError = error;
          return null;
        }
        lastEnabledSlotsError = null;
        const slots: { serial: string; slotIdx: number; slotId?: string }[] = [];
        for (const slot of body.slots) {
          if (
            typeof slot?.serial === "string" &&
            slot.serial.length > 0 &&
            typeof slot.slotIdx === "number" &&
            Number.isInteger(slot.slotIdx) &&
            slot.slotIdx >= 0
          ) {
            slots.push({
              serial: slot.serial,
              slotIdx: slot.slotIdx,
              ...(typeof slot.slotId === "string" && slot.slotId.length >= 8 ? { slotId: slot.slotId } : {}),
            });
          }
        }
        return slots;
      } catch (caught) {
        const error = caught instanceof Error ? caught.message : String(caught);
        if (lastEnabledSlotsError !== error) {
          writeUiSpeedLog("usb-hst-enabled-slots-read-failed", { error });
        }
        lastEnabledSlotsError = error;
        return null;
      }
    };

    const scheduleRecovery = (
      slots: { serial: string; slotIdx: number; slotId?: string }[],
      serialFilter?: Set<string>,
      source = "startup-recovery",
    ) => {
      const selected = slots.filter(slot => !serialFilter || serialFilter.has(slot.serial));
      selected.forEach(({ serial, slotIdx, slotId }, index) => {
        const timer = window.setTimeout(() => {
          pendingTimers.delete(timer);
          if (!cancelled) startHstLoop(serial, slotIdx, { immediate: false, slotId, source });
        }, index * 5_000);
        pendingTimers.add(timer);
      });
    };

    const pollDeviceConnections = async () => {
      if (cancelled || pollInFlight) return;
      pollInFlight = true;
      try {
        const response = await fetch("/api/mobile/usb-phones", { cache: "no-store" });
        if (!response.ok) {
          const error = `USB status request returned HTTP ${response.status}`;
          if (lastPollError !== error) writeUiSpeedLog("usb-hst-recovery-poll-failed", { error });
          lastPollError = error;
          return;
        }
        const snapshot = await response.json() as {
          adbFound?: boolean;
          rawOutput?: string | null;
          phones?: { serial?: unknown; state?: unknown }[];
        };
        if (!Array.isArray(snapshot?.phones)) {
          const error = "USB status response did not include a phone list";
          if (lastPollError !== error) writeUiSpeedLog("usb-hst-recovery-poll-failed", { error });
          lastPollError = error;
          return;
        }
        lastPollError = null;

        const currentStates = new Map<string, string>();
        for (const phone of snapshot.phones) {
          if (typeof phone?.serial === "string" && phone.serial.length > 0) {
            currentStates.set(phone.serial, String(phone.state ?? "unknown"));
          }
        }
        const wasInitialized = initialized;
        const disconnected = wasInitialized
          ? [...knownDeviceStates]
              .filter(([serial, state]) => state === "device" && currentStates.get(serial) !== "device")
              .map(([serial]) => serial)
          : [];
        const reconnected = wasInitialized
          ? [...currentStates]
              .filter(([serial, state]) => state === "device" && knownDeviceStates.get(serial) !== "device")
              .map(([serial]) => serial)
          : [];

        // Keep the previous state when enabled-slot lookup fails so this poll
        // retries the same transition instead of silently losing the recovery.
        let enabledSlots: { serial: string; slotIdx: number; slotId?: string }[] | null = null;
        if (disconnected.length || reconnected.length || !startupRecoveryComplete) {
          enabledSlots = await readEnabledSlots();
          if (!enabledSlots) return;
        }

        const adbDeviceLine = (serial: string) =>
          snapshot.rawOutput?.split(/\r?\n/).find(line => line.includes(serial))?.trim() ?? null;

        if (!wasInitialized) {
          initialized = true;
          for (const [serial, state] of currentStates) knownDeviceStates.set(serial, state);
        }

        if (enabledSlots && !startupRecoveryComplete) {
          const readySerials = new Set(
            [...currentStates].filter(([, state]) => state === "device").map(([serial]) => serial),
          );
          const offlineSlots = enabledSlots.filter(slot => !readySerials.has(slot.serial));
          for (const slot of offlineSlots) {
            stopHstLoop(slot.serial, slot.slotIdx, "adb-unavailable-at-startup", slot.slotId);
          }
          for (const serial of new Set(offlineSlots.map(slot => slot.serial))) {
            writeUiSpeedLog("usb-hst-initial-device-unavailable", {
              serial,
              state: currentStates.get(serial) ?? "missing",
              adbFound: snapshot.adbFound,
              adbDeviceLine: adbDeviceLine(serial),
              pausedSlots: offlineSlots.filter(slot => slot.serial === serial).map(slot => slot.slotIdx),
              decision: "pause-until-adb-device-returns",
            });
          }
          scheduleRecovery(enabledSlots, readySerials);
          startupRecoveryComplete = true;
        }

        for (const serial of disconnected) {
          const slots = (enabledSlots ?? []).filter(slot => slot.serial === serial);
          for (const slot of slots) stopHstLoop(serial, slot.slotIdx, "adb-device-unavailable", slot.slotId);
          writeUiSpeedLog("usb-hst-device-unavailable", {
            serial,
            previousState: knownDeviceStates.get(serial) ?? "unknown",
            state: currentStates.get(serial) ?? "missing",
            adbFound: snapshot.adbFound,
            adbDeviceLine: adbDeviceLine(serial),
            pausedSlots: slots.map(slot => slot.slotIdx),
            decision: "pause-until-adb-device-returns",
          });
        }

        for (const serial of reconnected) {
          const slots = (enabledSlots ?? []).filter(slot => slot.serial === serial);
          writeUiSpeedLog("usb-hst-device-reconnected", {
            serial,
            previousState: knownDeviceStates.get(serial) ?? "missing",
            state: currentStates.get(serial) ?? "device",
            adbFound: snapshot.adbFound,
            adbDeviceLine: adbDeviceLine(serial),
            resumedSlots: slots.map(slot => slot.slotIdx),
            decision: "schedule-enabled-slots-on-saved-interval",
          });
          scheduleRecovery(slots, new Set([serial]), "adb-reconnect");
        }

        if (wasInitialized) {
          for (const serial of knownDeviceStates.keys()) {
            if (!currentStates.has(serial)) knownDeviceStates.set(serial, "missing");
          }
          for (const [serial, state] of currentStates) knownDeviceStates.set(serial, state);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (lastPollError === message) return;
        lastPollError = message;
        writeUiSpeedLog("usb-hst-recovery-poll-failed", {
          error: message,
        });
      } finally {
        pollInFlight = false;
      }
    };

    void pollDeviceConnections();
    const pollTimer = window.setInterval(() => void pollDeviceConnections(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(pollTimer);
      for (const timer of pendingTimers) window.clearTimeout(timer);
      pendingTimers.clear();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** Always-mounted listener — receives Stats-page toggle broadcasts and starts/stops the HST loop. */
function HstToggleListener() {
  useEffect(() => {
    let bc: BroadcastChannel | null = null;
    const handledRequestIds = new Set<string>();
    const handleToggle = (data: any) => {
      const { serial, slotIdx, enabled, requestId, source } = data ?? {};
      if (typeof serial !== "string" || typeof slotIdx !== "number") return;
      if (typeof enabled !== "boolean") return;
      // persistHstToggle delivers once through a same-window CustomEvent and
      // once through BroadcastChannel. They represent one accepted command.
      if (typeof requestId === "string") {
        if (handledRequestIds.has(requestId)) return;
        handledRequestIds.add(requestId);
        if (handledRequestIds.size > 256) {
          const oldest = handledRequestIds.values().next().value;
          if (oldest) handledRequestIds.delete(oldest);
        }
      }
      routeHstToggle({
        serial,
        slotIdx,
        enabled,
        ...(typeof data.slotId === "string" ? { slotId: data.slotId } : {}),
        revision: typeof data.revision === "number" ? data.revision : 1,
        requestId: typeof requestId === "string" ? requestId : `legacy-${serial}-${slotIdx}`,
        source: source === "phone-farm" ? "phone-farm" : "statistics",
      });
    };
    const onWindowToggle = (event: Event) => {
      handleToggle((event as CustomEvent).detail);
    };
    window.addEventListener("aura-slot-toggle", onWindowToggle);
    try {
      bc = new BroadcastChannel("aura-slot-toggle");
      bc.onmessage = (ev: MessageEvent) => {
        handleToggle(ev.data);
      };
    } catch { /* BroadcastChannel unavailable (old browser / test env) */ }
    return () => {
      window.removeEventListener("aura-slot-toggle", onWindowToggle);
      try { bc?.close(); } catch {}
    };
  }, []);
  return null;
}

function AppInner() {
  useStatusEvents();
  return (
    <>
      <HstAutoRestart />
      <HstToggleListener />
      <Router />
      <BrowserLayer />
    </>
  );
}

function LoginSplash() {
  const qc = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saveLogin, setSaveLogin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(SAVED_LOGIN_KEY);
      if (saved) {
        const { u, p } = JSON.parse(saved);
        if (u && p) {
          setUsername(u);
          setPassword(p);
          setSaveLogin(true);
          doLogin(u, p, true);
        }
      }
    } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doLogin = async (u: string, p: string, silent = false) => {
    setLoading(true);
    if (!silent) setError("");
    try {
      const r = await fetch("/api/license/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: u.trim(), password: p }),
      });
      const data = await r.json();
      if (data.ok) {
        qc.invalidateQueries({ queryKey: ["/api/license/me"] });
      } else {
        if (!silent) setError("Invalid username or password.");
        localStorage.removeItem(SAVED_LOGIN_KEY);
      }
    } catch {
      if (!silent) setError("Connection failed. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = () => {
    if (!username.trim() || !password) return;
    if (saveLogin) {
      try { localStorage.setItem(SAVED_LOGIN_KEY, JSON.stringify({ u: username.trim(), p: password })); } catch {}
    } else {
      localStorage.removeItem(SAVED_LOGIN_KEY);
    }
    doLogin(username, password);
  };

  return (
    <div className="fixed inset-0 flex items-center justify-center z-50" style={{ background: "#ffffff" }}>
      <div className="w-full max-w-sm mx-auto px-6">
        <div className="flex flex-col items-center mb-7">
          <img
            src="/bot-logo.png"
            alt="Aura Farming"
            className="w-16 h-16 mb-2 object-contain"
          />
          <h1 className="text-2xl font-bold tracking-tight">
            <span style={{ color: "#111827" }}>Aura </span><span style={{ color: "#1AD2F2" }}>Farming</span>
          </h1>
          <p className="text-sm mt-1" style={{ color: "#6b7280" }}>Sign in to your account</p>
        </div>

        <div className="space-y-3">
          <div>
            <label className="text-xs font-medium mb-1.5 block" style={{ color: "#111827" }}>Username</label>
            <input
              value={username}
              onChange={e => { setUsername(e.target.value); setError(""); }}
              placeholder="Username"
              autoComplete="off"
              onKeyDown={e => e.key === "Enter" && handleLogin()}
              style={{
                display: "block", width: "100%", height: "40px",
                padding: "0 12px", fontSize: "14px",
                border: "1px solid #d1d5db", borderRadius: "6px",
                background: "#ffffff", color: "#111827", outline: "none",
                boxSizing: "border-box",
              }}
            />
          </div>
          <div>
            <label className="text-xs font-medium mb-1.5 block" style={{ color: "#111827" }}>Password</label>
            <input
              type="password"
              value={password}
              onChange={e => { setPassword(e.target.value); setError(""); }}
              placeholder="Password"
              onKeyDown={e => e.key === "Enter" && handleLogin()}
              style={{
                display: "block", width: "100%", height: "40px",
                padding: "0 12px", fontSize: "14px",
                border: "1px solid #d1d5db", borderRadius: "6px",
                background: "#ffffff", color: "#111827", outline: "none",
                boxSizing: "border-box",
              }}
            />
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={saveLogin}
              onChange={e => setSaveLogin(e.target.checked)}
              className="w-3.5 h-3.5"
            />
            <span className="text-xs" style={{ color: "#6b7280" }}>Save login</span>
          </label>

          {error && <p className="text-xs font-medium" style={{ color: "#dc2626" }}>{error}</p>}

          <button
            onClick={handleLogin}
            disabled={loading || !username.trim() || !password}
            style={{
              display: "flex", alignItems: "center", justifyContent: "center",
              width: "100%", height: "40px", marginTop: "4px",
              background: loading || !username.trim() || !password ? "#93c5fd" : "#2563eb",
              color: "#ffffff", fontWeight: 600, fontSize: "14px",
              border: "none", borderRadius: "6px", cursor: loading || !username.trim() || !password ? "not-allowed" : "pointer",
            }}
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : "Sign In"}
          </button>
        </div>
      </div>
    </div>
  );
}

function LicenseGate({ children }: { children: React.ReactNode }) {
  const { data: me, isLoading } = useQuery<{ ok: boolean }>({
    queryKey: ["/api/license/me"],
    queryFn: async () => {
      const r = await fetch("/api/license/me", { credentials: "include" });
      return r.json();
    },
    staleTime: 30_000,
  });

  if (isLoading) {
    return (
      <div className="fixed inset-0 flex items-center justify-center" style={{ background: "#ffffff" }}>
        <div className="flex flex-col items-center gap-3">
          <img
            src="/bot-logo.png"
            alt="Aura Farming"
            className="w-12 h-12 object-contain"
          />
          <Loader2 className="w-5 h-5 animate-spin" style={{ color: "#6b7280" }} />
        </div>
      </div>
    );
  }

  if (!me?.ok) {
    return <LoginSplash />;
  }

  return <>{children}<Suspense fallback={null}><AuraFarmingBot /></Suspense></>;
}

function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <NavigationHistoryProvider>
            <SidebarSlotProvider>
              <BrowserWindowsProvider>
                <SelectedProfilesProvider>
                  <DeviceLogProvider>
                    <LicenseGate>
                      <JarveeImportSessionProvider>
                        <AppInner />
                      </JarveeImportSessionProvider>
                    </LicenseGate>
                  </DeviceLogProvider>
                </SelectedProfilesProvider>
              </BrowserWindowsProvider>
            </SidebarSlotProvider>
          </NavigationHistoryProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}

export default App;
