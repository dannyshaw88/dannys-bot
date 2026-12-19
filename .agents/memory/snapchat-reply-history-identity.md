---
name: Snapchat reply-history identity and retention
description: Preserve correct contact identity and user-controlled retention for local Snapchat reply logs.
---

Snapchat reply history must match the current account's username plus the recipient's profile username. Slot ID and device are metadata, not account identity. Display names must not determine history lookup, link state, or reply counts. Do not merge unverified display-name history into verified usernames. Keep logs until cleared and clear only the selected slot. Scope link history and prior replies supplied to Luna to the account/recipient username pair.

**Why:** The user replaces banned accounts in existing slots. A replacement account must not inherit the old account's conversations; moving the same account between slots/devices must not create a different identity.

**How to apply:** Match both usernames for reads, grouping, writes, counts, and link history. Keep ownerless legacy records separate from named accounts.

### Conversation history storage

Conversation exit uses two Android Back presses separated by exactly one requested 500ms wait, without screen reads before or between the presses. Preserve cancellation and input-error handling.

**Why:** The user explicitly required two presses regardless of the intermediate screen and removed the intervening UI read to avoid its latency.

**How to apply:** Keep any caller's subsequent chat-list handling outside the two-press sequence.

Only save reply-history entries after a live chat composer confirms a conversation opened. Store the extracted transcript, never raw accessibility-node labels. Contacts skipped because no chat opened or Snapchat says they have not added the account are operational skips, not conversations; keep those outcomes in the cycle log only. Exclude Snapchat's friend-added confirmation notice and its Okay/Report or Block controls from live transcripts, saved history, and Luna's prior-conversation context.

**Why:** The user identified exported “SEEN” lines made from keyboard, UI labels, and Snapchat's friend-added notification for contacts with no conversation or sent reply; the Okay button was being passed to Luna as a contact message.

**How to apply:** Verify the composer before interpreting friend-status notices or persisting conversation data. Keep unverified opens and no-add skips out of conversation history. Filter the friend-added notice from current transcripts and stored context; remove its standalone action labels only when the matching notice is present.

Snapchat date-divider labels are interface content, not contact messages. Remove date-only labels such as `TODAY`, `YESTERDAY`, and `NOVEMBER 27TH` from live transcripts, saved snapshots, exports, and Luna's prior-conversation context. Preserve the app-generated observation/sent timestamps.

**Why:** Snapchat's conversation tree exposed `NOVEMBER 27TH` as a contact line, which was then saved and shown as conversation history.

**How to apply:** Filter exact date-divider patterns at live extraction and again when reading stored history; keep message text and application-generated timestamps intact.

The "You and [name] don't have many mutual friends" modal and its Report or block/OK controls are Snapchat UI, not conversation text. Preserve short, non-empty incoming messages as contact text without hard-coding what a greeting or abbreviation means. A model skip is a cycle outcome, not a failed sent reply; log it in the cycle, not as a `FAILED` conversation entry.

**Why:** The user explicitly removed hard-coded interpretations for messages such as `Cc` and `Wyll`.

**How to apply:** Remove the detected modal and its controls before Luna sees the transcript, preserve actual non-empty contact messages, and keep model `SKIP` outcomes out of conversation history. Do not instruct Luna to apply a special interpretation to a particular greeting or abbreviation.

Store one conversation per current account username and contact username. Merge sent replies and genuine failed attempts into that conversation, label each sender, and timestamp every event. Preserve observed outgoing `Luna:` messages as conversation context. Automated reply sequencing counts confirmed `sent` events; the configured Max Replies cap counts all saved outgoing `Luna` messages (`sent` or `observed`) and never incoming messages. Show conversations newest first, with each conversation's messages oldest first; failed sends must say `FAILED` with a reason. Do not store unread-list scans, Spotlight/media-only rows, false Delivered entries, or run-ended noise as conversation records. For incoming messages without Snapchat-provided timestamps, show when the message was observed rather than implying it was sent then. The bundled conversation store is canonical; legacy copies are not active history, and clearing a slot must clear that slot's records from both.

Do not add hard-coded reply rules for message interpretation, combining multiple incoming messages, link-specific follow-ups, or fixed response maxima. A per-contact response cap must come from the user's configured Max Replies range, with a stable sampled cap scoped to the current account and verified contact.

**Why:** The user explicitly asked to remove those fixed Luna rules, then requested a configurable random maximum based on saved per-contact history.

**How to apply:** Keep prior-reply context sourced from verified account/contact records. Persist the sampled Max Replies cap with that conversation and reuse it while the configured range stays the same. Count saved outgoing `Luna` records only for the cap; never count incoming messages or failed attempts.

Open Chat once, wait for the Unread tab to appear, and tap Unread once. After exiting a replied conversation, the Unread filter remains selected; dump the list and continue without tapping Chat or Unread again. Choose eligible rows using their visible new-message markers.

Before opening each unread contact, rescan the current list and perform one row tap plus read-only composer confirmation inside one per-device input transaction. If the row remains unread, treat it as a missed tap, preserve its live-bound evidence, and skip it; never issue a second tap.

An unread row can open a received photo/video Snap instead of the chat thread. When the live screen confirms Snapchat's media viewer, swipe down to close it, exit the conversation with the top-left chevron, verify the chat list, and continue to the next unread row rather than aborting the tool.

When replying, use the name at the top of the opened chat to visit the profile once, read and log its username, then return to reply. That profile username is the only recipient identity check. Do not require equality with an Unread-list label, revisit the profile before sending, or reject a sent reply because the header text changed. Continue using the profile username for Luna's prior-conversation history. Do not require a Send button before typing: Snapchat shows it only after reply text is entered.

**Why:** The user explicitly specified opened chat → tap top name → profile username → reply, with no other recipient checks. UI controls were being misread as contact names and name-comparison gates then blocked real opened conversations.

Before profile lookup, Luna generation, and typing, check the live conversation text for Snapchat's explicit "has not added you as a friend" notice. If present, skip sending and exit with the top-left conversation chevron; do not use the generic Report or block button as the signal.

Enter Snapchat replies using Android clipboard set-and-paste, not per-character `adb input text`; try Ctrl+V first because `KEYCODE_PASTE` can return without populating the composer, retry with the native Paste key only after checking the field, then press Android `KEYCODE_ENTER` (66) and confirm the message appeared and composer cleared.

**Why:** the user said display names can collide and provided a run where the selected contact, visible conversation, and saved reply did not match; name-only history cannot safely prove which person received the previous reply. They also chose to retain conversation logs until manually cleared, confirmed Unread stays selected after its first tap, and provided Inspect evidence showing the reply lives in the chat composer. Device evidence also showed non-friend notices, unread photo/video items, and overlapping input during an unread-row tap; these should be handled without sending to an undeliverable contact or abandoning the remaining unread chats.

**How to apply:** when changing Snapchat reply automation or its history UI, capture the recipient username from the profile screen and key reads/counts/writes by current account username plus recipient username. Never merge contacts by display name alone. Keep legacy name-only records separate rather than guessing their identity. Provide stored per-contact history to Luna, preserve the selected Unread list across chat exits without tapping bottom Chat again, and dismiss confirmed received media with a downward swipe before exiting and continuing.
