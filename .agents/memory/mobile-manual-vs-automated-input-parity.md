---
name: UiAutomator2 owns normal phone input
description: Normal gestures stay on UiAutomator2; an off-screen manual mirror tap gets one direct USB power wake
---

UiAutomator2 is the input layer for manual mirror actions and automation. It handles taps,
double-taps, long-presses, swipes, text entry, clipboard actions, and ordinary key events.
The one exception is a manual mirror tap when a fresh display-state read confirms the phone
is off: send one direct USB power key, consume that tap without sending coordinates, and keep
ADB out of coordinate-based input.

**Why:** the user explicitly chose to replace Android input only, while retaining ADB for
transport and device management, then later specifically requested a direct USB wake when
tapping an asleep mirror. A wake-only key does not carry coordinates, and consuming the tap
prevents it from landing unexpectedly on the lock screen. Separate manual and automated call
paths can still drift, so all normal interaction stays on the shared UiAutomator2 dispatcher.

**How to apply:** when changing a mobile action, trace both automation and manual routes.
Keep ADB wake limited to the screen-off mirror-tap case; keep all gesture and text input on
UiAutomator2, and surface failures rather than silently changing input methods.
