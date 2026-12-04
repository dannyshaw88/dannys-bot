---
name: Snapchat unread row tap target
description: Reply-to-Unread must tap the conversation name node, not the bare row centre, or lower rows silently fail to open and the run misreports exhaustion.
---

`tapUnreadChatNameArea` in `replyUnreadChats.ts` must tap the row's **name node centre** (source `name-anchor`), not the horizontal middle of the row.

**Why:** on the live device a tap at the row centre of a full-width row landed on a non-tappable region on the right-hand side; the conversation never opened, but the row had already been added to `visited`. The next loop then found no unvisited row and set `noMoreEligible`, so the tool reported "no more eligible unread chats" while unread conversations were still listed (and only a fraction of the visible rows had ever been detected).

**How to apply:** when the row's name node is resolved, use its centre clamped inside the row bounds, and label the tap source `name-anchor`. Fall back to the row/screen centre only when there is no name node. Reporting must also separate a failed open from genuine exhaustion: `openFailures` is counted and used in `stopReason` so the action log says "N unread chat(s) could not be opened" instead of claiming there were no eligible chats.

Note: a row whose `ff_item` label is `New Snap`/`Snapstreak`/`Active now` is not reply-eligible unless Reply-to-everything is on — so "only a few rows found" is often correct, not a detection gap.
