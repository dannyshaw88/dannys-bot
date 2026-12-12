---
name: Snapchat Discover grid workflow
description: The user's intended tile selection, timing, navigation, scrolling, and settings-copy behavior for View Discover.
---

View Discover starts from Snapchat's Stories bottom tab, the same destination used by View Stories. Choose the requested number of unique large, two-column Discover tiles at random; do not select the small horizontal cards above the grid. The configured view time is spent inside each opened tile. A tile may not expose a Like control, so skip Like when Snapchat does not show one. After each viewed tile, press Android Back exactly once to return to Stories. Before selecting the next tile, perform a randomly chosen 1–10 upward page scrolls using the My Device swipe profile; do not swipe inside the tile viewer to advance content. Include the tool and every setting in Copy Settings.

**Why:** The user clarified the intended behavior after an earlier implementation mistook Discover for a single card followed by in-viewer swipes. The supplied Inspect dump showed a scrollable Stories page, horizontal cards, and separate large Discover tiles.

**How to apply:** Keep tile discovery and navigation scoped to View Discover. Select large tile nodes from the live accessibility tree and derive taps from their current bounds. Confirm the media viewer after opening; return once and verify Stories before page scrolling. Do not repeat a tile within one run, use fixed coordinates, or assume every tile supports Like.
