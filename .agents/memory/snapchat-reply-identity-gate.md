---
name: Snapchat reply identity gate
description: Reply to Unread Chats identity verification — the profile @username is the identity, plus the MIUI status-bar band trap that broke the profile tap
---

# Snapchat reply identity gate

**Rule:** the identity for a Snapchat reply is the contact's **@username, read from their profile**. Display names are not unique, so the name alone must never be the identity, and the username is the only thing Snapchat shows that identifies the person. Keep the profile visit: tap the opened chat's header (through its clickable container), read the username, then Back to the conversation. The chat's own header name and a live composer are only a fallback when the profile genuinely renders no Username field — log `identitySource` either way and keep the failure records keyed by whatever was found.

**Why:** the profile lookup was removed once as "the thing that kept breaking", and the user rejected that: names collide between contacts, and the @username is what they need to see in the history/failure records. The lookup itself was not the bug — the header lookup feeding it was.

## The header lookup must survive MIUI's full-screen system window

**Rule:** when deriving the status-bar band that the chat header must sit below, ignore any system node whose bounds reach past ~10% of the screen height or start below ~20%. Only short, top-of-screen system windows may define the band.

**Why:** MIUI exposes a transparent `com.android.systemui` window whose bounds cover the entire display. Taking the max bottom over all system nodes put the band at the bottom edge of the screen, so `openChatHeader` rejected every real node and the tool skipped each contact with "the opened chat's name at the top was not exposed" while healthy ~90–98k-char Snapchat dumps sat in the log. The fix is the cap, not removing the flow.

**How to apply:** `systemSurfaceBandBottom(nodes, screenHeight)` in `replyUnreadChatIdentity.ts` does the cap; every top-of-screen Snapchat lookup must use it. Require a live chat composer *before* searching for the header, so "the row tap never opened a conversation" is reported as its own reason instead of being blamed on the header.

## Screen reads that carry no app windows

**Rule:** a UIAutomator read that lists packages but none from Snapchat is not the screen — never tap from it. Re-read a couple of times, and if it is still app-less, fail closed with a reason. A chat header must never be a system node: exclude system UI packages, reject clock-like labels (`\d{1,2}:\d{2}`) as contact names, and log a compact top-of-screen inventory whenever the header or username is missing.

**Why:** on one MIUI device the read right after opening an unread chat returned only the status bar and an empty content root. The old header lookup accepted the status-bar clock ("01:04", bounds `[47,20,126,53]`) as the contact name and tapped it, which opened Android's notification shade — so every later step failed and the contact was skipped.

**How to apply:** `runtime.ts` re-reads an app-less tree and warns once per 10s (`treeLacksSnapchat`); `replyUnreadChatIdentity.ts` guards the header tap and excludes system surfaces. Reuse both helpers for any new Snapchat tap that starts from a top-of-screen label.
