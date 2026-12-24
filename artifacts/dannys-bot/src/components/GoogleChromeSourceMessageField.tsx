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
}: {
  id: string;
  sourceName: string;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  value: string;
  onValueChange: (value: string) => void;
}) {
  return (
    <div className="space-y-2 border-l pl-3">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-enabled`}
          checked={enabled}
          onCheckedChange={checked => onEnabledChange(checked === true)}
        />
        <label htmlFor={`${id}-enabled`} className="text-sm">
          Message to DM
        </label>
      </div>
      <Input
        value={value}
        onChange={event => onValueChange(event.target.value)}
        placeholder="Message 1!!Message 2"
        disabled={!enabled}
        aria-label={`${sourceName} message to DM`}
        data-testid={`input-${id}`}
      />
    </div>
  );
}
