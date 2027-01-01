---
name: Snapchat weekly weekday randomizer
description: Keep fixed-day and per-week randomized Snapchat schedules consistent.
---

For Snapchat Phone Farm tools, when `randomizeDays` is off, checked weekdays are the exact local weekdays on which the tool is scheduled. When it is on, the number of checked boxes is the count of weekdays selected for that PC-local week; each tool and slot gets its own deterministic weekly set, and consecutive weeks must not have the exact same set when the count is between 1 and 6. Copy Settings must preserve the randomizer flag and day count. Keep the separate per-execution Chance % gate intact.

When Randomiser is on, the saved weekdays are only a count seed, not the effective schedule. Settings reads must project each tool through the same weekly scheduler and stable slot identity that the runner uses before displaying checked weekdays.

**Why:** On December 30, 2026, the user clarified that Snapchat tools need randomized weekday sets each week so they do not run on the same weekdays week after week. On January 1, 2027, a screenshot showed Friday checked while the runner correctly excluded Friday for that slot, revealing that the UI showed the saved count seed instead of the effective per-slot schedule.

**How to apply:** Keep the Randomiser control visible on all Snapchat Phone Farm tool schedules. Use the runtime scheduler for per-slot display projection. Test fixed-day selection, stable selection within a week, changed selections on consecutive weeks, slot/tool identity, and Copy Settings persistence.
