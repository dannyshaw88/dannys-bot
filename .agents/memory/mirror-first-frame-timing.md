---
name: Mirror first-frame timing (start stream before display readiness)
description: The mobile mirror must spawn screenrecord before awaiting the display-readiness probe, or a sleeping panel delays the first decoded frame by seconds.
---

In the `/mobile-video` WebSocket handler in `artifacts/api-server/src/routes/mobile.ts`, `spawnStream()` must be called **before** `await displayReadinessPromise`, not after.

**Why:** when the panel is off, the readiness probe runs a full verified wake (wake request, relight wait, re-read). Awaiting it first delayed the first screenrecord frame by several seconds — the client measured 8.1 s from WebSocket open to first decoded H.264 frame (the server's own first IDR was only ~1.2 s after session start, so the wait was entirely on the probe, not the encoder). The user's target is <3000 ms.

**How to apply:** spawn the stream first (the readiness promise then re-arms the short initial-stall window via `rearmCurrentInitialStall`, and the one-time 10 s wake retry still covers a panel that stayed dark). Keep the `if (!running || ws.readyState !== 1) return;` guard before the spawn so a socket that closed during stale-process cleanup never starts an encoder. The `initialWakeRetryTimer` and stall recovery are unchanged and are what make starting against a sleeping panel safe.
