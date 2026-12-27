---
name: Mirror first-frame timing and wake recovery
description: Start H.264 before display readiness, then retry it once after a verified wake if the sleeping-screen stream exits header-only.
---

In the `/mobile-video` WebSocket handler in `artifacts/api-server/src/routes/mobile.ts`, `spawnStream()` must be called **before** `await displayReadinessPromise`, not after. If that early process exits without a usable frame before display readiness completes, wait for the verified wake and restart H.264 once; the mirror is H.264-only and must never switch to PNG.

**Why:** when the panel is off, awaiting readiness first delays capture by seconds. A captured static lock screen also showed that the demuxer can buffer the first complete frame until a later picture boundary, while a 30-second post-frame silence watchdog kills a still-usable stream.

**How to apply:** start H.264 while the one verified wake check runs; once the display is confirmed on, retry H.264 at most once if the first process exited without a usable frame. Flush a pending access unit after 120 ms of stream silence, keep the last painted image during resync, and never restart a post-frame stream solely for silence. The mirror may poll for screen-on while its UiAutomator2 wake request completes, but other automation callers keep the existing sequential wake behavior. Preserve the socket-open guard and the one-time wake fallback rules.
