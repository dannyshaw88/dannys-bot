---
name: Google Chrome visible wait verification
description: Distinguishes the Send DMs server-side timer from how long Messenger remains visible on Windows.
---

Server timer elapsed time does not prove that Facebook's Messenger composer stayed open on the Windows screen. Do not report the visible 10-second dwell as fixed from logs alone.

**Why:** the user observed the chat close almost immediately while logs recorded a longer backend wait; several iterations confused timer instrumentation with proof of the on-screen behavior.

**How to apply:** Keep the fixed wait independent of the Windows wall clock and avoid page probes during it. Validate the actual Chrome surface on Windows before claiming the visible behavior is fixed.

