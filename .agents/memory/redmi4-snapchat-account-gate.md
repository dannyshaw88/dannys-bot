---
name: Redmi 4 Snapchat account gate
  description: The Redmi 4 renders Snapchat's profile screen with no accessibility content, so the account check is skipped on that exact model; never depend on an external binary in the packaged app.
---
Snapchat's account check taps the Camera avatar, opens the profile, and reads the handle from the tree. On the Redmi 4 that trip is impossible: a live UIAutomator dump taken after the avatar tap held 36 nodes and every one of them was an Android status-bar item (clock, `no_sims_combo`, `wifi_combo`, `battery_image`) — no Snapchat content at all. The mirror still shows the profile page, so the information exists only as pixels.

**Rule:** on the exact model `Redmi 4`, skip the profile trip and start the slot's tools on whichever account Snapchat has open, logging loudly which username the slot expects. Gate on exact normalised model; every other device keeps the full check.

**Why:** no tree-based identity check can ever work on that phone, so the old behaviour blocked the device permanently and no tools ran. `ensureSnapchatAccount` must still handle the signed-out account picker first — that path works and is the safe one.

**Do not reintroduce a screenshot-OCR path.** A tesseract-based reading of the profile screen was shipped once and failed on every run with `spawn tesseract ENOENT`: the packaged Windows build does not bundle tesseract, so the check could never succeed on the user's PC. Any helper the API spawns must be bundled into the installer and verified present before it is relied on (see the ffmpeg packaging note).

**How to apply:** treat a new device-exception as "verify what the phone actually exposes before designing the check" — one Inspect dump settles it in seconds, whereas a screenshot pipeline costs a full build cycle per attempt.
