---
name: Snapchat reply identity gate
description: Reply to Unread Chats identity verification — what to do when a contact profile exposes no Username field
---

# Snapchat reply identity gate

**Rule:** the identity check before replying must not be a hard skip when Snapchat exposes no Username field for a contact. Require confirmation from the opened conversation instead — the chat header name must match the tapped list row (compared with punctuation/case stripped) and the composer must be present — then continue using that header name as the contact's history key and label the identity source in the log.

**Why:** the gate originally returned `ok: false` whenever `profileUsername()` found nothing, so on the affected build every contact was skipped with `stage=verify-contact` and the tool sent zero replies while still opening each chat. Replying is safe without the profile handle because the reply goes to the conversation the row tap opened, whose header name is verified against the selected row; the history store already tolerates name-keyed (legacy) records.

## Identity comes from the opened conversation, never a profile visit

**Rule:** the gate that decides whether a Snapchat reply may be sent is the opened conversation itself: its own header name (within the top ~30% of the screen) must match the tapped Unread row, punctuation and case stripped, and a chat composer must be present. Do not tap the chat header to open the contact's profile — that extra navigation is what kept breaking.

**Why:** on a 720x1640 MIUI device every contact was skipped at `stage=verify-contact`. The old flow tapped the header to read a profile username; the tree after the row tap sometimes carried no Snapchat windows, so the header tap landed on the status-bar clock, or no username was ever exposed. The reply itself only needs to know which conversation is open.

**How to apply:** keep `verifyUnreadConversationIdentity` header-match based; log the top-of-screen inventory and the name Snapchat actually showed when it fails. The history key becomes the normalised contact name (name-keyed records are already supported), so never prefix it with `@` in logs.

**How to apply:** in `replyUnreadChatIdentity.ts` keep `profile-username` as the preferred source and set `identitySource` on the verified result; callers only persist a `verifiedUsername` when the source is the real profile handle. Tap the header through its clickable container (`clickableHeaderTarget`) rather than the bare label, and when no username is readable log `profileOpened`, `profileSurface`, the header bounds, and a compact inventory of the top of the screen so the next log proves what Snapchat actually rendered.

## Screen reads that carry no app windows

**Rule:** a UIAutomator read that lists packages but none from Snapchat is not the screen — never tap from it. Re-read a couple of times, and if it is still app-less, fail closed with a reason. A chat header must never be a system node: exclude system UI packages and anything inside the live status-bar band, and reject clock-like labels (`\d{1,2}:\d{2}`) as contact names.

**Why:** on one MIUI device the read right after opening an unread chat returned only the status bar and an empty content root. The chat-header lookup accepted the status-bar clock ("01:04", bounds `[47,20,126,53]`) as the contact name and tapped it, which opened Android's notification shade — so every later step failed and the tool skipped the contact with "no unambiguous username".

**How to apply:** `runtime.ts` re-reads an app-less tree and warns once per 10s (`treeLacksSnapchat`); `replyUnreadChatIdentity.ts` guards the header tap and `openChatHeader` filters system nodes against the live status-bar band. Reuse both helpers for any new Snapchat tap that starts from a top-of-screen label.
