import { useId, useState } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WeeklyDaySchedule } from "./WeeklyDaySchedule";

type WeeklyDayScheduleDetailsProps = {
  daysOfWeek: number[];
  randomizeDays: boolean;
  disabled: boolean;
  testId: string;
  onChange: (patch: { daysOfWeek?: number[]; randomizeDays?: boolean }) => void;
};

export function WeeklyDayScheduleDetails(props: WeeklyDayScheduleDetailsProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();

  return (
    <div className="space-y-1">
      <div className="ml-[155px]">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-1 text-[10px] text-muted-foreground"
          aria-expanded={open}
          aria-controls={panelId}
          data-testid={`${props.testId}-schedule-toggle`}
          onClick={() => setOpen(value => !value)}
        >
          <CalendarDays className="h-3 w-3" />
          Weekdays
          <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
        </Button>
      </div>
      <div id={panelId} hidden={!open}>
        <WeeklyDaySchedule {...props} />
      </div>
    </div>
  );
}
