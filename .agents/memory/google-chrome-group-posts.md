---
name: Facebook Group Posts recipient scan
description: Process comment authors and visible reply authors in order, scrolling the comment view before advancing posts.
---

For Group Posts, open the post's comment view and process each top-level comment in order: message its author, expand that comment's exact “View X replies” control when present, then message the exposed reply authors before advancing. Never click “View more comments/answers”; post discovery uses the comment icon and permalink, and scrolling exposes off-screen rows.

**Why:** The comments view can show only the top-level commenter until that comment's replies are expanded. Clicking an exact reply control scoped to its owning comment exposes additional intended recipients; generic comment expanders previously caused wrong clicks.

**How to apply:** Keep reply controls scoped to a unique top-level comment article, message the top-level author before expanding, and process replies before moving to the next comment. Derive the post ID from its permalink when needed, track completed post IDs across DOM rerenders, and close the active post dialog before finding the next feed item.

Never carry a numeric comment-thread index across a DM/profile navigation or comment scroll. Facebook can virtualize or replace comment rows, making the old index point to no thread; identify threads by stable metadata/comment identity and rescan after each yield. If a selected thread is replaced after a DM, use its content identity to re-find it; if it is genuinely absent, keep scanning the other live comments instead of aborting the post.

**Why:** Facebook replaced the selected comment after the first DM, and the prior fail-closed path stopped before reaching the next commenter.

**How to apply:** Maintain per-post processed keys and a stable identity fallback, choose the first live unprocessed key on each pass, and only finish after the comment view has no unprocessed threads and cannot scroll further.

Use short, overlapping scroll steps in both the group feed and comment view; a near-viewport-sized jump can pass whole posts. Accept valid Facebook vanity profile paths as well as numeric profile URLs. Do not rely only on nested `role=article` nodes for replies: snapshot profile links before expanding a comment and collect newly exposed links afterward.

**Why:** The user reported skipped feed posts from large scrolls and missing reply DMs. A real run log showed the scanner expanded four replies, found no reply authors, then moved to the next top-level commenter.

**How to apply:** Keep fallback scroll steps near one quarter of the visible height. Record rendered profile links within the selected comment before expansion, then diff links exposed by that exact expansion; test nested article rows, non-article reply rows, and both numeric and vanity URLs.

Only collect profile links inside comment/reply article rows. Never include the post author or reactors, and never open the engagement list or select its All tab.

The user-confirmed working baseline from before per-comment reply expansion is preserved exactly at `google-chrome-group-posts-known-good-before-reply-expansion.ts` (SHA-256 `aa0ec3d10ecda146848d7f5fffd66e8bc5f625e1f7c651ec76946a72d25b70b6`). To restore that scanner, copy the snapshot over `artifacts/api-server/src/instagram/googleChromeDmGroupPosts.ts` and rebuild the API hot patch; the shared message sender was not part of that baseline change.
