---
name: Google Chrome DM list continuation
description: Preserve Send DMs progress across runs and avoid aborting after an existing chat.
---

“Continue where I left off” must persist the processed Facebook profile IDs and Followers-list scroll passes. An attempt counter alone does not restore a virtualized list, and continuation must remain enabled when “Skip already messaged users” is selected. After confirming an existing conversation, mark that profile processed and return to the Followers page directly; do not evaluate its chat Close control.

**Why:** The old cursor never affected browser scrolling, and a separate Close-control evaluation could time out on Facebook’s busy renderer, stopping the scan after a correct skip.

**How to apply:** Persist processed profile URLs and scroll-pass count with the configured Followers URL. If recipient work used a separate tab and the source tab is still on the configured list, keep its live scroll position instead of applying an anchor-based restore; restore position only after the source tab actually navigated. Verify the next unprocessed profile is handled without repeating earlier ones.
