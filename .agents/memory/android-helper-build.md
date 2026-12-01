---
name: Android helper build environment
description: Build and deliver the Android Accessibility companion APK from this workspace.
---

The Android helper is a separate APK; the Windows desktop build does not install it on the phone. The Replit workspace may lack an Android SDK even when Java and Gradle are available. A temporary SDK installation outside the repository can build the companion without committing toolchain files.

**Why:** The PC-side pairing UI and API cannot use Android Accessibility until the companion is installed and its service is explicitly enabled on the phone.

**How to apply:** When preparing a phone-installable helper, verify the APK is actually built and separately made available to the user; do not treat successful web or Windows builds as proof the phone-side companion is ready.
