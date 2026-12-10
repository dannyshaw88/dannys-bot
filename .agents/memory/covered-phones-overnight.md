---
name: Covered phones overnight
description: Account for physical covers when diagnosing overnight phone automation failures.
---

The user covers the phones with a towel or blackout sheet overnight to block their lights. Darkness itself should not stop an Android phone, but a cover touching the device could obstruct proximity/light sensors, press the touchscreen, or trap heat. Treat those as hypotheses, not established causes; compare a failed overnight run with the Redmi 9 left uncovered.

**Why:** The user identified this as a possible variable after repeated overnight Redmi 9 failures. Logs showed the display awake shortly after automation wake, then off while ADB stayed connected and Snapchat never reached a readable screen; that pattern does not prove the cover caused it.

**How to apply:** When an overnight-only failure recurs, distinguish ambient darkness from physical sensor/screen obstruction and heat. Recommend a one-night uncovered comparison before attributing the issue to darkness or changing automation behavior.
