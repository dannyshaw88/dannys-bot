---
name: Device-versus-slot run diagnosis
description: Distinguish per-device activity from independent account-slot schedules in HST logs.
---

When investigating a phone that appears idle, correlate its device serial, slot ID/index, account identity, cycle ID, and next timer. A device-level activity history may combine cycles from different account slots.

Live HST timers, toggle handlers, and collision ownership must use persistent `slotId`, not only the visible numeric index. Deleting an account can shift every later index while its React runtime and timer remain mounted. Resolve the current index from `slotId` before API reads/writes, stop only the deleted slot, and preserve the remaining slots' scheduled fire times without requiring an app restart.

**Why:** One slot can complete a cycle while another slot on the same phone still has a later timer. The user also explicitly requires slot deletion to reindex live timers and keep the remaining account schedules/settings without restarting the software.

**How to apply:** For each reported account, trace its last cycle completion to its own next-run timestamp, then compare any manual toggle and cycle start against that same stable slot. On account-list changes, reconcile timers and queued ownership by `slotId`; do not infer a device-wide stall from another slot’s activity.
