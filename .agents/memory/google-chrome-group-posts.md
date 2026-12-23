---
name: Facebook Group Posts recipient scan
description: Safely collect post authors, reactors, commenters, and reply authors for Google Chrome DM sources.
---

Facebook post buttons labeled like “Like: 32 people” open the reactor list; buttons labeled “React with Like to …” apply a reaction and must not be tapped by the recipient scanner.

**Why:** The live post DOM exposes both controls, and confusing them would change the post instead of opening its engagement list.

**How to apply:** When scanning reactions, match count-bearing people controls, select the All tab, and deduplicate profile IDs before using the list.

For Group Posts, process one post in this order: message the author; open the engagement list, select All, message reactors, and close it; expand all “View more answers” / “View more comments” controls; then handle each top-level comment before moving to that comment's replies; after the post is exhausted, continue to the next post.

**Why:** The user explicitly specified this order after runs expanded replies at the wrong time and did not progress through the post correctly.

**How to apply:** Keep the source scanner incremental so the sender finishes each yielded recipient batch before it resumes expanding later content or selecting another post. Bind reply-expansion controls to their owning top-level comment, not the whole post.
