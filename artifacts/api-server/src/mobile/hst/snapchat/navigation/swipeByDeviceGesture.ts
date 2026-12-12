import * as android from "../../../androidManager";
import type { SnapchatContext } from "../context";

export async function swipeByDeviceGesture(
  context: SnapchatContext,
  toolName = "View Snaps",
  surfaceName = "Spotlight",
  withinBounds?: [number, number, number, number],
  direction?: "up" | "down",
): Promise<boolean> {
  const gesture = context.swipeGesture;
  if (!gesture) {
    context.onLog(`${toolName} stopped: configure a swipe gesture in My Device before scrolling ${surfaceName}.`);
    return false;
  }
  const points = [gesture.x1, gesture.y1, gesture.x2, gesture.y2];
  if (points.some(value => !Number.isFinite(value) || value <= 0) ||
      (gesture.x1 === gesture.x2 && gesture.y1 === gesture.y2) ||
      !Number.isFinite(gesture.durationMinMs) || !Number.isFinite(gesture.durationMaxMs)) {
    context.onLog(`${toolName} stopped: the saved My Device swipe gesture is incomplete or invalid.`);
    return false;
  }
  const durationMin = Math.max(1, Math.min(gesture.durationMinMs, gesture.durationMaxMs));
  const durationMax = Math.max(durationMin, Math.max(gesture.durationMinMs, gesture.durationMaxMs));
  const duration = Math.round(durationMin + Math.random() * (durationMax - durationMin));
  const jitter = (first: number, second: number) => {
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    return Math.round(low + Math.random() * (high - low));
  };
  const jitterX = Number.isFinite(gesture.jitterX) ? Math.abs(gesture.jitterX) : 0;
  const jitterY = Number.isFinite(gesture.jitterY) ? Math.abs(gesture.jitterY) : 0;
  const startJitterMinY = Number.isFinite(gesture.startJitterMinY) ? gesture.startJitterMinY! : 0;
  const startJitterMaxY = Number.isFinite(gesture.startJitterMaxY) ? gesture.startJitterMaxY! : startJitterMinY;
  const dx = jitter(-jitterX, jitterX);
  const dy1 = jitter(startJitterMinY, startJitterMaxY);
  const dy2 = jitter(-jitterY, jitterY);
  const pauseMin = Number.isFinite(gesture.pauseMinMs) ? Math.max(0, gesture.pauseMinMs!) : 0;
  const pauseMax = Number.isFinite(gesture.pauseMaxMs) ? Math.max(pauseMin, gesture.pauseMaxMs!) : pauseMin;
  const settleMin = Number.isFinite(gesture.settleMinMs) ? Math.max(0, gesture.settleMinMs!) : 0;
  const settleMax = Number.isFinite(gesture.settleMaxMs) ? Math.max(settleMin, gesture.settleMaxMs!) : settleMin;
  if (pauseMax > 0) await context.sleep(jitter(pauseMin, pauseMax));
  let x1 = gesture.x1 + dx;
  let y1 = gesture.y1 + dy1;
  let x2 = gesture.x2 + dx;
  let y2 = gesture.y2 + dy1 + dy2;
  if (withinBounds) {
    const [left, top, right, bottom] = withinBounds;
    if (![left, top, right, bottom].every(Number.isFinite) || right - left < 3 || bottom - top < 3) {
      context.onLog(`${toolName} stopped: the live ${surfaceName} scroll area was invalid.`);
      return false;
    }
    const clampInside = (value: number, minimum: number, maximum: number) =>
      Math.round(Math.max(minimum + 1, Math.min(maximum - 1, value)));
    x1 = clampInside(x1, left, right);
    x2 = clampInside(x2, left, right);
    y1 = clampInside(y1, top, bottom);
    y2 = clampInside(y2, top, bottom);
    if (direction === "up" && y1 < y2) [y1, y2] = [y2, y1];
    if (direction === "down" && y1 > y2) [y1, y2] = [y2, y1];
    if (x1 === x2 && y1 === y2) {
      context.onLog(`${toolName} stopped: the saved swipe collapsed inside the live ${surfaceName} scroll area.`);
      return false;
    }
  }
  await android.swipe(
    context.serial,
    x1,
    y1,
    x2,
    y2,
    duration,
    false,
  );
  if (settleMax > 0) await context.sleep(jitter(settleMin, settleMax));
  return !context.isAborted();
}
