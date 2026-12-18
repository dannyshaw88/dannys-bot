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

- Facebook may clear the file input after consuming the selected file; verify the rendered media preview beside that exact chat composer before allowing Send.
- **Why:** the visible video draft was present, but checking only `input.files` blocked Send before the click.
- **How to apply:** accept either the expected selected filename or a nearby visible media preview inside the uniquely identified recipient chat panel; reject distant profile imagery.

- Remember the PC folder used to choose the reusable video and reopen the picker there.
- **Why:** the Windows picker initially opened the user's home folder, away from the video's location.
- **How to apply:** let the user choose or enter the folder, persist it across runs, and use it as the file picker's starting location.
