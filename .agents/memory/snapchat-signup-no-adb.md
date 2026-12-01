---
name: Snapchat sign-up control without ADB
description: The user's requirement for the Snapchat Continue test in the Mobile tool
---

For Snapchat signup, Android `AccessibilityNodeInfo.ACTION_CLICK` is a programmatic accessibility action, not a real touchscreen touch; Snapchat may treat it differently and block the flow. Do not present it as a substitute for a physical tap.

**Why:** The user tested the helper and found Snapchat's temporary restriction appeared after the accessibility action, while a real on-phone tap behaved differently.

**How to apply:** When asked about replacing a real touch, explain this limitation plainly. Do not suggest ways to evade Snapchat's automation checks; advise stopping attempts while a restriction is active.
