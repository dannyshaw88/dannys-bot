---
name: Durable HST tool decisions
path: .agents/memory/hst-durable-tool-logs.md
description: Keep per-cycle tool chance, dispatch, outcome, and error evidence in the software's persistent log.
---

Human Session Tool diagnostics that are needed to investigate historical runs must be written to the software's durable server log, not only the slot's rolling Log tab or in-memory device buffer. For Snapchat cycles, preserve each tool's activation decision and chance, the tool's dispatch/outcome, and its errors with serial, slot, cycle, and account context.

**Why:** Slot logs are temporary and do not provide enough history to diagnose repeated missed actions after the fact.

**How to apply:** Mirror concise structured decision and lifecycle events into the persistent server log. Avoid depending on a user to retrieve a slot-local log later; keep verbose per-step chatter out unless needed to explain a result.
