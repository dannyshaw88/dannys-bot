---
name: Google Chrome page inspector and group member avatars
description: Keep the inspector in the live standalone Chrome page and recognize Facebook group-member avatars encoded as SVG images.
---

- The page inspector control belongs inside the active standalone Chrome page, not in Aura Farming's toolbar. Keep its overlay isolated from the captured page structure.
- **Why:** the user corrected the inspector's placement; their Facebook dump is from the live page, while the earlier control appeared only in the app.
- **How to apply:** inject the inspector into the active Chrome document and each newly opened tab. Capture the page's visible structure, not Aura Farming's interface.

- Facebook group-member avatars may be SVG `<image>` nodes with `xlink:href`, not HTML `<img>` elements.
- **Why:** a live Facebook group page used SVG avatar references, so the previous photo gate rejected valid profiles and the scan kept searching without messaging.
- **How to apply:** extract profile photos from SVG `href`/`xlink:href` while keeping each photo associated with its own group-member row.
