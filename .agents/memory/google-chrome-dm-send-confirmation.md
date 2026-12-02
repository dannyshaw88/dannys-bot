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

- Facebook's newer profile-launched empty chat uses a second visible recipient heading and a "Learn more about end-to-end encryption" control instead of the older new-message notice; only accept it as empty after settling and when no message rows exist.
- **Why:** the newer Messenger panel caused valid first-time recipients to remain unclassified, so the safety check skipped before typing.
- **How to apply:** preserve message-row detection as higher priority, require both exact structural markers in the same chat, and keep all other unknown states fail-closed.
