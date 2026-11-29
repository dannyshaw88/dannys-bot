---
name: Google Chrome DM chat-classification gate
description: Why a single unclassifiable Facebook chat used to end the whole Send DMs run, and the rules the gate must follow
---

The Send DMs loop must treat "this conversation could not be classified" as **skip that user, keep the run alive** — never as a failed step. Sending is still refused (fail closed), but the recipient is set aside for a later run and the scan continues to the next profile.

**Why:** the run loop is gated on `result.failed === 0`, so one `result.failed++` inside it terminates the run with everything before it unsent. The chat-classification step can legitimately return "unknown": the DOM check needs Facebook's new-thread notice to render *and* stay settled, and the only fallback is OCR that shells out to a `tesseract` binary which has never been installed or bundled by the Windows app. On the device this showed up as `DOM chat history unavailable; screenshot fallback=unknown, OCR error=spawn tesseract ENOENT` followed by `Run ended after a failed step` and 0 sent.

**How to apply:**
- Any new "cannot decide" outcome in the DM flow must skip and continue (mirror the existing-conversation branch: close the chat, return to the Followers viewport, break out of the inner candidate loop), never increment `result.failed`.
- Skipped-for-uncertainty profiles need a run-local set that the visible-candidate selector checks, because nothing is persisted for them; without it the same profile is re-selected in a loop.
- The DOM history wait must stay generous (seconds, not ~3s) since it also has to satisfy a settle window; a short timeout reports genuinely empty threads as unknown.
- Do not assume OCR exists on the packaged Windows build when judging whether a classification path is viable.
