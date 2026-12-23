---
name: Facebook Group Posts recipient scan
description: Safely collect post authors, reactors, commenters, and reply authors for Google Chrome DM sources.
---

Facebook post buttons labeled like “Like: 32 people” open the reactor list; buttons labeled “React with Like to …” apply a reaction and must not be tapped by the recipient scanner.

**Why:** The live post DOM exposes both controls, and confusing them would change the post instead of opening its engagement list.

**How to apply:** When scanning reactions, match count-bearing people controls, select the All tab, and deduplicate profile IDs before using the list.
