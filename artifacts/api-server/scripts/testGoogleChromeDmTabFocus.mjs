import assert from "node:assert/strict";
import { build } from "esbuild";
import puppeteer from "puppeteer";
import fs from "node:fs/promises";

const compiled = await build({
  entryPoints: ["src/instagram/googleChromeDmBackground.ts"],
  bundle: true, write: false, format: "esm", platform: "node",
});
const { selectGoogleChromeDmTab, installGoogleChromeDmBackgroundVisibility } =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`);

for (const state of ["normal", "maximized", "minimized", "unavailable"]) {
  const pageCalls = [];
  const browserCalls = [];
  const targetId = `recipient-${state}`;
  const page = {
    once: () => {},
    createCDPSession: async () => ({
      send: async (method, args) => {
        pageCalls.push([method, args]);
      },
    }),
    browser: () => ({
      target: () => ({
        createCDPSession: async () => ({
          send: async (method, args) => {
            browserCalls.push([method, args]);
            if (method === "Browser.getWindowForTarget") {
              if (state === "unavailable") throw new Error("no window");
              return { windowId: 17, bounds: { windowState: state } };
            }
          },
          detach: async () => browserCalls.push(["detach"]),
        }),
      }),
    }),
    target: () => ({ _targetId: targetId }),
    bringToFront: async () => pageCalls.push(["bringToFront"]),
  };
  const outcome = await selectGoogleChromeDmTab(page);
  assert.equal(outcome, state === "minimized" ? "minimized" : state === "unavailable" ? "background" : "selected");
  assert.equal(pageCalls.filter(([name]) => name === "Page.setWebLifecycleState").length, 1);
  assert.equal(pageCalls.filter(([name]) => name === "Emulation.setFocusEmulationEnabled").length, 1);
  assert.equal(browserCalls.filter(([name, args]) =>
    name === "Browser.getWindowForTarget" && args.targetId === targetId,
  ).length, 1, "window state is queried from the browser-level CDP session for the exact recipient target");
  assert.equal(browserCalls.filter(([name, args]) =>
    name === "Target.activateTarget" && args.targetId === targetId,
  ).length, 1, "the selected recipient target is activated even when its window is minimized or unknown");
  assert.equal(browserCalls.filter(([name, args]) =>
    name === "Browser.setWindowBounds" &&
    args.windowId === 17 &&
    args.bounds.windowState === "minimized",
  ).length, state === "minimized" ? 1 : 0,
  "a minimized Chrome window stays minimized after activating its recipient tab");
  assert.equal(browserCalls.filter(([name]) => name === "detach").length, 1);
  assert.equal(pageCalls.some(([name]) => name === "detach"), false,
    "the page focus-emulation CDP session stays attached for the page lifetime");
  assert.equal(pageCalls.filter(([name]) => name === "bringToFront").length,
    state === "normal" || state === "maximized" ? 1 : 0);
}
console.log("PASS: recipient tabs are activated through browser-level CDP; minimized and unknown windows are not restored.");

const chromePath = process.env.CHROME_BIN || "/usr/bin/chromium";
let chromeAvailable = true;
try {
  await fs.access(chromePath);
} catch {
  chromeAvailable = false;
}
if (chromeAvailable) {
  const browser = await puppeteer.launch({
    executablePath: chromePath,
    headless: true, protocolTimeout: 15_000,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling", "--disable-features=CalculateNativeWinOcclusion"],
  });
  try {
    console.log("Window-state checks passed; testing browser input.");
    const source = await browser.newPage();
    source.setDefaultTimeout(10_000);
    await source.setContent("<textarea id='source'></textarea>");
    const recipient = await browser.newPage({ background: true });
    recipient.setDefaultTimeout(10_000);
    await installGoogleChromeDmBackgroundVisibility(recipient);
    await recipient.goto("data:text/html,<textarea id='message'></textarea>");
    // Deliberately keep the source tab foregrounded, like minimized-window work.
    await source.bringToFront();
    assert.equal(await recipient.evaluate(() => document.hasFocus()), true);
    await recipient.click("#message");
    await recipient.keyboard.type("recipient-only");
    assert.equal(await recipient.$eval("#message", el => el.value), "recipient-only");
    assert.equal(await source.$eval("#source", el => el.value), "");
  } finally {
    await browser.close();
  }
  console.log("PASS: visible tabs selected; minimized/unknown windows not raised; background recipient receives input after navigation.");
} else {
  console.log("SKIP: browser input integration checks; no local Chrome executable is installed.");
}
