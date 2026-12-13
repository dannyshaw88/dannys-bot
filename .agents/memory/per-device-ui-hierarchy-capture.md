---
name: Per-device UI hierarchy capture
description: Avoid overlapping Android accessibility captures on the same device
---

Share an in-flight UI hierarchy capture between callers for the same device. The shell dump uses a fixed remote XML path and a fixed host filename, so concurrent captures waste device work and can race while replacing or pulling the document. Once a capture completes, later requests must take a fresh dump.

When Android kills `uiautomator dump` with exit 137, stop immediate shell retries and throttle the UiAutomator2 fallback per device for three seconds. Return no hierarchy during that cooldown instead of acting on stale UI.

**Why:** A multi-device diagnostic showed hundreds of Android hierarchy-process kills during overlapping cycles, and concurrent requests for one device also risked clobbering the shared XML file.

**How to apply:** Keep deduplication and failure cooldowns scoped per device. Do not cache completed hierarchies: actions may have changed the screen, and stale UI must never authorize a tap.
