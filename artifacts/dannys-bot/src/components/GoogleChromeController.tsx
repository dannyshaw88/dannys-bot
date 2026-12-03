import { useCallback, useEffect, useRef, useState } from "react";
import { Bug, Settings, Play, Square, Download, FileSearch, Copy, FileDown, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

const PROFILE_ID = 10_000_000;
type DebugKind = "step" | "ok" | "fail" | "error" | "stop";
type DebugEntry = { at: number; kind: DebugKind; message: string };

type ScheduledChromeRun = {
  fireAt: number;
  timer: ReturnType<typeof setTimeout>;
  callback: () => void;
};

let scheduledChromeRun: ScheduledChromeRun | null = null;

function ensureScheduledChromeRun(fireAt: number, callback: () => void): void {
  if (scheduledChromeRun?.fireAt === fireAt) {
    scheduledChromeRun.callback = callback;
    return;
  }
  if (scheduledChromeRun) clearTimeout(scheduledChromeRun.timer);

  const scheduled: ScheduledChromeRun = {
    fireAt,
    timer: setTimeout(() => {
      if (scheduledChromeRun !== scheduled) return;
      scheduledChromeRun = null;
      scheduled.callback();
    }, Math.max(0, fireAt - Date.now())),
    callback,
  };
  scheduledChromeRun = scheduled;
}

function clearScheduledChromeRun(): void {
  if (!scheduledChromeRun) return;
  clearTimeout(scheduledChromeRun.timer);
  scheduledChromeRun = null;
}

function usePersistentBrowserSetting<T extends string | boolean>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === null) return initialValue;
      const parsed: unknown = JSON.parse(saved);
      return typeof parsed === typeof initialValue ? parsed as T : initialValue;
    } catch {
      return initialValue;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  }, [key, value]);

  const setPersistentValue = useCallback((next: T) => {
    setValue(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  }, [key]);

  return [value, setPersistentValue] as const;
}

const parsePositive = (value: string) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export function GoogleChromeController() {
  const { toast } = useToast();
  const isDesktopApp = typeof (window as any).electronAPI?.openBrowserWindow === "function";
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [debugOpen, setDebugOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorLoading, setInspectorLoading] = useState(false);
  const [inspectorJson, setInspectorJson] = useState("");
  const [inspectorUrl, setInspectorUrl] = useState("");
  const [inspectorError, setInspectorError] = useState("");
  const [debugEntries, setDebugEntries] = useState<DebugEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [serverRunActive, setServerRunActive] = useState(false);
  const [runStatusLoaded, setRunStatusLoaded] = useState(false);

  const [urlEnabled, setUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.urlEnabled", false);
  const [url, setUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.url", "");
  const [likesUrlEnabled, setLikesUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.likesUrlEnabled", false);
  const [likesUrl, setLikesUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.likesUrl", "");
  const [groupMembersUrlEnabled, setGroupMembersUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.groupMembersUrlEnabled", false);
  const [groupMembersUrl, setGroupMembersUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.groupMembersUrl", "");
  const [messageEnabled, setMessageEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.messageEnabled", false);
  const [message, setMessage] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.message", "");
  const [skipAlreadyMessaged, setSkipAlreadyMessaged] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.skipAlreadyMessaged", false);
  const [continueWhereLeftOff, setContinueWhereLeftOff] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.continueWhereLeftOff", false);
  const [girlsOnly, setGirlsOnly] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.girlsOnly", false);
  const [stopLimitsEnabled, setStopLimitsEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.stopLimitsEnabled", false);
  const [stopMinutes, setStopMinutes] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.stopMinutes", "");
  const [maxUsers, setMaxUsers] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.maxUsers", "");
  const [scheduleEnabled, setScheduleEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.scheduleEnabled", false);
  const [intervalMin, setIntervalMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.intervalMin", "");
  const [intervalMax, setIntervalMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.intervalMax", "");
  const [amountMin, setAmountMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.amountMin", "");
  const [amountMax, setAmountMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.amountMax", "");
  const [delayMin, setDelayMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.delayMinSeconds", "30");
  const [delayMax, setDelayMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.delayMaxSeconds", "60");
  const [progress, setProgress] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.progress", "");
  const [nextRunAt, setNextRunAt] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.nextRunAt", "");

  const runLock = useRef(false);
  const stopRequested = useRef(false);
  const runRef = useRef<() => Promise<void>>(async () => {});
  const debugScrollRef = useRef<HTMLDivElement>(null);
  const inspectorOutputRef = useRef<HTMLTextAreaElement>(null);
  const scheduledRunTime = Number(nextRunAt);
  const hasScheduledRun = scheduleEnabled && Number.isFinite(scheduledRunTime) && scheduledRunTime > 0;
  const chromeRunActive = running || serverRunActive;

  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    let timeout: number | undefined;
    const refreshRunStatus = async () => {
      if (inFlight) return;
      inFlight = true;
      const controller = new AbortController();
      timeout = window.setTimeout(() => controller.abort(), 2000);
      try {
        const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/status`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || result?.ok !== true || typeof result.active !== "boolean") {
          throw new Error("Google Chrome run status is unavailable.");
        }
        if (mounted) setServerRunActive(result.active);
      } catch {
        // Keep the last known server state; the run endpoint still guards against duplicates.
      } finally {
        if (mounted) setRunStatusLoaded(true);
        if (timeout !== undefined) window.clearTimeout(timeout);
        timeout = undefined;
        inFlight = false;
      }
    };
    void refreshRunStatus();
    const interval = window.setInterval(() => void refreshRunStatus(), 1000);
    window.addEventListener("focus", refreshRunStatus);
    return () => {
      mounted = false;
      window.clearInterval(interval);
      if (timeout !== undefined) window.clearTimeout(timeout);
      window.removeEventListener("focus", refreshRunStatus);
    };
  }, []);

  const capturePageStructure = async () => {
    setInspectorOpen(true);
    setInspectorLoading(true);
    setInspectorError("");
    setInspectorJson("");
    try {
      const response = await fetch(`/api/browser/${PROFILE_ID}/inspect`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok || result.ok !== true || !result.structure) {
        throw new Error(result.error || "The current Chrome page could not be inspected.");
      }
      setInspectorUrl(String(result.structure.url || ""));
      setInspectorJson(JSON.stringify(result.structure, null, 2));
    } catch (error: any) {
      setInspectorError(String(error?.message ?? error).slice(0, 300));
    } finally {
      setInspectorLoading(false);
    }
  };

  const copyPageStructure = async () => {
    if (!inspectorJson) return;
    try {
      await navigator.clipboard.writeText(inspectorJson);
      toast({ title: "Page structure copied" });
    } catch {
      inspectorOutputRef.current?.focus();
      inspectorOutputRef.current?.select();
      const copied = document.execCommand?.("copy");
      toast({
        title: copied ? "Page structure copied" : "Select the JSON and press Ctrl+C",
        variant: copied ? "default" : "destructive",
      });
    }
  };

  const downloadPageStructure = () => {
    if (!inspectorJson) return;
    const blobUrl = URL.createObjectURL(new Blob([inspectorJson], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = `google-chrome-page-structure-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
  };

  const writeDebugLog = useCallback(async (message: string, kind: DebugKind = "step") => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    try {
      await fetch(`/api/browser/${PROFILE_ID}/send-dms/debug`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, kind }),
        signal: controller.signal,
      });
    } catch {}
    finally { clearTimeout(timeout); }
  }, []);

  useEffect(() => {
    if (!debugOpen) return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/debug`, { cache: "no-store" });
        const data = await response.json();
        if (active && response.ok && data.ok === true && Array.isArray(data.entries)) {
          setDebugEntries(data.entries);
        }
      } catch {}
    };
    void refresh();
    const interval = setInterval(() => void refresh(), 750);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [debugOpen]);

  const scheduleNextRun = useCallback((min: number, max: number) => {
    const delayMs = (min + Math.random() * Math.max(0, max - min)) * 60_000;
    const fireAt = Date.now() + delayMs;
    setNextRunAt(String(fireAt));
    void writeDebugLog(
      `Next Google Chrome run scheduled for ${new Date(fireAt).toLocaleString()}; it will run without this tab open.`,
      "step",
    );
    ensureScheduledChromeRun(fireAt, () => {
      void writeDebugLog("Scheduled Google Chrome execution fired in the background.", "step")
        .finally(() => {
          setNextRunAt("");
          void runRef.current();
        });
    });
  }, [setNextRunAt, writeDebugLog]);

  const run = useCallback(async () => {
    if (runLock.current) return;
    await writeDebugLog("Play pressed; checking the Google Chrome settings.", "step");
    if (!isDesktopApp) {
      await writeDebugLog("Run blocked: Google Chrome can only launch from the Aura Farming desktop app.", "fail");
      toast({
        title: "Open Aura Farming desktop app",
        description: "A web preview cannot open a browser window on your computer.",
        variant: "destructive",
      });
      return;
    }
    const enabledSources: Array<{
      type: "followers" | "likes" | "groupMembers";
      name: string;
      value: string;
    }> = [
      ...(urlEnabled ? [{ type: "followers" as const, name: "Followers", value: url }] : []),
      ...(likesUrlEnabled ? [{ type: "likes" as const, name: "Likes", value: likesUrl }] : []),
      ...(groupMembersUrlEnabled
        ? [{ type: "groupMembers" as const, name: "Group Members", value: groupMembersUrl }]
        : []),
    ];
    if (!enabledSources.length) {
      await writeDebugLog("Run blocked: no source is enabled.", "fail");
      toast({ title: "Enable a source in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }
    if (enabledSources.some(source => !source.value.trim())) {
      await writeDebugLog("Run blocked: an enabled source has an empty URL.", "fail");
      toast({ title: "Enter a URL for each enabled source", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }
    const selectedSource = enabledSources[Math.floor(Math.random() * enabledSources.length)];
    const selectedUrl = selectedSource.value.trim();
    if (!messageEnabled || !message.trim()) {
      await writeDebugLog("Run blocked: Message is disabled or the message field is empty.", "fail");
      toast({ title: "Enable and enter a message in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }

    let target: URL;
    try {
      target = new URL(/^https?:\/\//i.test(selectedUrl) ? selectedUrl : `https://${selectedUrl}`);
      if (!["http:", "https:"].includes(target.protocol)) throw new Error("Unsupported URL");
    } catch {
      await writeDebugLog("Run blocked: the configured page URL is invalid.", "fail");
      toast({ title: "Enter a valid page URL in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }

    const delayMinSeconds = Number(delayMin);
    const delayMaxSeconds = Number(delayMax);
    if (!delayMin.trim() || !delayMax.trim() || !Number.isFinite(delayMinSeconds) ||
      !Number.isFinite(delayMaxSeconds) || delayMinSeconds < 0 || delayMaxSeconds < delayMinSeconds) {
      await writeDebugLog("Run blocked: the minimum/maximum message delay range is invalid.", "fail");
      toast({ title: "Enter a valid message delay range in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }

    const minAmount = parsePositive(amountMin);
    const maxAmount = parsePositive(amountMax);
    if (minAmount === null || maxAmount === null || maxAmount < minAmount) {
      await writeDebugLog("Run blocked: the minimum/maximum message amount is invalid.", "fail");
      toast({ title: "Enter a valid message amount range in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }

    const minInterval = parsePositive(intervalMin);
    const maxInterval = parsePositive(intervalMax);
    if (scheduleEnabled && (minInterval === null || maxInterval === null || maxInterval < minInterval)) {
      await writeDebugLog("Run blocked: the minimum/maximum run interval is invalid.", "fail");
      toast({ title: "Enter a valid run interval in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }

    const messageOptions = message.split("!!").map(part => part.trim()).filter(Boolean);
    if (!messageOptions.length) {
      await writeDebugLog("Run blocked: no non-empty message option was found.", "fail");
      toast({ title: "Enter a non-empty message in Settings", variant: "destructive" });
      setSettingsOpen(true);
      return;
    }

    let savedProgress: {
      url?: string; sourceType?: string; cursor?: number; messagedUrls?: string[]; processedUrls?: string[]; scrollPasses?: number;
    } = {};
    try { savedProgress = JSON.parse(progress || "{}"); } catch {}
    const sameTarget = savedProgress.url === target.href &&
      (savedProgress.sourceType === selectedSource.type ||
        (savedProgress.sourceType === undefined && selectedSource.type !== "groupMembers"));
    const alreadyMessagedUrls = Array.isArray(savedProgress.messagedUrls)
      ? savedProgress.messagedUrls.filter((value): value is string => typeof value === "string").slice(-5000)
      : [];
    const continuing = continueWhereLeftOff && sameTarget;
    const processedUrls = continuing
      ? [...new Set([
        ...(Array.isArray(savedProgress.processedUrls)
          ? savedProgress.processedUrls.filter((value): value is string => typeof value === "string")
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
    const amount = Math.floor(minAmount + Math.random() * (maxAmount - minAmount + 1));
    const stopAfterMinutes = stopLimitsEnabled ? parsePositive(stopMinutes) ?? undefined : undefined;
    const userLimit = stopLimitsEnabled ? parsePositive(maxUsers) ?? undefined : undefined;

    runLock.current = true;
    stopRequested.current = false;
    setRunning(true);
    setNextRunAt("");
    await writeDebugLog(`Selected ${selectedSource.name} source for this run.`, "step");
    clearScheduledChromeRun();

    try {
      const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: target.href,
          sourceType: selectedSource.type,
          messages: messageOptions,
          amount,
          delayMinSeconds,
          delayMaxSeconds,
          maxUsers: userLimit,
          stopAfterMinutes,
          skipAlreadyMessaged,
          alreadyMessagedUrls,
          processedUrls,
          startIndex,
          startScrollPasses,
          girlsOnly,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error ?? `Send DMs failed (${response.status})`);

      const sentUrls = Array.isArray(data.sentUrls)
        ? data.sentUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      const processedThisRun = Array.isArray(data.processedUrls)
        ? data.processedUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      setProgress(JSON.stringify({
        url: target.href,
        sourceType: selectedSource.type,
        cursor: Number.isFinite(data.nextIndex) ? Math.max(0, data.nextIndex) : 0,
        messagedUrls: [...new Set([...alreadyMessagedUrls, ...sentUrls])].slice(-5000),
        processedUrls: [...new Set([...(continuing ? processedUrls : []), ...processedThisRun])].slice(-5000),
        scrollPasses: Number.isFinite(data.scrollPasses) ? Math.max(0, data.scrollPasses) : startScrollPasses,
      }));
      if (typeof data.notice === "string" && data.notice) {
        toast({ title: "Send DMs stopped", description: data.notice, variant: "destructive" });
      }
    } catch (error: any) {
      const errorMessage = error?.message ?? "The browser could not be started.";
      await writeDebugLog(`Run request failed: ${errorMessage}`, "error");
      toast({
        title: "Google Chrome run failed",
        description: errorMessage,
        variant: "destructive",
      });
    } finally {
      runLock.current = false;
      setRunning(false);
      if (!stopRequested.current && scheduleEnabled && minInterval !== null && maxInterval !== null) {
        scheduleNextRun(minInterval, maxInterval);
      }
    }
  }, [
    amountMax, amountMin, continueWhereLeftOff, delayMax, delayMin, girlsOnly, groupMembersUrl, groupMembersUrlEnabled,
    likesUrl, likesUrlEnabled,
    intervalMax, intervalMin, isDesktopApp, message, messageEnabled, progress, scheduleEnabled,
    scheduleNextRun, setNextRunAt, setProgress, skipAlreadyMessaged, stopLimitsEnabled,
    stopMinutes, toast, url, urlEnabled, maxUsers, writeDebugLog,
  ]);
  runRef.current = run;

  const downloadDebugLog = useCallback(() => {
    const contents = debugEntries.map(entry =>
      `${new Date(entry.at).toLocaleString()} [${entry.kind.toUpperCase()}] ${entry.message}`,
    ).join("\n");
    const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `google-chrome-debug-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  }, [debugEntries]);

  const stop = useCallback(async () => {
    stopRequested.current = true;
    clearScheduledChromeRun();
    setNextRunAt("");
    if (!runLock.current) setRunning(false);
    try {
      await fetch(`/api/browser/${PROFILE_ID}/send-dms/stop`, { method: "POST" });
    } catch {}
  }, [setNextRunAt]);

  useEffect(() => {
    if (!scheduleEnabled || !nextRunAt || !isDesktopApp) return;
    const dueAt = Number(nextRunAt);
    if (!Number.isFinite(dueAt)) return;
    ensureScheduledChromeRun(dueAt, () => {
      void writeDebugLog("Scheduled Google Chrome execution fired in the background.", "step")
        .finally(() => {
          setNextRunAt("");
          void runRef.current();
        });
    });
  }, [isDesktopApp, nextRunAt, scheduleEnabled, setNextRunAt, writeDebugLog]);

  useEffect(() => {
    if (scheduleEnabled) return;
    clearScheduledChromeRun();
    if (nextRunAt) setNextRunAt("");
  }, [nextRunAt, scheduleEnabled, setNextRunAt]);

  const CheckRow = ({ id, checked, onCheckedChange, children }: {
    id: string;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    children: React.ReactNode;
  }) => (
    <div className="flex items-center gap-3">
      <Checkbox id={id} checked={checked} onCheckedChange={value => onCheckedChange(value === true)} />
      <label htmlFor={id} className="text-sm">{children}</label>
    </div>
  );

  return (
    <div className="relative h-full min-h-[300px] w-full flex items-start justify-center pt-8">
      <div className="flex items-center gap-3" role="group" aria-label="Google Chrome controls">
        <Button
          variant="ghost"
          size="icon"
          className="h-14 w-14"
          onClick={() => void capturePageStructure()}
          disabled={inspectorLoading || !isDesktopApp}
          title={isDesktopApp ? "Inspect the current Google Chrome page" : "Open the Aura Farming desktop app to inspect its Chrome page"}
          aria-label="Inspect current Google Chrome page"
          data-testid="button-google-chrome-inspect-page"
        >
          {inspectorLoading ? <RefreshCw className="h-6 w-6 animate-spin" /> : <FileSearch className="h-6 w-6" />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-14 w-14"
          onClick={() => setDebugOpen(true)}
          title="Debug log"
          aria-label="Open Google Chrome debug log"
        >
          <Bug className="h-6 w-6" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-14 w-14"
          onClick={() => setSettingsOpen(true)}
          title="Settings"
          aria-label="Settings"
        >
          <Settings className="h-6 w-6" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={`h-14 w-14 text-green-600 ${chromeRunActive || hasScheduledRun ? "opacity-40" : ""}`}
          onClick={() => void run()}
          disabled={!runStatusLoaded || chromeRunActive || hasScheduledRun || !isDesktopApp}
          title={!runStatusLoaded
            ? "Checking Google Chrome run status"
            : !isDesktopApp
            ? "Open the Aura Farming desktop app to launch Google Chrome"
            : chromeRunActive
              ? "A Google Chrome run is already active"
            : hasScheduledRun
              ? `Next run scheduled for ${new Date(scheduledRunTime).toLocaleTimeString()}`
              : "Play"}
          aria-label="Play"
          aria-pressed={chromeRunActive || hasScheduledRun}
          data-testid="button-google-chrome-play"
        >
          <Play className="h-6 w-6" fill="currentColor" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={`h-14 w-14 text-red-600 ${chromeRunActive || hasScheduledRun ? "" : "opacity-40"}`}
          onClick={() => void stop()}
          disabled={!runStatusLoaded || (!chromeRunActive && !hasScheduledRun)}
          title={chromeRunActive || hasScheduledRun
            ? "Stop Google Chrome run or cancel its startup"
            : "Google Chrome is stopped"}
          aria-label="Stop"
          aria-pressed={chromeRunActive || hasScheduledRun}
          data-testid="button-google-chrome-stop"
        >
          <Square className="h-5 w-5" fill="currentColor" />
        </Button>
      </div>
      {hasScheduledRun && !running && (
        <p
          data-testid="status-google-chrome-next-run"
          className="absolute left-1/2 top-24 -translate-x-1/2 text-xs text-muted-foreground"
          role="status"
        >
          Next run scheduled for {new Date(scheduledRunTime).toLocaleTimeString()}. Press Stop to cancel.
        </p>
      )}

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="max-h-[88vh] max-w-3xl overflow-hidden flex flex-col">
          <DialogHeader className="shrink-0">
            <div className="flex items-center justify-between">
              <DialogTitle className="flex items-center gap-2">
                <Settings className="h-4 w-4" />
                Google Chrome settings
              </DialogTitle>
            </div>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto space-y-5 pr-1">
            <section className="space-y-4">
              <h3 className="text-sm font-semibold">Send DMs</h3>
              <h4 className="text-sm font-medium">Source</h4>
              <div className="space-y-2">
                <CheckRow id="chrome-dm-url-enabled" checked={urlEnabled} onCheckedChange={setUrlEnabled}>
                  Followers
                </CheckRow>
                <Input
                  type="url"
                  value={url}
                  onChange={event => setUrl(event.target.value)}
                  placeholder="https://www.facebook.com/…"
                  disabled={!urlEnabled}
                  aria-label="Followers URL"
                />
              </div>
              <div className="space-y-2">
                <CheckRow id="chrome-dm-likes-url-enabled" checked={likesUrlEnabled} onCheckedChange={setLikesUrlEnabled}>
                  Likes
                </CheckRow>
                <Input
                  type="url"
                  value={likesUrl}
                  onChange={event => setLikesUrl(event.target.value)}
                  placeholder="https://www.facebook.com/…"
                  disabled={!likesUrlEnabled}
                  aria-label="Likes URL"
                />
              </div>
              <div className="space-y-2">
                <CheckRow
                  id="chrome-dm-group-members-url-enabled"
                  checked={groupMembersUrlEnabled}
                  onCheckedChange={setGroupMembersUrlEnabled}
                >
                  Group Members
                </CheckRow>
                <Input
                  type="url"
                  value={groupMembersUrl}
                  onChange={event => setGroupMembersUrl(event.target.value)}
                  placeholder="https://www.facebook.com/groups/…/members"
                  disabled={!groupMembersUrlEnabled}
                  aria-label="Group Members URL"
                />
                <p className="text-xs text-muted-foreground">
                  Scans only users under the “New to the group” heading.
                </p>
              </div>
              <p className="text-xs text-muted-foreground">If multiple sources are enabled, one is selected at random for each run.</p>
              <CheckRow id="chrome-dm-message-enabled" checked={messageEnabled} onCheckedChange={setMessageEnabled}>
                Message to DM
              </CheckRow>
              <Input
                value={message}
                onChange={event => setMessage(event.target.value)}
                placeholder="Message 1!!Message 2"
                disabled={!messageEnabled}
                aria-label="Messages to send"
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="text-sm" htmlFor="chrome-dm-delay-min">Minimum delay between messages (seconds)</label>
                  <Input id="chrome-dm-delay-min" type="number" min="0" step="any" value={delayMin} onChange={event => setDelayMin(event.target.value)} />
                </div>
                <div className="space-y-2">
                  <label className="text-sm" htmlFor="chrome-dm-delay-max">Maximum delay between messages (seconds)</label>
                  <Input id="chrome-dm-delay-max" type="number" min="0" step="any" value={delayMax} onChange={event => setDelayMax(event.target.value)} />
                </div>
              </div>
              <p className="text-sm font-medium">Successful messages per run (required)</p>
              <div className="grid grid-cols-2 gap-3">
                <Input type="number" min="1" value={amountMin} onChange={event => setAmountMin(event.target.value)} placeholder="Minimum" aria-label="Minimum successful messages per run" />
                <Input type="number" min="1" value={amountMax} onChange={event => setAmountMax(event.target.value)} placeholder="Maximum" aria-label="Maximum successful messages per run" />
              </div>
              <p className="text-xs text-muted-foreground">The run stays active until this many messages are confirmed. Use Stop to end early.</p>
              <CheckRow id="chrome-dm-skip-existing" checked={skipAlreadyMessaged} onCheckedChange={setSkipAlreadyMessaged}>
                Skip already messaged users
              </CheckRow>
              <CheckRow id="chrome-dm-continue" checked={continueWhereLeftOff} onCheckedChange={setContinueWhereLeftOff}>
                Continue where I left off
              </CheckRow>
              <CheckRow id="chrome-dm-girls-only" checked={girlsOnly} onCheckedChange={setGirlsOnly}>
                Girls Only
              </CheckRow>
              <CheckRow id="chrome-dm-stop-limits" checked={stopLimitsEnabled} onCheckedChange={setStopLimitsEnabled}>
                Additional time/user limits
              </CheckRow>
              <p className="text-xs text-muted-foreground">These do not end a run before its successful-message target.</p>
              <div className="grid grid-cols-2 gap-3">
                <Input type="number" min="1" value={stopMinutes} onChange={event => setStopMinutes(event.target.value)} disabled={!stopLimitsEnabled} placeholder="Minutes" aria-label="Stop after minutes" />
                <Input type="number" min="1" value={maxUsers} onChange={event => setMaxUsers(event.target.value)} disabled={!stopLimitsEnabled} placeholder="Maximum users" aria-label="Maximum users" />
              </div>
              <CheckRow id="chrome-dm-schedule-enabled" checked={scheduleEnabled} onCheckedChange={setScheduleEnabled}>
                Schedule repeated runs
              </CheckRow>
              <div className="grid grid-cols-2 gap-3">
                <Input type="number" min="1" value={intervalMin} onChange={event => setIntervalMin(event.target.value)} disabled={!scheduleEnabled} placeholder="Minimum minutes" aria-label="Minimum minutes between runs" />
                <Input type="number" min="1" value={intervalMax} onChange={event => setIntervalMax(event.target.value)} disabled={!scheduleEnabled} placeholder="Maximum minutes" aria-label="Maximum minutes between runs" />
              </div>
              {scheduleEnabled && (
                <p className="text-xs text-muted-foreground">
                  After each batch reaches its message target, another batch starts after the selected interval.
                  Press Stop to cancel the next batch or end the active one.
                </p>
              )}
            </section>
            {!isDesktopApp && (
              <p className="text-xs text-muted-foreground">
                The web preview cannot open a browser on your computer. Use the Aura Farming desktop app to run Google Chrome.
              </p>
            )}
          </div>
          <div className="flex justify-end border-t pt-3 shrink-0">
            <Button onClick={() => setSettingsOpen(false)}>Done</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={debugOpen} onOpenChange={setDebugOpen}>
        <DialogContent className="flex max-h-[85vh] max-w-4xl flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <div className="flex items-center justify-between gap-3">
              <DialogTitle>Google Chrome debug log</DialogTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={downloadDebugLog}
                disabled={debugEntries.length === 0}
                data-testid="button-export-google-chrome-debug-log"
              >
                Download log
              </Button>
            </div>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            {running ? "Run is active. New entries appear while this panel is open." : "Latest run details and failure reasons."}
          </p>
          <div
            ref={debugScrollRef}
            className="min-h-0 flex-1 space-y-1 overflow-y-auto rounded-md border bg-muted/30 p-3 font-mono text-xs"
            data-testid="list-google-chrome-debug-log"
            role="log"
            aria-live="polite"
            aria-label="Google Chrome run debug entries"
          >
            {debugEntries.length === 0 ? (
              <p className="text-muted-foreground">No entries yet. Press Play to record run activity and errors.</p>
            ) : debugEntries.map((entry, index) => (
              <div key={`${entry.at}-${index}`} className="flex gap-2 break-words">
                <time className="shrink-0 text-muted-foreground">
                  {new Date(entry.at).toLocaleTimeString()}
                </time>
                <span className={
                  entry.kind === "error" || entry.kind === "fail"
                    ? "text-red-600 dark:text-red-400"
                    : entry.kind === "stop"
                      ? "text-amber-600 dark:text-amber-400"
                      : entry.kind === "ok"
                        ? "text-green-600 dark:text-green-400"
                        : "text-foreground"
                }>
                  {entry.message}
                </span>
              </div>
            ))}
          </div>
          <div className="flex justify-end border-t pt-3">
            <Button onClick={() => setDebugOpen(false)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={inspectorOpen} onOpenChange={setInspectorOpen}>
        <DialogContent className="flex h-[min(85vh,900px)] max-w-4xl flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileSearch className="h-4 w-4" />
              Google Chrome page inspector
            </DialogTitle>
          </DialogHeader>
          <p className="break-all text-xs text-muted-foreground">
            {inspectorUrl || "Capture the active tab in the Google Chrome window."}
          </p>
          {inspectorError && (
            <div role="alert" data-testid="error-google-chrome-inspector" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
              {inspectorError}
            </div>
          )}
          <textarea
            ref={inspectorOutputRef}
            aria-label="Google Chrome page structure JSON"
            data-testid="output-google-chrome-page-structure"
            readOnly
            value={inspectorLoading ? "Capturing the active Chrome page…" : inspectorJson}
            placeholder="The visible page structure will appear here."
            className="min-h-0 flex-1 resize-none rounded-md border border-border bg-muted/40 p-3 font-mono text-xs"
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={inspectorLoading || !isDesktopApp}
              onClick={() => void capturePageStructure()}
              data-testid="button-google-chrome-capture-page"
            >
              <RefreshCw className="mr-2 h-3.5 w-3.5" />
              Capture again
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!inspectorJson}
              onClick={() => void copyPageStructure()}
              data-testid="button-google-chrome-copy-page-structure"
            >
              <Copy className="mr-2 h-3.5 w-3.5" />
              Copy JSON
            </Button>
            <Button
              size="sm"
              disabled={!inspectorJson}
              onClick={downloadPageStructure}
              data-testid="button-google-chrome-download-page-structure"
            >
              <FileDown className="mr-2 h-3.5 w-3.5" />
              Download JSON
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
