---
name: Device-versus-slot run diagnosis
description: Distinguish per-device activity from independent account-slot schedules in HST logs.
---

When investigating a phone that appears idle, correlate its device serial, slot ID/index, account identity, cycle ID, and next timer. A device-level activity history may combine cycles from different account slots.

**Why:** One slot can complete a cycle while another slot on the same phone still has a later timer. Treating those as one account can make a correctly scheduled slot look like a missed run.

**How to apply:** For each reported account, trace its last cycle completion to its own next-run timestamp, then compare any manual toggle and cycle start against that same slot. Do not infer a device-wide stall from another slot’s activity.
