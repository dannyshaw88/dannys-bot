---
name: Facebook Only Authors comment confirmation
description: Safe handling of Facebook Group Posts Only Authors composers and post-submit refreshes.
---

Only Authors cannot require a modal: a post's own Comment button may expose an inline composer. Capture the expected comment's page-wide count and the post's visible comment count before submitting once. Confirm only when the comment text count or that post's own comment count increases and the draft is gone, even if Facebook re-renders the comment outside the original post container. During confirmation, recover from a detached frame by polling the live page again, never by submitting again. Add the author to replied history only after positive confirmation.

During feed scanning, a detached frame can interrupt read-only target discovery after several scrolls. Retry only a bounded read of the current page state; never repeat the wheel input or a comment click. Log counts of visible Comment controls versus controls safely tied to author posts so a no-target scan can be distinguished from filter-based skips.

**Why:** Facebook's Group Posts view can refresh or move the visible comment surface after submission; sometimes the draft clears and the post comment count changes before the exact text becomes visible. A text-only check then misses a comment that may have been published and blocks the next author.

**How to apply:** Use this rule when changing Only Authors source handling, composer detection, post-submit confirmation, or author deduplication in the Google Chrome Reply to Comments tool.
