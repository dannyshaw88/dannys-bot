import type { SnapchatToolSettings } from "../settings/snapchat";

export type SnapchatRunnableToolKey = Exclude<keyof SnapchatToolSettings, "shuffleToolOrder">;

export type DeviceSwipeGesture = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  durationMinMs: number;
  durationMaxMs: number;
  jitterX: number;
  jitterY: number;
  startJitterMinY?: number;
  startJitterMaxY?: number;
  pauseMinMs?: number;
  pauseMaxMs?: number;
  settleMinMs?: number;
  settleMaxMs?: number;
};

export type UiNode = {
  text: string;
  desc: string;
  resourceId: string;
  className: string;
  packageName: string;
  clickable: boolean;
  focusable: boolean;
  focused: boolean;
  selected: boolean;
  visibleToUser?: boolean;
  scrollable?: boolean;
  bounds: [number, number, number, number];
};

export type UiState = { xml: string; nodes: UiNode[] };

export type SnapchatAddFriendsCycleState = {
  totalTarget: number;
  addedCount: number;
  processedFriendKeys: Set<string>;
  nextFriendName?: string;
};

export type SnapchatContext = {
  serial: string;
  slotId?: string;
  slotIdx?: number;
  targetUsername?: string;
  path: any;
  pickLocalFolderImage: (
    serial: string,
    opts: {
      folderPath: string;
      random: boolean;
      noRepeat: boolean;
      slotIdx?: number;
      onLog?: (message: string) => void;
    },
  ) => Promise<string | null>;
  pickLocalFolderVideo: (
    serial: string,
    opts: {
      folderPath: string;
      random: boolean;
      excludeFileNames?: string[];
      onLog?: (message: string) => void;
    },
  ) => Promise<string | null>;
  tools: SnapchatToolSettings;
  getToolEnabled?: (tool: SnapchatRunnableToolKey) => boolean | null | Promise<boolean | null>;
  onLog: (message: string) => void;
  getFriendRequestCooldownUntil?: () => Promise<number | null>;
  onFriendRequestCooldown?: (until: number, toolName: "Add Friends" | "Accept Friends") => Promise<void>;
  onAccountNotFound?: (username: string) => Promise<void>;
  onProgress: () => void;
  /** Replay boundary only: runs after the real action and its post-action navigation. */
  onAddFriendsStepComplete?: (step: {
    action: "add" | "skip" | "dismiss";
    friendName: string;
  }) => Promise<void>;
  onMetric?: (
    key:
      | "snapchat_add_friends"
      | "snapchat_accept_friends"
      | "snapchat_replies"
      | "snapchat_links_sent"
      | "snapchat_uploads"
      | "snapchat_mass_snaps"
      | "snapchat_spotlights"
      | "snapchat_spotlight_likes"
      | "snapchat_discoveries"
      | "snapchat_discover_likes"
      | "snapchat_snaps",
    count?: number,
  ) => void;
  isAborted: () => boolean;
  effectiveTypingProfile: (serial: string) => any;
  sleep: (milliseconds: number, timingMode?: "static" | "exact") => Promise<void>;
  swipeGesture?: DeviceSwipeGesture;
};
