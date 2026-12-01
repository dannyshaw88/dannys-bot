---
name: Wi-Fi ADB transport aliases
description: Keep Phone Farm identity stable while ADB selects a changing network transport.
---

Keep `phone_farm_devices.serial` as the canonical Phone Farm identity. Store a verified Wi-Fi ADB address separately, keyed by that serial, and translate ADB commands at the process boundary. Neither `IP:port` nor Android's `adb-…_adb-tls-connect._tcp` mDNS name is a stable slot identity; the mDNS name may disappear from `adb devices`.

**Why:** Android Wireless debugging exposes changing host-and-port transports and transient mDNS service names, while Phone Farm state remains keyed by the physical serial. Also, `promisify()` on a wrapped `child_process.execFile` loses Node's special `{ stdout, stderr }` result and resolves to the raw stdout string, which can make a successful ADB state query look empty.

**How to apply:** Reject transient transport names when registering slots, verify the Wi-Fi transport reports the same hardware serial before saving it, keep pairing codes ephemeral, and route mirror plus every ADB subprocess through the selected transport. Mirror readiness should run `adb -s <canonical farm serial> get-state` through the transport resolver, not require that serial to appear in the global device list. When wrapping `execFile`, explicitly preserve its `{ stdout, stderr }` callback result rather than applying bare `promisify()` to the wrapper.
