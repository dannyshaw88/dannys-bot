---
name: Snapchat unread block settle
description: Let the unread chat list settle after confirming a spam block before selecting another row.
---

After the final, named Block confirmation succeeds, wait five seconds before reading Snapchat's returned Unread list and choosing the next row. Keep existing contact-identity confirmation checks fail-closed; a mismatched name must not receive the final Block tap.

**Why:** A device log showed the next unread selection immediately after a confirmed block, followed by a mismatch between the row label and the opened chat header.

**How to apply:** Keep the dwell after the final confirmation tap and before the fresh Unread-list read. Do not add retries or weaken the named-dialog safety check.
