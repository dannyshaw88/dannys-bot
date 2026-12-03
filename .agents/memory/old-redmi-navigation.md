---
name: Older Redmi navigation controls
description: The older Redmi 4 has physical Back and Recents keys but no on-screen Android navigation bar.
---

The older Redmi 4 lacks the on-screen Android Back and Recents bar; it has physical capacitive keys instead. Expose equivalent app controls and use Android key events rather than guessed screen coordinates. Its Snapchat accessibility dump can also contain only generic app roots and status-bar nodes; some merged trees attribute those status-bar nodes to Snapchat, so classify known system resource IDs as system UI as well as filtering by package.

**Why:** the user reports that this device cannot use the software navigation controls, while phone tools still need Back and Recents.

**How to apply:** use Android Back keycode 4 and App Switch keycode 187 for this device; keep the normal automation path unchanged for other devices. When the shell hierarchy is generic, allow the richer UiAutomator2 tree fallback even if status-bar nodes are present.
