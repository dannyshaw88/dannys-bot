---
name: Snapchat reply identity gate
description: Reply to Unread Chats identity verification — what to do when a contact profile exposes no Username field
---

# Snapchat reply identity gate

**Rule:** the identity check before replying must not be a hard skip when Snapchat exposes no Username field for a contact. Require confirmation from the opened conversation instead — the chat header name must match the tapped list row (compared with punctuation/case stripped) and the composer must be present — then continue using that header name as the contact's history key and label the identity source in the log.

**Why:** the gate originally returned `ok: false` whenever `profileUsername()` found nothing, so on the affected build every contact was skipped with `stage=verify-contact` and the tool sent zero replies while still opening each chat. Replying is safe without the profile handle because the reply goes to the conversation the row tap opened, whose header name is verified against the selected row; the history store already tolerates name-keyed (legacy) records.

**How to apply:** in `replyUnreadChatIdentity.ts` keep `profile-username` as the preferred source and set `identitySource` on the verified result; callers only persist a `verifiedUsername` when the source is the real profile handle. Tap the header through its clickable container (`clickableHeaderTarget`) rather than the bare label, and when no username is readable log `profileOpened`, `profileSurface`, the header bounds, and a compact inventory of the top of the screen so the next log proves what Snapchat actually rendered.
