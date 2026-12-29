import { snapchatToolSettingsDefaults, type SnapchatToolSettings } from "@/pages/snapchatSettings";
import { AddFriendsSetting } from "./AddFriendsSetting";
import { MassSnapSetting } from "./MassSnapSetting";
import { ReplyUnreadChatsSetting } from "./ReplyUnreadChatsSetting";
import { ShuffleToolOrderSetting } from "./ShuffleToolOrderSetting";
import { UploadSnapSetting } from "./UploadSnapSetting";
import { UploadVideoSetting } from "./UploadVideoSetting";
import { ViewSnapsSetting } from "./ViewSnapsSetting";
import { ViewSpotlightsSetting } from "./ViewSpotlightsSetting";
import { ViewDiscoverSetting } from "./ViewDiscoverSetting";

export type SnapchatToolKey = Exclude<keyof SnapchatToolSettings, "shuffleToolOrder" | "acceptFriends">;

type SnapchatSettingsPanelProps = {
  settings: SnapchatToolSettings;
  loading: boolean;
  phoneSerial?: string;
  slotIdx?: number;
  slotId?: string;
  onShuffleChange: (value: boolean) => void;
  onToolUpdate: (tool: SnapchatToolKey, patch: Record<string, unknown>) => void;
};

export function SnapchatSettingsPanel({
  settings,
  loading,
  phoneSerial,
  slotIdx,
  slotId,
  onShuffleChange,
  onToolUpdate,
}: SnapchatSettingsPanelProps) {
  // Older slots may not have the newly added weekly schedule fields. Merge
  // per-tool defaults locally as well as during hydration so they still render.
  const uploadSnapSettings = {
    ...snapchatToolSettingsDefaults.uploadSnap,
    ...settings.uploadSnap,
  };
  const uploadVideoSettings = {
    ...snapchatToolSettingsDefaults.uploadVideo,
    ...settings.uploadVideo,
  };
  const massSnapSettings = {
    ...snapchatToolSettingsDefaults.massSnap,
    ...settings.massSnap,
  };
  const addFriendsSettings = {
    ...snapchatToolSettingsDefaults.addFriends,
    ...settings.addFriends,
    splitAdds: settings.addFriends?.splitAdds === true,
    dismissNonEnglish: settings.addFriends?.dismissNonEnglish === true,
    onlyUsersContainingEnabled: settings.addFriends?.onlyUsersContainingEnabled === true,
    onlyUsersContainingWords: typeof settings.addFriends?.onlyUsersContainingWords === "string"
      ? settings.addFriends.onlyUsersContainingWords
      : "",
    onlyUsersContainingFileName: typeof settings.addFriends?.onlyUsersContainingFileName === "string"
      ? settings.addFriends.onlyUsersContainingFileName
      : "",
    avoidUsersContainingEnabled: settings.addFriends?.avoidUsersContainingEnabled === true,
    avoidUsersContainingWords: typeof settings.addFriends?.avoidUsersContainingWords === "string"
      ? settings.addFriends.avoidUsersContainingWords
      : "",
    avoidUsersContainingFileName: typeof settings.addFriends?.avoidUsersContainingFileName === "string"
      ? settings.addFriends.avoidUsersContainingFileName
      : "",
  };
  const replyUnreadChatsSettings = {
    ...snapchatToolSettingsDefaults.replyUnreadChats,
    ...settings.replyUnreadChats,
  };
  const viewStoriesSettings = {
    ...snapchatToolSettingsDefaults.viewStories,
    ...settings.viewStories,
  };
  const viewDiscoverSettings = {
    ...snapchatToolSettingsDefaults.viewDiscover,
    ...settings.viewDiscover,
  };
  const viewSnapsSettings = {
    ...snapchatToolSettingsDefaults.viewSnaps,
    ...settings.viewSnaps,
  };

  return (
    <div className="bg-card border border-border rounded-xl p-5 space-y-5">
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider">(STEP2)</p>
          <ShuffleToolOrderSetting
            value={settings.shuffleToolOrder}
            disabled={loading}
            id={`snapchat-shuffle-tool-order-${slotIdx ?? 0}`}
            onChange={onShuffleChange}
          />
        </div>
      </div>
      <UploadSnapSetting
        value={uploadSnapSettings}
        loading={loading}
        phoneSerial={phoneSerial}
        slotIdx={slotIdx}
        onUpdate={patch => onToolUpdate("uploadSnap", patch as Record<string, unknown>)}
      />
      <UploadVideoSetting
        value={uploadVideoSettings}
        loading={loading}
        phoneSerial={phoneSerial}
        slotIdx={slotIdx}
        onUpdate={patch => onToolUpdate("uploadVideo", patch as Record<string, unknown>)}
      />
      <MassSnapSetting
        value={massSnapSettings}
        loading={loading}
        slotIdx={slotIdx}
        onUpdate={patch => onToolUpdate("massSnap", patch as Record<string, unknown>)}
      />
      <AddFriendsSetting
        key={`${phoneSerial ?? ""}:${slotIdx ?? 0}`}
        value={addFriendsSettings}
        loading={loading}
        phoneSerial={phoneSerial}
        slotIdx={slotIdx}
        slotId={slotId}
        onUpdate={patch => onToolUpdate("addFriends", patch as Record<string, unknown>)}
      />
      <ViewSpotlightsSetting
        value={viewStoriesSettings}
        loading={loading}
        onUpdate={patch => onToolUpdate("viewStories", patch as Record<string, unknown>)}
      />
      <ViewDiscoverSetting
        value={viewDiscoverSettings}
        loading={loading}
        onUpdate={patch => onToolUpdate("viewDiscover", patch as Record<string, unknown>)}
      />
      <ViewSnapsSetting
        value={viewSnapsSettings}
        loading={loading}
        onUpdate={patch => onToolUpdate("viewSnaps", patch as Record<string, unknown>)}
      />
      <ReplyUnreadChatsSetting
        value={replyUnreadChatsSettings}
        loading={loading}
        phoneSerial={phoneSerial}
        slotIdx={slotIdx}
        onUpdate={patch => onToolUpdate("replyUnreadChats", patch as Record<string, unknown>)}
      />
    </div>
  );
}
