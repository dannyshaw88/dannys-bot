---
name: Windows packaged diagnostic parity
description: Windows Electron tests run bundled API/frontend assets, so source-only diagnostics are absent until the Electron bundle is rebuilt.
---

Diagnostics added to the Replit API or web source do not appear in the user's Windows Electron log until the API bundle, frontend bundle, and Electron dist are rebuilt together.

Treat the user's Windows Electron installation as a separate runtime from the Replit preview. Preview device settings and API state do not establish the values or behavior of the Windows app.

**Why:** A packaged Windows log can look like the new instrumentation is broken when it is actually running an older embedded frontend/server bundle.

**How to apply:** Use the supplied Windows logs for observed behavior. Before attributing that behavior to current source, verify the relevant implementation exists in `artifacts/electron/dist` and the installed app was built from it.

Freeze diagnosis must distinguish Windows host pressure, Electron main-process stalls, renderer health, API event-loop stalls, and active per-device work. The local diagnostic export should preserve a bounded five-minute desktop timer-delay/memory history, point-in-time Electron process CPU/memory metrics, renderer status, API event-loop samples, active device cycles, and hierarchy-capture failure/coalescing counters. Keep probes bounded and avoid continuous high-volume logging.

**Why:** Simultaneous device cycles can make the UI appear frozen without a process crash; ordinary HTTP timings and current process memory cannot show whether the Windows renderer, Electron main loop, API loop, or device capture workload stalled.

**How to apply:** Correlate sampled process health and event-loop timing with active cycles and per-device capture counts. Diagnostics must not stagger starts or change automation behaviour merely to hide the issue.