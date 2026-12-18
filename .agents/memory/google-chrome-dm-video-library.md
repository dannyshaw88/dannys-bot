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
- **Why:** group-member chat editors can lack `role="textbox"` and a Close control, while page-wide editor counts and checking only `input.files` can misidentify the composer or miss a visible video draft.
- **How to apply:** accept a unique contenteditable editor only when the same panel contains the selected recipient's matching header; a Close control is optional. Inspect that panel's file input or nearby media preview and reject distant profile imagery.

- After confirming a video draft, wait 30 seconds before pressing Send.
- **Why:** the user wants Facebook to have time to upload the attached video before submission.
- **How to apply:** keep the delay in Google Chrome Send DMs only, log start and completion, and let Stop interrupt the wait.

- Remember the PC folder used to choose the reusable video and reopen the picker there.
- **Why:** the Windows picker initially opened the user's home folder, away from the video's location.
- **How to apply:** let the user choose or enter the folder, persist it across runs, and use it as the file picker's starting location.
