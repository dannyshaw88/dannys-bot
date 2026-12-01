---
name: Wi-Fi ADB transport aliases
description: Keep Phone Farm identity stable while ADB selects a changing network transport.
---

Keep `phone_farm_devices.serial` as the canonical Phone Farm identity. Store a verified Wi-Fi ADB address separately, keyed by that serial, and translate ADB commands at the process boundary. Neither `IP:port` nor Android's `adb-…_adb-tls-connect._tcp` mDNS name is a stable slot identity; the mDNS name may disappear from `adb devices`.

**Why:** Android Wireless debugging exposes changing host-and-port transports and transient mDNS service names, while Phone Farm state remains keyed by the physical serial. The grid can capture through the saved Wi-Fi route even when a detail mirror pre-check that searches `adb devices` for the hardware serial fails.

**How to apply:** Reject transient transport names when registering slots, verify the Wi-Fi transport reports the same hardware serial before saving it, keep pairing codes ephemeral, and route mirror plus every ADB subprocess through the selected transport. Mirror readiness should run `adb -s <canonical farm serial> get-state` through the transport resolver, not require that serial to appear in the global device list.
