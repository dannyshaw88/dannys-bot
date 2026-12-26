import { useId, useState } from "react";
import { ChevronDown, FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { MassSnapSettings } from "@/pages/snapchatSettings/massSnap";
import { ToolSettingFrame } from "./ToolSettingFrame";

type MassSnapSettingProps = {
  value: MassSnapSettings;
  loading: boolean;
  phoneSerial?: string;
  slotIdx?: number;
  slotId?: string;
  onUpdate: (patch: Partial<MassSnapSettings>) => void;
};

export function MassSnapSetting({
  value,
  loading,
  phoneSerial,
  slotIdx,
  slotId,
  onUpdate,
}: MassSnapSettingProps) {
  const captionFieldId = `mass-snap-caption-${slotIdx ?? 0}`;
  const linkDragFieldId = `mass-snap-link-drag-${slotIdx ?? 0}`;
  const advancedOptionsId = useId();
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);
  const ignoreRowsDescription = value.ignoreRowsEnabled
    ? `Skips ${value.ignoreRowsPerBatch} rows first, then ${value.ignoreRowsPerBatch * 2}, ${value.ignoreRowsPerBatch * 3}.`
    : "Off: starts at the first row, then skips 200, 400, 600.";

  return (
    <ToolSettingFrame
      title="Mass Snap"
      countLabel="Amount"
      countFloor={1}
      value={value}
      loading={loading}
      onUpdate={onUpdate}
      childrenBelowChance={
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={value.ignoreRowsEnabled}
              onChange={event => onUpdate({ ignoreRowsEnabled: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 accent-primary"
              aria-label="Enable Mass Snap recipient row skip"
              data-testid="checkbox-mass-snap-ignore-rows"
            />
            Skip recipient rows
          </label>
          <Input
            type="number"
            min={200}
            max={6000}
            aria-label="Mass Snap recipient rows to skip per full batch"
            title="Skip this many rows initially and add this amount after each full 200-recipient batch."
            className="box-content w-[5ch] h-7 px-1 text-center text-xs"
            value={value.ignoreRowsPerBatch}
            disabled={loading || !value.enabled || !value.ignoreRowsEnabled}
            onChange={event => onUpdate({
              ignoreRowsPerBatch: Math.max(200, Math.min(6000, Math.trunc(Number(event.target.value) || 200))),
            })}
            data-testid="input-mass-snap-ignore-rows"
          />
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {ignoreRowsDescription}
          </span>
        </div>
      }
      childrenBelow={
        <div id={advancedOptionsId} hidden={!showAdvancedOptions} className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-1">
            <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={value.addLink}
                onChange={event => onUpdate({ addLink: event.target.checked })}
                disabled={loading || !value.enabled}
                className="h-4 w-4 accent-primary"
              />
              Add a link
            </label>
            <Input
              type="url"
              value={value.linkUrl}
              onChange={event => onUpdate({ linkUrl: event.target.value })}
              placeholder="https://example.com"
              maxLength={2048}
              className="h-8 min-w-[220px] max-w-[420px] flex-1 text-xs"
              disabled={loading || !value.enabled || !value.addLink}
              aria-label="Link to add to the Mass Snap"
            />
            <div className="flex shrink-0 items-center gap-1">
              <label htmlFor={linkDragFieldId} className="text-xs text-muted-foreground whitespace-nowrap">
                Drag px
              </label>
              <Input
                id={linkDragFieldId}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                value={value.linkCardDragPixels ?? ""}
                onChange={event => {
                  const digits = event.target.value.replace(/\D/g, "");
                  const pixels = digits
                    ? Math.max(1, Math.min(9999, Number(digits)))
                    : null;
                  onUpdate({ linkCardDragPixels: pixels });
                }}
                placeholder="500"
                title="Blank uses the default 500-pixel drag"
                className="h-8 w-[5ch] px-1 text-center text-xs"
                disabled={loading || !value.enabled || !value.addLink}
                aria-label="Mass Snap link-card drag distance in pixels"
                data-testid="input-mass-snap-link-drag-pixels"
              />
            </div>
          </div>
          <div className="grid w-full gap-1">
            <label htmlFor={captionFieldId} className="text-xs text-muted-foreground">
              Caption
            </label>
            <Textarea
              id={captionFieldId}
              value={value.caption}
              onChange={event => onUpdate({ caption: event.target.value })}
              placeholder="Leave blank for no caption"
              rows={2}
              className="min-h-[56px] resize-y text-xs"
              disabled={loading || !value.enabled}
            />
          </div>
        </div>
      }
    >
      <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-7 w-7"
          aria-label="Choose Mass Snap folder"
          title="Choose upload folder"
          disabled={loading || !(window as any).electronAPI?.openFolderDialog}
          onClick={async () => {
            const api = (window as any).electronAPI;
            if (!api?.openFolderDialog) return;
            try {
              const selected = await api.openFolderDialog(value.directoryPath || undefined);
              if (selected?.canceled || !selected?.folder) return;
              onUpdate({ directoryPath: selected.folder });
              if (phoneSerial && slotIdx !== undefined) {
                const response = await fetch(
                  `/api/mobile/devices/${encodeURIComponent(phoneSerial)}/slots/${slotIdx}/mass-snap-folder-path${slotId ? `?slotId=${encodeURIComponent(slotId)}` : ""}`,
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ path: selected.folder }),
                  },
                );
                const result = await response.json().catch(() => null);
                if (!response.ok || !result?.ok) {
                  throw new Error(result?.error ?? "Could not save the Mass Snap directory.");
                }
              }
            } catch (error) {
              window.alert(error instanceof Error ? error.message : "Could not open the folder picker.");
            }
          }}
        >
          <FolderOpen className="h-4 w-4" />
        </Button>
        <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
          <input
            type="checkbox"
            checked={value.selectAtRandom}
            onChange={event => onUpdate({ selectAtRandom: event.target.checked })}
            disabled={loading || !value.enabled}
            className="h-4 w-4 accent-primary"
          />
          Select at random
        </label>
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <label className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={value.maxMassSnapsEnabled}
              onChange={event => onUpdate({ maxMassSnapsEnabled: event.target.checked })}
              disabled={loading || !value.enabled}
              className="h-4 w-4 accent-primary"
              data-testid="checkbox-mass-snap-max-per-day"
            />
            Max
          </label>
          <Input
            type="number"
            min={0}
            aria-label="Mass Snap minimum daily maximum"
            title="Minimum daily Mass Snaps"
            className="box-content w-[3ch] h-7 px-1 text-center text-xs"
            value={value.maxMassSnapsMin}
            disabled={loading || !value.enabled || !value.maxMassSnapsEnabled}
            onChange={event => onUpdate({ maxMassSnapsMin: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })}
            data-testid="input-mass-snap-max-per-day-min"
          />
          <span className="text-xs text-muted-foreground">–</span>
          <Input
            type="number"
            min={0}
            aria-label="Mass Snap maximum daily maximum"
            title="Maximum daily Mass Snaps"
            className="box-content w-[3ch] h-7 px-1 text-center text-xs"
            value={value.maxMassSnapsMax}
            disabled={loading || !value.enabled || !value.maxMassSnapsEnabled}
            onChange={event => onUpdate({ maxMassSnapsMax: Math.max(0, Math.trunc(Number(event.target.value) || 0)) })}
            data-testid="input-mass-snap-max-per-day-max"
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground"
          aria-label={showAdvancedOptions ? "Collapse Mass Snap link and caption options" : "Expand Mass Snap link and caption options"}
          aria-expanded={showAdvancedOptions}
          aria-controls={advancedOptionsId}
          onClick={() => setShowAdvancedOptions(open => !open)}
        >
          <ChevronDown className={`h-4 w-4 transition-transform ${showAdvancedOptions ? "rotate-180" : ""}`} />
        </Button>
      </div>
    </ToolSettingFrame>
  );
}
