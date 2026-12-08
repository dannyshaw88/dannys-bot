---
name: Mobile offline HST gate
description: Human Session Tool must pause on any non-ready ADB state and resume after the same device returns ready.
---

The mobile Human Session Tool treats an attached phone whose ADB state is not
`device` (especially `offline`) as unavailable: every account-slot timer,
queued turn, and in-flight cycle is stopped, while the saved enabled setting
remains enabled so the same serial can resume after reconnection. The API also
revalidates the live ADB state immediately before starting a cycle.

The reconnect monitor belongs to the app-level scheduler, not only the
Mobile Farm page: that page can unmount while background HST timers remain
active. After a reconnect, restore each saved enabled slot with its normal
interval, not an immediate run, and log the old/new ADB state plus the slots
paused or resumed.

**Why:** A phone can remain in the farm list while its ADB transport is offline;
starting automation in that window sends commands to a device that is not
controllable. A page-only reconnect handler also misses recoveries while the
user is on another route.

The user confirmed that their laptop never goes to sleep. Do not attribute an
idle-period ADB disconnect to Windows sleep; inactivity is only a correlation,
and the cause must be established from device/USB/ADB evidence.

**How to apply:** Keep the client gate and server-side live-device check
together whenever the mobile automation scheduler or cycle endpoint changes.
Keep reconnect detection in the always-mounted owner of background HST timers.