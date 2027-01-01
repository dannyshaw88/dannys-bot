import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

export type GoogleChromeDmSourceType =
  | "followers"
  | "likes"
  | "groupMembers"
  | "groupPosts"
  | "search";

const LEGACY_MESSAGE_ENABLED_KEY = "aura.googleChrome.sendDms.messageEnabled";
const LEGACY_MESSAGE_KEY = "aura.googleChrome.sendDms.message";

export function googleChromeDmSourceMessageKey(
  source: GoogleChromeDmSourceType,
  field: "enabled" | "text",
): string {
  return `aura.googleChrome.sendDms.sourceMessages.${source}.${field}`;
}

function readLegacyValue<T extends string | boolean>(key: string, fallback: T): T {
  try {
    const saved = localStorage.getItem(key);
    if (saved === null) return fallback;
    const parsed: unknown = JSON.parse(saved);
    return typeof parsed === typeof fallback ? parsed as T : fallback;
  } catch {
    return fallback;
  }
}

export function getLegacyGoogleChromeDmMessage(): string {
  return readLegacyValue(LEGACY_MESSAGE_KEY, "");
}

export function getLegacyGoogleChromeDmMessageEnabled(): boolean {
  return readLegacyValue(LEGACY_MESSAGE_ENABLED_KEY, false);
}

export function googleChromeDmMessagesForSource(enabled: boolean, value: string): string[] {
  return enabled ? value.split("!!").map(message => message.trim()).filter(Boolean) : [];
}

export function GoogleChromeSourceMessageField({
  id,
  sourceName,
  enabled,
  onEnabledChange,
  value,
  onValueChange,
  messageLabel = "Message to DM",
  videoControl,
  narrowInput = false,
}: {
  id: string;
  sourceName: string;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  value: string;
  onValueChange: (value: string) => void;
  messageLabel?: string;
  videoControl?: ReactNode;
  narrowInput?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="flex shrink-0 items-center gap-2">
        <Checkbox
          id={`${id}-enabled`}
          checked={enabled}
          onCheckedChange={checked => onEnabledChange(checked === true)}
        />
        <label htmlFor={`${id}-enabled`} className="whitespace-nowrap text-sm">
          {messageLabel}
        </label>
      </div>
      <Input
        value={value}
        onChange={event => onValueChange(event.target.value)}
        placeholder="Message 1!!Message 2"
        disabled={!enabled}
        aria-label={`${sourceName} ${messageLabel.toLowerCase()}`}
        data-testid={`input-${id}`}
        className={`min-w-0 flex-1 ${narrowInput ? "max-w-[85%]" : ""}`}
      />
      {videoControl}
    </div>
  );
}
