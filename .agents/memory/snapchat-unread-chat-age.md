---
name: Snapchat unread chat age filter
description: User-defined behavior for age-gating replies in Snapchat's unread-chat tool.
---

For Reply to Unread Chats, the user wants an optional minimum-age filter in hours. Each run picks one random whole-hour cutoff between the configured minimum and maximum, inclusive; rows younger than the cutoff are not replied to. Snapchat includes age suffixes inside combined row labels such as `2 new Chats 1h`, `Delivered 2h`, and `Opened 23h`; parse the trailing age suffix. Compare against the displayed age rather than claiming minute-level precision.

**Why:** The user clarified that the range is in hours and represents a randomly selected minimum age.

**How to apply:** Keep the cutoff stable for the entire run and use only the displayed row age when deciding whether a reply is eligible.
