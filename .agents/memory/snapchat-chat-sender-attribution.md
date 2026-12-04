---
name: Snapchat chat sender attribution
  description: Snapchat's obfuscated builds expose no sender on message nodes; right-aligned bubbles are the account's own and must not be sent to Luna as incoming.
---
In an opened Snapchat chat, `visibleConversation` in `replyUnreadChats.ts` builds the transcript Luna reads. On the obfuscated builds every message node has resource-id `0_resource_name_obfuscated` and usually no sender in its text/content-desc, so a message with no derivable sender was silently labelled `Contact`.

**Rule:** an unlabelled message bubble that is clearly flush to the right of the chat is the account's own message and must be labelled `Luna`, never `Contact`.

**Why:** the account's own outgoing messages then entered `pendingIncomingMessages`, so Luna answered its own words. A real run replied `love you too` to a conversation whose unanswered messages were the contact's `Hi` and the account's own `Hey` bubbles — the reply looked random and matched only the newest visible line.

**How to apply:** `visibleConversation` computes the chat's right edge from the widest node and re-attributes a bubble as `Luna` only when its right edge is within ~12% of that edge AND its left edge is past ~25% of screen width, so left-aligned or full-width bubbles keep the old treatment. `labelConversationForLuna` then reads the `Luna:` prefix as the account's. Do not widen these thresholds without a live message-list dump — the geometry is the only sender signal on obfuscated builds.

Related: `getSnapchatReplyHistory` now also stores each reply's whole prior conversation (both sides labelled) as `conversation`, so a later run has the full conversation as context rather than only the contact's lines.
