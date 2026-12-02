---
name: Google Chrome page inspector and group member avatars
description: Keep the inspector in the live standalone Chrome page and recognize Facebook group-member avatars encoded as SVG images.
---

- The inspector belongs in Aura Farming's standalone Chrome toolbar and must inspect the active browser page through the server endpoint; do not rely on injecting a page overlay.
- **Why:** the injected control did not appear in the user's real Chrome window, and they asked to restore the software-side control.
- **How to apply:** expose the inspector only for the standalone Chrome page, fetch the active page's structure, and provide copy/download actions in the app.

- Facebook group-member avatars may be SVG `<image>` nodes with `xlink:href`, not HTML `<img>` elements.
- **Why:** a live Facebook group page used SVG avatar references, so the previous photo gate rejected valid profiles and the scan kept searching without messaging.
- **How to apply:** extract profile photos from SVG `href`/`xlink:href` while keeping each photo associated with its own group-member row.
