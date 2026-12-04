---
name: Redmi 4 Snapchat profile handle (visual rescue)
description: The Redmi 4 Snapchat build exposes no profile handle in the accessibility tree; a narrow screenshot OCR path reads it, gated to that model and failing closed.
---

On the Redmi 4 Snapchat build, after tapping the Camera avatar the UIAutomator tree contains only the Android status bar plus Snapchat scrim frames (`scrim_behind`, `scrim_in_front`) — no profile markers and no handle text. `profileUsernameReading` therefore always returns null and the slot's tools could never start. The profile screen IS visibly open; only the tree is empty.

**Rule:** read the handle from a live screenshot instead, and only for the exact model `Redmi 4` (`/^redmi\s*4$/i` on the collapsed `ro.product.model`). Every other device keeps the tree-only path untouched.

**Why:** the user's constraint is that the Redmi 4 must be fixed additively ("whatever you add, you add rather than replace") and that username checks must fail closed and never authorise a logout.

**How to apply:** `artifacts/api-server/src/mobile/hst/snapchat/navigation/ocrProfileUsername.ts` exports `redmi4ProfileUsernameReading(context, state, expected)`. It crops the top ~45% of `captureScreenPixels()`, encodes PNG with sharp, runs `tesseract stdin stdout -l eng --psm 6`, and accepts the reading only when OCR sees the slot's own configured handle as an exact token. The reading is always `authoritative: false`, so it can never trigger a logout. Any capture/OCR failure, or a reading of a different handle, leaves the caller with null — the same fail-closed outcome as before. Results are memoised per `UiState` in a WeakMap so both call sites do one screenshot. Call sites: `openSnapchatProfile` (returns the state when the visual check succeeds) and `ensureSnapchatAccount` (falls back to the memoised reading).
