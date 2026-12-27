import type { ViewDiscoverSettings } from "@/pages/snapchatSettings/viewDiscover";
import { NumberRangeFields } from "./NumberRangeFields";
import { ToolSettingFrame } from "./ToolSettingFrame";
import { WeeklyDaySchedule } from "./WeeklyDaySchedule";

type ViewDiscoverSettingProps = {
  value: ViewDiscoverSettings;
  loading: boolean;
  onUpdate: (patch: Partial<ViewDiscoverSettings>) => void;
};

export function ViewDiscoverSetting({ value, loading, onUpdate }: ViewDiscoverSettingProps) {
  const disabled = loading || !value.enabled;
  return (
    <ToolSettingFrame
      title="View Discover"
      countLabel="Items"
      countFloor={1}
      value={value}
      loading={loading}
      onUpdate={onUpdate}
      childrenChevron={
        <WeeklyDaySchedule
          daysOfWeek={value.daysOfWeek}
          randomizeDays={value.randomizeDays}
          disabled={disabled}
          testId="view-discover"
          className="ml-0"
          onChange={onUpdate}
        />
      }
    >
      <NumberRangeFields
        label="Like %"
        minValue={value.likePercentMin}
        maxValue={value.likePercentMax}
        min={0}
        max={100}
        disabled={disabled}
        onMinChange={likePercentMin => onUpdate({ likePercentMin })}
        onMaxChange={likePercentMax => onUpdate({ likePercentMax })}
      />
      <NumberRangeFields
        label="View time (s)"
        minValue={value.watchSecondsMin}
        maxValue={value.watchSecondsMax}
        min={1}
        max={60}
        disabled={disabled}
        onMinChange={watchSecondsMin => onUpdate({ watchSecondsMin })}
        onMaxChange={watchSecondsMax => onUpdate({ watchSecondsMax })}
      />
    </ToolSettingFrame>
  );
}
