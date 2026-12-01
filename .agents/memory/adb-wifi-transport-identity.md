---
name: Wi-Fi ADB transport aliases
description: Keep Phone Farm identity stable while ADB selects a changing network transport.
---

Keep `phone_farm_devices.serial` as the canonical Phone Farm identity. Store a verified Wi-Fi ADB address separately, keyed by that serial, and translate ADB commands at the process boundary. Do not replace the canonical serial with `IP:port`; account slots, automation settings, and device-owned state depend on the stable identity.

**Why:** Android Wireless debugging exposes a host-and-port transport address that can change, while the Phone Farm and Snapchat account state are keyed by the physical device serial.

**How to apply:** Verify the Wi-Fi transport reports the same hardware serial before saving it, keep pairing codes ephemeral, select USB or Wi-Fi from live ADB discovery, and route mirror plus every ADB subprocess through the selected transport.
