---
name: Facebook Group Posts recipient scan
description: Process comment authors and visible reply authors in order, scrolling the comment view before advancing posts.
---

For Group Posts, open the post's comment view and collect visible comment and reply authors in DOM order. Do not click “View more comments/answers” or “View X replies” text controls; the comment icon opens the list needed for this source. Message each author once, scroll the comment view to expose more, then close the post, scroll the group feed, and continue to the next post.

**Why:** Facebook's comment view already shows the target commenters and replies; targeting text expanders caused wrong clicks, while failing to close the post caused the same post to reopen.

**How to apply:** Derive the post ID from the permalink route when the feed card did not expose it, track completed post IDs in scanner memory across DOM rerenders, and close the active post dialog before finding the next feed item.

Only collect profile links inside comment/reply article rows. Never include the post author or reactors, and never open the engagement list or select its All tab.
