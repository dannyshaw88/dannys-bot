---
name: Mobile tool expansion navigation
description: Preserve expanded Snapchat Human Session Tool settings while navigating slots and devices.
---

Keep Snapchat Mobile HST schedule and advanced-settings sections expanded while the user moves between account slots or devices with the Phone Farm arrows. Reset the expanded state when leaving the device/account settings area.

**Why:** The user asked not to repeat the expand action for every slot or device.

**How to apply:** Store expansion state above components that remount on slot/device changes, and do not key that state by slot or device. Clear it when the user leaves the account settings view or returns to the device list.
