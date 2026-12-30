---
name: Snapchat weekly weekday selection
description: Preserve exact checked weekdays for Phone Farm Snapchat tools.
---

For Snapchat Phone Farm tools, checked weekdays are the exact local weekdays on which the tool is scheduled. Do not reinterpret the checked-day list as a count or rotate execution onto unchecked weekdays. Keep the separate per-execution Chance % gate intact.

**Why:** The user reported that Snapchat tools ran on unchecked days and skipped checked days, and explicitly said each checked weekday should schedule that tool for that day.

**How to apply:** Preserve the exact `daysOfWeek` list through settings, Copy Settings, and the mobile Snapchat runner. Treat the legacy randomizer flag as inactive; a Chance % below 100 can still independently skip a cycle on a scheduled day.
