---
name: Per-device UI hierarchy capture
description: Avoid overlapping Android accessibility captures on the same device
---

Share an in-flight UI hierarchy capture between callers for the same device only while no successful UiAutomator2 input has changed that device's UI since capture began. If the UI changes during a capture, do not return that stale XML to any waiter; wait for the fixed-path capture to finish, then take a fresh one. Never cache completed hierarchies.

When Android kills `uiautomator dump` with exit 137, stop immediate shell retries and throttle the UiAutomator2 fallback per device for three seconds. Return no hierarchy during that cooldown instead of acting on stale UI.

**Why:** A multi-device diagnostic showed hundreds of Android hierarchy-process kills during overlapping cycles, and concurrent requests for one device also risked clobbering the shared XML file. Later cycle logs showed stale Camera reads followed by immediate non-Camera reads, so reusing a capture across a completed input can prevent every Snapchat tool from finding its live tab.

**How to apply:** Keep deduplication and failure cooldowns scoped per device. Increment the UI revision after every completed UiAutomator2 input, including failed or timed-out inputs that may have partially changed the screen. A hierarchy may authorize a tap only if its revision still matches the device's current revision.
