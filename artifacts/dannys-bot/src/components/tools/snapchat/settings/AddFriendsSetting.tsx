import type { AddFriendsSettings } from "@/pages/snapchatSettings/addFriends";
import { ActionDelayRange } from "./ActionDelayRange";
import { ToolSettingFrame } from "./ToolSettingFrame";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useId, useRef, useState } from "react";
import { ChevronDown, FileText, Upload } from "lucide-react";
import { WeeklyDaySchedule } from "./WeeklyDaySchedule";
import { useToolSettingsExpansion } from "./ToolSettingsExpansionContext";

type AddFriendsSettingProps = {
  value: AddFriendsSettings;
  loading: boolean;
  phoneSerial?: string;
  slotIdx?: number;
  slotId?: string;
  onUpdate: (patch: Partial<AddFriendsSettings>) => void;
};

export function AddFriendsSetting({
  value,
  loading,
  phoneSerial,
  slotIdx,
  slotId,
  onUpdate,
}: AddFriendsSettingProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onlyFileInputRef = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState("");
  const [showAdditionalOptions, setShowAdditionalOptions] = useToolSettingsExpansion("add-friends:advanced");
  const additionalOptionsId = useId();
  const additionalOptionsTestId = additionalOptionsId.replace(/:/g, "");
  const avoidWords = typeof value.avoidUsersContainingWords === "string" ? value.avoidUsersContainingWords : "";
  const fileName = typeof value.avoidUsersContainingFileName === "string" ? value.avoidUsersContainingFileName : "";
  const termCount = avoidWords
    .split(",")
    .filter(term => term.trim()).length;
  const onlyWords = typeof value.onlyUsersContainingWords === "string" ? value.onlyUsersContainingWords : "";
  const onlyFileName = typeof value.onlyUsersContainingFileName === "string" ? value.onlyUsersContainingFileName : "";
  const onlyTermCount = onlyWords
    .split(",")
    .filter(term => term.trim()).length;

  const loadAvoidWordsFile = async (file?: File) => {
    if (!file) return;
    setFileError("");
    if (!file.name.toLowerCase().endsWith(".txt") && file.type !== "text/plain") {
      setFileError("Choose a .txt file.");
      return;
    }
    if (file.size > 1_000_000) {
      setFileError("The text file must be 1 MB or smaller.");
      return;
    }
    try {
      const text = await file.text();
      if (!text.trim()) {
        setFileError("The selected text file is empty.");
        return;
      }
      onUpdate({
        avoidUsersContainingWords: text,
        avoidUsersContainingFileName: file.name.slice(0, 255),
      });
    } catch {
      setFileError("Could not read the selected text file.");
    }
  };

  const loadOnlyWordsFile = async (file?: File) => {
    if (!file) return;
    setFileError("");
    if (
      !/\.(?:txt|csv)$/i.test(file.name) &&
      file.type !== "text/plain" &&
      file.type !== "text/csv"
    ) {
      setFileError("Choose a .txt or .csv file.");
      return;
    }
    if (file.size > 1_000_000) {
      setFileError("The text file must be 1 MB or smaller.");
      return;
    }
    try {
      const text = await file.text();
      if (!text.trim()) {
        setFileError("The selected file is empty.");
        return;
      }
      onUpdate({
        onlyUsersContainingWords: text,
        onlyUsersContainingFileName: file.name.slice(0, 255),
      });
    } catch {
      setFileError("Could not read the selected file.");
    }
  };

  return (
    <ToolSettingFrame
      title="Add Friends"
      countLabel="Count"
      countFloor={0}
      value={value}
      loading={loading}
      onUpdate={onUpdate}
      children={
        <>
          <ActionDelayRange
            minSeconds={value.delayMinSeconds}
            maxSeconds={value.delayMaxSeconds}
            disabled={loading || !value.enabled}
            onChange={onUpdate}
          />
          <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
            <label className="flex shrink-0 items-center gap-0.5 text-[11px] text-muted-foreground cursor-pointer select-none">
              <input type="checkbox" checked={value.maxFollowsEnabled ?? false}
                onChange={event => onUpdate({ maxFollowsEnabled: event.target.checked })}
                disabled={loading || !value.enabled} className="h-3 w-3 accent-primary"
                data-testid="checkbox-max-follows" />
              Max Follows
            </label>
            <Input type="number" min={0} aria-label="Max Follows minimum" title="Minimum daily follows"
              className="box-content w-[3ch] h-7 px-1 text-center text-xs"
              value={value.maxFollowsMin ?? 50}
              disabled={loading || !value.enabled || !value.maxFollowsEnabled}
              onChange={event => onUpdate({ maxFollowsMin: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })}
              data-testid="input-max-follows-min" />
            <span className="text-xs text-muted-foreground">–</span>
            <Input type="number" min={0} aria-label="Max Follows maximum" title="Maximum daily follows"
              className="box-content w-[3ch] h-7 px-1 text-center text-xs"
              value={value.maxFollowsMax ?? 100}
              disabled={loading || !value.enabled || !value.maxFollowsEnabled}
              onChange={event => onUpdate({ maxFollowsMax: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })}
              data-testid="input-max-follows-max" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground"
              aria-label={showAdditionalOptions ? "Collapse Add Friends options" : "Expand Add Friends options"}
              aria-expanded={showAdditionalOptions}
              aria-controls={additionalOptionsId}
              data-testid={`button-toggle-add-friends-options-${additionalOptionsTestId}`}
              onClick={() => setShowAdditionalOptions(open => !open)}
            >
              <ChevronDown className={`h-4 w-4 transition-transform ${showAdditionalOptions ? "rotate-180" : ""}`} />
            </Button>
          </div>
        </>
      }
      childrenBelow={
        <div id={additionalOptionsId} hidden={!showAdditionalOptions} className="min-w-0 space-y-1">
          <div className="ml-[163px] min-w-0">
            <div className="flex w-full flex-wrap items-center gap-x-1 gap-y-0.5">
            <label
              className="flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground cursor-pointer select-none"
              title="Spread this execution's total Add count across multiple sessions between other Snapchat tools."
            >
              <input
                type="checkbox"
                checked={value.splitAdds === true}
                onChange={event => onUpdate({ splitAdds: event.target.checked })}
                disabled={loading || !value.enabled}
                className="h-3 w-3 accent-primary"
                data-testid="checkbox-split-adds"
              />
              Split Adds
            </label>
            <label className="flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={value.skipAdded}
                onChange={event => onUpdate({ skipAdded: event.target.checked })}
                disabled={loading || !value.enabled}
                className="h-3 w-3 accent-primary"
                data-testid="checkbox-skip-added"
              />
              Skip Added
            </label>
            <label
              className="flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground cursor-pointer select-none"
              title="Dismiss if the name or username contains letters outside A–Z. Symbols and emoji alone are ignored."
            >
              <input
                type="checkbox"
                checked={value.dismissNonEnglish}
                onChange={event => onUpdate({ dismissNonEnglish: event.target.checked })}
                disabled={loading || !value.enabled}
                className="h-3 w-3 accent-primary"
                data-testid="checkbox-dismiss-non-english"
              />
              Dismiss Non-English
            </label>
            <label
              className="flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground cursor-pointer select-none"
              title="Passes if the name or username contains any uploaded entry anywhere within it; one matching entry is enough."
            >
              <input
                type="checkbox"
                checked={value.onlyUsersContainingEnabled}
                onChange={event => onUpdate({ onlyUsersContainingEnabled: event.target.checked })}
                disabled={loading || !value.enabled}
                className="h-3 w-3 accent-primary"
                data-testid="checkbox-only-users-containing"
              />
              Users Containing
            </label>
            <input
              ref={onlyFileInputRef}
              type="file"
              accept=".txt,.csv,text/plain,text/csv"
              className="hidden"
              disabled={loading || !value.enabled}
              onChange={event => {
                void loadOnlyWordsFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => onlyFileInputRef.current?.click()}
              disabled={loading || !value.enabled}
              aria-label="Upload Users Containing words"
              title={onlyFileName || "Upload comma-separated words"}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="button-upload-only-users-containing"
            >
              {onlyFileName ? <FileText className="h-3 w-3" /> : <Upload className="h-3 w-3" />}
            </button>
            {onlyFileName && (
              <span className="max-w-[90px] shrink-0 truncate text-[9px] text-muted-foreground" title={onlyFileName}>
                {onlyTermCount.toLocaleString()} words
              </span>
            )}
            <label className="flex shrink-0 items-center gap-0.5 text-[9px] text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={value.avoidUsersContainingEnabled}
                onChange={event => onUpdate({ avoidUsersContainingEnabled: event.target.checked })}
                disabled={loading || !value.enabled}
                className="h-3 w-3 accent-primary"
              />
              Avoid Users Containing:
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,text/plain"
              className="hidden"
              disabled={loading || !value.enabled}
              onChange={event => {
                void loadAvoidWordsFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading || !value.enabled}
              aria-label="Upload text file"
              title={fileName || "Upload text file"}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {fileName ? <FileText className="h-3 w-3" /> : <Upload className="h-3 w-3" />}
            </button>
            {fileName && (
              <span className="max-w-[90px] shrink-0 truncate text-[9px] text-muted-foreground" title={fileName}>
                {termCount.toLocaleString()} words
              </span>
            )}
            </div>
            {fileError && <span role="alert" className="mt-1 block text-xs text-destructive">{fileError}</span>}
          </div>
          <div className="ml-[163px] flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <WeeklyDaySchedule
              daysOfWeek={value.daysOfWeek}
              randomizeDays={value.randomizeDays}
              disabled={loading}
              testId="add-friends"
              className="ml-0"
              onChange={onUpdate}
            />
            <button
              type="button"
              className="inline-flex h-6 shrink-0 items-center rounded-md border border-border px-2 text-[10px] text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              data-testid={`button-export-added-friends-${slotIdx ?? 0}`}
              disabled={loading || !phoneSerial || slotIdx === undefined || !slotId}
              onClick={async () => {
                if (!phoneSerial || slotIdx === undefined || !slotId) return;
                try {
                  const response = await fetch(
                    `/api/mobile/devices/${encodeURIComponent(phoneSerial)}/slots/${slotIdx}/snapchat/added-friends`,
                  );
                  if (!response.ok) {
                    window.alert("Could not download this slot's Added list.");
                    return;
                  }
                  const blob = await response.blob();
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "snapchat-added-friends.txt";
                  link.click();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                } catch {
                  window.alert("Could not download this slot's Added list.");
                }
              }}
            >
              Added
            </button>
          </div>
        </div>
      }
    />
  );
}
