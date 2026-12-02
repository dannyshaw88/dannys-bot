---
name: Windows Python build runtime
description: Bootstrapping temporary Python for Windows installer builds
---

# Windows Python build runtime

**Rule:** the Windows installer build must verify the temporary Python executable and pip after setup; an installer exit code of zero is not enough. Preserve the installer log and include its final lines when the executable is missing.

**Why:** the Python installer reported success on a Windows build machine but did not create the expected `python.exe`, leaving no diagnostics beyond the misleading exit code.

**How to apply:** invoke the installer with a native argument array, keep the runtime isolated from the system PATH, and check the target executable plus `python -m pip --version` before installing build dependencies.
