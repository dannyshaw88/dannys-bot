---
name: Windows build version label
description: The user's Windows app updates may keep the same visible version label
---

Do not infer that the user is running stale code from the unchanged `v1.2.690` label. The user says they have installed every implemented fix while keeping that version number.

**Why:** The mirror diagnosis incorrectly blamed an older build based on the version string, even though the captured log showed the 750 ms post-wake fallback was active.

**How to apply:** Verify behavior from the actual runtime log and source path; use the version label only as identification, not as proof that a code change is absent.
