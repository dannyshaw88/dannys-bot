# Aura Accessibility Helper

This is an optional Android companion for activating accessible controls
without ADB input commands. Aura Farming uses the existing USB debugging
connection to install the companion and create an `adb reverse` tunnel. The
user must explicitly enable its Accessibility service in Android settings.

The initial supported action is intentionally narrow:

- Inspect the active Snapchat accessibility tree on request.
- Find one unique, enabled, clickable `Continue` node on Snapchat's `Create
  account` page.
- Activate that node only after a separate manual request from the PC.

ADB is used only for APK installation and the USB tunnel. Continue is activated
through Android's `AccessibilityNodeInfo.ACTION_CLICK`; no ADB input commands,
coordinates, or key events are sent. The helper does not stream accessibility
events. Editable-field values (including passwords) are excluded from inspection.

## Build

With Android SDK platform 35 and Gradle 8.6+ installed:

```sh
cd artifacts/api-server/native-accessibility-helper
gradle assembleDebug
```

The APK is written to
`app/build/outputs/apk/debug/app-debug.apk`. In Phone Farm, select the USB
phone, choose **Accessibility helper → Install helper APK over USB**, and
select this file. Enable the service in Android's Accessibility settings.
Generate a pairing code in Aura Farming, then enter only that code in the
helper app. The helper uses a fixed loopback port; no PC IP address or shared
Wi-Fi network is needed.

The phone does not need to share a Wi-Fi network with the PC for this
connection. The one-use pairing code protects the WebSocket connection routed
through the USB tunnel.
