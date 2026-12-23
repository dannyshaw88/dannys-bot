import { useRef, useState, useMemo, useEffect, Fragment } from "react";
import { usePersistentSetting } from "@/hooks/use-persistent-setting";
import { useScrollRestore } from "@/hooks/useScrollRestore";
import { useQuery, useQueries } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { TrustScoreBadge } from "@/components/TrustScoreBadge";
import { MetricsSlotTrustScoreBadge } from "@/components/MetricsSlotTrustScoreBadge";
import { StatsFarmTrustScoreBadge } from "@/components/StatsFarmTrustScoreBadge";
import { SnapchatTrustScoreLabelBadge, type SnapchatTrustScoreLabel } from "@/components/SnapchatTrustScoreLabelBadge";
import { AppLayout } from "@/components/layout/AppLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useProfiles } from "@/hooks/use-profiles";
import { useUpdateTool } from "@/hooks/use-tools";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  PieChart, Pie, Cell, Tooltip, Legend, ResponsiveContainer,
} from "recharts";
import {
  User, Heart, MessageCircle, UserPlus, UserMinus, Mail, Activity,
  Settings2, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Fingerprint, ImagePlus,
  BarChart2, Zap, Send, Repeat2, ShieldAlert, PhoneOff, Lock, Flag, Shield,
  Smartphone, Clapperboard, BookOpen, Bookmark, Compass, UsersRound,
} from "lucide-react";
import { FaInstagram, FaSnapchatGhost } from "react-icons/fa";
import { type Profile, type Tool } from "@shared/schema";
import { queryClient } from "@/lib/queryClient";
import { writeUiSpeedLog } from "@/lib/uiSpeedLog";
import { persistHstToggle } from "@/lib/hstToggleCoordinator";

type StatKey = "follow" | "unfollow" | "dm" | "like" | "comment" | "story" | "repost" | "human_session";
type ColKey = StatKey | "trustscore";


const ALL_STAT_TYPES: { key: StatKey; label: string; icon: React.ReactNode; color: string; isTool: boolean; toolTypeKey?: string; pieColor: string }[] = [
  { key: "follow",        label: "Follow",        icon: <UserPlus className="w-3.5 h-3.5" />,     color: "text-blue-500",    isTool: false, pieColor: "#3b82f6" },
  { key: "unfollow",      label: "Unfollow",      icon: <UserMinus className="w-3.5 h-3.5" />,    color: "text-orange-500",  isTool: false, pieColor: "#f97316" },
  { key: "dm",            label: "DMs Sent",      icon: <Mail className="w-3.5 h-3.5" />,          color: "text-violet-500",  isTool: false, pieColor: "#8b5cf6" },
  { key: "like",          label: "Likes",         icon: <Heart className="w-3.5 h-3.5" />,         color: "text-rose-500",    isTool: false, pieColor: "#f43f5e" },
  { key: "comment",       label: "Comments",      icon: <MessageCircle className="w-3.5 h-3.5" />, color: "text-indigo-500",  isTool: false, pieColor: "#6366f1" },
  { key: "story",         label: "Story Views",   icon: <BookOpen className="w-3.5 h-3.5" />,      color: "text-emerald-500", isTool: false, pieColor: "#10b981" },
  { key: "repost",        label: "Reposts",       icon: <Repeat2 className="w-3.5 h-3.5" />,       color: "text-sky-500",     isTool: false, pieColor: "#0ea5e9" },
  { key: "human_session", label: "Human Session", icon: <Fingerprint className="w-3.5 h-3.5" />,           color: "text-cyan-500",    isTool: true,  toolTypeKey: "human_sessions", pieColor: "#06b6d4" },
];

const DEFAULT_COL_WIDTHS: Record<ColKey | "account", number> = {
  account: 160, trustscore: 120, follow: 110, unfollow: 110, dm: 110,
  like: 100, comment: 110, story: 120, repost: 110, human_session: 140,
};

const DEFAULT_VISIBLE: Record<ColKey, boolean> = {
  follow: true, unfollow: true, dm: true, like: true,
  comment: true, story: true, repost: true, human_session: true, trustscore: true,
};

const DEFAULT_STAT_COL_ORDER: ColKey[] = ["trustscore", "follow", "unfollow", "dm", "like", "comment", "story", "repost", "human_session"];

function ProfileStatsRow({
  profile,
  visibleCols,
  statColOrder,
  colWidths,
  statsData,
  onNavigateToProfile,
  isFlagged,
}: {
  profile: Profile;
  visibleCols: Record<ColKey, boolean>;
  statColOrder: ColKey[];
  colWidths: Record<ColKey | "account", number>;
  statsData: any[];
  onNavigateToProfile: () => void;
  isFlagged?: boolean;
}) {
  const { data: tools } = useQuery<Tool[]>({ queryKey: [`/api/profiles/${profile.id}/tools`] });
  const updateToolMutation = useUpdateTool();

  const today = new Date().toISOString().split("T")[0];
  const getStat = (type: string, date: string) =>
    statsData?.find((s: any) => s.toolType === type && s.date === date)?.count || 0;

  const handleToggle = (tool: Tool, enabled: boolean) => {
    updateToolMutation.mutate({ id: tool.id, profileId: profile.id, enabled }, {
      onSuccess: () => queryClient.invalidateQueries({ queryKey: [`/api/profiles/${profile.id}/tools`] }),
    });
  };

  const displayName = profile.accountLabel || profile.username;

  return (
    <tr className={`hover:bg-accent/5 transition-colors border-b border-border/50${profile.accountStatus === 'stopped' ? ' opacity-50' : ''}`}>
      {/* Account column — left-aligned */}
      <td style={{ width: colWidths.account }} className="px-4 py-3 font-medium text-foreground whitespace-nowrap">
        <button
          className="flex items-center gap-2 hover:text-primary transition-colors text-left w-full group"
          onClick={onNavigateToProfile}
          title={`Go to profile: ${displayName}`}
        >
          <div className="w-7 h-7 rounded-full bg-primary/10 flex items-center justify-center shrink-0 group-hover:bg-primary/20 transition-colors">
            <User className="w-3.5 h-3.5 text-primary" />
          </div>
          <span className="truncate">{displayName}</span>
          {isFlagged && <Flag className="w-3 h-3 text-red-500 shrink-0 ml-0.5" fill="currentColor" title="Flagged account" />}
        </button>
      </td>

      {/* All non-account columns — centred */}
      {statColOrder.filter(key => visibleCols[key]).map(key => {
        if (key === "trustscore") {
          return (
            <td key="trustscore" style={{ width: colWidths.trustscore }} className="px-4 py-3">
              <div className="flex items-center justify-center h-full">
                <TrustScoreBadge profileId={profile.id} width={90} height={50} />
              </div>
            </td>
          );
        }
        const statType = ALL_STAT_TYPES.find(s => s.key === key)!;
        const isTool = statType.isTool;
        const lookupType = statType.toolTypeKey ?? key;
        const tool = isTool ? tools?.find((t: Tool) => t.type === lookupType) : undefined;
        const todayCount = getStat(key, today);
        const lifetime = getStat(key, "lifetime");
        return (
          <td key={key} style={{ width: colWidths[key] }} className="px-4 py-3 text-center">
            {key === "human_session" ? (
              <div className="flex items-center justify-center gap-1.5">
                {tool && (
                  <Switch
                    checked={tool.enabled}
                    onCheckedChange={(val) => handleToggle(tool, val)}
                    className="scale-75 origin-center shrink-0 self-center"
                  />
                )}
                <div className="flex items-center gap-0.5 text-[11px]">
                  <span className="font-bold tabular-nums text-foreground">{todayCount}</span>
                  <span className="text-muted-foreground">/{lifetime}</span>
                </div>
              </div>
            ) : (
              <div className="flex items-baseline justify-center gap-1 text-[11px]">
                <span className="font-bold tabular-nums text-foreground">{todayCount}</span>
                <span className="text-muted-foreground">/ {lifetime}</span>
              </div>
            )}
          </td>
        );
      })}
    </tr>
  );
}

// ─── Phone Farm tab ───────────────────────────────────────────────────────────

const FARM_STAT_LABELS: { key: string; label: string; icon: React.ReactNode; color: string }[] = [
  { key: "session_tool",    label: "Session",  icon: <Fingerprint className="w-3 h-3" />, color: "text-cyan-500" },
  { key: "trustscore",      label: "Trust Score",    icon: <Shield className="w-3 h-3" />,      color: "text-indigo-500" },
  { key: "cycles",          label: "Cycles",         icon: <Activity className="w-3 h-3" />,   color: "text-cyan-500" },
  { key: "likes",           label: "Likes",          icon: <Heart className="w-3 h-3" fill="currentColor" />, color: "text-red-500" },
  { key: "follows",         label: "Follows",        icon: <UserPlus className="w-3 h-3" />,    color: "text-blue-500" },
  { key: "stories",         label: "Stories Viewed", icon: <BookOpen className="w-3 h-3" />,   color: "text-indigo-500" },
  { key: "dms",             label: "DMs",            icon: <Mail className="w-3 h-3" />,        color: "text-violet-500" },
  { key: "posts",           label: "Posts",          icon: <ImagePlus className="w-3 h-3" />,  color: "text-fuchsia-500" },
   { key: "feed_shares",     label: "Shares",         icon: <Send className="w-3 h-3" />,        color: "text-amber-500" },
  { key: "saves",           label: "Saves",           icon: <Bookmark className="w-3 h-3 fill-current" />,   color: "text-black" },
  { key: "reel_scrolls",   label: "Reels Viewed",   icon: <Clapperboard className="w-3 h-3" />, color: "text-purple-500" },
  { key: "feed_scrolls",   label: "Feed Views",     icon: <BarChart2 className="w-3 h-3" />,   color: "text-teal-500" },
  { key: "explore_scrolls", label: "Explore Views",  icon: <Activity className="w-3 h-3" />,    color: "text-orange-500" },
];

const SNAPCHAT_FARM_STAT_LABELS: typeof FARM_STAT_LABELS = [
  { key: "trustscore", label: "Trust Score", icon: <Shield className="w-3 h-3" />, color: "text-indigo-500" },
  { key: "session_tool", label: "Session", icon: <Fingerprint className="w-3 h-3" />, color: "text-cyan-500" },
  { key: "cycles", label: "Cycles", icon: <Activity className="w-3 h-3" />, color: "text-cyan-500" },
  { key: "snapchat_add_friends", label: "Add Friends", icon: <UserPlus className="w-3 h-3" />, color: "text-blue-500" },
  { key: "snapchat_accept_friends", label: "Accept Friends", icon: <UserPlus className="w-3 h-3" />, color: "text-green-500" },
  { key: "snapchat_cooldown", label: "Cooldown", icon: <ShieldAlert className="w-3 h-3" />, color: "text-amber-500" },
  { key: "snapchat_replies", label: "Chat Replies", icon: <Mail className="w-3 h-3" />, color: "text-violet-500" },
  { key: "snapchat_links_sent", label: "Links Sent", icon: <Send className="w-3 h-3" />, color: "text-fuchsia-500" },
  { key: "snapchat_uploads", label: "Snaps Uploaded", icon: <ImagePlus className="w-3 h-3" />, color: "text-yellow-500" },
  { key: "snapchat_mass_snaps", label: "Mass Snaps Sent", icon: <UsersRound className="w-3 h-3" />, color: "text-amber-500" },
  { key: "snapchat_spotlights", label: "Spotlights Viewed", icon: <Clapperboard className="w-3 h-3" />, color: "text-purple-500" },
  { key: "snapchat_spotlight_likes", label: "Spotlight Likes", icon: <Heart className="w-3 h-3" />, color: "text-rose-500" },
  { key: "snapchat_discoveries", label: "Discover Viewed", icon: <Compass className="w-3 h-3" />, color: "text-blue-500" },
  { key: "snapchat_discover_likes", label: "Discover Likes", icon: <Heart className="w-3 h-3" />, color: "text-rose-500" },
  { key: "snapchat_snaps", label: "Snaps Viewed", icon: <BookOpen className="w-3 h-3" />, color: "text-indigo-500" },
];

const FARM_DEFAULT_COL_WIDTHS: Record<string, number> = {
  account:          224,
  session_tool:     110,
  trustscore:       130,
  cycles:            80,
  likes:             80,
  follows:           80,
  stories:           80,
  dms:               80,
  posts:             80,
  feed_shares:      100,
  saves:            80,
  reel_scrolls:      95,
  feed_scrolls:      95,
  explore_scrolls:  110,
};

const SNAPCHAT_FARM_DEFAULT_COL_WIDTHS: Record<string, number> = {
  account: 224,
  trustscore: 130,
  session_tool: 110,
  cycles: 80,
  snapchat_add_friends: 110,
  snapchat_accept_friends: 125,
  snapchat_cooldown: 100,
  snapchat_replies: 100,
  snapchat_links_sent: 95,
  snapchat_uploads: 115,
  snapchat_mass_snaps: 125,
  snapchat_spotlights: 100,
  snapchat_spotlight_likes: 120,
  snapchat_discoveries: 115,
  snapchat_discover_likes: 120,
  snapchat_snaps: 105,
};

const MOBILE_METRIC_DEFS: {
  key: string;
  label: string;
  icon: React.ReactNode;
  color: string;
  pieColor: string;
}[] = [
  { key: "cycles",          label: "Cycles",          icon: <Activity className="w-3.5 h-3.5" />, color: "text-cyan-500",   pieColor: "#06b6d4" },
  { key: "likes",           label: "Likes",           icon: <Heart className="w-3.5 h-3.5" />,    color: "text-red-500",   pieColor: "#ef4444" },
  { key: "follows",         label: "Follows",         icon: <UserPlus className="w-3.5 h-3.5" />, color: "text-blue-500",   pieColor: "#3b82f6" },
  { key: "stories",         label: "Story Views",     icon: <BookOpen className="w-3.5 h-3.5" />, color: "text-indigo-500", pieColor: "#6366f1" },
  { key: "reels",            label: "Reels Viewed",    icon: <Clapperboard className="w-3.5 h-3.5" />, color: "text-sky-500", pieColor: "#0ea5e9" },
  { key: "dms",              label: "Check Inbox",    icon: <Mail className="w-3.5 h-3.5" />,     color: "text-violet-500", pieColor: "#8b5cf6" },
  { key: "feed_shares",      label: "Shares",          icon: <Send className="w-3.5 h-3.5" />,     color: "text-amber-500",  pieColor: "#f59e0b" },
  { key: "saves",            label: "Saves",           icon: <Bookmark className="w-3.5 h-3.5 fill-current" />, color: "text-black",      pieColor: "#000000" },
  { key: "feed_scrolls",     label: "Feed",            icon: <BarChart2 className="w-3.5 h-3.5" />, color: "text-teal-500",  pieColor: "#14b8a6" },
  { key: "explore_scrolls",  label: "Explore",         icon: <Activity className="w-3.5 h-3.5" />, color: "text-orange-500", pieColor: "#f97316" },
];

const MOBILE_PIE_METRIC_DEFS = MOBILE_METRIC_DEFS.filter(metric => metric.key !== "cycles");
const SNAPCHAT_METRIC_DEFS = SNAPCHAT_FARM_STAT_LABELS
  .filter(metric => metric.key !== "session_tool")
  .map(metric => ({
    ...metric,
    pieColor: metric.key === "snapchat_mass_snaps" ? "#f59e0b" : "#6366f1",
  }));
const SNAPCHAT_ACTION_HISTORY_DEFS = SNAPCHAT_METRIC_DEFS.filter(metric => metric.key !== "cycles");
// Links Sent is a subset of Chat Replies, and Mass Snaps Sent is a subset of
// Snaps Uploaded. Keep both out of aggregate totals/pies to avoid double-counting.
const SNAPCHAT_PIE_METRIC_DEFS = SNAPCHAT_METRIC_DEFS.filter(
  metric =>
    metric.key !== "cycles" &&
    metric.key !== "snapchat_links_sent" &&
    metric.key !== "snapchat_mass_snaps",
);

interface FarmPhone {
  serial: string;
  state: string;
  model?: string;
  manufacturer?: string;
  marketName?: string;
}

type MetricAccount = {
  key: string;
  username: string;
  label: string;
  profile: Profile | null;
  serial?: string;
  slotIndex?: number;
  platform: "instagram" | "snapchat";
};

function MobileSlotSessionToggle({ serial, slotIdx, slotId, slotUsername }: { serial: string; slotIdx: number; slotId?: string; slotUsername: string }) {
  const stateUrl = `/api/mobile/devices/${encodeURIComponent(serial)}/slots/${slotIdx}/automation-state${slotId ? `?slotId=${encodeURIComponent(slotId)}` : ""}`;
  const qKey = [stateUrl];
  // The table only needs the lightweight master enabled state. The complete
  // settings object is fetched on demand if the user turns a slot on.
  const { data: state, isLoading } = useQuery<{ enabled: boolean }>({ queryKey: qKey });
  const [optimistic, setOptimistic] = useState<boolean | null>(null);

  if (isLoading) return <span className="text-muted-foreground text-[10px]">…</span>;
  if (!state) return <span className="text-muted-foreground text-[10px]">—</span>;

  const checked = optimistic ?? state.enabled;

  const commitToggle = async (val: boolean) => {
    setOptimistic(val);
    try {
      // Persist and broadcast as one transaction. The shared coordinator
      // broadcasts only after the dedicated toggle endpoint succeeds.
      await persistHstToggle({
        serial,
        slotIdx,
        slotId,
        enabled: val,
        source: "statistics",
      });
      queryClient.invalidateQueries({ queryKey: qKey });
    } catch {
      setOptimistic(null);
    }
  };

  const toggle = (val: boolean) => {
    setOptimistic(val);
    void commitToggle(val);
  };

  return (
    <Switch
      checked={checked}
      onCheckedChange={toggle}
      className="scale-75 origin-center"
    />
  );
}

function PhoneFarmPhoneSection({
  phone,
  platform,
  statLabels,
  farmColOrder,
  farmSortKey,
  farmSortDir,
  profiles,
}: {
  phone: FarmPhone;
  platform: "instagram" | "snapchat";
  statLabels: typeof FARM_STAT_LABELS;
  farmColOrder: string[];
  farmSortKey: string | null;
  farmSortDir: "desc" | "asc";
  profiles: Profile[];
}) {
   const { data: account, isLoading } = useQuery<{ slots: { username: string; slotId?: string; platform?: "instagram" | "snapchat"; snapchatTrustScoreLabel?: SnapchatTrustScoreLabel }[] }>({
    queryKey: [`/api/mobile/devices/${encodeURIComponent(phone.serial)}/account`],
    refetchInterval: 30000,
  });

  const slots = (account?.slots ?? [])
      .map((s, i) => ({
        username: s.username?.trim() ?? "",
        slotId: s.slotId,
        platform: s.platform ?? "instagram",
        snapchatTrustScoreLabel: s.snapchatTrustScoreLabel,
        idx: i,
      }))
    .filter(s => s.username !== "" && s.platform === platform);

  const slotStatsResults = useQueries({
    queries: slots.map(slot => ({
      queryKey: [`/api/mobile/slot-stats?username=${encodeURIComponent(platform === "snapchat" ? `snapchat__${slot.username}` : slot.username)}`],
      refetchInterval: 30000,
    })),
  });

  const postedMediaResults = useQueries({
    queries: slots.map(slot => ({
      queryKey: [`/api/mobile/devices/${encodeURIComponent(phone.serial)}/posted-profile-media?username=${encodeURIComponent(slot.username)}&slotIdx=${slot.idx}`],
      refetchInterval: 30000,
    })),
  });

  const orderedLabels = farmColOrder
    .map(k => statLabels.find(s => s.key === k))
    .filter((label, index, labels) =>
      Boolean(label) && labels.findIndex(candidate => candidate?.key === label?.key) === index,
    ) as typeof FARM_STAT_LABELS;
  const colCount = 1 + farmColOrder.length;

  const slotsWithStats = slots.map((slot, i) => {
    const d = slotStatsResults[i]?.data as { daily: Record<string, number>; lifetime: Record<string, number> } | undefined;
    const posts = postedMediaResults[i]?.data as { dailyCount?: number; count?: number } | undefined;
    return {
      ...slot,
      isLoadingStats: (slotStatsResults[i]?.isLoading ?? true) || (postedMediaResults[i]?.isLoading ?? true),
      daily: d?.daily ?? {},
      lifetime: d?.lifetime ?? {},
      postsDaily: posts?.dailyCount ?? 0,
      postsLifetime: posts?.count ?? 0,
    };
  });

  const getFarmSortValue = (slot: typeof slotsWithStats[number], key: string) =>
    key === "account" ? slot.idx : key === "posts" ? slot.postsDaily : Number(slot.daily[key] ?? 0);

  const sortedSlots = farmSortKey
    ? [...slotsWithStats].sort((a, b) => {
        const va = getFarmSortValue(a, farmSortKey);
        const vb = getFarmSortValue(b, farmSortKey);
        if (va !== vb) return farmSortDir === "desc" ? vb - va : va - vb;
        return a.username.localeCompare(b.username);
      })
    : slotsWithStats;

  const label = phone.marketName || (phone.manufacturer && phone.model ? `${phone.manufacturer} ${phone.model}` : phone.serial);

  return (
    <>
      <tr className="bg-background border-b border-border sticky top-0 z-10">
        <td colSpan={colCount} className="px-3 py-1.5">
          <div className="flex items-center gap-2">
            <Smartphone className="w-3.5 h-3.5 text-primary shrink-0" />
            <span className="text-sm font-bold text-foreground">{label}</span>
          </div>
        </td>
      </tr>
      {isLoading ? (
        <tr className="animate-pulse">
          <td colSpan={colCount} className="px-5 py-4 bg-muted/10 h-10" />
        </tr>
      ) : slots.length === 0 ? (
        <tr>
          <td colSpan={colCount} className="px-5 py-3 text-[12px] text-muted-foreground italic">
            No accounts configured on this device
          </td>
        </tr>
      ) : (
        sortedSlots.map(slot => (
          <tr key={slot.idx} className="border-b border-border/50 hover:bg-muted/10 transition-colors">
            <td className="py-2.5 px-4 text-[12px]">
              <span className="text-blue-500 text-[10px] mr-1.5">Slot {slot.idx + 1}</span>
              <Link
                href={`/mobile/farm/${encodeURIComponent(phone.serial)}?slot=${slot.idx}`}
                className="font-medium text-foreground hover:text-primary hover:underline transition-colors"
                title={`Open Human Session Tool for ${slot.username}`}
              >
                {slot.username}
              </Link>
            </td>
            {orderedLabels.map(s => {
              if (s.key === "session_tool") {
                return (
                  <td key="session_tool" className="py-2.5 px-3 text-center">
                    <div className="flex items-center justify-center">
                       <MobileSlotSessionToggle serial={phone.serial} slotIdx={slot.idx} slotId={slot.slotId} slotUsername={slot.username} />
                    </div>
                  </td>
                );
              }
              if (s.key === "trustscore") {
                return (
                  <td key="trustscore" className="py-2.5 px-3 text-center">
                    {platform === "snapchat" ? (
                      <div className="flex justify-center">
                        <SnapchatTrustScoreLabelBadge
                          label={slot.snapchatTrustScoreLabel ?? "WARMUP"}
                          width={112}
                          height={28}
                          testId={`snapchat-trustscore-stat-${phone.serial}-${slot.slotId ?? slot.idx}`}
                        />
                      </div>
                    ) : (
                      <StatsFarmTrustScoreBadge serial={phone.serial} slotIdx={slot.idx} />
                    )}
                  </td>
                );
              }
              const daily = slot.daily[s.key] ?? 0;
              const lifetime = slot.lifetime[s.key] ?? 0;
              const displayedDaily = s.key === "posts" ? slot.postsDaily : daily;
              const displayedLifetime = s.key === "posts" ? slot.postsLifetime : lifetime;
              return (
                <td key={s.key} className="py-2.5 px-3 text-center tabular-nums">
                  {slot.isLoadingStats ? (
                    <span className="text-muted-foreground text-[11px]">…</span>
                  ) : (
                    <div className="flex items-center justify-center gap-0.5 text-[11px]">
                      <span className="font-bold text-foreground">{displayedDaily.toLocaleString()}</span>
                      <span className="text-muted-foreground">/{displayedLifetime.toLocaleString()}</span>
                    </div>
                  )}
                </td>
              );
            })}
          </tr>
        ))
      )}
    </>
  );
}

export function StatsPage() {
  const statsPageStartedAtRef = useRef(performance.now());
  const statsSpeedLastRef = useRef("");
  useEffect(() => {
    writeUiSpeedLog("statistics-page-mounted", {
      totalMs: 0,
      url: window.location.href,
    });
  }, []);
  useScrollRestore("stats");
  const { data: rawProfiles, isLoading } = useProfiles();
  const profiles = useMemo(() => rawProfiles?.filter(p => !p.isTemplate), [rawProfiles]);
  const [, setLocation] = useLocation();

  const [colWidths, setColWidths] = usePersistentSetting<Record<ColKey | "account", number>>(
    "stats_col_widths_px",
    DEFAULT_COL_WIDTHS,
    (s, d) => ({ ...d, ...s }),
  );

  const [visibleCols, setVisibleCols] = usePersistentSetting<Record<ColKey, boolean>>(
    "stats_visible_cols",
    DEFAULT_VISIBLE,
    (s, d) => ({ ...d, ...s }),
  );

  const [statColOrder, setStatColOrder] = usePersistentSetting<ColKey[]>(
    "stats_col_order",
    DEFAULT_STAT_COL_ORDER,
    (stored, defaults) => {
      const storedSet = new Set(stored);
      const newKeys = defaults.filter(k => !storedSet.has(k));
      return [...stored, ...newKeys];
    },
  );

  const moveStatCol = (key: ColKey, dir: -1 | 1) => {
    const idx = statColOrder.indexOf(key);
    if (idx === -1) return;
    const next = [...statColOrder];
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= next.length) return;
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    setStatColOrder(next);
    localStorage.setItem("stats_col_order", JSON.stringify(next));
  };

  const statDragColRef = useRef<string | null>(null);
  const [statDragOverCol, setStatDragOverCol] = useState<string | null>(null);

  const [manageColsOpen, setManageColsOpen] = useState(false);

  const [groupMode, setGroupMode] = useState<boolean>(() => localStorage.getItem("stats:groupMode") === "true");

  const [groupIcons, setGroupIcons] = useState<Record<string, string>>(() => {
    try {
      const s = localStorage.getItem("profiles:groupIcons");
      return s ? JSON.parse(s) : {};
    } catch { return {}; }
  });
  const groupIconInputRef = useRef<HTMLInputElement>(null);
  const groupIconKeyRef   = useRef<string>("");

  const handleGroupIconFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      const data = ev.target?.result as string;
      const key  = groupIconKeyRef.current;
      if (!data || !key) return;
      setGroupIcons(prev => {
        const next = { ...prev, [key]: data };
        try { localStorage.setItem("profiles:groupIcons", JSON.stringify(next)); } catch {}
        return next;
      });
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const [collapsedGroups, setCollapsedGroups] = usePersistentSetting<string[]>(
    "stats:collapsedGroups",
    [],
    (s) => s,
  );
  const collapsedGroupsSet = useMemo(() => new Set(collapsedGroups), [collapsedGroups]);
  const toggleGroupCollapse = (key: string) => {
    const next = collapsedGroupsSet.has(key)
      ? collapsedGroups.filter(g => g !== key)
      : [...collapsedGroups, key];
    setCollapsedGroups(next);
  };

  const [sortKey, setSortKey] = useState<StatKey | "account" | null>(() => {
    const v = localStorage.getItem("stats:sortKey");
    return v ? (v as StatKey | "account") : null;
  });
  const [sortDir, setSortDir] = useState<"asc" | "desc">(() =>
    localStorage.getItem("stats:sortDir") === "desc" ? "desc" : "asc"
  );

  const cycleSort = (key: StatKey | "account") => {
    if (sortKey !== key) {
      setSortKey(key); setSortDir("asc");
      localStorage.setItem("stats:sortKey", key);
      localStorage.setItem("stats:sortDir", "asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
      localStorage.setItem("stats:sortDir", "desc");
    } else {
      setSortDir("asc");
      localStorage.setItem("stats:sortDir", "asc");
    }
  };

  const statsQueries = useQueries({
    queries: (profiles ?? []).map(p => ({
      queryKey: [`/api/profiles/${p.id}/stats`],
      refetchInterval: 10000,
    })),
  });

  useEffect(() => {
    const successCount = statsQueries.filter(q => q.isSuccess).length;
    const key = `${profiles?.length ?? 0}:${successCount}`;
    if (key === statsSpeedLastRef.current) return;
    statsSpeedLastRef.current = key;
    writeUiSpeedLog("statistics-profile-stats-progress", {
      profiles: profiles?.length ?? 0,
      successful: successCount,
      loading: statsQueries.filter(q => q.isLoading).length,
      totalMs: Math.round((performance.now() - statsPageStartedAtRef.current) * 10) / 10,
    });
  }, [profiles?.length, statsQueries]);

  const today = new Date().toISOString().split("T")[0];

  const statsMap = useMemo(() => {
    const m = new Map<number, any[]>();
    (profiles ?? []).forEach((p, i) => {
      m.set(p.id, (statsQueries[i]?.data as any[]) ?? []);
    });
    return m;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, statsQueries.length, statsQueries.filter(q => q.isSuccess).length]);

  const getStatById = (profileId: number, type: string, date: string) =>
    statsMap.get(profileId)?.find((s: any) => s.toolType === type && s.date === date)?.count ?? 0;

  const sortedProfiles = useMemo(() => {
    if (!profiles) return [];
    if (!sortKey) return profiles;
    return [...profiles].sort((a, b) => {
      if (sortKey === "account") {
        const sa = (a.accountLabel || a.username || "").toLowerCase();
        const sb = (b.accountLabel || b.username || "").toLowerCase();
        return sortDir === "asc" ? sa.localeCompare(sb) : sb.localeCompare(sa);
      }
      const va = getStatById(a.id, sortKey, today);
      const vb = getStatById(b.id, sortKey, today);
      if (va !== vb) return sortDir === "asc" ? va - vb : vb - va;
      const la = getStatById(a.id, sortKey, "lifetime");
      const lb = getStatById(b.id, sortKey, "lifetime");
      return sortDir === "asc" ? la - lb : lb - la;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles, sortKey, sortDir, statsMap]);

  const groupedStats = useMemo(() => {
    if (!groupMode) return null;
    const map = new Map<string, typeof sortedProfiles>();
    for (const p of sortedProfiles) {
      const key = p.tags?.trim() || "__ungrouped__";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(p);
    }
    return map;
  }, [sortedProfiles, groupMode]);


  const toggleVisible = (key: ColKey, val: boolean) => {
    const next = { ...visibleCols, [key]: val };
    setVisibleCols(next);
    localStorage.setItem("stats_visible_cols", JSON.stringify(next));
  };

  const updateWidth = (key: ColKey | "account", delta: number) => {
    const v = Math.max(1, colWidths[key] + delta);
    const next = { ...colWidths, [key]: v };
    setColWidths(next);
    localStorage.setItem("stats_col_widths_px", JSON.stringify(next));
  };

  const colCount = 1 + statColOrder.filter(k => visibleCols[k]).length;

  const colGroups: [string, string][] = [
    ["account", "Account"],
    ...statColOrder.map(k => {
      if (k === "trustscore") return ["trustscore", "TrustScore"] as [string, string];
      const found = ALL_STAT_TYPES.find(s => s.key === k);
      return [k, found ? found.label : k] as [string, string];
    }),
  ];


  const [flaggedIds] = useState<number[]>(() => {
    try { return JSON.parse(localStorage.getItem("equinox:flagged_profiles") ?? "[]") as number[]; } catch { return []; }
  });

  const makeRowProps = (profile: Profile) => ({
    onNavigateToProfile: () => setLocation(`/profiles/${profile.id}`),
    isFlagged: flaggedIds.includes(profile.id),
  });

  // ── Metrics tab state ────────────────────────────────────────────────────────
  const [accountPlatform, setAccountPlatform] = usePersistentSetting<"instagram" | "snapchat">(
    "stats:accountPlatform",
    new URLSearchParams(window.location.search).get("platform") === "snapchat" ? "snapchat" : "instagram",
    (stored, fallback) => stored === "snapchat" || stored === "instagram" ? stored : fallback,
  );
  const [activeTab, setActiveTab] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("tab") || "farm";
  });

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("profileId") || "";
  });

  // Fetch devices + slots for grouped account selector
  const { data: metricsPhones } = useQuery<{ phones: FarmPhone[]; adbFound: boolean }>({
    queryKey: ["/api/mobile/usb-phones"],
    refetchInterval: 30000,
    enabled: activeTab === "metrics",
  });
  const { data: metricsFarmData } = useQuery<{ devices: { serial: string; slotIndex: number }[] }>({
    queryKey: ["/api/mobile/farm-devices"],
    refetchInterval: 30000,
    enabled: activeTab === "metrics",
  });
  useEffect(() => {
    if (activeTab !== "metrics") return;
    writeUiSpeedLog("statistics-metrics-device-data", {
      usbPhones: metricsPhones?.phones?.length ?? 0,
      farmDevices: metricsFarmData?.devices?.length ?? 0,
      totalMs: Math.round((performance.now() - statsPageStartedAtRef.current) * 10) / 10,
    });
  }, [activeTab, metricsPhones?.phones?.length, metricsFarmData?.devices?.length]);
  const metricsPhoneList = useMemo(() => {
    const rawPhones = metricsPhones?.phones ?? [];
    const slotMap = new Map((metricsFarmData?.devices ?? []).map(device => [device.serial, device.slotIndex]));
    return [...rawPhones].sort((a, b) => {
      const aSlot = slotMap.get(a.serial) ?? Infinity;
      const bSlot = slotMap.get(b.serial) ?? Infinity;
      return aSlot - bSlot;
    });
  }, [metricsPhones?.phones, metricsFarmData?.devices]);

  const deviceSlotResults = useQueries({
    queries: metricsPhoneList.map(phone => ({
      queryKey: [`/api/mobile/devices/${encodeURIComponent(phone.serial)}/account`],
      refetchInterval: 30000,
      enabled: activeTab === "metrics",
    })),
  });
  useEffect(() => {
    if (activeTab !== "metrics") return;
    const loaded = deviceSlotResults.filter(result => result.isSuccess).length;
    writeUiSpeedLog("statistics-account-slots-progress", {
      devices: deviceSlotResults.length,
      loaded,
      loading: deviceSlotResults.filter(result => result.isLoading).length,
      totalAccounts: deviceSlotResults.reduce((sum, result) => sum + ((result.data as any)?.slots?.length ?? 0), 0),
      totalMs: Math.round((performance.now() - statsPageStartedAtRef.current) * 10) / 10,
    });
  }, [activeTab, deviceSlotResults.map(result => result.dataUpdatedAt).join(","), deviceSlotResults.length]);

  const deviceGroups = useMemo(() => {
    const profilesByUsername = new Map(
      (profiles ?? []).map(profile => [profile.username.trim().toLowerCase(), profile] as const),
    );
    return metricsPhoneList.map((phone, idx) => {
      const slots = (deviceSlotResults[idx]?.data as { slots: { username: string; platform?: "instagram" | "snapchat" }[] } | undefined)?.slots ?? [];
      const seen = new Set<string>();
      const slotAccounts = slots
        .map((slot, slotIndex): MetricAccount | null => {
          const username = slot.username?.trim() ?? "";
          const platform = slot.platform === "snapchat" ? "snapchat" : "instagram";
          if (platform !== accountPlatform) return null;
          const normalizedUsername = username.toLowerCase();
          if (!normalizedUsername || seen.has(normalizedUsername)) return null;
          seen.add(normalizedUsername);
          const profile = profilesByUsername.get(normalizedUsername) ?? null;
          return {
            key: `slot:${phone.serial}:${slotIndex}`,
            username,
            label: profile?.accountLabel || profile?.username || username,
            profile,
            platform,
            serial: phone.serial,
            slotIndex,
          };
        })
        .filter((account): account is MetricAccount => account !== null);
      return {
        serial: phone.serial,
        label: phone.marketName || phone.model || phone.manufacturer || phone.serial,
        accounts: slotAccounts,
      };
    }).filter(g => g.accounts.length > 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metricsPhoneList, deviceSlotResults.map(r => r.dataUpdatedAt).join(","), profiles, accountPlatform]);

  const slotMetricAccounts = useMemo(
    () => deviceGroups.flatMap(group => group.accounts),
    [deviceGroups],
  );
  useEffect(() => {
    if (activeTab !== "metrics") return;
    writeUiSpeedLog("statistics-account-selector-ready", {
      deviceGroups: deviceGroups.length,
      slotAccounts: deviceGroups.reduce((sum, group) => sum + group.accounts.length, 0),
      totalMs: Math.round((performance.now() - statsPageStartedAtRef.current) * 10) / 10,
    });
  }, [activeTab, deviceGroups]);
  const unassignedProfiles = useMemo<MetricAccount[]>(
    () => (accountPlatform === "instagram" ? [...(profiles ?? [])] : [])
      .filter(p => !slotMetricAccounts.some(account => account.profile?.id === p.id))
      .sort((a, b) => (a.accountLabel || a.username || "").localeCompare(b.accountLabel || b.username || ""))
      .map(profile => ({
        key: `profile:${profile.id}`,
        username: profile.username,
        label: profile.accountLabel || profile.username,
        profile,
          platform: "instagram" as const,
      })),
    [profiles, slotMetricAccounts, accountPlatform],
  );

  const metricAccounts = useMemo(
    () => [...slotMetricAccounts, ...unassignedProfiles],
    [slotMetricAccounts, unassignedProfiles],
  );

  const selectedMetricAccount = useMemo<MetricAccount | null>(() => {
    if (selectedAccountId) {
      const selected = metricAccounts.find(account =>
        account.key === selectedAccountId || String(account.profile?.id) === selectedAccountId,
      );
      if (selected) return selected;
    }
    return metricAccounts[0] ?? null;
  }, [selectedAccountId, metricAccounts]);

  const selectedProfile = accountPlatform === "instagram" ? selectedMetricAccount?.profile ?? null : null;
  const selectedAccountUsername = selectedMetricAccount?.username ?? selectedProfile?.username ?? "";
  const statsUsername = accountPlatform === "snapchat"
    ? `snapchat__${selectedAccountUsername}`
    : selectedAccountUsername;

  const metricsStats = useMemo(() => {
    if (!selectedProfile) return [];
    return selectedProfile ? (statsMap.get(selectedProfile.id) ?? []) : [];
  }, [selectedProfile, statsMap]);

  const { data: metricsTools } = useQuery<Tool[]>({
    queryKey: selectedProfile ? [`/api/profiles/${selectedProfile.id}/tools`] : ["no-profile"],
    enabled: !!selectedProfile,
  });

  // Mobile-engine counters are persisted separately from the normal profile
  // stats, using the slot username as their key. Always load them for the
  // selected account, even when its device is disconnected or has no current
  // slot configuration; the metrics must remain available across restarts.
  const { data: mobileSlotStats, isLoading: isMobileSlotStatsLoading } = useQuery<{
    daily: Record<string, number>;
    lifetime: Record<string, number>;
    history: Array<{ date: string; counts: Record<string, number> }>;
  }>({
    queryKey: selectedProfile
       ? [`/api/mobile/slot-stats?username=${encodeURIComponent(statsUsername.trim())}`]
      : selectedMetricAccount
         ? [`/api/mobile/slot-stats?username=${encodeURIComponent(statsUsername.trim())}`]
      : ["no-mobile-slot-stats"],
    enabled: activeTab === "metrics" && !!selectedAccountUsername,
    refetchInterval: 30000,
  });

  const getStat = (type: string, date: string) =>
    metricsStats.find((s: any) => s.toolType === type && s.date === date)?.count ?? 0;

  const activeMobileMetricDefs = accountPlatform === "snapchat" ? SNAPCHAT_METRIC_DEFS : MOBILE_METRIC_DEFS;
  const activePieMetricDefs = accountPlatform === "snapchat" ? SNAPCHAT_PIE_METRIC_DEFS : MOBILE_PIE_METRIC_DEFS;
  const mobilePieData = useMemo(() =>
    activePieMetricDefs
      .map(metric => ({
        name: metric.label,
        value: mobileSlotStats?.daily?.[metric.key] ?? 0,
        color: metric.pieColor,
      }))
      .sort((a, b) => b.value - a.value)
      ,
  [mobileSlotStats, accountPlatform]);

  const mobileLifetimePieData = useMemo(() =>
    activePieMetricDefs
      .map(metric => ({
        name: metric.label,
        value: mobileSlotStats?.lifetime?.[metric.key] ?? 0,
        color: metric.pieColor,
      }))
      .sort((a, b) => b.value - a.value)
      ,
  [mobileSlotStats, accountPlatform]);

  const getMobileStat = (key: string, period: "daily" | "lifetime") =>
    mobileSlotStats?.[period]?.[key] ?? 0;

  const totalToday = useMemo(() =>
    activeMobileMetricDefs.reduce((sum, m) =>
      sum + (
        accountPlatform === "snapchat" &&
        (m.key === "snapchat_links_sent" || m.key === "snapchat_mass_snaps")
          ? 0
          : getMobileStat(m.key, "daily")
      ),
    0),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [mobileSlotStats, accountPlatform]);

  const totalLifetime = useMemo(() =>
    activeMobileMetricDefs.reduce((sum, m) =>
      sum + (
        accountPlatform === "snapchat" &&
        (m.key === "snapchat_links_sent" || m.key === "snapchat_mass_snaps")
          ? 0
          : getMobileStat(m.key, "lifetime")
      ),
    0),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [mobileSlotStats, accountPlatform]);

  const humanSessionTool = metricsTools?.find(t => t.type === "human_sessions");
  const humanSessionEnabled = humanSessionTool?.enabled ?? false;

  // Extra tracked metrics (stored via incrementStat with these keys)
  const abdToday    = getStat("abd", today);
  const abdLifetime = getStat("abd", "lifetime");
  const bannedToday    = getStat("banned", today);
  const bannedLifetime = getStat("banned", "lifetime");
  const captchaToday    = getStat("captcha", today);
  const captchaLifetime = getStat("captcha", "lifetime");
  const lockedCount = (profiles ?? []).filter(p => p.accountStatus === "locked").length;

  return (
    <AppLayout>
      <input
        ref={groupIconInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleGroupIconFile}
      />

      <div className="mb-3">
        <h1 className="text-3xl font-bold tracking-tight text-foreground">Automation Stats</h1>
        <p className="text-muted-foreground mt-1">Daily and lifetime performance metrics for all accounts.</p>
        <div className="flex gap-2 mt-4" role="tablist" aria-label="Statistics platform">
          {(["instagram", "snapchat"] as const).map(platform => (
            <button
              key={platform}
              type="button"
              onClick={() => setAccountPlatform(platform)}
              role="tab"
              aria-selected={accountPlatform === platform}
              aria-label={platform === "instagram" ? "Instagram accounts" : "Snapchat accounts"}
              title={platform === "instagram" ? "Instagram accounts" : "Snapchat accounts"}
              className="group relative inline-flex h-9 w-9 items-center justify-center border-0 bg-transparent p-0 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              {platform === "instagram" ? (
                <FaInstagram className={`h-5 w-5 transition-colors ${accountPlatform === platform ? "text-primary" : "text-muted-foreground group-hover:text-foreground"}`} aria-hidden="true" />
              ) : (
                <FaSnapchatGhost className={`h-5 w-5 rounded-full bg-[#FFFC00] p-0.5 transition-opacity ${accountPlatform === platform ? "text-black" : "text-black opacity-60 group-hover:opacity-100"}`} aria-hidden="true" />
              )}
              <span className={`absolute -bottom-1 h-0.5 w-5 rounded-full bg-primary transition-opacity ${accountPlatform === platform ? "opacity-100" : "opacity-0"}`} />
            </button>
          ))}
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-col gap-0">
        <div className="flex items-center gap-3 mb-3">
          <TabsList className="w-fit">
            <TabsTrigger value="farm" className="flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5" />
              Tool Performance
            </TabsTrigger>
            <TabsTrigger value="metrics" className="flex items-center gap-1.5">
              <BarChart2 className="w-3.5 h-3.5" />
              Metrics
            </TabsTrigger>
          </TabsList>
          {activeTab === "metrics" && selectedProfile && (
            <button
              onClick={() => setLocation(`/profiles/${selectedProfile.id}`)}
              className="flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-wide text-foreground hover:text-primary transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" />
              Account Settings
            </button>
          )}
        </div>


        {/* ── Metrics Tab ─────────────────────────────────────────────────────── */}
        <TabsContent value="metrics" className="mt-0">
          <div className="flex flex-col gap-4">
            {/* Account selector — grouped by device */}
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-muted-foreground whitespace-nowrap">Account:</span>
              <Select
                value={selectedMetricAccount?.key ?? ""}
                onValueChange={setSelectedAccountId}
              >
                <SelectTrigger className="w-72">
                  <SelectValue placeholder="Select account…" />
                </SelectTrigger>
                <SelectContent className="max-h-[20rem] overflow-y-auto">
                  {deviceGroups.length > 0 ? (
                    <>
                      {deviceGroups.map(group => (
                        <SelectGroup key={group.serial}>
                          <SelectLabel className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground px-2 py-1.5">
                            <Smartphone className="w-3 h-3" />
                            {group.label}
                          </SelectLabel>
                          {group.accounts.map(account => (
                            <SelectItem key={account.key} value={account.key} className="pl-6">
                              {account.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                        {unassignedProfiles.length > 0 && (
                        <SelectGroup>
                          <SelectLabel className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground px-2 py-1.5">
                            Other
                          </SelectLabel>
                          {unassignedProfiles.map(account => (
                            <SelectItem key={account.key} value={account.key} className="pl-6">
                              {account.label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                    </>
                  ) : (
                    // Fallback flat list when no device data yet
                    unassignedProfiles.map(account => (
                      <SelectItem key={account.key} value={account.key}>
                        {account.label}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              {accountPlatform === "instagram" && selectedMetricAccount?.serial !== undefined && selectedMetricAccount.slotIndex !== undefined ? (
                <MetricsSlotTrustScoreBadge
                  serial={selectedMetricAccount.serial}
                  slotIdx={selectedMetricAccount.slotIndex}
                />
              ) : accountPlatform === "snapchat" && selectedMetricAccount ? (
                <span className="text-[11px] text-muted-foreground whitespace-nowrap">Snapchat slot</span>
              ) : (
                <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                  No device slot
                </span>
              )}
            </div>

            {!selectedMetricAccount ? (
              <Card className="desktop-card border-none shadow-sm">
                <CardContent className="py-16 text-center text-muted-foreground">
                  No accounts found. Add an account to view metrics.
                </CardContent>
              </Card>
            ) : (
              <>
                {/* Mobile-engine metrics for the selected account slot */}
                <Card className="desktop-card border-none shadow-sm">
                  <CardHeader className="border-b border-border/50 bg-muted/5 pb-3">
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <Smartphone className="w-4 h-4 text-primary" />
                      Mobile Engine Metrics
                      <span className="text-[11px] font-normal text-muted-foreground ml-1">
                        @{selectedAccountUsername}
                      </span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="pt-4 space-y-4">
                    {isMobileSlotStatsLoading ? (
                      <div className="h-48 flex items-center justify-center text-muted-foreground text-sm">
                        Loading account metrics…
                      </div>
                    ) : (
                      <>
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                          {([
                            { title: "Today's Activity", data: mobilePieData, empty: "No mobile activity recorded today" },
                            { title: "Lifetime Activity", data: mobileLifetimePieData, empty: "No lifetime mobile activity recorded" },
                          ] as const).map(chart => (
                            <div key={chart.title} className="rounded-lg border border-border/50 bg-muted/5 p-3">
                              <p className="text-xs font-semibold text-muted-foreground mb-2">{chart.title}</p>
                              {chart.data.every(entry => entry.value === 0) ? (
                                <div className="h-44 flex items-center justify-center text-muted-foreground text-xs">
                                  {chart.empty}
                                </div>
                              ) : (
                                <div className="flex gap-3 items-center">
                                  <div className="flex-1 min-w-0 max-h-[190px] overflow-y-auto space-y-0.5 pr-1">
                                    {(() => {
                                      const total = chart.data.reduce((sum, entry) => sum + entry.value, 0);
                                      return chart.data.map(entry => (
                                        <div key={entry.name} className="flex items-center justify-between gap-1.5 py-0.5">
                                          <div className="flex items-center gap-1.5 min-w-0">
                                            <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: entry.color }} />
                                            <span className="text-[10px] text-muted-foreground truncate">{entry.name}</span>
                                          </div>
                                          <span className="text-[10px] font-semibold text-foreground shrink-0 tabular-nums">
                                            {total > 0 ? `${(entry.value / total * 100).toFixed(1)}%` : "0.0%"}
                                          </span>
                                        </div>
                                      ));
                                    })()}
                                  </div>
                                  <div className="shrink-0 w-[170px]">
                                    <ResponsiveContainer width="100%" height={205}>
                                      <PieChart>
                                        <Pie data={chart.data} cx="50%" cy="50%" innerRadius={46} outerRadius={74} paddingAngle={2} dataKey="value">
                                          {chart.data.map((entry, idx) => <Cell key={idx} fill={entry.color} />)}
                                        </Pie>
                                        <Tooltip formatter={(value: number, name: string) => [value.toLocaleString(), name]} contentStyle={{ fontSize: 12, borderRadius: 8 }} />
                                      </PieChart>
                                    </ResponsiveContainer>
                                  </div>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                      </>
                    )}
                  </CardContent>
                </Card>

                {/* Action data points — wired to mobile slot stats */}
                <Card className="desktop-card border-none shadow-sm">
                  <CardHeader className="border-b border-border/50 bg-muted/5 pb-3">
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <Zap className="w-4 h-4 text-primary" />
                      Action Totals
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="pt-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                      {/* Grand totals */}
                      <div className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Total Today</span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{totalToday.toLocaleString()}</span>
                        <span className="text-[10px] text-muted-foreground">all actions</span>
                      </div>
                      <div className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Total Lifetime</span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{totalLifetime.toLocaleString()}</span>
                        <span className="text-[10px] text-muted-foreground">all actions</span>
                      </div>
                      {/* Per-action breakdown from mobile slot stats */}
                  {activeMobileMetricDefs.map(m => (
                        <div key={m.key} className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                          <span className={`text-[10px] font-bold uppercase tracking-wide flex items-center gap-1 ${m.color}`}>
                            {m.icon}{m.label}
                          </span>
                          <span className="text-2xl font-bold tabular-nums text-foreground">{getMobileStat(m.key, "daily").toLocaleString()}</span>
                          <span className="text-[10px] text-muted-foreground">today · {getMobileStat(m.key, "lifetime").toLocaleString()} lifetime</span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                {accountPlatform === "snapchat" && (
                  <Card className="desktop-card border-none shadow-sm">
                    <CardHeader className="border-b border-border/50 bg-muted/5 pb-3">
                      <CardTitle className="text-sm font-semibold flex items-center gap-2">
                        <Activity className="w-4 h-4 text-primary" />
                        Daily Action History
                      </CardTitle>
                      <p className="text-[11px] text-muted-foreground">
                        Recorded totals for each UTC date. Dates without recorded actions are not listed.
                      </p>
                    </CardHeader>
                    <CardContent className="pt-3">
                      {(mobileSlotStats?.history ?? []).length === 0 ? (
                        <div className="py-8 text-center text-xs text-muted-foreground">
                          No daily action history has been recorded for this slot.
                        </div>
                      ) : (
                        <div className="max-h-[420px] overflow-auto rounded-md border border-border/50">
                          <table className="min-w-max w-full text-xs">
                            <thead className="sticky top-0 z-10 bg-background">
                              <tr className="border-b border-border/60 text-muted-foreground">
                                <th className="px-3 py-2 text-left font-semibold">Date (UTC)</th>
                                <th className="px-3 py-2 text-right font-semibold">Cycles</th>
                                <th className="px-3 py-2 text-right font-semibold">Total actions</th>
                                {SNAPCHAT_ACTION_HISTORY_DEFS.map(metric => (
                                  <th key={metric.key} className="px-3 py-2 text-right font-semibold whitespace-nowrap">
                                    {metric.label}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {(mobileSlotStats?.history ?? []).map(day => {
                                const actionTotal = SNAPCHAT_ACTION_HISTORY_DEFS.reduce(
                                  (sum, metric) => sum + (
                                    metric.key === "snapchat_links_sent" ? 0 : (day.counts[metric.key] ?? 0)
                                  ),
                                  0,
                                );
                                return (
                                  <tr key={day.date} className="border-b border-border/40 last:border-0 hover:bg-muted/30">
                                    <td className="px-3 py-2 font-medium whitespace-nowrap">{day.date}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">{(day.counts.cycles ?? 0).toLocaleString()}</td>
                                    <td className="px-3 py-2 text-right tabular-nums font-semibold">{actionTotal.toLocaleString()}</td>
                                    {SNAPCHAT_ACTION_HISTORY_DEFS.map(metric => (
                                      <td key={metric.key} className="px-3 py-2 text-right tabular-nums">
                                        {(day.counts[metric.key] ?? 0).toLocaleString()}
                                      </td>
                                    ))}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )}

                {/* Account health & system data points are Instagram profile metrics. */}
                {accountPlatform === "instagram" && <Card className="desktop-card border-none shadow-sm">
                  <CardHeader className="border-b border-border/50 bg-muted/5 pb-3">
                    <CardTitle className="text-sm font-semibold flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 text-primary" />
                      Account Health &amp; System
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="pt-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">

                      {/* ABD dismissed */}
                      <div className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-amber-500 flex items-center gap-1">
                          <ShieldAlert className="w-3 h-3" />ABD Dismissed
                        </span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{abdToday.toLocaleString()}</span>
                        <span className="text-[10px] text-muted-foreground">today · {abdLifetime.toLocaleString()} lifetime</span>
                      </div>

                      {/* Captchas encountered */}
                      <div className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-yellow-500 flex items-center gap-1">
                          <Activity className="w-3 h-3" />Captchas Hit
                        </span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{captchaToday.toLocaleString()}</span>
                        <span className="text-[10px] text-muted-foreground">today · {captchaLifetime.toLocaleString()} lifetime</span>
                      </div>

                      {/* Bans / suspensions detected */}
                      <div className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-destructive flex items-center gap-1">
                          <PhoneOff className="w-3 h-3" />Bans Detected
                        </span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{bannedToday.toLocaleString()}</span>
                        <span className="text-[10px] text-muted-foreground">today · {bannedLifetime.toLocaleString()} lifetime</span>
                      </div>

                      {/* Locked accounts */}
                      <div className="rounded-lg border border-border/50 bg-muted/5 p-3 flex flex-col gap-1">
                        <span className="text-[10px] font-bold uppercase tracking-wide text-red-500 flex items-center gap-1">
                          <Lock className="w-3 h-3" />Locked
                        </span>
                        <span className="text-2xl font-bold tabular-nums text-foreground">{lockedCount.toLocaleString()}</span>
                        <span className="text-[10px] text-muted-foreground">accounts currently locked</span>
                      </div>

                    </div>
                  </CardContent>
                </Card>}

              </>
            )}
          </div>
        </TabsContent>

        {/* ── Phone Farm Tab ───────────────────────────────────────────────────── */}
        <TabsContent value="farm" className="mt-0">
          <PhoneFarmTab platform={accountPlatform} />
        </TabsContent>
      </Tabs>
    </AppLayout>
  );
}

function PhoneFarmTab({ platform }: { platform: "instagram" | "snapchat" }) {
  const { data: rawProfiles } = useProfiles();
  const profiles = useMemo(() => rawProfiles?.filter(p => !p.isTemplate) ?? [], [rawProfiles]);

  const { data, isLoading, isError } = useQuery<{ phones: FarmPhone[]; adbFound: boolean }>({
    queryKey: ["/api/mobile/usb-phones"],
    refetchInterval: 15000,
  });

  const { data: farmData } = useQuery<{ devices: { serial: string; slotIndex: number }[] }>({
    queryKey: ["/api/mobile/farm-devices"],
    refetchInterval: 30000,
  });

  // Sort phones by farm slot index (Device 1 first) to match Phone Farm page order.
  const phones = (() => {
    const raw = data?.phones ?? [];
    const slotMap = new Map((farmData?.devices ?? []).map(d => [d.serial, d.slotIndex]));
    return [...raw].sort((a, b) => (slotMap.get(a.serial) ?? Infinity) - (slotMap.get(b.serial) ?? Infinity));
  })();

  const [farmColOrder, setFarmColOrder] = usePersistentSetting<string[]>(
    "farm_col_order",
    FARM_STAT_LABELS.map(s => s.key),
    (stored, defaults) => {
      // Older split builds could save the same column key more than once.
      // Deduplicate before rendering: duplicate session_tool columns mount
      // duplicate toggle controls for every device slot.
      const filtered = [...new Set(stored.filter(k => defaults.includes(k)))];
      const newKeys = defaults.filter(k => !filtered.includes(k));
      return [...filtered, ...newKeys];
    },
  );

  const [farmSortKey, setFarmSortKey] = usePersistentSetting<string | null>("farm_sort_key", null);
  const [farmSortDir, setFarmSortDir] = usePersistentSetting<"desc" | "asc">("farm_sort_dir", "desc");

  const cycleFarmSort = (key: string) => {
    if (farmSortKey === key) {
      setFarmSortDir(farmSortDir === "desc" ? "asc" : "desc");
    } else {
      setFarmSortKey(key);
      setFarmSortDir(key === "account" ? "asc" : "desc");
    }
  };

  const farmDragColRef = useRef<string | null>(null);
  const [farmDragOverCol, setFarmDragOverCol] = useState<string | null>(null);

  const [farmManageColsOpen, setFarmManageColsOpen] = useState(false);

  const [farmColWidths, setFarmColWidths] = usePersistentSetting<Record<string, number>>(
    "farm_col_widths_px",
    FARM_DEFAULT_COL_WIDTHS,
    (s, d) => ({ ...d, ...s }),
  );

  const [farmVisibleCols, setFarmVisibleCols] = usePersistentSetting<Record<string, boolean>>(
    "farm_visible_cols",
    Object.fromEntries(FARM_STAT_LABELS.map(s => [s.key, true])),
    (stored, defaults) => ({ ...defaults, ...stored }),
  );

  const [snapchatColOrder, setSnapchatColOrder] = usePersistentSetting<string[]>(
    "snapchat_farm_col_order",
    SNAPCHAT_FARM_STAT_LABELS.map(s => s.key),
    (stored, defaults) => {
      const filtered = [...new Set(stored.filter(k => defaults.includes(k)))];
      if (!filtered.includes("trustscore")) {
        const sessionIndex = filtered.indexOf("session_tool");
        filtered.splice(sessionIndex >= 0 ? sessionIndex : 0, 0, "trustscore");
      }
      if (!filtered.includes("snapchat_links_sent")) {
        const repliesIndex = filtered.indexOf("snapchat_replies");
        filtered.splice(repliesIndex >= 0 ? repliesIndex + 1 : filtered.length, 0, "snapchat_links_sent");
      }
      return [...filtered, ...defaults.filter(k => !filtered.includes(k))];
    },
  );
  const [snapchatColWidths, setSnapchatColWidths] = usePersistentSetting<Record<string, number>>(
    "snapchat_farm_col_widths_px",
    SNAPCHAT_FARM_DEFAULT_COL_WIDTHS,
    (stored, defaults) => ({ ...defaults, ...stored }),
  );
  const [snapchatVisibleCols, setSnapchatVisibleCols] = usePersistentSetting<Record<string, boolean>>(
    "snapchat_farm_visible_cols",
    Object.fromEntries(SNAPCHAT_FARM_STAT_LABELS.map(s => [s.key, true])),
    (stored, defaults) => ({ ...defaults, ...stored }),
  );

  const statLabels = platform === "snapchat" ? SNAPCHAT_FARM_STAT_LABELS : FARM_STAT_LABELS;
  const activeColOrder = platform === "snapchat" ? snapchatColOrder : farmColOrder;
  const activeColWidths = platform === "snapchat" ? snapchatColWidths : farmColWidths;
  const activeVisibleCols = platform === "snapchat" ? snapchatVisibleCols : farmVisibleCols;
  const activeDefaultColWidths = platform === "snapchat"
    ? SNAPCHAT_FARM_DEFAULT_COL_WIDTHS
    : FARM_DEFAULT_COL_WIDTHS;
  const setActiveColOrder = (next: string[]) => {
    if (platform === "snapchat") setSnapchatColOrder(next);
    else setFarmColOrder(next);
  };
  const setActiveColWidths = (next: Record<string, number>) => {
    if (platform === "snapchat") setSnapchatColWidths(next);
    else setFarmColWidths(next);
  };
  const setActiveVisibleCols = (next: Record<string, boolean>) => {
    if (platform === "snapchat") setSnapchatVisibleCols(next);
    else setFarmVisibleCols(next);
  };
  const nudgeColumnWidth = (key: string, delta: number) => {
    const v = Math.max(1, Math.min(600, (activeColWidths[key] ?? activeDefaultColWidths[key] ?? 80) + delta));
    setActiveColWidths({ ...activeColWidths, [key]: v });
  };
  const moveColumn = (key: string, dir: -1 | 1) => {
    const idx = activeColOrder.indexOf(key);
    if (idx === -1) return;
    const next = [...activeColOrder];
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= next.length) return;
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    setActiveColOrder(next);
  };

  const orderedLabels = activeColOrder
    .map(k => statLabels.find(s => s.key === k))
    .filter((label, index, labels) =>
      Boolean(label) && labels.findIndex(candidate => candidate?.key === label?.key) === index,
    )
    .filter(label => label && activeVisibleCols[label.key] !== false) as typeof FARM_STAT_LABELS;
  const colCount = 1 + orderedLabels.length;

  return (
    <Card className="desktop-card border-none shadow-sm flex flex-col">
      <CardHeader className="border-b border-border/50 bg-muted/5 flex flex-row items-center justify-between py-3">
        <CardTitle className="text-lg flex items-center gap-2">
          <Activity className="w-5 h-5 text-primary" /> Tool Performance
        </CardTitle>
        <div className="relative">
          <button
            onClick={() => setFarmManageColsOpen(o => !o)}
            data-testid={`button-manage-columns-${platform}`}
            aria-expanded={farmManageColsOpen}
            className="flex items-center gap-1.5 text-xs text-foreground hover:text-foreground transition-colors px-2 py-1.5 rounded hover:bg-muted/40"
          >
            <Settings2 className="w-3.5 h-3.5" /> MANAGE COLUMNS
          </button>
          {farmManageColsOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setFarmManageColsOpen(false)} />
              <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 bg-background border border-border rounded-lg shadow-2xl w-[480px] max-h-[80vh] overflow-y-auto">
                <div className="px-5 pt-4 pb-3 border-b border-border">
                  <p className="text-sm font-semibold">
                    {platform === "snapchat" ? "Snapchat Tool Performance Columns" : "Tool Performance Columns"}
                  </p>
                </div>
                <div className="p-4 grid grid-cols-2 gap-x-4 gap-y-1">
                  {/* Account / Device column width (always shown, not togglable) */}
                  {(() => {
                    const key = "account";
                    const label = "Device / Account";
                    return (
                      <div key={key} className="flex items-center gap-1 mb-1">
                        <div className="flex flex-col mr-0.5">
                          <button disabled className="h-4 w-4 flex items-center justify-center rounded text-muted-foreground opacity-20"><ChevronUp className="w-2.5 h-2.5" /></button>
                          <button disabled className="h-4 w-4 flex items-center justify-center rounded text-muted-foreground opacity-20"><ChevronDown className="w-2.5 h-2.5" /></button>
                        </div>
                        <label className="text-xs w-16 text-muted-foreground shrink-0 truncate" title={label}>{label}</label>
                        <button onClick={() => nudgeColumnWidth(key, -10)} title="Narrow column" data-testid={`button-narrow-stats-column-${platform}-${key}`} className="h-6 w-6 flex items-center justify-center border border-border rounded bg-background hover:bg-muted/40 text-muted-foreground transition-colors shrink-0"><ChevronLeft className="w-3 h-3" /></button>
                        <input
                          type="number" min={1} max={600}
                          value={activeColWidths[key] ?? activeDefaultColWidths[key] ?? 80}
                          data-testid={`input-stats-column-width-${platform}-${key}`}
                          onChange={e => {
                            const v = Math.max(1, Math.min(600, Number(e.target.value)));
                            setActiveColWidths({ ...activeColWidths, [key]: v });
                          }}
                          className="h-6 w-14 text-xs border border-border rounded px-1.5 bg-background text-center"
                        />
                        <button onClick={() => nudgeColumnWidth(key, 10)} title="Widen column" data-testid={`button-widen-stats-column-${platform}-${key}`} className="h-6 w-6 flex items-center justify-center border border-border rounded bg-background hover:bg-muted/40 text-muted-foreground transition-colors shrink-0"><ChevronRight className="w-3 h-3" /></button>
                      </div>
                    );
                  })()}
                  {activeColOrder.map((key, idx) => {
                    const col = statLabels.find(s => s.key === key);
                    if (!col) return null;
                    const visible = activeVisibleCols[key] !== false;
                    return (
                      <div key={key} className="flex items-center gap-1 mb-1">
                        <div className="flex flex-col mr-0.5">
                          <button
                            onClick={() => moveColumn(key, -1)}
                            disabled={idx === 0}
                            data-testid={`button-move-stats-column-up-${platform}-${key}`}
                            className="h-4 w-4 flex items-center justify-center rounded hover:bg-muted/40 text-muted-foreground disabled:opacity-20 transition-colors"
                          >
                            <ChevronUp className="w-2.5 h-2.5" />
                          </button>
                          <button
                            onClick={() => moveColumn(key, 1)}
                            disabled={idx === activeColOrder.length - 1}
                            data-testid={`button-move-stats-column-down-${platform}-${key}`}
                            className="h-4 w-4 flex items-center justify-center rounded hover:bg-muted/40 text-muted-foreground disabled:opacity-20 transition-colors"
                          >
                            <ChevronDown className="w-2.5 h-2.5" />
                          </button>
                        </div>
                        <Checkbox
                          id={`farm-col-${key}`}
                          checked={visible}
                          onCheckedChange={checked => {
                            setActiveVisibleCols({ ...activeVisibleCols, [key]: !!checked });
                          }}
                          data-testid={`checkbox-stats-column-${platform}-${key}`}
                          className="shrink-0"
                        />
                        <label
                          htmlFor={`farm-col-${key}`}
                          className={`text-xs w-12 shrink-0 truncate cursor-pointer select-none ${col.color}`}
                          title={col.label}
                        >
                          {col.label}
                        </label>
                        <button onClick={() => nudgeColumnWidth(key, -10)} title="Narrow column" data-testid={`button-narrow-stats-column-${platform}-${key}`} className="h-6 w-6 flex items-center justify-center border border-border rounded bg-background hover:bg-muted/40 text-muted-foreground transition-colors shrink-0"><ChevronLeft className="w-3 h-3" /></button>
                        <input
                          type="number" min={1} max={600}
                          value={activeColWidths[key] ?? activeDefaultColWidths[key] ?? 80}
                          data-testid={`input-stats-column-width-${platform}-${key}`}
                          onChange={e => {
                            const v = Math.max(1, Math.min(600, Number(e.target.value)));
                            setActiveColWidths({ ...activeColWidths, [key]: v });
                          }}
                          className="h-6 w-14 text-xs border border-border rounded px-1.5 bg-background text-center"
                        />
                        <button onClick={() => nudgeColumnWidth(key, 10)} title="Widen column" data-testid={`button-widen-stats-column-${platform}-${key}`} className="h-6 w-6 flex items-center justify-center border border-border rounded bg-background hover:bg-muted/40 text-muted-foreground transition-colors shrink-0"><ChevronRight className="w-3 h-3" /></button>
                      </div>
                    );
                  })}
                </div>
                <div className="px-4 pb-4">
                  <button
                    onClick={() => {
                      if (platform === "snapchat") {
                        setSnapchatColOrder(SNAPCHAT_FARM_STAT_LABELS.map(s => s.key));
                        setSnapchatVisibleCols(Object.fromEntries(SNAPCHAT_FARM_STAT_LABELS.map(s => [s.key, true])));
                        setSnapchatColWidths(SNAPCHAT_FARM_DEFAULT_COL_WIDTHS);
                      } else {
                        setFarmColOrder(FARM_STAT_LABELS.map(s => s.key));
                        setFarmVisibleCols(Object.fromEntries(FARM_STAT_LABELS.map(s => [s.key, true])));
                        setFarmColWidths(FARM_DEFAULT_COL_WIDTHS);
                        localStorage.removeItem("farm_col_widths_px");
                      }
                    }}
                    data-testid={`button-reset-stats-columns-${platform}`}
                    className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    Reset to defaults
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </CardHeader>
      <CardContent className="p-0 flex flex-col">
        <div className="overflow-x-auto">
          <table className="text-sm table-fixed">
            <colgroup>
              <col style={{ width: `${activeColWidths.account ?? activeDefaultColWidths.account}px` }} />
              {orderedLabels.map(s => (
                <col key={s.key} style={{ width: `${activeColWidths[s.key] ?? activeDefaultColWidths[s.key] ?? 80}px` }} />
              ))}
            </colgroup>
            <thead className="text-xs bg-muted/30 text-foreground border-b border-border/50">
              <tr>
                <th
                  onClick={() => cycleFarmSort("account")}
                  aria-sort={farmSortKey === "account" ? (farmSortDir === "asc" ? "ascending" : "descending") : "none"}
                  title="Sort by account slot"
                  data-testid={`button-sort-stats-account-${platform}`}
                  className={`px-4 py-3 font-bold uppercase tracking-wide text-left cursor-pointer select-none ${farmSortKey === "account" ? "text-primary" : ""}`}
                  style={{ width: `${activeColWidths.account ?? activeDefaultColWidths.account}px` }}
                >
                  Device / Account
                </th>
                {orderedLabels.map(s => {
                  const isSorted = farmSortKey === s.key;
                  const isDragTarget = farmDragOverCol === s.key;
                  return (
                    <th
                      key={s.key}
                      draggable
                      onDragStart={e => { farmDragColRef.current = s.key; e.dataTransfer.effectAllowed = "move"; }}
                      onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (farmDragColRef.current && farmDragColRef.current !== s.key) setFarmDragOverCol(s.key); }}
                      onDrop={e => {
                        e.preventDefault();
                        const from = farmDragColRef.current;
                        farmDragColRef.current = null;
                        setFarmDragOverCol(null);
                        if (!from || from === s.key) return;
                        const fromIdx = activeColOrder.indexOf(from);
                        const toIdx = activeColOrder.indexOf(s.key);
                        if (fromIdx === -1 || toIdx === -1) return;
                        const next = [...activeColOrder];
                        next.splice(fromIdx, 1);
                        next.splice(toIdx, 0, from);
                        setActiveColOrder(next);
                      }}
                      onDragEnd={() => { farmDragColRef.current = null; setFarmDragOverCol(null); }}
                      onClick={() => { if (s.key !== "trustscore" && s.key !== "session_tool") cycleFarmSort(s.key); }}
                      className={`px-3 py-3 font-bold text-center uppercase tracking-wide text-[10px] select-none ${s.key !== "trustscore" && s.key !== "session_tool" ? "cursor-pointer" : "cursor-default"} ${isDragTarget ? "bg-primary/5 border-l-2 border-l-primary" : ""}`}
                    >
                      <span className={`inline-flex items-center gap-1 ${s.color}`}>
                        {s.icon} {s.label}
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {isLoading ? (
                Array.from({ length: 3 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td colSpan={colCount} className="px-5 py-4 bg-muted/10 h-12" />
                  </tr>
                ))
              ) : isError ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-12 text-center text-muted-foreground text-sm">
                    <div className="flex items-center justify-center gap-2">
                      <PhoneOff className="w-4 h-4" /> Failed to load device list.
                    </div>
                  </td>
                </tr>
              ) : !data?.adbFound ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-12 text-center text-muted-foreground text-sm">
                    ADB not found — make sure the API server is running on Windows with ADB installed.
                  </td>
                </tr>
              ) : phones.length === 0 ? (
                <tr>
                  <td colSpan={colCount} className="px-5 py-12 text-center text-muted-foreground text-sm">
                    <div className="flex items-center justify-center gap-2">
                      <PhoneOff className="w-4 h-4" /> No phones connected via USB.
                    </div>
                  </td>
                </tr>
              ) : (
                phones.map(phone => (
                  <PhoneFarmPhoneSection
                    key={phone.serial}
                    phone={phone}
                    platform={platform}
                    statLabels={statLabels}
                    farmColOrder={orderedLabels.map(s => s.key)}
                    farmSortKey={farmSortKey}
                    farmSortDir={farmSortDir}
                    profiles={profiles}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
