---
name: Snapchat sign-up input methods
description: The user's requirement for the Snapchat Continue test in the Mobile tool
---

For Snapchat signup, Android `AccessibilityNodeInfo.ACTION_CLICK` is a programmatic accessibility action, not a real touchscreen touch; Snapchat may treat it differently and block the flow. Do not present it as a substitute for a physical tap.

**Why:** The user tested the helper and found Snapchat's temporary restriction appeared after the accessibility action, while a real on-phone tap behaved differently.

OpenATX `uiautomator2` XPath `.click()` is a different path: it resolves the live element and injects a device-side coordinate tap. It is still automation, not a human touch, and may still trigger platform restrictions. Keep tests user-initiated, one-shot, scoped to the live Snapchat Create account page, and without an ADB-tap fallback.

**How to apply:** Explain these distinctions plainly when asked to replace a real touch. Do not suggest ways to evade Snapchat's automation checks; advise stopping attempts while a restriction is active.
