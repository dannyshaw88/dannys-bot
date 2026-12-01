---
name: Snapchat sign-up input methods
description: The user's requirement for the Snapchat Continue test in the Mobile tool
---

For Snapchat signup, Android `AccessibilityNodeInfo.ACTION_CLICK` is a programmatic accessibility action, not a real touchscreen touch; Snapchat may treat it differently and block the flow. Do not present it as a substitute for a physical tap.

OpenATX `uiautomator2` XPath `.click()` is a different path: it resolves the live element and injects a device-side coordinate tap. It is still automation, not a human touch, and may still trigger platform restrictions. Keep tests user-initiated, one-shot, scoped to the live Snapchat Create account page, and without an ADB-tap fallback.

For packaged Windows builds, bundle the openatx runner as a self-contained executable. Do not assume the user's PC has Python installed; Windows may resolve `python` to a Microsoft Store app-execution alias instead.

**Why:** The user tested the accessibility helper and saw Snapchat's temporary restriction, while a real phone tap behaved differently. The installed Windows app also resolved Python to the Microsoft Store alias rather than an installed runtime.

**How to apply:** Explain that these automated methods are not human touches. Keep test taps one-shot and scoped to the live Create account page, ship the UiAutomator2 executable in Windows builds, and do not suggest evading Snapchat checks; advise stopping attempts while a restriction is active.
