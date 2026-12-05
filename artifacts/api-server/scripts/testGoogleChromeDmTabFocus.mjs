import assert from "node:assert/strict";
import { build } from "esbuild";
import puppeteer from "puppeteer";

const compiled = await build({
  entryPoints: ["src/instagram/googleChromeDmBackground.ts"],
  bundle: true, write: false, format: "esm", platform: "node",
});
const { selectGoogleChromeDmTab, installGoogleChromeDmBackgroundVisibility } =
  await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString("base64")}`);

for (const state of ["normal", "maximized", "minimized", "unavailable"]) {
  const calls = [];
  const page = {
    once: () => {},
    createCDPSession: async () => ({
      send: async (method, args) => {
        calls.push([method, args]);
        if (method === "Browser.getWindowForTarget") {
          if (state === "unavailable") throw new Error("no window");
          return { bounds: { windowState: state } };
        }
      },
      detach: async () => calls.push(["detach"]),
    }),
    bringToFront: async () => calls.push(["bringToFront"]),
  };
  const outcome = await selectGoogleChromeDmTab(page);
  assert.equal(outcome, state === "minimized" ? "minimized" : state === "unavailable" ? "background" : "selected");
  assert.equal(calls.filter(([name]) => name === "bringToFront").length,
    state === "normal" || state === "maximized" ? 1 : 0);
  assert.equal(calls[0][0], "Emulation.setFocusEmulationEnabled");
  assert.equal(calls.at(-1)[0], "detach");
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_BIN || "/usr/bin/chromium",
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
