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

Every feature that temporarily changes `screen_off_timeout` must acquire and
release the same per-device lease. Independent mirror and automation owners can
otherwise restore an old short timeout while an unattended HST cycle is still
using the display. Verify the effective value after setting it and record the
read-back in the cycle log.

**Why:** the same phone can be owned by both a mirror session and an automation
cycle. An independent mirror cleanup can restore the short timeout while the
cycle is still waiting on Snapchat.

**How to apply:** route every temporary screen-timeout write through the shared,
reference-counted lease; only the final owner restores the saved setting. When
acquiring an already-active lease, reread the device setting and reassert the
target if it drifted. Preserve the original saved value and reference count.
Log the fresh value so an OS rejection, external change, or lease-owner race is
distinguishable.

**Why:** a long-lived in-memory lease does not prove Android still has the
timeout value that was verified when the lease began. On the Redmi 9 cycle
failure, the existing lease remained active but the phone still went dark; the
cycle had no fresh timeout read to confirm whether the setting had changed.

**How to apply:** validate `screen_off_timeout` on every HST cycle acquisition,
not only on the first owner. Repair drift before wake/unlock, then verify the
read-back without changing the saved baseline that the final owner restores.
