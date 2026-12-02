---
name: Windows Python build runtime
description: Bootstrapping temporary Python for Windows installer builds
---

# Windows Python build runtime

**Rule:** use an existing 64-bit `py -3` interpreter when it has pip; otherwise use the pinned Python NuGet package in a temporary folder. Verify the executable and pip before installing build dependencies.

**Why:** the standard Python installer reported exit code zero on the Windows build machine but created neither the expected runtime nor its requested log. The NuGet package is specifically published for build scenarios and includes pip without a system-wide install.

**How to apply:** keep the fallback version pinned by SHA-256, extract the package under the temporary build tools directory, and check `python --version` plus `python -m pip --version` before installing build dependencies.
