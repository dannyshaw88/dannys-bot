---
name: Snapchat sign-up control without ADB
description: The user's requirement for the Snapchat Continue test in the Mobile tool
---

For the Snapchat sign-up Continue test, do not send ADB commands to activate the button, including touchscreen taps and keyboard events.

**Why:** The previous Tab/Enter attempt was still ADB input, and the user said the device was flagged the same way.

**How to apply:** Do not present ADB keyevents as a non-ADB alternative to taps. If a truly non-ADB path is unavailable, say so instead of substituting another ADB command.
