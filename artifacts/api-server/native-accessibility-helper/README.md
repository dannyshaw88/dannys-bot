# Aura Accessibility Helper

This is an optional Android companion for a phone that must be controlled
without ADB. The phone initiates a WebSocket connection to Aura Farming on the
same local network. The user must install the companion and explicitly enable
its Accessibility service in Android settings.

The initial supported action is intentionally narrow:

- Inspect the active Snapchat accessibility tree on request.
- Find one unique, enabled, clickable `Continue` node on Snapchat's `Create
  account` page.
- Activate that node only after a separate manual request from the PC.

It does not send taps, key events, or coordinates through ADB. It does not
stream accessibility events. Editable-field values (including passwords) are
excluded from inspection.

## Build

With Android SDK platform 35 and Gradle 8.6+ installed:

```sh
cd artifacts/api-server/native-accessibility-helper
gradle assembleDebug
```

The APK is written to
`app/build/outputs/apk/debug/app-debug.apk`. Transfer and install that APK on
the phone, open it, enter a local PC address and the temporary code from
Phone Farm → Accessibility helper, and enable the service in Android's
Accessibility settings.

Keep the phone and PC on the same trusted Wi-Fi network. The first version uses
plain WebSocket on the local network, protected by a short-lived one-use
pairing code. Do not expose the API port to the public internet.
