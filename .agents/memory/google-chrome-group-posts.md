---
name: Facebook Group Posts recipient scan
description: Group Posts handles reply authors only; it must ignore post authors, reactors, and top-level commenters.
---

For Group Posts, open the post's comments, expand all “View more comments/answers” controls, then expand each comment's “View X replies” controls and message only the authors of those replies. Do not message post authors, reactors, or top-level commenters, and do not open engagement lists or select the All tab.

**Why:** The user narrowed this source to reply authors only after prior runs targeted the wrong people and opened irrelevant engagement surfaces.

**How to apply:** Keep recipient collection incremental so the sender completes each reply-author batch before the scanner expands the next reply group or moves to another post. Keep processing state independent of DOM markers because Facebook can rerender the feed.

Match reply-expansion controls to their owning top-level comment. Do not click generic “Reply” controls or infer targets from text alone; use the explicit “View X replies” / “View more comments/answers” labels.

**Why:** Facebook places reply actions and reply-expansion controls near one another, so broad matching can click the wrong control.

**How to apply:** Scope reply expansion to the comment thread and validate the exact accessible label before clicking.
