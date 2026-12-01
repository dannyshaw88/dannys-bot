---
name: Snapchat sign-up control without ADB
description: The user's requirement for the Snapchat Continue test in the Mobile tool
---

For the Snapchat sign-up Continue test, use authorized USB debugging to install the Android Accessibility helper and connect it through `adb reverse`; do not require an IP address or pairing code. Inspect the live Snapchat `Create account` page, resolve the exact `Continue` text to its unique enabled clickable ancestor, and activate that fresh node only after a separate manual request. Never use ADB input taps or key events.

**Why:** The user permits ADB for USB connection and installation but explicitly forbids ADB taps; actual activation must use Android Accessibility.

**How to apply:** Require Snapchat to be foregrounded and the `Create account` marker to be present. Reject missing or ambiguous targets; do not use coordinates, keyboard events, or editable-field contents as fallbacks. State clearly when the helper cannot be installed or tested on a physical phone.
