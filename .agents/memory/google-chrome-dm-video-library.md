---
name: Reusable Google Chrome DM video
description: Product requirement for reusing one PC video in Google Chrome Send DMs.
---

- Each Facebook Outreach source needs its own independently saved PC video; a source may reuse its video across recipients and runs, but other sources must not inherit it.
- **Why:** the user replaced the universal video setting with an attachment saved to each source.
- **How to apply:** keep a local copy per source, leave the original untouched, and attach only the selected source's video when that source's toggle is enabled. Keep the Reply to Comments source videos separate from Send DMs.

- An empty Send DMs caption is valid when a saved video is enabled; send the video by itself. An empty caption with video attachment off is still invalid.
- **Why:** the user explicitly wants to send the video alone when the caption field is blank.
- **How to apply:** keep frontend validation, API validation, browser sending, and delivery confirmation aligned for video-only sends.

- Choosing or replacing a source video should automatically enable that source's attachment.
- **Why:** saving the file without separately enabling its attachment led to text-only sends.
- **How to apply:** selecting the local video must persist both the source-specific file and its enabled setting; keep an explicit checkbox so the user can later opt out.

- Remember the PC folder used to choose the reusable video and reopen the picker there.
- **Why:** the Windows picker initially opened the user's home folder, away from the video's location.
- **How to apply:** let the user choose or enter the folder, persist it across runs, and use it as the file picker's starting location.

- Facebook can clear or replace the file input after accepting a video while the composer preview remains visible; `input.files` is not reliable proof of the draft attachment.
- **Why:** the chooser reported a selected file and the Windows screenshot showed its thumbnail, but the later file-input-only check failed and blocked Send.
- **How to apply:** after successful file selection, do not gate Send on `input.files`; use the live Send control in the same recipient composer and confirm delivery separately.
