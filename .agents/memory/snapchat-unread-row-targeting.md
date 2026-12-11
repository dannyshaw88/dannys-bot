---
name: Snapchat unread row tap target
description: Reply-to-Unread must land on the conversation name TEXT shifted past the avatar; Snapchat reports the name box from the row's left edge, so its centre taps the profile icon and the chat never opens.
---

`tapUnreadChatNameArea` in `replyUnreadChats.ts` must land the tap inside the conversation name text (source `name-anchor`), never on the row centre and never on the round profile icon.

**Why:** two different live failures came from the same helper.

1. A tap at the row's horizontal middle landed on a non-tappable right-hand region; the conversation never opened, but the row was already in `visited`, so the tool reported "no more eligible unread chats" while unread rows were still listed.
2. Snapchat reports the name's box **anchored at the row's left edge** while the text is really drawn after the avatar. A live Redmi 4 dump: name node `MikeyD🍁` box `[0,532][163,578]` (centre x=82) with the avatar at `[14,541][122,649]`. Tapping that box centre hit the avatar, opened the contact's PROFILE, and the run ended "confirmed 0/3 GPT-6 Luna replies". A row that worked on another device had a 375-wide box on a 1080 screen (centre x=188), which happened to land past the avatar and opened the chat.

**How to apply:** resolve the avatar from the row's own nodes (`/avatar/i` across resource-id/text/desc — Snapchat exposes `avatar_container`), never from a screen percentage. Keep the tap inside the live name bounds: if those bounds overlap the avatar, move the left edge to `avatarRight` but preserve the reported right edge; shift both edges only when the reported label ends before the avatar. Confirm the row's marker/name/avatar bounds are stable across consecutive live trees immediately before the single tap; if they keep moving, do not tap stale coordinates. Log raw/effective bounds and any before/after vertical shift. If one tap leaves the row unread, save evidence and skip without retapping.

Note: a row whose `ff_item` label is `New Snap`/`Snapstreak`/`Active now` is not reply-eligible unless Reply-to-everything is on — so "only a few rows found" is often correct, not a detection gap.
