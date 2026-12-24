---
name: Facebook Group Posts recipient scan
description: Process comment authors and visible reply authors in order, scrolling the comment view before advancing posts.
---

For Group Posts, open the post's comment view and process each top-level comment in order: message its author, expand that comment's exact “View X replies” control when present, then message the exposed reply authors before advancing. Never click “View more comments/answers”; post discovery uses the comment icon and permalink, and scrolling exposes off-screen rows.

**Why:** The comments view can show only the top-level commenter until that comment's replies are expanded. Clicking an exact reply control scoped to its owning comment exposes additional intended recipients; generic comment expanders previously caused wrong clicks.

**How to apply:** Keep reply controls scoped to a unique top-level comment article, message the top-level author before expanding, and process replies before moving to the next comment. Derive the post ID from its permalink when needed, track completed post IDs across DOM rerenders, and close the active post dialog before finding the next feed item.

Never carry a numeric comment-thread index across a DM/profile navigation or comment scroll. Facebook can virtualize or replace comment rows, making the old index point to no thread; identify threads by stable metadata/comment identity and rescan after each yield. If a selected thread disappears before its replies are inspected, stop that post rather than silently advancing.

**Why:** The user reported the scanner messaging one commenter and moving to the next post while other comments remained; the positional loop can skip newly rendered rows.

**How to apply:** Maintain a per-post set of processed thread keys, choose the first live unprocessed key on each pass, and only finish the post after the comment view has no unprocessed threads and cannot scroll further.

Only collect profile links inside comment/reply article rows. Never include the post author or reactors, and never open the engagement list or select its All tab.

The user-confirmed working baseline from before per-comment reply expansion is preserved exactly at `google-chrome-group-posts-known-good-before-reply-expansion.ts` (SHA-256 `aa0ec3d10ecda146848d7f5fffd66e8bc5f625e1f7c651ec76946a72d25b70b6`). To restore that scanner, copy the snapshot over `artifacts/api-server/src/instagram/googleChromeDmGroupPosts.ts` and rebuild the API hot patch; the shared message sender was not part of that baseline change.
