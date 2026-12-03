import type { Page } from "puppeteer";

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
  await page.evaluateOnNewDocument(keepGoogleChromeDmPageVisible);
  await page.evaluate(keepGoogleChromeDmPageVisible);
}
