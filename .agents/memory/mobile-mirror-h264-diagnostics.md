---
name: Keep H.264 mirror enabled
description: Preserve the live-video path while diagnosing device-specific mirror failures
---

Keep H.264 mirror support enabled. Do not remove or disable it as a workaround for one device's startup failure; add targeted diagnostics to identify why that device produces no usable frame.

**Why:** The user explicitly rejected removing H.264 and asked for more evidence to find the cause.

**How to apply:** Preserve H.264 for all devices. Gather bounded, non-blocking encoder/platform diagnostics on first-frame failure; avoid delaying PNG fallback.
