---
name: Snapchat Camera Roll grid selection
description: How Upload a Snap must select the media item in Memories → Camera Roll
---

# Snapchat Camera Roll grid selection

**Rule:** select the media item from live tile bounds only — square-ish, thumbnail-sized nodes (area between ~1.5% and 40% of the screen, width/height between 0.6 and 1.7, below the top bar, label not a Memories tab) that form a grid signature: at least three similarly-sized tiles sharing a row. Take the topmost row's leftmost tile. If no grid signature exists, log an inventory of the screen and fail; never tap a coordinate.

**Why:** the previous implementation computed the tap from `state.nodes[0].bounds` times 0.17/0.46. That first node is not the screen, so the tap landed at (122,35) — nothing was selected, the editor never opened, and the tool stopped with "the editor's More chevron was not available before cropping".

**How to apply:** keep the detection in `uploadSnap.ts` (`mediaGridTiles` / `findFirstCameraRollItem` / `describeMemoriesScreen`) and reuse the same shape for any other Snapchat Memories grid work. The grid tap changed nothing about the crop or Send steps downstream.
