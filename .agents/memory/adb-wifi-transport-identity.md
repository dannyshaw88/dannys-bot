---
name: Wi-Fi ADB transport aliases
description: Keep Phone Farm identity stable while ADB selects a changing network transport.
---

Keep `phone_farm_devices.serial` as the canonical Phone Farm identity. Store a verified Wi-Fi ADB address separately, keyed by that serial, and translate ADB commands at the process boundary. Neither `IP:port` nor Android's `adb-…_adb-tls-connect._tcp` mDNS name is a stable slot identity; the mDNS name may disappear from `adb devices`.

**Why:** Android Wireless debugging exposes changing host-and-port transports and transient mDNS service names, while the Phone Farm and Snapchat account state are keyed by the physical device serial.

**How to apply:** Reject transient transport names when registering slots, verify the Wi-Fi transport reports the same hardware serial before saving it, keep pairing codes ephemeral, and route mirror plus every ADB subprocess through the selected transport. For saved Wi-Fi routes, verify readiness against the transport address directly if the global device list omits it.
