---
name: Reusable Google Chrome DM video
description: Product requirement for reusing one PC video in Google Chrome Send DMs.
---

- The user wants one selected PC video reusable across multiple Send DMs messages and runs.
- **Why:** they explicitly want to send the same video repeatedly rather than choose it for every message.
- **How to apply:** keep an Aura Farming local copy, leave the original untouched, and attach the saved video only when its setting is enabled.

- An empty Send DMs caption is valid when a saved video is enabled; send the video by itself. An empty caption with video attachment off is still invalid.
- **Why:** the user explicitly wants to send the video alone when the caption field is blank.
- **How to apply:** keep frontend validation, API validation, browser sending, and delivery confirmation aligned for video-only sends.

- Choosing or replacing a reusable video should automatically enable attachment for subsequent Send DMs runs.
- **Why:** saving the file without separately enabling its attachment led to text-only sends.
- **How to apply:** selecting the local video must persist both the saved file and the enabled attachment setting; keep an explicit checkbox so the user can later opt out.

- Facebook may clear the file input after consuming the selected file, and several chats may have visible editors; verify the rendered media preview inside the selected recipient's panel before allowing Send.
- **Why:** page-wide editor counts and checking only `input.files` both blocked Send despite a visible video draft.
- **How to apply:** identify the panel from its supplied composer and matching close control, then inspect that panel's file input or nearby media preview; reject distant profile imagery.

- For video sends, open the selected recipient's composer, attach and confirm the video, idle 30 seconds, then click Send.
- **Why:** the user explicitly requires the wait after media attachment and before Send, never while the chat composer is still opening.
- **How to apply:** put the timer after the existing attachment and message-preparation flow, immediately before the Send step; do not change composer detection or attachment behavior for this timing request.

- Remember the PC folder used to choose the reusable video and reopen the picker there.
- **Why:** the Windows picker initially opened the user's home folder, away from the video's location.
- **How to apply:** let the user choose or enter the folder, persist it across runs, and use it as the file picker's starting location.
