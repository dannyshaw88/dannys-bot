import type { Page } from "puppeteer";
import { appendGoogleChromeDmDebugLog } from "./googleChromeDmDebugLog";

const focusedTargets = new WeakMap<Page, Promise<void>>();

function enableTargetFocus(page: Page, profileId?: number): Promise<void> {
  const existing = focusedTargets.get(page);
  if (existing) return existing;
  const ready = (async () => {
    const client = await page.createCDPSession();
    try {
      // Keep Chromium's page lifecycle active even when Windows minimizes the
      // native window. Visibility/focus overrides alone do not stop the browser
      // process from freezing a background renderer.
      try {
        await client.send("Page.setWebLifecycleState", { state: "active" });
        if (profileId !== undefined) {
          appendGoogleChromeDmDebugLog(profileId, "Kept the Facebook page lifecycle active for minimized-window automation.", "step");
        }
      } catch (error) {
        if (profileId !== undefined) {
          appendGoogleChromeDmDebugLog(
            profileId,
            `Could not force the Facebook page lifecycle active: ${error instanceof Error ? error.message : String(error)}`,
            "fail",
          );
        }
      }
      await client.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch (error) {
      await client.detach().catch(() => {});
      throw error;
    }
    // Emulation belongs to the CDP session: detaching immediately undoes it.
    page.once("close", () => { void client.detach().catch(() => {}); });
  })();
  focusedTargets.set(page, ready);
  void ready.catch(() => focusedTargets.delete(page));
  return ready;
}

function keepGoogleChromeDmPageVisible() {
  const pageDocument = (globalThis as any).document;
  try {
    pageDocument.hasFocus = () => true;
  } catch {}
  try {
    Object.defineProperty(pageDocument, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
  } catch {}
  try {
    Object.defineProperty(pageDocument, "hidden", {
      configurable: true,
      get: () => false,
    });
  } catch {}
  try {
    pageDocument.dispatchEvent(new (globalThis as any).Event("visibilitychange"));
  } catch {}
}

/**
 * Facebook pauses parts of its live page when Chrome is minimized. Keep only
 * the standalone Send DMs pages visible to the page itself; this does not
 * change the user's Chrome window or affect other browser sessions.
 */
export async function installGoogleChromeDmBackgroundVisibility(page: Page, profileId?: number): Promise<void> {
  // DOM getters alone do not give an inactive tab real browser input focus.
  // Focus emulation keeps keyboard/composer input on this target even while
  // the Windows window remains minimized.
  await enableTargetFocus(page, profileId);
  await page.evaluateOnNewDocument(keepGoogleChromeDmPageVisible);
  await page.evaluate(keepGoogleChromeDmPageVisible);
}

/** Select the recipient tab only when its native Chrome window is known visible. */
export async function selectGoogleChromeDmTab(page: Page, profileId?: number): Promise<"minimized" | "selected" | "background"> {
  await enableTargetFocus(page, profileId);
  const browserClient = await page.browser().target().createCDPSession();
  const targetId = (page.target() as any)._targetId as string | undefined;
  try {
    if (!targetId) throw new Error("The recipient tab target ID is unavailable.");
    // Browser window state is a browser-level CDP command. Never activate a
    // minimized or unclassified window: on Windows, Target.activateTarget can
    // restore it briefly before any follow-up minimize takes effect.
    const window = await browserClient.send("Browser.getWindowForTarget", { targetId }).catch(() => null);
    if (!window) {
      if (profileId !== undefined) {
        appendGoogleChromeDmDebugLog(
          profileId,
          "Chrome window state could not be read; left the recipient tab in the background to avoid raising the window.",
          "step",
        );
      }
      return "background";
    }
    if (window.bounds.windowState === "minimized") {
      if (profileId !== undefined) {
        appendGoogleChromeDmDebugLog(
          profileId,
          "Chrome is minimized; left the recipient tab in the background and kept page focus emulation enabled.",
          "step",
        );
      }
      return "minimized";
    }

    await browserClient.send("Target.activateTarget", { targetId });
    await page.bringToFront();
    return "selected";
  } finally {
    await browserClient.detach();
  }
}
