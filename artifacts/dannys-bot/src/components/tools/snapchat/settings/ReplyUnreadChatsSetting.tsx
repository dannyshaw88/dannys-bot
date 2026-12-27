import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ReplyUnreadChatsSettings } from "@/pages/snapchatSettings/replyUnreadChats";
import { ToolSettingFrame } from "./ToolSettingFrame";
import { WeeklyDaySchedule } from "./WeeklyDaySchedule";

type ReplyUnreadChatsSettingProps = {
  value: ReplyUnreadChatsSettings;
  loading: boolean;
  phoneSerial?: string;
  slotIdx?: number;
  onUpdate: (patch: Partial<ReplyUnreadChatsSettings>) => void;
};

export function ReplyUnreadChatsSetting({
  value,
  loading,
  phoneSerial,
  slotIdx,
  onUpdate,
}: ReplyUnreadChatsSettingProps) {
  return (
    <ToolSettingFrame
      title="Reply to Unread Chats"
      countLabel="Count"
      countFloor={0}
      value={value}
      loading={loading}
      onUpdate={onUpdate}
      childrenChevron={
        <WeeklyDaySchedule
          daysOfWeek={value.daysOfWeek}
          randomizeDays={value.randomizeDays}
          disabled={loading || !value.enabled}
          testId="reply-unread-chats"
          className="ml-0"
          onChange={onUpdate}
        />
      }
      children={(
        <div className="inline-flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pl-1">
          <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <input
              type="checkbox"
              id={`reply-to-everything-${slotIdx ?? 0}`}
              checked={value.replyToEverything}
              onChange={event => onUpdate({ replyToEverything: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Label htmlFor={`reply-to-everything-${slotIdx ?? 0}`} className="text-sm">
              Reply to everything
            </Label>
          </div>
          <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <input
              type="checkbox"
              id={`block-spammers-${slotIdx ?? 0}`}
              data-testid={`checkbox-block-spammers-${slotIdx ?? 0}`}
              checked={value.blockSpammers}
              onChange={event => onUpdate({ blockSpammers: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Label htmlFor={`block-spammers-${slotIdx ?? 0}`} className="text-sm">
              Block Spammers
            </Label>
          </div>
        </div>
      )}
      childrenBelowChance={(
        <div className="flex flex-nowrap items-center gap-x-3 whitespace-nowrap">
          <div className="flex items-center gap-1 whitespace-nowrap">
            <input
              type="checkbox"
              id={`respond-after-age-${slotIdx ?? 0}`}
              data-testid={`checkbox-respond-after-age-${slotIdx ?? 0}`}
              checked={value.respondAfterAgeEnabled}
              onChange={event => onUpdate({ respondAfterAgeEnabled: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Label htmlFor={`respond-after-age-${slotIdx ?? 0}`} className="text-[11px] text-muted-foreground">
              Respond after
            </Label>
            <Input
              type="number"
              min={0}
              step={1}
              aria-label="Respond after minimum hours"
              data-testid={`input-respond-after-min-hours-${slotIdx ?? 0}`}
              value={value.respondAfterMinHours}
              onChange={event => onUpdate({
                respondAfterMinHours: Math.max(0, Math.trunc(Number(event.target.value) || 0)),
              })}
              disabled={loading || !value.enabled || !value.respondAfterAgeEnabled}
              className="box-content w-[3ch] h-7 px-1 text-center text-xs"
            />
            <span className="text-xs text-muted-foreground">–</span>
            <Input
              type="number"
              min={0}
              step={1}
              aria-label="Respond after maximum hours"
              data-testid={`input-respond-after-max-hours-${slotIdx ?? 0}`}
              value={value.respondAfterMaxHours}
              onChange={event => onUpdate({
                respondAfterMaxHours: Math.max(0, Math.trunc(Number(event.target.value) || 0)),
              })}
              disabled={loading || !value.enabled || !value.respondAfterAgeEnabled}
              className="box-content w-[3ch] h-7 px-1 text-center text-xs"
            />
            <Label className="text-[11px] text-muted-foreground">hours</Label>
          </div>
          <div className="flex items-center gap-1 whitespace-nowrap">
            <input
              type="checkbox"
              id={`max-replies-${slotIdx ?? 0}`}
              data-testid={`checkbox-max-replies-${slotIdx ?? 0}`}
              checked={value.maxRepliesEnabled}
              onChange={event => onUpdate({ maxRepliesEnabled: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
            <Label htmlFor={`max-replies-${slotIdx ?? 0}`} className="text-[11px] text-muted-foreground">
              Max replies
            </Label>
            <Input
              type="number"
              min={1}
              step={1}
              aria-label="Minimum replies per contact"
              data-testid={`input-max-replies-min-${slotIdx ?? 0}`}
              value={value.maxRepliesMin}
              onChange={event => onUpdate({
                maxRepliesMin: Math.max(1, Math.trunc(Number(event.target.value) || 1)),
              })}
              disabled={loading || !value.enabled || !value.maxRepliesEnabled}
              className="box-content w-[3ch] h-7 px-1 text-center text-xs"
            />
            <span className="text-xs text-muted-foreground">–</span>
            <Input
              type="number"
              min={1}
              step={1}
              aria-label="Maximum replies per contact"
              data-testid={`input-max-replies-max-${slotIdx ?? 0}`}
              value={value.maxRepliesMax}
              onChange={event => onUpdate({
                maxRepliesMax: Math.max(1, Math.trunc(Number(event.target.value) || 1)),
              })}
              disabled={loading || !value.enabled || !value.maxRepliesEnabled}
              className="box-content w-[3ch] h-7 px-1 text-center text-xs"
            />
            <Label className="text-[11px] text-muted-foreground">per contact</Label>
          </div>
        </div>
      )}
      childrenBelow={(
      <div className="space-y-1">
        <textarea
          placeholder="Conversation goal and purpose"
          aria-label="Conversation goal and purpose"
          data-testid={`textarea-reply-conversation-goal-${slotIdx ?? 0}`}
          value={value.replyGoal}
          rows={5}
          onChange={event => onUpdate({ replyGoal: event.target.value })}
          disabled={loading || !value.enabled}
          className="w-full min-h-20 rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50"
        />
        <div className="flex min-w-0 items-center gap-3">
          <label className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-sm">
            <input
              type="checkbox"
              id={`message-new-friends-${slotIdx ?? 0}`}
              data-testid={`checkbox-message-new-friends-${slotIdx ?? 0}`}
              checked={value.messageNewFriends}
              onChange={event => onUpdate({ messageNewFriends: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 shrink-0 cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
            />
            Message new friends with
          </label>
          <input
            type="text"
            aria-label="Message new friends"
            data-testid={`input-message-new-friends-${slotIdx ?? 0}`}
            value={value.newFriendMessage}
            onChange={event => onUpdate({ newFriendMessage: event.target.value })}
            disabled={loading || !value.enabled || !value.messageNewFriends}
            className="min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50"
            style={{ flex: "1 1 75ch", width: "75ch", maxWidth: "75ch" }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto min-h-0 p-0 text-xs"
              disabled={loading || !phoneSerial}
              onClick={async () => {
                if (!phoneSerial) return;
                const response = await fetch(
                  `/api/mobile/devices/${encodeURIComponent(phoneSerial)}/slots/${slotIdx}/snapchat/reply-history`,
                );
                if (!response.ok) {
                  window.alert("Could not download this slot's Snapchat reply history.");
                  return;
                }
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.download = "snapchat-reply-history.txt";
                link.click();
                URL.revokeObjectURL(url);
              }}
            >
              Download reply history
            </Button>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto min-h-0 p-0 text-xs"
              disabled={loading}
              onClick={async () => {
                const response = await fetch("/api/mobile/snapchat/reply-history");
                if (!response.ok) {
                  window.alert("Could not download all Snapchat reply history.");
                  return;
                }
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.download = "snapchat-reply-history-all.txt";
                link.click();
                URL.revokeObjectURL(url);
              }}
            >
              Download All
            </Button>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto min-h-0 p-0 text-xs"
              disabled={loading || !phoneSerial}
              onClick={async () => {
                if (!phoneSerial || !window.confirm("Clear the saved reply history and skipped-contact records for this Snapchat slot?")) return;
                const response = await fetch(
                  `/api/mobile/devices/${encodeURIComponent(phoneSerial)}/slots/${slotIdx}/snapchat/reply-history`,
                  { method: "DELETE" },
                );
                window.alert(response.ok
                  ? "Saved reply and skipped-contact history cleared for this slot."
                  : "Could not clear this slot's history.");
              }}
            >
              Clear reply and skip history
            </Button>
          </div>
        </div>
      </div>
      )}
    />
  );
}
