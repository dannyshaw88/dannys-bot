---
name: Google Chrome DM list continuation
description: Preserve Send DMs progress across runs and avoid aborting after an existing chat.
---

“Continue where I left off” must persist the processed Facebook profile IDs and Followers-list scroll passes. When the configured source URL is already open, manual continuation runs must reuse that tab and its live scroll position just like scheduled repeats; do not reload the page and replay old scrolls. An attempt counter alone does not restore a virtualized list, and continuation must remain enabled when “Skip already messaged users” is selected. After confirming an existing conversation, mark that profile processed and return to the Followers page directly; do not evaluate its chat Close control.

**Why:** The old cursor never affected browser scrolling, manual continuation could reload the list even when its source tab was still open, and a separate Close-control evaluation could time out on Facebook’s busy renderer, stopping the scan after a correct skip.

**How to apply:** Persist processed profile URLs and scroll-pass count with the configured Followers URL; preserve the live matching source tab for both manual continuation and scheduled repeats, and only restore saved scroll passes after a genuine navigation. Verify the next unprocessed profile is handled without repeating earlier ones.
