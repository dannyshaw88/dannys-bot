---
name: Snapchat per-slot run windows
description: Product rule for independently scheduling Snapchat account slots by PC-local time.
---

Each Snapchat Human Session Tool slot may have its own 24-hour PC-local start/end window. Never hardcode or assume clock values; use that slot's saved window and timezone. Do not start outside it; recheck after collision waits. If a cycle starts inside the window, let its current tools finish and run normal cleanup even if it crosses the end boundary; defer the next cycle until the next opening. Overnight windows are valid. Both fields blank means unrestricted for compatibility, while partial, malformed, or identical times fail closed. Persist the PC's IANA timezone so the API server and UI use the same clock even when they run on different hosts.

**Why:** The user wants separate work batches per Snapchat account slot and no new cycle outside its window, but clarified on 2026-11-09 that an already-running cycle should finish and clean up after the window closes rather than abort mid-cycle.

**How to apply:** Keep the UI timer, background recovery timer, persisted settings schema, and API start gate aligned. Never abort an in-flight cycle solely because the window closes; allow its cleanup path to run, then schedule the next cycle for the next opening. Treat the window as slot-owned in both TrustScore ownership maps and copy it only through Snapchat Step 1 settings.

Every active Snapchat tool has its own weekday schedule. Its optional weekly Randomiser chooses a stable set for the Monday-start PC-local week, with the number of checked weekday boxes setting the weekly run count. Check the schedule immediately before each tool dispatch, not only when building the cycle order.

**Why:** The user expanded the seven-day checkbox and Randomiser requirement from Add Friends and Mass Snap to every active Snapchat tool, using the local PC clock and checked-day count.

**How to apply:** Preserve all-seven-days defaults for older slots. Keep weekday controls inside each tool's settings chevron. When Copy Settings sends a randomized weekday group, generate and save the target's current-week days from its persistent slot ID, tool, local week, and checked count; this must match what the runner executes and contain exactly that count. Derive a new stable set for each later week. Apply the gate immediately before dispatch for every active tool.
