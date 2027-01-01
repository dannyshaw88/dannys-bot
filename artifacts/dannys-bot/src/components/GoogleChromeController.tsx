import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bug, Play, Square, Download, FileSearch, Copy, FileDown, RefreshCw, Paperclip, Trash2, ChevronRight, MessageSquareReply, Send } from "lucide-react";
import { SiFacebook } from "react-icons/si";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { DEFAULT_GOOGLE_CHROME_SEARCH_URL } from "@/components/googleChromeSourceDefaults";
import {
  getLegacyGoogleChromeDmMessage,
  getLegacyGoogleChromeDmMessageEnabled,
  googleChromeDmMessagesForSource,
  googleChromeDmSourceMessageKey,
  GoogleChromeSourceMessageField,
  type GoogleChromeDmSourceType,
} from "@/components/GoogleChromeSourceMessageField";

const PROFILE_ID = 10_000_000;
type DebugKind = "step" | "ok" | "fail" | "error" | "stop";
type DebugEntry = { at: number; kind: DebugKind; message: string };
type SavedVideo = { fileName: string; sizeBytes: number };
type GoogleChromeVideoSource = GoogleChromeDmSourceType | `reply-${GoogleChromeDmSourceType}`;
type SavedVideos = Partial<Record<GoogleChromeVideoSource, SavedVideo>>;

const GOOGLE_CHROME_DM_SOURCE_TYPES: GoogleChromeDmSourceType[] = [
  "followers",
  "likes",
  "groupMembers",
  "groupPosts",
  "search",
];
const GOOGLE_CHROME_VIDEO_SOURCE_KEYS: GoogleChromeVideoSource[] = [
  ...GOOGLE_CHROME_DM_SOURCE_TYPES,
  ...GOOGLE_CHROME_DM_SOURCE_TYPES.map(source => `reply-${source}` as const),
];

function formatVideoSize(sizeBytes: number): string {
  return `${(sizeBytes / 1_000_000).toFixed(2)} MB`;
}

function usePersistentBrowserSetting<T extends string | boolean>(
  key: string,
  initialValue: T,
  useInitialValueForEmptyString = false,
) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === null) return initialValue;
      const parsed: unknown = JSON.parse(saved);
      if (useInitialValueForEmptyString && typeof parsed === "string" && !parsed.trim()) return initialValue;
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

function PersistedSourceSection({
  sourceKey,
  label,
  enabledControl,
  targetUrl,
  children,
}: {
  sourceKey: string;
  label: string;
  enabledControl: ReactNode;
  targetUrl: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = usePersistentBrowserSetting<boolean>(
    `aura.googleChrome.sendDms.source.${sourceKey}.expanded`,
    true,
  );
  const contentId = `google-chrome-source-${sourceKey}-content`;

  return (
    <section className="space-y-2 rounded-md border p-3">
      <div className="flex min-h-8 items-center gap-2">
        <div className="shrink-0">{enabledControl}</div>
        <div className="min-w-0 flex-1">{targetUrl}</div>
        <button
          type="button"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-muted"
          aria-label={`${expanded ? "Collapse" : "Expand"} ${label} source`}
          aria-expanded={expanded}
          aria-controls={contentId}
          data-testid={`toggle-google-chrome-source-${sourceKey}`}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight className={`h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`} />
        </button>
      </div>
      <div id={contentId} hidden={!expanded} className="space-y-2">
        {children}
      </div>
    </section>
  );
}

function PersistedSettingsGroup({
  storageKey,
  title,
  titleIcon,
  children,
}: {
  storageKey: string;
  title: string;
  titleIcon?: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = usePersistentBrowserSetting<boolean>(
    `aura.googleChrome.settingsGroup.${storageKey}.expanded`,
    true,
  );
  const contentId = `google-chrome-settings-${storageKey}-content`;

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-2xl leading-7 font-semibold">
          {titleIcon}
          {title}
        </h3>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded hover:bg-muted"
            aria-label={`${expanded ? "Collapse" : "Expand"} ${title} settings`}
            aria-expanded={expanded}
            aria-controls={contentId}
            data-testid={`toggle-google-chrome-settings-${storageKey}`}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRight className={`h-4 w-4 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`} />
          </button>
        </div>
      </div>
      <div id={contentId} hidden={!expanded} className="space-y-4">
        {children}
      </div>
    </section>
  );
}

function GoogleChromeSourceVideoAttachment({
  sourceKey,
  sourceName,
  savedVideo,
  enabled,
  adjacentControl,
  onEnabledChange,
  onSavedVideoChange,
  disabled,
}: {
  sourceKey: GoogleChromeVideoSource;
  sourceName: string;
  savedVideo: SavedVideo | null;
  enabled: boolean;
  adjacentControl?: ReactNode;
  onEnabledChange: (enabled: boolean) => void;
  onSavedVideoChange: (sourceKey: GoogleChromeVideoSource, video: SavedVideo | null) => void;
  disabled: boolean;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const isDesktopApp = typeof (window as any).electronAPI?.openMediaFileDialog === "function";
  const sourceQuery = `sourceKey=${encodeURIComponent(sourceKey)}`;

  const chooseAndSaveVideo = async () => {
    const electronApi = (window as any).electronAPI;
    if (typeof electronApi?.openMediaFileDialog !== "function") {
      toast({
        title: "Open Aura Farming on your PC",
        description: "Choose a source-specific video from the installed Windows app.",
        variant: "destructive",
      });
      return;
    }
    setBusy(true);
    try {
      const selection = await electronApi.openMediaFileDialog({ videoOnly: true });
      if (selection?.canceled) return;
      const filePath = typeof selection?.filePath === "string"
        ? selection.filePath
        : typeof selection?.files?.[0]?.filePath === "string"
          ? selection.files[0].filePath
          : "";
      if (!filePath) throw new Error("The video file picker did not return a selected file.");
      const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath, sourceKey }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error ?? "The video could not be saved.");
      const video = { fileName: data.fileName as string, sizeBytes: data.sizeBytes as number };
      onSavedVideoChange(sourceKey, video);
      onEnabledChange(true);
      toast({
        title: "Source video saved and enabled",
        description: `${video.fileName} will be used only for ${sourceName}.`,
      });
    } catch (error: any) {
      toast({
        title: "Could not save source video",
        description: error?.message ?? "The selected video could not be saved.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const removeSavedVideo = async () => {
    setBusy(true);
    try {
      const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/video?${sourceQuery}`, { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error ?? "The source video could not be removed.");
      onSavedVideoChange(sourceKey, null);
      onEnabledChange(false);
    } catch (error: any) {
      toast({
        title: "Could not remove source video",
        description: error?.message ?? "The source video could not be removed.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const checkboxId = `chrome-video-${sourceKey}-enabled`;
  return (
    <div className="flex min-w-0 shrink-0 items-center gap-1.5" data-testid={`video-attachment-${sourceKey}`}>
      <Checkbox
        id={checkboxId}
        checked={enabled}
        onCheckedChange={value => onEnabledChange(value === true)}
        disabled={!savedVideo || disabled}
        aria-label={`Attach video for ${sourceName}`}
      />
      <label htmlFor={checkboxId} className="whitespace-nowrap text-xs">Video</label>
      {adjacentControl}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8 gap-1 px-2"
        onClick={() => void chooseAndSaveVideo()}
        disabled={!isDesktopApp || busy || disabled}
        title={savedVideo ? `Replace video for ${sourceName}` : `Choose a video for ${sourceName}`}
        aria-label={`${savedVideo ? "Replace" : "Attach"} video for ${sourceName}`}
        data-testid={`choose-video-${sourceKey}`}
      >
        <Paperclip className="h-3.5 w-3.5" />
        <span>{savedVideo ? "Change" : "Add"}</span>
      </Button>
      {savedVideo && (
        <>
          <span
            className="max-w-20 truncate text-xs text-muted-foreground"
            title={`${savedVideo.fileName} · ${formatVideoSize(savedVideo.sizeBytes)}`}
          >
            {savedVideo.fileName}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            onClick={() => void removeSavedVideo()}
            disabled={busy || disabled}
            aria-label={`Remove video for ${sourceName}`}
            data-testid={`remove-video-${sourceKey}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </>
      )}
    </div>
  );
}

const GOOGLE_CHROME_REPLY_SOURCES = [
  { key: "followers", label: "Followers", placeholder: "https://www.facebook.com/…" },
  { key: "likes", label: "Likes", placeholder: "https://www.facebook.com/…" },
  { key: "groupMembers", label: "Group Members", placeholder: "https://www.facebook.com/groups/…/members" },
  {
    key: "groupPosts",
    label: "Group Posts",
    placeholder: "https://www.facebook.com/groups/…/permalink/…",
  },
  {
    key: "search",
    label: "Search",
    placeholder: "https://www.facebook.com/search/top?…",
  },
] as const;

type ConfiguredReplySource = {
  type: (typeof GOOGLE_CHROME_REPLY_SOURCES)[number]["key"];
  name: string;
  url: string;
  onlyAuthors: boolean;
  messages: string[];
};

function getConfiguredGoogleChromeReplySources(): ConfiguredReplySource[] {
  const readSaved = (key: string): unknown => {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? null : JSON.parse(raw);
    } catch {
      return null;
    }
  };
  return GOOGLE_CHROME_REPLY_SOURCES.flatMap(source => {
    const key = `aura.googleChrome.replyToComments.sources.${source.key}`;
    if (readSaved(`${key}.enabled`) !== true) return [];
    const urlValue = readSaved(`${key}.url`);
    const messageEnabled = readSaved(`${key}.messageEnabled`) === true;
    const messageValue = readSaved(`${key}.message`);
    return [{
      type: source.key,
      name: source.label,
      url: typeof urlValue === "string" ? urlValue.trim() : "",
      onlyAuthors: source.key === "groupPosts" &&
        readSaved(`${key}.onlyAuthors`) === true,
      messages: googleChromeDmMessagesForSource(
        messageEnabled,
        typeof messageValue === "string" ? messageValue : "",
      ),
    }];
  });
}

function GoogleChromeReplySourceSettings({
  source,
  savedVideos,
  onSavedVideoChange,
  videoControlsDisabled,
}: {
  source: (typeof GOOGLE_CHROME_REPLY_SOURCES)[number];
  savedVideos: SavedVideos;
  onSavedVideoChange: (sourceKey: GoogleChromeVideoSource, video: SavedVideo | null) => void;
  videoControlsDisabled: boolean;
}) {
  const settingKey = `aura.googleChrome.replyToComments.sources.${source.key}`;
  const [enabled, setEnabled] = usePersistentBrowserSetting<boolean>(`${settingKey}.enabled`, false);
  const [url, setUrl] = usePersistentBrowserSetting<string>(`${settingKey}.url`, "");
  const [messageEnabled, setMessageEnabled] = usePersistentBrowserSetting<boolean>(`${settingKey}.messageEnabled`, false);
  const [message, setMessage] = usePersistentBrowserSetting<string>(`${settingKey}.message`, "");
  const [onlyAuthors, setOnlyAuthors] = usePersistentBrowserSetting<boolean>(
    `${settingKey}.onlyAuthors`,
    false,
  );
  const sourceVideoKey = `reply-${source.key}` as GoogleChromeVideoSource;
  const [videoEnabled, setVideoEnabled] = usePersistentBrowserSetting<boolean>(`${settingKey}.videoEnabled`, false);
  const enabledId = `chrome-reply-${source.key}-enabled`;

  return (
    <PersistedSourceSection
      sourceKey={`reply-${source.key}`}
      label={source.label}
      enabledControl={
        <div className="flex items-center gap-3">
          <Checkbox id={enabledId} checked={enabled} onCheckedChange={value => setEnabled(value === true)} />
          <label htmlFor={enabledId} className="text-sm">{source.label}</label>
        </div>
      }
      targetUrl={
        <Input
          type="url"
          value={url}
          onChange={event => setUrl(event.target.value)}
          placeholder={source.placeholder}
          disabled={!enabled}
          aria-label={`${source.label} reply source URL`}
          className="min-w-0 w-full"
        />
      }
    >
      <GoogleChromeSourceMessageField
        id={`chrome-reply-${source.key}-message`}
        sourceName={source.label}
        enabled={messageEnabled}
        onEnabledChange={setMessageEnabled}
        value={message}
        onValueChange={setMessage}
        messageLabel="Message to Reply"
        narrowInput={source.key === "groupPosts"}
        videoControl={
          <GoogleChromeSourceVideoAttachment
            sourceKey={sourceVideoKey}
            sourceName={`Reply to Comments ${source.label}`}
            savedVideo={savedVideos[sourceVideoKey] ?? null}
            enabled={videoEnabled}
            adjacentControl={source.key === "groupPosts" ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <Checkbox
                  id="chrome-reply-group-posts-only-authors"
                  checked={onlyAuthors}
                  onCheckedChange={value => setOnlyAuthors(value === true)}
                  aria-label="Only Authors"
                />
                <label
                  htmlFor="chrome-reply-group-posts-only-authors"
                  className="whitespace-nowrap text-xs"
                >
                  Only Authors
                </label>
              </div>
            ) : undefined}
            onEnabledChange={setVideoEnabled}
            onSavedVideoChange={onSavedVideoChange}
            disabled={videoControlsDisabled}
          />
        }
      />
    </PersistedSourceSection>
  );
}

export function GoogleChromeController() {
  const { toast } = useToast();
  const isDesktopApp = typeof (window as any).electronAPI?.openBrowserWindow === "function";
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
  const [groupPostsUrlEnabled, setGroupPostsUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.groupPostsUrlEnabled", false);
  const [groupPostsUrl, setGroupPostsUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.groupPostsUrl", "");
  const [searchUrlEnabled, setSearchUrlEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.searchUrlEnabled", false);
  const [searchUrl, setSearchUrl] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.searchUrl", DEFAULT_GOOGLE_CHROME_SEARCH_URL);
  const legacyDmMessage = getLegacyGoogleChromeDmMessage();
  const legacyDmMessageEnabled = getLegacyGoogleChromeDmMessageEnabled();
  const [followersMessageEnabled, setFollowersMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("followers", "enabled"), legacyDmMessageEnabled,
  );
  const [followersMessage, setFollowersMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("followers", "text"), legacyDmMessage,
  );
  const [likesMessageEnabled, setLikesMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("likes", "enabled"), legacyDmMessageEnabled,
  );
  const [likesMessage, setLikesMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("likes", "text"), legacyDmMessage,
  );
  const [groupMembersMessageEnabled, setGroupMembersMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("groupMembers", "enabled"), legacyDmMessageEnabled,
  );
  const [groupMembersMessage, setGroupMembersMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("groupMembers", "text"), legacyDmMessage,
  );
  const [groupPostsMessageEnabled, setGroupPostsMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("groupPosts", "enabled"), legacyDmMessageEnabled,
  );
  const [groupPostsMessage, setGroupPostsMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("groupPosts", "text"), legacyDmMessage,
  );
  const [searchMessageEnabled, setSearchMessageEnabled] = usePersistentBrowserSetting<boolean>(
    googleChromeDmSourceMessageKey("search", "enabled"), legacyDmMessageEnabled,
  );
  const [searchMessage, setSearchMessage] = usePersistentBrowserSetting<string>(
    googleChromeDmSourceMessageKey("search", "text"), legacyDmMessage,
  );
  const [skipAlreadyMessaged, setSkipAlreadyMessaged] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.skipAlreadyMessaged", false);
  const [skipAlreadyReplied, setSkipAlreadyReplied] = usePersistentBrowserSetting<boolean>("aura.googleChrome.replyToComments.skipAlreadyReplied", true);
  const [refreshEachExecution, setRefreshEachExecution] = usePersistentBrowserSetting<boolean>(
    "aura.googleChrome.replyToComments.refreshEachExecution",
    false,
  );
  const [continueWhereLeftOff, setContinueWhereLeftOff] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.continueWhereLeftOff", false);
  const [girlsOnly, setGirlsOnly] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.girlsOnly", false);
  const [intervalMin, setIntervalMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.intervalMin", "3", true);
  const [intervalMax, setIntervalMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.intervalMax", "5", true);
  const [amountMin, setAmountMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.amountMin", "");
  const [amountMax, setAmountMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.amountMax", "");
  const [delayMin, setDelayMin] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.delayMinSeconds", "30");
  const [delayMax, setDelayMax] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.delayMaxSeconds", "60");
  const [followersVideoEnabled, setFollowersVideoEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.sources.followers.videoEnabled", false);
  const [likesVideoEnabled, setLikesVideoEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.sources.likes.videoEnabled", false);
  const [groupMembersVideoEnabled, setGroupMembersVideoEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.sources.groupMembers.videoEnabled", false);
  const [groupPostsVideoEnabled, setGroupPostsVideoEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.sources.groupPosts.videoEnabled", false);
  const [searchVideoEnabled, setSearchVideoEnabled] = usePersistentBrowserSetting<boolean>("aura.googleChrome.sendDms.sources.search.videoEnabled", false);
  const [progress, setProgress] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.progress", "");
  const [replyProgress, setReplyProgress] = usePersistentBrowserSetting<string>("aura.googleChrome.replyToComments.progress", "");
  const [nextRunAt, setNextRunAt] = usePersistentBrowserSetting<string>("aura.googleChrome.sendDms.nextRunAt", "");
  const [savedVideos, setSavedVideos] = useState<SavedVideos>({});

  const runLock = useRef(false);
  const debugScrollRef = useRef<HTMLDivElement>(null);
  const inspectorOutputRef = useRef<HTMLTextAreaElement>(null);
  const settingsRef = useRef<HTMLElement>(null);
  const scheduledRunTime = Number(nextRunAt);
  const hasScheduledRun = Number.isFinite(scheduledRunTime) && scheduledRunTime > 0;
  const chromeRunActive = running || serverRunActive;
  const revealSettings = useCallback(() => {
    const settings = settingsRef.current;
    if (!settings) return;
    settings.scrollIntoView({ behavior: "smooth", block: "start" });
    settings.focus({ preventScroll: true });
  }, []);

  const updateSavedVideo = useCallback((sourceKey: GoogleChromeVideoSource, video: SavedVideo | null) => {
    setSavedVideos(current => {
      const next = { ...current };
      if (video) next[sourceKey] = video;
      else delete next[sourceKey];
      return next;
    });
  }, []);

  const refreshSavedVideos = useCallback(async () => {
    const results = await Promise.all(GOOGLE_CHROME_VIDEO_SOURCE_KEYS.map(async sourceKey => {
      try {
        const response = await fetch(
          `/api/browser/${PROFILE_ID}/send-dms/video?sourceKey=${encodeURIComponent(sourceKey)}`,
          { cache: "no-store" },
        );
        const data = await response.json().catch(() => null);
        if (!response.ok || data?.ok !== true) return null;
        const video = data.available && typeof data.fileName === "string" && Number.isFinite(data.sizeBytes)
          ? { fileName: data.fileName, sizeBytes: data.sizeBytes as number }
          : null;
        return [sourceKey, video] as const;
      } catch {
        return null;
      }
    }));
    setSavedVideos(current => {
      const next = { ...current };
      for (const entry of results) {
        if (!entry) continue;
        const [sourceKey, video] = entry;
        if (video) next[sourceKey] = video;
        else delete next[sourceKey];
      }
      return next;
    });
  }, []);

  useEffect(() => {
    void refreshSavedVideos();
    window.addEventListener("focus", refreshSavedVideos);
    return () => window.removeEventListener("focus", refreshSavedVideos);
  }, [refreshSavedVideos]);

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
        if (mounted) {
          setServerRunActive(result.active);
          setNextRunAt(Number.isFinite(result.scheduledAt) && result.scheduledAt > 0
            ? String(result.scheduledAt)
            : "");
          if (result.progress && typeof result.progress.url === "string") {
            setProgress(JSON.stringify(result.progress));
          }
          if (result.replyProgress && typeof result.replyProgress.sourceSignature === "string") {
            setReplyProgress(JSON.stringify(result.replyProgress));
          }
        }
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
  }, [setNextRunAt, setProgress]);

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

  const run = useCallback(async (includeReply = false) => {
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
      type: GoogleChromeDmSourceType;
      name: string;
      value: string;
      messageEnabled: boolean;
      message: string;
      videoEnabled: boolean;
      savedVideo: SavedVideo | null;
    }> = [
      ...(urlEnabled ? [{
        type: "followers" as const, name: "Followers", value: url,
        messageEnabled: followersMessageEnabled, message: followersMessage,
        videoEnabled: followersVideoEnabled, savedVideo: savedVideos.followers ?? null,
      }] : []),
      ...(likesUrlEnabled ? [{
        type: "likes" as const, name: "Likes", value: likesUrl,
        messageEnabled: likesMessageEnabled, message: likesMessage,
        videoEnabled: likesVideoEnabled, savedVideo: savedVideos.likes ?? null,
      }] : []),
      ...(groupMembersUrlEnabled
        ? [{
          type: "groupMembers" as const, name: "Group Members", value: groupMembersUrl,
          messageEnabled: groupMembersMessageEnabled, message: groupMembersMessage,
          videoEnabled: groupMembersVideoEnabled, savedVideo: savedVideos.groupMembers ?? null,
        }]
        : []),
      ...(groupPostsUrlEnabled
        ? [{
          type: "groupPosts" as const, name: "Group Posts", value: groupPostsUrl,
          messageEnabled: groupPostsMessageEnabled, message: groupPostsMessage,
          videoEnabled: groupPostsVideoEnabled, savedVideo: savedVideos.groupPosts ?? null,
        }]
        : []),
      ...(searchUrlEnabled ? [{
        type: "search" as const, name: "Search", value: searchUrl,
        messageEnabled: searchMessageEnabled, message: searchMessage,
        videoEnabled: searchVideoEnabled, savedVideo: savedVideos.search ?? null,
      }] : []),
    ];
    if (!enabledSources.length) {
      await writeDebugLog("Run blocked: no source is enabled.", "fail");
      toast({ title: "Enable a source in Settings", variant: "destructive" });
      revealSettings();
      return;
    }
    if (enabledSources.some(source => !source.value.trim())) {
      await writeDebugLog("Run blocked: an enabled source has an empty URL.", "fail");
      toast({ title: "Enter a URL for each enabled source", variant: "destructive" });
      revealSettings();
      return;
    }
    if (enabledSources.some(source => source.videoEnabled && !source.savedVideo)) {
      await writeDebugLog("Run blocked: an enabled source video has not been saved.", "fail");
      toast({ title: "Choose a video for each enabled source attachment", variant: "destructive" });
      revealSettings();
      return;
    }
    if (enabledSources.some(source =>
      (!source.messageEnabled || !source.message.trim()) && !(source.videoEnabled && source.savedVideo),
    )) {
      await writeDebugLog("Run blocked: at least one enabled source has no message configured.", "fail");
      toast({
        title: "Enter a message or attach a video for each enabled source",
        variant: "destructive",
      });
      revealSettings();
      return;
    }
    const selectedSource = enabledSources[Math.floor(Math.random() * enabledSources.length)];
    const selectedUrl = selectedSource.value.trim();

    let target: URL;
    try {
      target = new URL(/^https?:\/\//i.test(selectedUrl) ? selectedUrl : `https://${selectedUrl}`);
      if (!["http:", "https:"].includes(target.protocol)) throw new Error("Unsupported URL");
    } catch {
      await writeDebugLog("Run blocked: the configured page URL is invalid.", "fail");
      toast({ title: "Enter a valid page URL in Settings", variant: "destructive" });
      revealSettings();
      return;
    }

    const delayMinSeconds = Number(delayMin);
    const delayMaxSeconds = Number(delayMax);
    if (!delayMin.trim() || !delayMax.trim() || !Number.isFinite(delayMinSeconds) ||
      !Number.isFinite(delayMaxSeconds) || delayMinSeconds < 0 || delayMaxSeconds < delayMinSeconds) {
      await writeDebugLog("Run blocked: the minimum/maximum message delay range is invalid.", "fail");
      toast({ title: "Enter a valid message delay range in Settings", variant: "destructive" });
      revealSettings();
      return;
    }

    const minAmount = parsePositive(amountMin);
    const maxAmount = parsePositive(amountMax);
    if (minAmount === null || maxAmount === null || maxAmount < minAmount) {
      await writeDebugLog("Run blocked: the minimum/maximum message amount is invalid.", "fail");
      toast({ title: "Enter a valid message amount range in Settings", variant: "destructive" });
      revealSettings();
      return;
    }

    const minInterval = parsePositive(intervalMin);
    const maxInterval = parsePositive(intervalMax);
    if (minInterval === null || maxInterval === null || maxInterval < minInterval) {
      await writeDebugLog("Run blocked: the minimum/maximum run interval is invalid.", "fail");
      toast({ title: "Enter a valid run interval in Settings", variant: "destructive" });
      revealSettings();
      return;
    }

    const messageOptions = googleChromeDmMessagesForSource(
      selectedSource.messageEnabled,
      selectedSource.message,
    );
    if (!messageOptions.length && !selectedSource.videoEnabled) {
      await writeDebugLog("Run blocked: no caption is enabled and video attachment is off.", "fail");
      toast({
        title: `Enter a message for ${selectedSource.name} or enable its video`,
        variant: "destructive",
      });
      revealSettings();
      return;
    }
    await writeDebugLog(
      `Run settings for ${selectedSource.name}: video attachment enabled=${selectedSource.videoEnabled}; source video available=${!!selectedSource.savedVideo}.`,
      "step",
    );

    let savedProgress: {
      url?: string; sourceType?: string; cursor?: number; messagedUrls?: string[]; processedUrls?: string[]; scrollPasses?: number;
    } = {};
    try { savedProgress = JSON.parse(progress || "{}"); } catch {}
    const sameTarget = savedProgress.url === target.href &&
      (savedProgress.sourceType === selectedSource.type ||
        (savedProgress.sourceType === undefined && selectedSource.type === "followers"));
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
    const replySources = includeReply ? getConfiguredGoogleChromeReplySources() : [];
    if (includeReply && !replySources.length) {
      toast({ title: "Enable a Reply to Comments source", variant: "destructive" });
      revealSettings();
      return;
    }
    if (replySources.some(source => !source.url)) {
      toast({ title: "Enter a URL for each enabled Reply source", variant: "destructive" });
      revealSettings();
      return;
    }
    if (replySources.some(source => source.messages.length === 0)) {
      toast({ title: "Enter a Message to Reply for each enabled source", variant: "destructive" });
      revealSettings();
      return;
    }
    let replyTask: Record<string, unknown> | null = null;
    if (replySources.length) {
      let savedReplyProgress: {
        sourceSignature?: string;
        nextIndex?: number;
        processedUrls?: unknown;
      } = {};
      try { savedReplyProgress = JSON.parse(replyProgress || "{}"); } catch {}
      const sourceSignature = JSON.stringify(
        replySources.map(source => [
          source.type,
          source.url,
          ...(source.onlyAuthors ? [true] : []),
        ]),
      );
      const continueReply = !refreshEachExecution && continueWhereLeftOff &&
        savedReplyProgress.sourceSignature === sourceSignature;
      const replyProcessedUrls = continueReply && Array.isArray(savedReplyProgress.processedUrls)
        ? savedReplyProgress.processedUrls.filter((value): value is string => typeof value === "string").slice(-5000)
        : [];
      replyTask = {
        toolType: "reply-comments",
        sources: replySources,
        amount,
        amountMin: minAmount,
        amountMax: maxAmount,
        delayMinSeconds,
        delayMaxSeconds,
        skipAlreadyReplied,
        skipAlreadyMessaged,
        refreshEachExecution,
        alreadyMessagedUrls,
        continueWhereLeftOff: !refreshEachExecution && continueWhereLeftOff,
        processedUrls: replyProcessedUrls,
        startIndex: continueReply && Number.isFinite(savedReplyProgress.nextIndex)
          ? Math.max(0, Math.floor(Number(savedReplyProgress.nextIndex)))
          : 0,
        girlsOnly,
      };
    }

    runLock.current = true;
    setRunning(true);
    setNextRunAt("");
    await writeDebugLog(`Selected ${selectedSource.name} source for this run.`, "step");

    try {
      const dmTask: Record<string, unknown> = {
        toolType: "send-dms",
        url: target.href,
        sourceType: selectedSource.type,
        messages: messageOptions,
        attachVideo: selectedSource.videoEnabled,
        amount,
        amountMin: minAmount,
        amountMax: maxAmount,
        delayMinSeconds,
        delayMaxSeconds,
        skipAlreadyMessaged,
        continueWhereLeftOff,
        alreadyMessagedUrls,
        processedUrls,
        startIndex,
        startScrollPasses,
        girlsOnly,
      };
      const requestBody = replyTask
        ? {
          toolType: "universal",
          tasks: [dmTask, replyTask],
          scheduleEnabled: true,
          scheduleMinMinutes: minInterval,
          scheduleMaxMinutes: maxInterval,
        }
        : {
          ...dmTask,
          scheduleEnabled: true,
          scheduleMinMinutes: minInterval,
          scheduleMaxMinutes: maxInterval,
        };
      const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) throw new Error(data.error ?? `Send DMs failed (${response.status})`);

      const universalTasks = Array.isArray(data.taskResults) ? data.taskResults : [];
      const dmRunResult = replyTask
        ? universalTasks.find((task: any) => task?.toolType === "send-dms" && task?.ok === true)?.result
        : data;
      const replyRunResult = replyTask
        ? universalTasks.find((task: any) => task?.toolType === "reply-comments" && task?.ok === true)?.result
        : null;
      const sentUrls = Array.isArray(dmRunResult?.sentUrls)
        ? dmRunResult.sentUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      const processedThisRun = Array.isArray(dmRunResult?.processedUrls)
        ? dmRunResult.processedUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      if (dmRunResult) {
        setProgress(JSON.stringify({
          url: target.href,
          sourceType: selectedSource.type,
          cursor: Number.isFinite(dmRunResult.nextIndex) ? Math.max(0, dmRunResult.nextIndex) : 0,
          messagedUrls: [...new Set([...alreadyMessagedUrls, ...sentUrls])].slice(-5000),
          processedUrls: [...new Set([...(continuing ? processedUrls : []), ...processedThisRun])].slice(-5000),
          scrollPasses: Number.isFinite(dmRunResult.scrollPasses)
            ? Math.max(0, dmRunResult.scrollPasses)
            : startScrollPasses,
        }));
      }
      if (replyRunResult && replyTask) {
        const replySourcesSignature = JSON.stringify(
          replySources.map(source => [
            source.type,
            source.url,
            ...(source.onlyAuthors ? [true] : []),
          ]),
        );
        const replyProcessed = Array.isArray(replyTask.processedUrls)
          ? replyTask.processedUrls.filter((value): value is string => typeof value === "string")
          : [];
        const replyProcessedThisRun = Array.isArray(replyRunResult.processedUrls)
          ? replyRunResult.processedUrls.filter((value: unknown): value is string => typeof value === "string")
          : [];
        setReplyProgress(JSON.stringify({
          sourceSignature: replySourcesSignature,
          nextIndex: Number.isFinite(replyRunResult.nextIndex) ? Math.max(0, replyRunResult.nextIndex) : 0,
          processedUrls: [...new Set([...replyProcessed, ...replyProcessedThisRun])].slice(-5000),
        }));
      }
      if (replyTask) {
        const failedTasks = universalTasks.filter((task: any) => task?.ok !== true);
        if (failedTasks.length) {
          const failures = failedTasks
            .map((task: any) => String(task?.error ?? "Selected tool failed"))
            .join("; ");
          toast({ title: "Some selected tools failed", description: failures, variant: "destructive" });
        } else if (replyRunResult) {
          const resultType = replySources.some(source => source.onlyAuthors)
            ? "top-level post comments"
            : "comment replies";
          toast({ title: `Confirmed ${Number(replyRunResult.sent) || 0} ${resultType}` });
        }
      } else if (typeof data.notice === "string" && data.notice) {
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
    }
  }, [
    amountMax, amountMin, continueWhereLeftOff, delayMax, delayMin, girlsOnly, groupMembersUrl, groupMembersUrlEnabled,
    groupPostsUrl, groupPostsUrlEnabled,
    searchUrl, searchUrlEnabled,
    likesUrl, likesUrlEnabled,
    intervalMax, intervalMin, isDesktopApp, progress,
    refreshEachExecution, replyProgress, setNextRunAt, setProgress, setReplyProgress,
    skipAlreadyMessaged, skipAlreadyReplied,
    savedVideos, toast, url, urlEnabled, writeDebugLog,
    followersMessage, followersMessageEnabled, groupMembersMessage, groupMembersMessageEnabled,
    groupPostsMessage, groupPostsMessageEnabled, likesMessage, likesMessageEnabled,
    searchMessage, searchMessageEnabled,
    followersVideoEnabled, likesVideoEnabled, groupMembersVideoEnabled, groupPostsVideoEnabled, searchVideoEnabled,
    revealSettings,
  ]);

  const runReplyComments = useCallback(async () => {
    if (runLock.current || chromeRunActive || hasScheduledRun) return;
    await writeDebugLog("Play pressed for Reply to Comments; checking enabled sources.", "step");
    if (!isDesktopApp) {
      toast({
        title: "Open Aura Farming desktop app",
        description: "A web preview cannot open a browser window on your computer.",
        variant: "destructive",
      });
      return;
    }
    const configured = getConfiguredGoogleChromeReplySources();
    if (!configured.length) {
      toast({ title: "Enable a Reply to Comments source", variant: "destructive" });
      revealSettings();
      return;
    }
    if (configured.some(source => !source.url)) {
      toast({ title: "Enter a URL for each enabled Reply source", variant: "destructive" });
      revealSettings();
      return;
    }
    if (configured.some(source => source.messages.length === 0)) {
      toast({ title: "Enter a Message to Reply for each enabled source", variant: "destructive" });
      revealSettings();
      return;
    }
    const minAmount = parsePositive(amountMin);
    const maxAmount = parsePositive(amountMax);
    if (minAmount === null || maxAmount === null || maxAmount < minAmount) {
      toast({ title: "Enter a valid successful items per run range", variant: "destructive" });
      revealSettings();
      return;
    }
    const minDelay = Number(delayMin);
    const maxDelay = Number(delayMax);
    if (!delayMin.trim() || !delayMax.trim() || !Number.isFinite(minDelay) ||
      !Number.isFinite(maxDelay) || minDelay < 0 || maxDelay < minDelay) {
      toast({ title: "Enter a valid message delay range", variant: "destructive" });
      revealSettings();
      return;
    }
    const minInterval = parsePositive(intervalMin);
    const maxInterval = parsePositive(intervalMax);
    if (minInterval === null || maxInterval === null || maxInterval < minInterval) {
      toast({ title: "Enter a valid repeated-run interval", variant: "destructive" });
      revealSettings();
      return;
    }
    let dmProgress: { messagedUrls?: unknown } = {};
    try { dmProgress = JSON.parse(progress || "{}"); } catch {}
    const alreadyMessagedUrls = skipAlreadyMessaged && Array.isArray(dmProgress.messagedUrls)
      ? dmProgress.messagedUrls.filter((value): value is string => typeof value === "string").slice(-5000)
      : [];
    const sourceSignature = JSON.stringify(
      configured.map(source => [
        source.type,
        source.url,
        ...(source.onlyAuthors ? [true] : []),
      ]),
    );
    let savedReplyProgress: {
      sourceSignature?: string;
      nextIndex?: number;
      processedUrls?: unknown;
    } = {};
    try { savedReplyProgress = JSON.parse(replyProgress || "{}"); } catch {}
    const continuing = !refreshEachExecution && continueWhereLeftOff &&
      savedReplyProgress.sourceSignature === sourceSignature;
    const processedUrls = continuing && Array.isArray(savedReplyProgress.processedUrls)
      ? savedReplyProgress.processedUrls.filter((value): value is string => typeof value === "string").slice(-5000)
      : [];
    const amount = Math.floor(minAmount + Math.random() * (maxAmount - minAmount + 1));

    runLock.current = true;
    setRunning(true);
    setNextRunAt("");
    try {
      const response = await fetch(`/api/browser/${PROFILE_ID}/send-dms/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toolType: "reply-comments",
          sources: configured,
          amount,
          amountMin: minAmount,
          amountMax: maxAmount,
          delayMinSeconds: minDelay,
          delayMaxSeconds: maxDelay,
          skipAlreadyReplied,
          skipAlreadyMessaged,
          refreshEachExecution,
          alreadyMessagedUrls,
          continueWhereLeftOff: !refreshEachExecution && continueWhereLeftOff,
          processedUrls,
          startIndex: continuing && Number.isFinite(savedReplyProgress.nextIndex)
            ? Math.max(0, Math.floor(Number(savedReplyProgress.nextIndex)))
            : 0,
          girlsOnly,
          scheduleEnabled: refreshEachExecution,
          scheduleMinMinutes: minInterval,
          scheduleMaxMinutes: maxInterval,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok !== true) {
        throw new Error(data.error ?? `Reply to Comments failed (${response.status})`);
      }
      const processedThisRun = Array.isArray(data.processedUrls)
        ? data.processedUrls.filter((value: unknown): value is string => typeof value === "string")
        : [];
      setReplyProgress(JSON.stringify({
        sourceSignature,
        nextIndex: Number.isFinite(data.nextIndex) ? Math.max(0, data.nextIndex) : 0,
        processedUrls: [...new Set([...processedUrls, ...processedThisRun])].slice(-5000),
      }));
      if (typeof data.notice === "string" && data.notice) {
        toast({ title: "Reply to Comments", description: data.notice });
      } else {
        const resultType = configured.some(source => source.onlyAuthors)
          ? "top-level post comments"
          : "comment replies";
        toast({ title: `Confirmed ${Number(data.sent) || 0} ${resultType}` });
      }
    } catch (error: any) {
      const message = String(error?.message ?? "Reply to Comments failed.");
      await writeDebugLog(`Reply to Comments run request failed: ${message}`, "error");
      toast({ title: "Reply to Comments failed", description: message, variant: "destructive" });
    } finally {
      runLock.current = false;
      setRunning(false);
    }
  }, [
    amountMax, amountMin, chromeRunActive, continueWhereLeftOff, delayMax, delayMin, girlsOnly,
    hasScheduledRun, intervalMax, intervalMin, isDesktopApp, progress, replyProgress,
    refreshEachExecution, setNextRunAt, setReplyProgress, setRunning,
    skipAlreadyMessaged, skipAlreadyReplied,
    toast, writeDebugLog, revealSettings,
  ]);

  const runSelected = useCallback(async () => {
    const hasReplySources = getConfiguredGoogleChromeReplySources().length > 0;
    const hasDmSources = urlEnabled || likesUrlEnabled || groupMembersUrlEnabled ||
      groupPostsUrlEnabled || searchUrlEnabled;
    if (hasReplySources && hasDmSources) {
      await run(true);
    } else if (hasReplySources) {
      await runReplyComments();
    } else {
      await run();
    }
  }, [
    groupMembersUrlEnabled, groupPostsUrlEnabled, likesUrlEnabled, run, runReplyComments,
    searchUrlEnabled, urlEnabled,
  ]);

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
    setNextRunAt("");
    if (!runLock.current) setRunning(false);
    try {
      await fetch(`/api/browser/${PROFILE_ID}/send-dms/stop`, { method: "POST" });
    } catch {}
  }, [setNextRunAt]);

  useEffect(() => {
    if (!isDesktopApp) return;
    const minMinutes = parsePositive(intervalMin);
    const maxMinutes = parsePositive(intervalMax);
    const hasSendDmSources = urlEnabled || likesUrlEnabled || groupMembersUrlEnabled ||
      groupPostsUrlEnabled || searchUrlEnabled;
    const enabled = minMinutes !== null && maxMinutes !== null && maxMinutes >= minMinutes &&
      (hasSendDmSources || refreshEachExecution);
    fetch(`/api/browser/${PROFILE_ID}/send-dms/schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled,
        refreshEachExecution,
        minMinutes: enabled ? minMinutes : undefined,
        maxMinutes: enabled ? maxMinutes : undefined,
      }),
    }).catch(() => {});
  }, [
    intervalMax, intervalMin, isDesktopApp, likesUrlEnabled, groupMembersUrlEnabled,
    groupPostsUrlEnabled, refreshEachExecution, searchUrlEnabled, urlEnabled,
  ]);

  const CheckRow = ({ id, checked, onCheckedChange, children, disabled = false }: {
    id: string;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    children: React.ReactNode;
    disabled?: boolean;
  }) => (
    <div className="flex items-center gap-3">
      <Checkbox id={id} data-testid={id} checked={checked} onCheckedChange={value => onCheckedChange(value === true)} disabled={disabled} />
      <label htmlFor={id} className={`text-sm ${disabled ? "text-muted-foreground" : ""}`}>{children}</label>
    </div>
  );

  return (
    <div className="relative min-h-full w-full px-3 pb-10 pt-6 sm:px-6">
      <header className="mb-4 flex flex-col items-center gap-3 text-center">
        <h1 className="flex items-center justify-center gap-3 text-3xl font-semibold leading-tight sm:text-4xl">
          Facebook Outreach
          <SiFacebook className="h-7 w-7 text-[#1877F2] sm:h-8 sm:w-8" aria-hidden="true" />
        </h1>
      </header>
      <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3" role="group" aria-label="Google Chrome controls">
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
          className={`h-14 w-14 text-green-600 ${chromeRunActive || hasScheduledRun ? "opacity-40" : ""}`}
          onClick={() => void runSelected()}
          disabled={!runStatusLoaded || chromeRunActive || hasScheduledRun || !isDesktopApp}
          title={!runStatusLoaded
            ? "Checking Google Chrome run status"
            : !isDesktopApp
            ? "Open the Aura Farming desktop app to launch Google Chrome"
            : chromeRunActive
              ? "A Google Chrome run is already active"
            : hasScheduledRun
              ? `Next run scheduled for ${new Date(scheduledRunTime).toLocaleTimeString()}`
              : "Run selected tools"}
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
          className="mt-2 text-center text-xs text-muted-foreground"
          role="status"
        >
          Next run scheduled for {new Date(scheduledRunTime).toLocaleTimeString()}. Press Stop to cancel.
        </p>
      )}

      <section
        ref={settingsRef}
        id="google-chrome-inline-settings"
        tabIndex={-1}
        aria-label="Facebook Outreach settings"
        className="mx-auto mt-8 w-full max-w-5xl scroll-mt-5 space-y-7 rounded-lg border bg-card p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-6"
      >
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              <div className="min-w-0 space-y-3">
                <p className="text-sm font-medium">Schedule repeated runs</p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Input type="number" min="1" value={intervalMin} onChange={event => setIntervalMin(event.target.value)} placeholder="Min" aria-label="Minimum minutes between runs" className="min-w-0 flex-1" />
                    <span aria-hidden="true" className="text-sm text-muted-foreground whitespace-nowrap">mins</span>
                  </div>
                  <div className="flex min-w-0 items-center gap-2">
                    <Input type="number" min="1" value={intervalMax} onChange={event => setIntervalMax(event.target.value)} placeholder="Max" aria-label="Maximum minutes between runs" className="min-w-0 flex-1" />
                    <span aria-hidden="true" className="text-sm text-muted-foreground whitespace-nowrap">mins</span>
                  </div>
                </div>
              </div>
              <div className="min-w-0 space-y-3">
                <p className="text-sm font-medium">Successful items per run</p>
                <div className="grid grid-cols-2 gap-2">
                  <Input type="number" min="1" value={amountMin} onChange={event => setAmountMin(event.target.value)} placeholder="Min" aria-label="Minimum successful items per run" className="min-w-0 w-full" />
                  <Input type="number" min="1" value={amountMax} onChange={event => setAmountMax(event.target.value)} placeholder="Max" aria-label="Maximum successful items per run" className="min-w-0 w-full" />
                </div>
              </div>
              <div className="min-w-0 space-y-3">
                <p className="text-sm font-medium">Message delay</p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center gap-2">
                      <Input id="chrome-dm-delay-min" aria-label="Minimum delay in seconds" type="number" min="0" step="any" value={delayMin} onChange={event => setDelayMin(event.target.value)} className="min-w-0 w-full" />
                      <span aria-hidden="true" className="text-sm text-muted-foreground">s</span>
                    </div>
                  </div>
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center gap-2">
                      <Input id="chrome-dm-delay-max" aria-label="Maximum delay in seconds" type="number" min="0" step="any" value={delayMax} onChange={event => setDelayMax(event.target.value)} className="min-w-0 w-full" />
                      <span aria-hidden="true" className="text-sm text-muted-foreground">s</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <CheckRow id="chrome-dm-skip-existing" checked={skipAlreadyMessaged} onCheckedChange={setSkipAlreadyMessaged}>
                Skip already messaged users
              </CheckRow>
              <CheckRow id="chrome-dm-continue" checked={continueWhereLeftOff} onCheckedChange={setContinueWhereLeftOff}>
                Continue where I left off
              </CheckRow>
              <CheckRow id="chrome-dm-girls-only" checked={girlsOnly} onCheckedChange={setGirlsOnly}>
                Girls Only
              </CheckRow>
              <CheckRow id="chrome-reply-skip-existing" checked={skipAlreadyReplied} onCheckedChange={setSkipAlreadyReplied}>
                Skip already replied users
              </CheckRow>
              <CheckRow
                id="chrome-reply-refresh-each-execution"
                checked={refreshEachExecution}
                onCheckedChange={setRefreshEachExecution}
              >
                Refresh Each Execution
              </CheckRow>
            </div>
            <PersistedSettingsGroup
              storageKey="replyToComments"
              title="Reply to Comments"
              titleIcon={<MessageSquareReply aria-hidden="true" className="h-5 w-5" />}
            >
              <h4 className="mt-4 text-sm font-medium">Source</h4>
              <div className="space-y-2">
                {GOOGLE_CHROME_REPLY_SOURCES.map(source => (
                  <GoogleChromeReplySourceSettings
                    key={source.key}
                    source={source}
                    savedVideos={savedVideos}
                    onSavedVideoChange={updateSavedVideo}
                    videoControlsDisabled={chromeRunActive || hasScheduledRun}
                  />
                ))}
              </div>
            </PersistedSettingsGroup>
            <PersistedSettingsGroup
              storageKey="sendDms"
              title="Send DMs"
              titleIcon={<Send aria-hidden="true" className="h-5 w-5" />}
            >
              <h4 className="text-sm font-medium">Source</h4>
              <div className="space-y-2">
                <PersistedSourceSection
                  sourceKey="followers"
                  label="Followers"
                  enabledControl={
                    <CheckRow id="chrome-dm-url-enabled" checked={urlEnabled} onCheckedChange={setUrlEnabled}>
                      Followers
                    </CheckRow>
                  }
                  targetUrl={
                    <Input
                      type="url"
                      value={url}
                      onChange={event => setUrl(event.target.value)}
                      placeholder="https://www.facebook.com/…"
                      disabled={!urlEnabled}
                      aria-label="Followers URL"
                      className="min-w-0 w-full"
                    />
                  }
                >
                  <GoogleChromeSourceMessageField
                    id="chrome-dm-followers-message"
                    sourceName="Followers"
                    enabled={followersMessageEnabled}
                    onEnabledChange={setFollowersMessageEnabled}
                    value={followersMessage}
                    onValueChange={setFollowersMessage}
                    videoControl={
                      <GoogleChromeSourceVideoAttachment
                        sourceKey="followers"
                        sourceName="Send DMs Followers"
                        savedVideo={savedVideos.followers ?? null}
                        enabled={followersVideoEnabled}
                        onEnabledChange={setFollowersVideoEnabled}
                        onSavedVideoChange={updateSavedVideo}
                        disabled={chromeRunActive || hasScheduledRun}
                      />
                    }
                  />
                </PersistedSourceSection>
                <PersistedSourceSection
                  sourceKey="likes"
                  label="Likes"
                  enabledControl={
                    <CheckRow id="chrome-dm-likes-url-enabled" checked={likesUrlEnabled} onCheckedChange={setLikesUrlEnabled}>
                      Likes
                    </CheckRow>
                  }
                  targetUrl={
                    <Input
                      type="url"
                      value={likesUrl}
                      onChange={event => setLikesUrl(event.target.value)}
                      placeholder="https://www.facebook.com/…"
                      disabled={!likesUrlEnabled}
                      aria-label="Likes URL"
                      className="min-w-0 w-full"
                    />
                  }
                >
                  <GoogleChromeSourceMessageField
                    id="chrome-dm-likes-message"
                    sourceName="Likes"
                    enabled={likesMessageEnabled}
                    onEnabledChange={setLikesMessageEnabled}
                    value={likesMessage}
                    onValueChange={setLikesMessage}
                    videoControl={
                      <GoogleChromeSourceVideoAttachment
                        sourceKey="likes"
                        sourceName="Send DMs Likes"
                        savedVideo={savedVideos.likes ?? null}
                        enabled={likesVideoEnabled}
                        onEnabledChange={setLikesVideoEnabled}
                        onSavedVideoChange={updateSavedVideo}
                        disabled={chromeRunActive || hasScheduledRun}
                      />
                    }
                  />
                </PersistedSourceSection>
                <PersistedSourceSection
                  sourceKey="group-members"
                  label="Group Members"
                  enabledControl={
                    <CheckRow
                      id="chrome-dm-group-members-url-enabled"
                      checked={groupMembersUrlEnabled}
                      onCheckedChange={setGroupMembersUrlEnabled}
                    >
                      Group Members
                    </CheckRow>
                  }
                  targetUrl={
                    <Input
                      type="url"
                      value={groupMembersUrl}
                      onChange={event => setGroupMembersUrl(event.target.value)}
                      placeholder="https://www.facebook.com/groups/…/members"
                      disabled={!groupMembersUrlEnabled}
                      aria-label="Group Members URL"
                      className="min-w-0 w-full"
                    />
                  }
                >
                  <p className="text-xs text-muted-foreground">
                    Scans only users under the “New to the group” heading.
                  </p>
                  <GoogleChromeSourceMessageField
                    id="chrome-dm-group-members-message"
                    sourceName="Group Members"
                    enabled={groupMembersMessageEnabled}
                    onEnabledChange={setGroupMembersMessageEnabled}
                    value={groupMembersMessage}
                    onValueChange={setGroupMembersMessage}
                    videoControl={
                      <GoogleChromeSourceVideoAttachment
                        sourceKey="groupMembers"
                        sourceName="Send DMs Group Members"
                        savedVideo={savedVideos.groupMembers ?? null}
                        enabled={groupMembersVideoEnabled}
                        onEnabledChange={setGroupMembersVideoEnabled}
                        onSavedVideoChange={updateSavedVideo}
                        disabled={chromeRunActive || hasScheduledRun}
                      />
                    }
                  />
                </PersistedSourceSection>
                <PersistedSourceSection
                  sourceKey="group-posts"
                  label="Group Posts"
                  enabledControl={
                    <CheckRow
                      id="chrome-dm-group-posts-url-enabled"
                      checked={groupPostsUrlEnabled}
                      onCheckedChange={setGroupPostsUrlEnabled}
                    >
                      Group Posts
                    </CheckRow>
                  }
                  targetUrl={
                    <Input
                      type="url"
                      value={groupPostsUrl}
                      onChange={event => setGroupPostsUrl(event.target.value)}
                      placeholder="https://www.facebook.com/groups/…/permalink/…"
                      disabled={!groupPostsUrlEnabled}
                      aria-label="Group Posts URL"
                      className="min-w-0 w-full"
                    />
                  }
                >
                  <p className="text-xs text-muted-foreground">
                    Scans the post author, people who reacted, commenters, and reply authors.
                  </p>
                  <GoogleChromeSourceMessageField
                    id="chrome-dm-group-posts-message"
                    sourceName="Group Posts"
                    enabled={groupPostsMessageEnabled}
                    onEnabledChange={setGroupPostsMessageEnabled}
                    value={groupPostsMessage}
                    onValueChange={setGroupPostsMessage}
                    videoControl={
                      <GoogleChromeSourceVideoAttachment
                        sourceKey="groupPosts"
                        sourceName="Send DMs Group Posts"
                        savedVideo={savedVideos.groupPosts ?? null}
                        enabled={groupPostsVideoEnabled}
                        onEnabledChange={setGroupPostsVideoEnabled}
                        onSavedVideoChange={updateSavedVideo}
                        disabled={chromeRunActive || hasScheduledRun}
                      />
                    }
                  />
                </PersistedSourceSection>
                <PersistedSourceSection
                  sourceKey="search"
                  label="Search"
                  enabledControl={
                    <CheckRow id="chrome-dm-search-url-enabled" checked={searchUrlEnabled} onCheckedChange={setSearchUrlEnabled}>
                      Search
                    </CheckRow>
                  }
                  targetUrl={
                    <Input
                      type="url"
                      value={searchUrl}
                      onChange={event => setSearchUrl(event.target.value)}
                      placeholder="https://www.facebook.com/search/top?…"
                      disabled={!searchUrlEnabled}
                      aria-label="Search URL"
                      className="min-w-0 w-full"
                    />
                  }
                >
                  <p className="text-xs text-muted-foreground">
                    Uses the post author’s name, whether it appears below a group name or as the post heading.
                  </p>
                  <GoogleChromeSourceMessageField
                    id="chrome-dm-search-message"
                    sourceName="Search"
                    enabled={searchMessageEnabled}
                    onEnabledChange={setSearchMessageEnabled}
                    value={searchMessage}
                    onValueChange={setSearchMessage}
                    videoControl={
                      <GoogleChromeSourceVideoAttachment
                        sourceKey="search"
                        sourceName="Send DMs Search"
                        savedVideo={savedVideos.search ?? null}
                        enabled={searchVideoEnabled}
                        onEnabledChange={setSearchVideoEnabled}
                        onSavedVideoChange={updateSavedVideo}
                        disabled={chromeRunActive || hasScheduledRun}
                      />
                    }
                  />
                </PersistedSourceSection>
              </div>
              <p className="text-xs text-muted-foreground">If multiple sources are enabled, one is selected at random for each run.</p>
            </PersistedSettingsGroup>
          </div>
      </section>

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
