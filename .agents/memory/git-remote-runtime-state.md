---
name: Git remote history and runtime-state cleanup
description: Safe release pushes when the remote has an unrelated history containing local runtime artifacts
---

When a repository remote has an unrelated or divergent history, preserve the remote history with an explicit merge rather than force-pushing. Before pushing the merged tip, remove tracked runtime state such as cookies, browser sessions, databases, device state, downloaded ADB tooling, generated preview files, and local uploads; add durable ignore rules so those files cannot return.

**Why:** Existing remote branches may contain valuable source history but also accidental private machine state. A force-push can erase collaborators' history, while a blind merge can publish credentials or runtime artifacts. The user also explicitly handles GitHub pushes themselves.

**How to apply:** Keep all changes local and never push to GitHub on the user's behalf. If the user asks for release preparation, create a local recovery branch when needed, fetch and merge remote history with explicit intent, audit the tracked tree—including newly uploaded files under `attached_assets/`—and leave the verified local commit for the user to push.