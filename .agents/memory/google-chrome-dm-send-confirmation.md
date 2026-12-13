---
name: Google Chrome DM send confirmation
description: Durable rules for confirming a sent DM in the standalone Google Chrome Send DMs tool — document-scoped checks, self-contained page functions, and safe Send retries.
---

- Confirming a DM must be document-scoped. Facebook re-creates the composer node when a message is submitted, so a composer element handle captured before the Send click is detached by the time the result is read, and an element-scoped confirmation then fails forever.
- **Why:** a Windows run logged "Send was clicked, but the exact outgoing message did not render in this conversation within 20 seconds" and stopped after the first message, while the chat panel itself showed the delivered message row with a "Sent" status and timestamp.
- **How to apply:** re-query the live document on every poll to find the composers, the chat panel (single visible composer plus one chat close control), and the rendered row; accept the exact text anywhere in that chat surface, with an innermost exact-text match inside a chat surface as the fallback when the panel cannot be identified. Log a JSON diagnostic of composer texts, identified panels, close labels and text-match counts when confirmation fails. Never pass an element handle into the confirmation.

- A swallowed Send click is recoverable and must not end the run: if the draft is still sitting in a composer a few seconds after the click, click that chat's own Send control once more.
- **Why:** the user's runs stopped after the first message; re-clicking is safe because it only fires when the exact draft is still in a composer, so an already-delivered message is never sent twice.

- Every function passed to `page.evaluate` is serialised into the page, so it must be self-contained and must not reference module-scope helpers or constants.
- **Why:** the offline fixture calls these functions in-process, so helper-based versions passed every test while being guaranteed to throw `ReferenceError` inside the real browser frame.
- **How to apply:** keep browser functions self-contained (inline the helpers), and keep the detached-function guard in the Send DMs test that rebuilds each function with `new Function("return (" + fn.toString() + ")")()` before calling it.

- Facebook's profile-launched empty chat may use a second recipient heading plus the end-to-end-encryption control, or a compact group-member intro with the recipient named twice, “You're not friends on Facebook,” and “Lives in …”. Accept either only after settling, with no message rows, loading state, or composer draft.
- **Why:** the compact group-member panel reached the recipient and composer but stayed unclassified, so the safety gate skipped before typing.
- **How to apply:** keep message-row detection first, match the repeated exact recipient inside that composer's own panel, and require the full profile-intro markers before treating it as empty. Keep other unknown states fail-closed.
