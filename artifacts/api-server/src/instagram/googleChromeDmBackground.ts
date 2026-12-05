import type { Page } from "puppeteer";

const focusedTargets = new WeakMap<Page, Promise<void>>();

function enableTargetFocus(page: Page): Promise<void> {
  const existing = focusedTargets.get(page);
  if (existing) return existing;
  const ready = (async () => {
    const client = await page.createCDPSession();
    try {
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
export async function installGoogleChromeDmBackgroundVisibility(page: Page): Promise<void> {
  // DOM getters alone do not give an inactive tab real browser input focus.
  // Focus emulation keeps keyboard/composer input on this target even while
  // the Windows window remains minimized.
  await enableTargetFocus(page);
  await page.evaluateOnNewDocument(keepGoogleChromeDmPageVisible);
  await page.evaluate(keepGoogleChromeDmPageVisible);
}

/** Select the recipient tab without restoring a minimized Windows window. */
export async function selectGoogleChromeDmTab(page: Page): Promise<"minimized" | "selected" | "background"> {
  await enableTargetFocus(page);
  const client = await page.createCDPSession();
  try {
    // Query the window belonging to this target, not an arbitrary Chrome window.
    // If its state cannot be read, do not risk raising it.
    const window = await client.send("Browser.getWindowForTarget").catch(() => null);
    if (!window) return "background";
    if (window.bounds.windowState === "minimized") return "minimized";
    await page.bringToFront();
    return "selected";
  } finally {
    await client.detach();
  }
}
