---
name: Keyboard calibration panel stays visible
path: artifacts/dannys-bot/src/pages/MobilePage.tsx
description: The mirror Keyboard calibration dialog is user-facing tooling that must stay reachable in the phone slot nav bar even though automation typing no longer needs it.
---

The per-device keyboard calibration panel must stay mounted and reachable from the phone slot nav bar ("Keyboard" button next to "Controls"). Do not hide or delete it because typed input now goes through UiAutomator2. Devices have different keyboard layouts, and the user wants to inspect and re-map any device's keys themselves.

**Why:** the UiAutomator2 input migration removed the mount while keeping the component and its `/api/mobile/devices/:serial/keyboard-calibration/*` endpoints; the user asked for it back so they can see and alter the saved map.

**How to apply:** when refactoring mobile input, keep calibration UI entry points (Keyboard and Controls) visible. Removing a panel because the runtime no longer depends on it is not a valid cleanup.
