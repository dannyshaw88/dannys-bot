---
name: Snapchat substring allowlist diagnostics
description: Explain why a contact passed the Add Friends Only Users Containing filter.
---

When Only Users Containing is enabled, its substring matching is intentionally permissive: any configured entry contained in the live display name or username qualifies the contact. Before sending an Add action, log the exact configured entry and the live identity text it matched.

**Why:** Long name lists can contain short fragments such as `ari` or `basti`, which may qualify names the operator would not recognize as related without seeing the matching fragment.

**How to apply:** Keep the filter's case-insensitive substring behavior, but make every accepted match auditable in the per-device debugging log.
