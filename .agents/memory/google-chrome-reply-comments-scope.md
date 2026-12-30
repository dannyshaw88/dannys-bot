---
name: Google Chrome Reply to Comments scope
description: Scope boundary between saved reply settings and future comment-reply automation.
---

Reply to Comments execution is explicitly authorized. Keep its source settings and per-profile replied-user history independent from Send DMs. Use each canonical Facebook profile URL for duplicate identity, while retaining the display name as the requested user history.

**Why:** The user first deferred execution, then explicitly requested the working automation. Facebook comment rows can change their rendered text after a reply, so the live row needs a stable marker for the remainder of that post scan.

**How to apply:** Only open posts with “View more comments” or “View more answers”; reply to visible comments and expand their “View N replies” threads. Persist confirmed profile identities immediately, close the post dialog, and leave the Send DMs scanner unchanged.
