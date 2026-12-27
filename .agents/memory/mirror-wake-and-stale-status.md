---
name: Mirror wake and stale status
description: Boundary between the Farm-page initial wake grace period and automation-controlled phone sleep, plus decoder-gap status handling
---

The mirror owns startup wake. A Farm selection should navigate with `autopower=1` but must not send a second screen-on request. The mirror acquires its temporary screen-timeout protection, starts the initial H.264 stream immediately, and runs one display wake check alongside stale-process cleanup. Keep polling display state while the UiAutomator2 wake request is pending; as soon as the panel is confirmed on, resume H.264 capture without waiting for a late command response. If the first stream exits before wake completes, restart H.264 once after wake; never switch to PNG. If startup is still in progress and the display has gone off, allow one delayed wake even if the screen was initially on. Automation owns the phone lifecycle and may intentionally lock or sleep the device between turns, so skip the retry during automation. A screen-off device may also keep producing decoded all-black frames, so frame freshness by itself is not proof that the display is still on.

**Why:** The user expects a Farm-selected mirror to be ready immediately. The first H.264 stream can emit only codec headers and exit while a sleeping panel wakes, so the mirror must start capture early and retry as soon as the screen is confirmed on. Stopping display polling after a fixed 2.5 seconds and then awaiting the UiAutomator2 response can miss an earlier screen-on transition and add avoidable delay. The physical phone can also remain awake while the mirror emits black frames; pixel-based sleep detection falsely showed “Screen is asleep — tap to wake” and cleared the canvas repeatedly.

**How to apply:** Acquire the screen-timeout lease before waking. Spawn initial H.264 before waiting on display readiness; poll screen state concurrently with the UiAutomator2 wake request and return on the first confirmed-on result. Keep stale-process cleanup from killing an active sibling stream. Do not add a second Farm-page wake request or an unbounded restart loop. Keep at most one delayed wake during initial startup, never a periodic wake during automation. A black frame or missing decoded frame is mirror evidence, not proof that the physical phone is asleep. Never switch to PNG.

While a manual mirror WebSocket is open, also hold Android's USB `stay_on_while_plugged_in` bit in a per-device reference-counted lease, then restore the prior global value when the final mirror closes. Keep this separate from the HST timeout lease so scheduled automation can still sleep the phone between turns.

**Why:** The mirror can take longer than the phone's short idle window to produce its first decoded H.264 frame; extending only `screen_off_timeout` did not keep the observed panel lit through startup.

**How to apply:** Acquire the USB stay-awake lease with the mirror timeout lease before waking the panel. Restore the exact previous setting on normal final WebSocket close, and never make this a persistent setting or apply it to HST-only leases.

After the first usable H.264 frame, do not restart or close the mirror solely because screenrecord emits no more bytes. A static Android screen can legitimately stay quiet; keep the socket open and leave the last painted frame visible until new image data arrives or the user closes the mirror. Keep bounded startup recovery only before the first usable frame.

**Why:** A real-device capture showed one H.264 IDR followed by a static-screen pause. The 30-second silence watchdog killed the encoder and cleared the mirror even though the phone and session remained usable.

**How to apply:** Keep the startup timeout and one post-wake H.264 recovery before any frame arrives. Once the session has emitted a usable frame, silence alone must not trigger a restart, error, or canvas clear.

The browser demuxer must flush its buffered final access unit after a short quiet period. It normally waits for the next picture boundary to emit a frame, but a static lock screen may not produce that boundary for many seconds.

**Why:** The captured session's server sent an IDR at 4.5 seconds, but the browser did not paint the buffered frame until 32 seconds later, when the encoder restarted.

**How to apply:** After 120 ms without new H.264 bytes, flush the current buffered access unit if it contains a slice. Keep the prior canvas image visible during encoder resync.

After H.264 has produced a usable frame, do not treat a replacement `screenrecord` process that emits only codec headers and exits as a healthy restart. Allow one replacement without a usable frame, then close that H.264 session so the client reconnects using H.264; reset the counter only after a usable frame returns.

**Why:** A Windows capture showed the phone awake while replacement processes exited normally after about 200 ms with only 61 bytes, causing an unbounded H.264 restart loop and a black mirror.

**How to apply:** Keep H.264 enabled for healthy streams, but bound repeated post-frame exits without a usable frame. Never switch the mirror to PNG; close the failed H.264 session and let the client reconnect using H.264.

On the first painted H.264 frame only, sample a small scaled copy of its pixels. If it is almost entirely black, request one in-place H.264 capture refresh; keep the WebSocket open, preserve the last canvas image, and never repeat the refresh for that mirror effect.

**Why:** A device log showed a fast successful decode and canvas paint while the user still saw a black mirror. Transport and decoder success alone did not establish that the captured pixels contained the active screen.

**How to apply:** Keep this as a one-time initial-frame recovery, independent of stream-silence timers. Do not add a periodic black-frame watchdog or switch to PNG.

When a user selects a Farm device, keep its mirror session open until the user closes it. A decoded-frame gap alone must not change the mirror to error or close the H.264 session; leave the last frame displayed while the transport remains active.

**Why:** The user explicitly wants the selected mirror to stay active until closed and does not want frame-gap checks to show errors or force a transport switch.

**How to apply:** Remove the decoded-frame health timer and any server action triggered solely by that client status. Keep explicit close behavior; do not infer phone sleep or wake the device from missing frames.

The mirror is H.264-only. On WebCodecs-capable clients, open H.264 as the first and only stream. Do not serialize an initial PNG preview, switch to PNG on server/decoder errors, or close the client socket solely because no initial binary frame arrived within a fixed timeout.

**Why:** The PNG bootstrap added a screenshot wait and a second WebSocket startup before the live stream, delaying the first H.264 frame. The user explicitly requested no mirror fallback, and a client-side no-bytes timeout interrupted the selected mirror while the phone or encoder was still waking.

**How to apply:** Start H.264 on initial connect; keep the server's device wake, screen-timeout protection, stale encoder cleanup, and H.264-only capture recovery behavior. Avoid browser-side fixed startup deadlines that close an otherwise open mirror session. If WebCodecs is unavailable, report that H.264 decoding is unsupported rather than switching formats.