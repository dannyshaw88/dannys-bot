---
name: Facebook Only Authors comment confirmation
description: Safe handling of Facebook Group Posts Only Authors composers and post-submit refreshes.
---

Only Authors cannot require a modal: a post's own Comment button may expose an inline composer. Capture the expected comment's page-wide count before submitting once; confirm only when that count increases and the draft is gone, even if Facebook re-renders the comment outside the original post container. During confirmation, recover from a detached frame by polling the live page again, never by submitting again. Add the author to replied history only after positive confirmation.

**Why:** Facebook's Group Posts view can refresh or move the visible comment surface after submission; a post-scoped check then misses a comment that may have been published and blocks the next author.

**How to apply:** Use this rule when changing Only Authors source handling, composer detection, post-submit confirmation, or author deduplication in the Google Chrome Reply to Comments tool.
