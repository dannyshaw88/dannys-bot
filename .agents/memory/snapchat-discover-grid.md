---
name: Snapchat Discover grid workflow
description: The user's intended tile selection, timing, navigation, scrolling, and settings-copy behavior for View Discover.
---

View Discover starts from Snapchat's Stories bottom tab, the same destination used by View Stories. Choose the requested number of unique large, two-column Discover tiles at random; do not select the small horizontal cards above the grid. The configured view time is spent inside each opened tile. A tile may not expose a Like control, so skip Like when Snapchat does not show one. After each viewed tile, press Android Back exactly once to return to Stories. Before selecting the next tile, perform a randomly chosen 1–10 upward page scrolls using the My Device swipe profile; do not swipe inside the tile viewer to advance content. Include the tool and every setting in Copy Settings.

**Why:** The user clarified the intended behavior after an earlier implementation mistook Discover for a single card followed by in-viewer swipes. The supplied Inspect dump showed a scrollable Stories page, horizontal cards, and separate large Discover tiles.

**How to apply:** Keep tile discovery and navigation scoped to View Discover. Select large tile nodes from the live accessibility tree and derive taps from their current bounds. Confirm the media viewer after opening; return once and verify Stories before page scrolling. Do not repeat a tile within one run, use fixed coordinates, or assume every tile supports Like.

Snapchat paints opened Discover/Story media inside plain Views, so media-class evidence (ImageView/TextureView/SurfaceView/VideoView) is often absent and the media-layer resource id is the only signal: base_image_layer_container, base_video_layer_container, video_viewer, plus the opera_viewer root with chrome_title. A tap must be given a bounded wait (about eight seconds) to paint before the tile is judged, and an unconfirmed tile must be skipped rather than ending the run; press Back only when the tree shows the Stories page was actually left.

**Why:** On a real phone the tool reported "selected tile did not open a verifiable media viewer" and aborted while the media was visibly loaded, because the single 700 ms read found no media-class node. A guarded skip also avoids one flaky tile ending a multi-tile run.

**How to apply:** Never treat one post-tap read as proof that a tap failed. Judge the viewer with the media-layer ids above plus the bounded wait, count only confirmed tiles, and keep the Back press conditional on having left Stories.

Snapchat may retain the Stories grid in the accessibility tree behind an opened media viewer. Large media-layer evidence must override those background list nodes; otherwise the tool can skip Android Back and send a later tile tap into the viewer. Only Like-labelled controls qualify as Like; a generic `favorite` resource id is not enough.

**Why:** A real Discover run showed the media open, then later a profile surface appeared while the tool continued selecting tiles. Generic favorite ids can also refer to non-Like controls.

**How to apply:** Make viewer evidence take precedence over background Stories nodes, send exactly one Android keyevent Back from an opened viewer, then verify Stories before any next tile tap. Require live Like text/description and skip ambiguous controls.

After vertical scrolling, Snapchat may omit the Stories header; the Stories bottom tab plus a live `df_large_story` tile and tall scrollable page are sufficient to recognize the page. Generic large thumbnail ImageViews are not viewer evidence when a Discover grid remains present; explicit media-layer IDs and the `opera_viewer` root still take precedence.

**Why:** A real run viewed one tile, returned to Stories, scrolled, then stopped because the post-swipe tree no longer met the Stories heading requirement, despite Snapchat still showing the Discover grid.

**How to apply:** Validate the active page using live grid, scroll container, and navigation evidence rather than a heading that can scroll away. Treat generic image-class evidence cautiously while grid tiles remain in the tree.

The same media-layer resource IDs can occur on individual Discover tiles. Require media-layer bounds to cover at least 40% of the full device screen before treating them as viewer evidence; keep explicit `opera_viewer` plus `chrome_title` as independent viewer evidence.

**Why:** A later run still stopped on the Stories page after scrolling, indicating a tile-sized layer could be overriding the page detector.

**How to apply:** When the accessibility tree contains tile cards, do not classify a tile-sized image/media layer as the full-screen viewer.

Discover page swipes must stay in a conservative interior of the live scroll container, not merely clamp to the container edge. On devices with larger-than-expected system gesture zones, a lower-edge scroll can leave Snapchat and open Android Home.

**Why:** A real run returned from its first tile, then the one requested upward page swipe landed on Android Home and aborted before another tile.

**How to apply:** Use the detected scrollable container, inset horizontally, and constrain vertical swipe endpoints to the central content band before dispatching the saved My Device gesture.
