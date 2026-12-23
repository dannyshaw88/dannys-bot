---
name: Snapchat account-switch Settings tap
description: Live-tree targeting for the Settings control used during Snapchat account changes.
---

Before opening Settings during a Snapchat account switch, refresh the profile hierarchy. Do not use the account-identity snapshot as the tap snapshot. Target the visible Settings control by its known resource ID or by a single exact, focusable/clickable “Settings” label; fail closed if that label is ambiguous or missing.

**Why:** The account checker can correctly read a wrong profile username while its captured tree is stale for the Settings control, leaving the switch flow without a tap.

**How to apply:** Confirm the profile identity, take a fresh live dump, locate one safe Settings control, tap it once, and verify that Snapchat reached Settings before proceeding to Log Out.
