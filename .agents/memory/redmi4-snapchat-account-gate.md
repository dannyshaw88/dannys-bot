---
name: Redmi 4 Snapchat account check
  description: The Redmi 4 exposes no Snapchat profile content, so the account check matches the profile screen against a per-slot saved picture; no OCR binary and no paid API.
---
Snapchat's account check taps the Camera avatar, opens the profile, and reads the handle from the tree. On the Redmi 4 that is impossible: a live UIAutomator dump taken after the avatar tap held 36 nodes and every one was an Android status-bar item (clock, `no_sims_combo`, `wifi_combo`, `battery_image`). The profile page renders inside Snapchat's own open view and exposes nothing, so the handle exists only as pixels.

**Rule:** keep the account check. On the exact model `Redmi 4` it matches the live profile screen against a reference picture saved per slot+username, and fails closed on a mismatch. Gate on exact normalised model; every other device keeps the tree-only path.

**Why:** two earlier attempts were wrong and the user rejected both. A tesseract OCR path died on every run with `spawn tesseract ENOENT` because the packaged Windows build does not bundle tesseract. A vision-model path worked in principle but spends the user's paid AI credits on something they expect the software to do locally. Do not remove the check to unblock a device either — the account check is required, so a blocked phone is fixed by making the check succeed.

**How to apply:** the reference is enrolled on the first sighting for a slot's configured username and compared on later runs (mean per-pixel difference over a 32x64 grayscale grid of the band below the status bar; threshold 22, logged every run so it can be tuned from a real log). The first run must therefore be on the right account — the log says so explicitly. Changing a slot's username re-enrols automatically. Any helper that must run offline cannot depend on an unbundled binary or a network service.
