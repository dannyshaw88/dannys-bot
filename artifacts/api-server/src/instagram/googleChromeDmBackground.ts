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

/** Select the recipient tab without restoring a minimized Windows window. */
export async function selectGoogleChromeDmTab(page: Page, profileId?: number): Promise<"minimized" | "selected" | "background"> {
  await enableTargetFocus(page, profileId);
  const browserClient = await page.browser().target().createCDPSession();
  const targetId = (page.target() as any)._targetId as string | undefined;
  try {
    if (!targetId) throw new Error("The recipient tab target ID is unavailable.");
    // Browser window state is a browser-level CDP command; sending it over the
    // page target session can fail and silently leave the Followers tab selected.
    const window = await browserClient.send("Browser.getWindowForTarget", { targetId }).catch(() => null);
    // Activate the specific target even when its native window is minimized or
    // its state cannot be read. Target.activateTarget selects the tab without
    // explicitly restoring the user's Chrome window.
    await browserClient.send("Target.activateTarget", { targetId });
    if (!window) return "background";
    if (window.bounds.windowState === "minimized") {
      // On Windows, activating a CDP target can restore its native Chrome
      // window even though Page.bringToFront was never called. Reapply the
      // previously observed minimized state immediately after selecting the
      // recipient tab; focus emulation keeps its page usable for automation.
      try {
        await browserClient.send("Browser.setWindowBounds", {
          windowId: window.windowId,
          bounds: { windowState: "minimized" },
        });
      } catch (error) {
        if (profileId !== undefined) {
          appendGoogleChromeDmDebugLog(
            profileId,
            `Could not preserve Chrome's minimized window state after selecting a tab: ${error instanceof Error ? error.message : String(error)}`,
            "fail",
          );
        }
      }
      return "minimized";
    }
    await page.bringToFront();
    return "selected";
  } finally {
    await browserClient.detach();
  }
}
