---
name: Snapchat sign-up control without ADB
description: The user's requirement for the Snapchat Continue test in the Mobile tool
---

For the Snapchat sign-up Continue test, use the Android Accessibility helper over its temporary paired local-network connection. Inspect the live Snapchat `Create account` page, resolve the exact `Continue` text to its unique enabled clickable ancestor, and activate that fresh node only after a separate manual request. Never use ADB taps or key events.

**Why:** The user said the earlier ADB-based attempt was flagged and explicitly chose an Accessibility service with a non-ADB PC-to-phone connection.

**How to apply:** Require Snapchat to be foregrounded and the `Create account` marker to be present. Reject missing or ambiguous targets; do not use coordinates, keyboard events, or editable-field contents as fallbacks. State clearly when the helper cannot be installed or tested on a physical phone.
