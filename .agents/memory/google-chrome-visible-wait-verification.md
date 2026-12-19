---
name: Google Chrome visible wait verification
description: Distinguishes the Send DMs server-side timer from how long Messenger remains visible on Windows.
---

Server timer elapsed time does not prove that Facebook's Messenger composer stayed open on the Windows screen. Do not report the visible 10-second dwell as fixed from logs alone.

**Why:** the user observed the chat close almost immediately while logs recorded a longer backend wait; several iterations confused timer instrumentation with proof of the on-screen behavior.

**How to apply:** Keep the fixed wait independent of the Windows wall clock and avoid page probes during it. Validate the actual Chrome surface on Windows before claiming the visible behavior is fixed.

For Google Chrome Send DMs, keep the recipient's Messenger chat open for a fixed 20 seconds after the Send click before probing delivery or closing the chat.

**Why:** the user observed the chat close immediately after Send; the Windows log confirmed the video rendered and the chat closed in the same second.

**How to apply:** place a monotonic, per-second logged hold directly after the Send click. Do not treat immediate render confirmation as permission to close early.
