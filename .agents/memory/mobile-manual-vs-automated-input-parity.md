---
name: UiAutomator2 owns phone input; ADB is transport only
description: The mobile app sends every tap, swipe, key event, and typed string through the persistent UiAutomator2 worker
---

UiAutomator2 is the single input layer for manual mirror actions and automation. It handles
tap, double-tap, long-press, swipe, key events, text entry, and clipboard actions. Keep ADB
for device discovery, setup, shell queries, screen capture, package operations, and other
non-input transport work; never add an ADB input command or ADB fallback.

**Why:** the user explicitly chose to replace Android input only, while retaining ADB for
transport and device management. The user's first real-phone manual mirror-tap check appears
to work; this confirms only that tap path, not swipes, long-presses, or text entry. Separate
manual and automated call paths can still drift, so both must continue to use the shared
UiAutomator2 dispatcher and per-device input gate.

**How to apply:** when changing a mobile action, trace both the automation path and the
mirror/manual route. Confirm the action reaches UiAutomator2 and that failure is surfaced
without a second attempt or a silent ADB fallback.
