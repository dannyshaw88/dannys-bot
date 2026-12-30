const WEEKDAY_OPTIONS = [
  { day: 1, short: "Mon", full: "Monday" },
  { day: 2, short: "Tue", full: "Tuesday" },
  { day: 3, short: "Wed", full: "Wednesday" },
  { day: 4, short: "Thu", full: "Thursday" },
  { day: 5, short: "Fri", full: "Friday" },
  { day: 6, short: "Sat", full: "Saturday" },
  { day: 0, short: "Sun", full: "Sunday" },
] as const;

type WeeklyDayScheduleProps = {
  daysOfWeek: number[];
  randomizeDays: boolean;
  disabled: boolean;
  testId: string;
  className?: string;
  onChange: (patch: { daysOfWeek?: number[]; randomizeDays?: boolean }) => void;
};

export function WeeklyDaySchedule({
  daysOfWeek,
  randomizeDays,
  disabled,
  testId,
  className,
  onChange,
}: WeeklyDayScheduleProps) {
  const safeDaysOfWeek = Array.isArray(daysOfWeek)
    ? daysOfWeek
    : WEEKDAY_OPTIONS.map(option => option.day);
  const selectedDays = new Set(
    safeDaysOfWeek.filter(day => Number.isInteger(day) && day >= 0 && day <= 6),
  );
  const selectedDayCount = selectedDays.size;

  const toggleDay = (day: number, checked: boolean) => {
    const next = new Set(selectedDays);
    if (checked) next.add(day);
    else next.delete(day);
    onChange({
      daysOfWeek: WEEKDAY_OPTIONS
        .filter(option => next.has(option.day))
        .map(option => option.day),
    });
  };

  return (
    <div
      role="group"
      aria-label="Weekly tool schedule"
      className={`${className ?? "ml-[163px]"} flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1`}
      data-testid={`${testId}-weekly-schedule`}
    >
      <span className="text-[10px] text-muted-foreground">Run on:</span>
      {WEEKDAY_OPTIONS.map(({ day, short, full }) => (
        <label
          key={day}
          className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground cursor-pointer select-none"
          title={full}
        >
          <input
            type="checkbox"
            checked={selectedDays.has(day)}
            onChange={event => toggleDay(day, event.target.checked)}
            disabled={disabled}
            className="h-[15px] w-[15px] accent-primary"
            aria-label={full}
            data-testid={`${testId}-day-${day}`}
          />
          {short}
        </label>
      ))}
      <label
        className="flex shrink-0 items-center gap-0.5 border-l border-border pl-2 text-[10px] text-muted-foreground cursor-pointer select-none"
        title="Choose a different set of days each PC-local week. The number of checked day boxes sets how many days are chosen."
      >
        <input
          type="checkbox"
          checked={randomizeDays === true}
          onChange={event => onChange({ randomizeDays: event.target.checked })}
          disabled={disabled}
          className="h-[15px] w-[15px] accent-primary"
          aria-label="Randomiser"
          data-testid={`${testId}-randomiser`}
        />
        Randomiser
      </label>
      {randomizeDays && (
        <span className="w-full text-[9px] text-muted-foreground">
          Chooses {selectedDayCount} day{selectedDayCount === 1 ? "" : "s"} each PC-local week.
        </span>
      )}
    </div>
  );
}
