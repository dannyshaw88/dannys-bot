---
name: Snapchat account avatar banner wait
description: Account verification must wait through recurring banners before tapping the Camera avatar.
---

For the Snapchat account-profile check, never stop because an overlapping banner lasted beyond a fixed number of retries or a time deadline. Re-read the live Camera tree every 900 ms and tap the avatar once only after every overlay covering its tap point has cleared. Keep explicit cycle cancellation and genuine surface changes as exits.

**Why:** A Windows device run showed Snapchat serving three successive banners; the prior eight-second deadline aborted account verification before the avatar could be tapped.

**How to apply:** Keep banner detection tied to the live avatar tap point and recognized banner evidence. Wait without a retry cap or banner deadline, update the log only when the blocking banner changes, and respect explicit cancellation.
