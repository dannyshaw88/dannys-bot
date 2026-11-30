---
name: Verified screen wake
path: .agents/memory/verified-screen-wake.md
description: An injection wake key is not proof the panel lit; verify the display and fall back to the power key only when it reads off.
---

`adb shell input keyevent 224` (KEYCODE_WAKEUP) can be silently ignored on
MIUI/Xiaomi hardware after many idle hours: the command exits 0, the caller's
wake/unlock phases report success, and everything after runs against a dark,
locked screen. The failure is invisible until something downstream times out
waiting for a screen surface (seen as an account-verification timeout on
Snapchat, so unattended overnight cycles never switched accounts and only a
manual intervention recovered them).

**Why:** automation treats "the wake command was sent" as "the screen is on".
On the affected devices it was not, and no step in the cycle re-read the panel
state before proceeding.

**How to apply:** never rely on an injected wake alone. Read the display state
(`dumpsys power`), and only when it reads OFF both before and after the wake
press raw KEYCODE_POWER (26) — a power press is safe there precisely because the
screen is confirmed off, never when the state is unknown. Log the outcome (and
any unreadable state) so a blind cycle is visible in the debug log rather than
treated as success.
