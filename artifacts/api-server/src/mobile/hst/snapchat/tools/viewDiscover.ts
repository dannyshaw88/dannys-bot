import * as android from "../../../androidManager";
import type { SnapchatContext } from "../context";
import {
  discoverPagePositionSignature,
  findDiscoverScrollBounds,
  findDiscoverTiles,
  isDiscoverContentSurface,
  isDiscoverStoriesSurface,
  openDiscover,
} from "../navigation/openDiscover";
import { swipeByDeviceGesture } from "../navigation/swipeByDeviceGesture";
import { dump, logAction, nodeLabel, randomCount, randomPercent, randomSeconds, tapNode } from "../runtime";

const DISCOVER_SCROLL_MIN = 1;
const DISCOVER_SCROLL_MAX = 10;
/** How long a tapped tile may take to paint its media viewer before it is not counted. */
const DISCOVER_VIEWER_CONFIRM_MS = 8000;

export async function runViewDiscover(context: SnapchatContext): Promise<void> {
  const settings = context.tools.viewDiscover;
  const isStillEnabled = async () => {
    if (!settings.enabled) return false;
    if (!context.getToolEnabled) return true;
    try {
      return await context.getToolEnabled("viewDiscover") === true;
    } catch {
      return false;
    }
  };
  if (!await isStillEnabled()) {
    context.onLog("View Discover skipped: its setting is disabled or could not be verified.");
    return;
  }

  const requested = randomCount(Math.max(1, settings.min), Math.max(1, settings.max));
  logAction(context, `View up to ${requested} Discover tile(s)`);
  if (!await openDiscover(context)) {
    logAction(context, "0 Discover tiles viewed; could not open the Stories page");
    return;
  }

  const { w: screenWidth, h: screenHeight } = await android.getScreenSizeAsync(context.serial);
  const visited = new Set<string>();
  let viewed = 0;
  let liked = 0;
  let unverified = 0;
  let stopReason = "";
  let disabledDuringRun = false;

  for (let index = 0; index < requested && !context.isAborted(); index++) {
    if (!await isStillEnabled()) {
      disabledDuringRun = true;
      stopReason = "setting switched off";
      context.onLog("View Discover stopped: its setting was switched off.");
      break;
    }

    const pageState = await dump(context.serial);
    if (!isDiscoverStoriesSurface(pageState.nodes, screenWidth, screenHeight)) {
      stopReason = "Stories page was unavailable";
      context.onLog("View Discover stopped: Snapchat's Stories page could not be confirmed.");
      break;
    }
    const candidates = findDiscoverTiles(pageState.nodes, screenWidth, screenHeight, visited);
    if (candidates.length === 0) {
      stopReason = "no new large Discover tile was visible";
      context.onLog("View Discover stopped: no new, visible large Discover tile with an identifiable title was found.");
      break;
    }

    const target = candidates[Math.floor(Math.random() * candidates.length)];
    visited.add(target.identity);
    context.onLog(`View Discover: opening one random large tile (${index + 1} of ${requested}).`);
    if (!await tapNode(context, target.node, "open the selected large Discover tile", 0, true)) {
      stopReason = "tile tap was interrupted";
      break;
    }

    // The viewer renders over the Stories page, so its media layer can appear after the
    // tap returns. Wait for a confirmed viewer instead of judging the first read alone.
    const confirmDeadline = Date.now() + DISCOVER_VIEWER_CONFIRM_MS;
    let viewerState = await dump(context.serial);
    let viewerConfirmed = isDiscoverContentSurface(viewerState.nodes, screenWidth, screenHeight, viewerState.xml);
    if (!viewerConfirmed) {
      context.onLog("View Discover: waiting for the opened tile to render its media viewer.");
      while (!viewerConfirmed && !context.isAborted() && Date.now() < confirmDeadline) {
        await context.sleep(900, "exact");
        viewerState = await dump(context.serial);
        viewerConfirmed = isDiscoverContentSurface(viewerState.nodes, screenWidth, screenHeight, viewerState.xml);
      }
    }

    if (viewerConfirmed) {
      viewed++;
      context.onMetric?.("snapchat_discoveries");

      const likeChance = randomPercent(settings.likePercentMin, settings.likePercentMax);
      const roll = Math.random() * 100;
      if (roll < likeChance) {
        const favorite = viewerState.nodes.find(node =>
          node.clickable &&
          node.resourceId.split("/").pop() === "favorite" &&
          /^(?:like|unlike|remove favorite|liked)$/i.test(nodeLabel(node).trim()),
        );
        if (!favorite) {
          context.onLog("View Discover: Like chance passed, but this tile has no live Like control.");
        } else if (favorite.selected || /\b(unlike|remove favorite|liked)\b/i.test(nodeLabel(favorite))) {
          context.onLog("View Discover: this tile is already liked; leaving it unchanged.");
        } else if (await isStillEnabled() && !context.isAborted()) {
          if (!await tapNode(context, favorite, "like the current Discover tile")) {
            stopReason = "Like action was interrupted";
          } else {
            viewerState = await dump(context.serial);
            if (!isDiscoverContentSurface(viewerState.nodes, screenWidth, screenHeight, viewerState.xml)) {
              stopReason = "viewer changed after the Like action";
              context.onLog("View Discover stopped: the media viewer changed after tapping Like.");
            } else {
              const verifiedLike = viewerState.nodes.some(node =>
                node.resourceId.split("/").pop() === "favorite" &&
                (node.selected || /\b(unlike|remove favorite|liked)\b/i.test(nodeLabel(node))),
              );
              if (verifiedLike) {
                liked++;
                context.onMetric?.("snapchat_discover_likes");
                context.onLog(`View Discover: Snapchat confirmed the Like (roll ${roll.toFixed(1)} < ${likeChance}%).`);
              } else {
                context.onLog("View Discover: Snapchat did not confirm the Like; it was not counted.");
              }
            }
          }
        } else {
          disabledDuringRun = !context.isAborted();
          stopReason = disabledDuringRun ? "setting switched off" : "cycle stopped";
        }
      } else {
        context.onLog(`View Discover: skipped Like on this tile (roll ${roll.toFixed(1)} ≥ ${likeChance}%).`);
      }

      if (!context.isAborted() && !disabledDuringRun && !stopReason) {
        const seconds = randomSeconds(settings.watchSecondsMin, settings.watchSecondsMax);
        context.onLog(`View Discover: staying in this tile for ${seconds}s.`);
        const waitUntil = Date.now() + seconds * 1000;
        while (!context.isAborted() && Date.now() < waitUntil) {
          await context.sleep(Math.min(1000, waitUntil - Date.now()), "exact");
          if (!await isStillEnabled()) {
            disabledDuringRun = true;
            stopReason = "setting switched off";
            context.onLog("View Discover stopped: its setting was switched off.");
            break;
          }
        }
      }
    } else {
      unverified++;
      context.onLog("View Discover: no media viewer was confirmed for this tile, so it is not counted.");
    }

    if (context.isAborted()) break;
    // A tile whose tap never left the Stories page needs no Back press; pressing one
    // anyway would step the phone out of Stories and end the run.
    const neverOpened = !viewerConfirmed && isDiscoverStoriesSurface(viewerState.nodes, screenWidth, screenHeight);
    if (neverOpened) {
      context.onLog("View Discover: the tile never opened, so no Back press is needed before choosing another tile.");
    } else {
      context.onLog("View Discover: pressing Android Back once to return to Stories.");
      try {
        await android.keyevent(context.serial, 4);
        await context.sleep(500, "exact");
      } catch {
        stopReason = "Android Back failed";
        context.onLog("View Discover stopped: Android Back failed after viewing the tile.");
        break;
      }
      const returnedState = await dump(context.serial);
      if (!isDiscoverStoriesSurface(returnedState.nodes, screenWidth, screenHeight)) {
        stopReason = "Stories page did not return after one Back press";
        context.onLog("View Discover stopped: one Android Back press did not return to the Stories page.");
        break;
      }
    }

    if (disabledDuringRun || stopReason || context.isAborted() || index >= requested - 1) break;

    const scrollCount = randomCount(DISCOVER_SCROLL_MIN, DISCOVER_SCROLL_MAX);
    context.onLog(`View Discover: making ${scrollCount} randomized page scroll(s) before selecting the next tile.`);
    for (let scrollIndex = 0; scrollIndex < scrollCount; scrollIndex++) {
      if (!await isStillEnabled()) {
        disabledDuringRun = true;
        stopReason = "setting switched off";
        context.onLog("View Discover stopped: its setting was switched off before the next page scroll.");
        break;
      }
      const beforeScroll = await dump(context.serial);
      if (!isDiscoverStoriesSurface(beforeScroll.nodes, screenWidth, screenHeight)) {
        stopReason = "Stories page was unavailable before scrolling";
        context.onLog("View Discover stopped: the Stories page could not be confirmed before scrolling.");
        break;
      }
      const visibleTiles = findDiscoverTiles(beforeScroll.nodes, screenWidth, screenHeight);
      const scrollBounds = visibleTiles
        .map(tile => findDiscoverScrollBounds(beforeScroll.nodes, tile.node, screenWidth, screenHeight))
        .find((bounds): bounds is [number, number, number, number] => Boolean(bounds));
      if (!scrollBounds) {
        stopReason = "live Discover scroll area was unavailable";
        context.onLog("View Discover stopped: no live scrollable area containing a large Discover tile was found.");
        break;
      }
      // Keep both swipe endpoints well inside Snapchat's content area. Device
      // gesture-navigation zones can be much taller on some Android builds than
      // the generic swipe clamp; starting near the bottom can send the phone Home.
      const gestureBounds: [number, number, number, number] = [
        Math.max(scrollBounds[0] + 1, Math.round(screenWidth * 0.1)),
        Math.max(scrollBounds[1] + 1, Math.round(screenHeight * 0.18)),
        Math.min(scrollBounds[2] - 1, Math.round(screenWidth * 0.9)),
        Math.min(scrollBounds[3] - 1, Math.round(screenHeight * 0.72)),
      ];
      if (gestureBounds[2] - gestureBounds[0] < 3 || gestureBounds[3] - gestureBounds[1] < screenHeight * 0.2) {
        stopReason = "safe Discover swipe area was too small";
        context.onLog("View Discover stopped: the live Discover list has no safe interior area for scrolling.");
        break;
      }
      const beforePosition = discoverPagePositionSignature(beforeScroll.nodes, screenWidth, screenHeight);
      if (!await swipeByDeviceGesture(context, "View Discover", "Discover page", gestureBounds, "up")) {
        stopReason = "page scroll could not be performed";
        break;
      }
      await context.sleep(450, "exact");
      const afterScroll = await dump(context.serial);
      if (!isDiscoverStoriesSurface(afterScroll.nodes, screenWidth, screenHeight)) {
        stopReason = "Stories page changed during scrolling";
        context.onLog("View Discover stopped: the page left Stories during a Discover scroll.");
        break;
      }
      const afterPosition = discoverPagePositionSignature(afterScroll.nodes, screenWidth, screenHeight);
      if (beforePosition && afterPosition && beforePosition === afterPosition) {
        context.onLog("View Discover: the page did not move on this scroll; no second swipe was attempted.");
        break;
      }
    }
    if (disabledDuringRun || stopReason || context.isAborted()) break;
  }

  context.onLog(`View Discover: viewed ${viewed}/${requested} tile(s); liked ${liked}${unverified ? `; ${unverified} tile(s) opened without a confirmed media viewer` : ""}.`);
  logAction(context, disabledDuringRun
    ? `${viewed} Discover tile(s) viewed; setting switched off`
    : viewed === requested
      ? `${viewed} Discover tile(s) viewed`
      : `${viewed} of ${requested} Discover tile(s) viewed${stopReason ? `; ${stopReason}` : context.isAborted() ? "; cycle stopped" : unverified ? `; ${unverified} opened without a confirmed media viewer` : "; stopped early"}`);
}
