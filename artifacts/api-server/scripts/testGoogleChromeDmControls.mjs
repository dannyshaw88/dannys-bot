import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build, transform } from "esbuild";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";

const source = await fs.readFile(new URL("../src/instagram/googleChromeDmControls.ts", import.meta.url), "utf8");
const { code } = await transform(source, { loader: "ts", format: "esm" });
const { findGoogleChromeDmControl: find, findGoogleChromeDmMessageButton: findMessageButton, isGoogleChromeDmSignupControl: isSignupControl, isGoogleChromeDmWhatsappControl: isWhatsappControl, closeGoogleChromeDmChats: closeChats, diagnoseGoogleChromeDmMessageTarget: diagnoseMessageTarget } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const debugDir = await fs.mkdtemp(path.join(os.tmpdir(), "google-chrome-dm-debug-"));
{
  const backgroundSource = await fs.readFile(
    new URL("../src/instagram/googleChromeDmBackground.ts", import.meta.url),
    "utf8",
  );
  const backgroundBuild = await transform(
    backgroundSource.replace(
      'import { appendGoogleChromeDmDebugLog } from "./googleChromeDmDebugLog";',
      "const appendGoogleChromeDmDebugLog = () => {};",
    ),
    { loader: "ts", format: "esm" },
  );
  const { installGoogleChromeDmBackgroundVisibility } = await import(
    `data:text/javascript;base64,${Buffer.from(backgroundBuild.code).toString("base64")}`,
  );
  const visibilityEvents = [];
  globalThis.document = {
    hidden: true,
    visibilityState: "hidden",
    hasFocus: () => false,
    dispatchEvent: event => visibilityEvents.push(event.type),
  };
  let registeredForNextNavigation;
  const cdpCommands = [];
  const mockPage = {
    createCDPSession: async () => ({
      send: async (method, params) => cdpCommands.push({ method, params }),
      detach: async () => {},
    }),
    once: () => {},
    evaluateOnNewDocument: async callback => { registeredForNextNavigation = callback; },
    evaluate: async callback => callback(),
  };
  await installGoogleChromeDmBackgroundVisibility(mockPage);
  assert.equal(document.hidden, false, "the minimized page reports visible to Facebook");
  assert.equal(document.visibilityState, "visible", "the minimized page keeps its live DOM active");
  assert.equal(document.hasFocus(), true, "the background page does not appear unfocused");
  assert.ok(cdpCommands.some(command => command.method === "Page.setWebLifecycleState" &&
    command.params?.state === "active"), "keep Chromium's page lifecycle active while minimized");
  assert.ok(cdpCommands.some(command => command.method === "Emulation.setFocusEmulationEnabled" &&
    command.params?.enabled === true), "keep the automation target focused while minimized");
  assert.deepEqual(visibilityEvents, ["visibilitychange"], "notify Facebook that the page is active");
  assert.equal(typeof registeredForNextNavigation, "function", "future navigations receive the same visibility behavior");
  globalThis.document = {
    hidden: true,
    visibilityState: "hidden",
    hasFocus: () => false,
    dispatchEvent: event => visibilityEvents.push(event.type),
  };
  registeredForNextNavigation();
  assert.equal(document.hidden, false, "the next navigation also reports visible while minimized");
  assert.equal(document.visibilityState, "visible", "the next navigation retains its live DOM");
  delete globalThis.document;
  console.log("PASS: standalone Google Chrome automation pages stay logically visible when minimized.");
}
const previousDebugDir = process.env.EQUINOX_DATA_DIR;
process.env.EQUINOX_DATA_DIR = debugDir;
const debugLogSource = await fs.readFile(new URL("../src/instagram/googleChromeDmDebugLog.ts", import.meta.url), "utf8");
const debugLogCode = await transform(debugLogSource, { loader: "ts", format: "esm" });
const { appendGoogleChromeDmDebugLog, inferGoogleChromeDmDebugKind, readGoogleChromeDmDebugLog } =
  await import(`data:text/javascript;base64,${Buffer.from(debugLogCode.code).toString("base64")}`);
{
  assert.equal(
    inferGoogleChromeDmDebugKind("Message chat network trace: 55 responses received, 55 bodies fully downloaded, 0 failed, 0 still downloading; pending=[]; slow/errors=[]"),
    "step",
    "clean network traces are not classified as failures just because they contain the words 'failed' or 'errors'",
  );
  assert.equal(
    inferGoogleChromeDmDebugKind("Full workflow network trace: 609 responses received, 0 failed, 1 still downloading; pending=[]; slow/errors=[]"),
    "step",
    "a pending response alone is not reported as a failure",
  );
  assert.equal(
    inferGoogleChromeDmDebugKind("Message chat network trace: 55 responses received, 2 failed, 0 still downloading"),
    "fail",
    "network traces with failed requests are classified as failures",
  );
  assert.equal(
    inferGoogleChromeDmDebugKind('Message chat network trace: 1 responses received, 0 failed; slow/errors=[{"status":403}]'),
    "fail",
    "network traces with HTTP errors are classified as failures",
  );
  assert.equal(inferGoogleChromeDmDebugKind("Run request failed: connection closed"), "fail");
  assert.equal(inferGoogleChromeDmDebugKind("Stop requested by user"), "stop");
  console.log("PASS: Google Chrome log colors only mark actual failures in network traces.");

  const profileId = 10_000_000;
  appendGoogleChromeDmDebugLog(profileId, "First run started.", "step");
  appendGoogleChromeDmDebugLog(profileId, "First run stopped by user.", "stop");
  appendGoogleChromeDmDebugLog(profileId, "Second run started.", "step");
  const entries = readGoogleChromeDmDebugLog(profileId);
  assert.deepEqual(entries.map(entry => [entry.kind, entry.message]), [
    ["step", "First run started."],
    ["stop", "First run stopped by user."],
    ["step", "Second run started."],
  ]);
  assert.equal(typeof entries[0].at, "number");

  const reloadedCode = `${debugLogCode.code}\n// Fresh module instance for API restart behavior verification.\n`;
  const reloadedModule = await import(`data:text/javascript;base64,${Buffer.from(reloadedCode).toString("base64")}`);
  reloadedModule.clearGoogleChromeDmDebugLog(profileId);
  assert.deepEqual(reloadedModule.readGoogleChromeDmDebugLog(profileId), [],
    "a fresh API process starts the Google Chrome debug log empty");
  reloadedModule.appendGoogleChromeDmDebugLog(profileId, "Fresh process started.", "step");
  assert.deepEqual(reloadedModule.readGoogleChromeDmDebugLog(profileId).map(entry => entry.message),
    ["Fresh process started."]);
  console.log("PASS: Google Chrome debug history clears on API restart and starts a fresh session.");
}
const delaySource = await fs.readFile(new URL("../src/instagram/googleChromeDmDelay.ts", import.meta.url), "utf8");
const delayCode = await transform(delaySource, { loader: "ts", format: "esm" });
const { waitForGoogleChromeDmDelay } = await import(`data:text/javascript;base64,${Buffer.from(delayCode.code).toString("base64")}`);
const payloadSource = await fs.readFile(new URL("../src/instagram/googleChromeDmPayload.ts", import.meta.url), "utf8");
const payloadCode = await transform(payloadSource, { loader: "ts", format: "esm" });
const payloadModule = await import(`data:text/javascript;base64,${Buffer.from(payloadCode.code).toString("base64")}`);
const eligibilityBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/instagram/googleChromeDmEligibility.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent",
});
const { googleChromeGirlsOnlyRejection: reject } = await import(`data:text/javascript;base64,${Buffer.from(eligibilityBuild.outputFiles[0].text).toString("base64")}`);
const historyBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/instagram/googleChromeDmHistory.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent",
});
const historyModule = await import(`data:text/javascript;base64,${Buffer.from(historyBuild.outputFiles[0].text).toString("base64")}`);
const readContactsFromHistory = historyModule.readGoogleChromeDmContacts;
const readPendingContacts = historyModule.readGoogleChromeDmPendingContacts;
const sentBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/instagram/googleChromeDmSent.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent",
});
const { inspectGoogleChromeDmSentMessage: inspectSent, clickGoogleChromeDmSend: clickSend, diagnoseGoogleChromeDmSendState: diagnoseSend } = await import(
  `data:text/javascript;base64,${Buffer.from(sentBuild.outputFiles[0].text).toString("base64")}`,
);
const screenshotBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/instagram/googleChromeDmScreenshot.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent",
});
const screenshotModule = await import(
  `data:text/javascript;base64,${Buffer.from(screenshotBuild.outputFiles[0].text).toString("base64")}`,
);
const personalizationSource = await fs.readFile(
  new URL("../src/instagram/googleChromeDmPersonalization.ts", import.meta.url), "utf8",
);
const personalizationCode = await transform(personalizationSource, { loader: "ts", format: "esm" });
const personalizationModule = await import(
  `data:text/javascript;base64,${Buffer.from(personalizationCode.code).toString("base64")}`,
);
const composerBuild = await build({
  entryPoints: [fileURLToPath(new URL("../src/instagram/googleChromeDmComposer.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "esm", logLevel: "silent",
});
const composerModule = await import(`data:text/javascript;base64,${Buffer.from(composerBuild.outputFiles[0].text).toString("base64")}`);
const diagnoseComposer = composerModule.diagnoseGoogleChromeDmComposer;
const historyDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chrome-dm-history-"));
const followersCode = await transform(await fs.readFile(
  new URL("../src/instagram/googleChromeDmFollowers.ts", import.meta.url), "utf8",
), { loader: "ts", format: "esm" });
const {
  waitForGoogleChromeDmFollowers: waitFollowers,
  waitForGoogleChromeDmFollowersEnd: waitForFollowersEnd,
  scrollGoogleChromeDmFollowers: scrollFollowers,
  captureGoogleChromeDmFollowersScroll: captureFollowersScroll,
  restoreGoogleChromeDmFollowersScroll: restoreFollowersScroll,
} = await import(`data:text/javascript;base64,${Buffer.from(followersCode.code).toString("base64")}`);
{
  let reads = 0;
  const rows = await waitFollowers(async () => ++reads < 4 ? [] : [{ name: "Loaded user" }],
    () => false, 1000, async () => {});
  assert.equal(reads, 6, "wait for three identical follower snapshots after delayed rows arrive");
  assert.equal(rows.length, 1);
  let photoReads = 0;
  const photoSettled = await waitFollowers(async () => [{
    name: "Loaded user", photoPending: photoReads++ < 3,
  }], () => false, 1000, async () => {});
  assert.equal(photoReads, 6, "wait for pending profile photos to settle before returning stable rows");
  assert.equal(photoSettled[0].photoPending, false);
  const stillLoading = [{ name: "Readable user", photoPending: true }];
  assert.deepEqual(
    await waitFollowers(async () => stillLoading, () => false, 0, async () => {}),
    stillLoading,
    "keep readable profile names when a photo never finishes loading so the run can log a per-user filter reason",
  );
  await assert.rejects(() => waitFollowers(async () => [], () => false, 0), /no readable user rows/);
  assert.deepEqual(await waitFollowers(async () => { throw new Error("must not read after Stop"); }, () => true), []);
  let delayedScrollProbe = 0;
  const delayedRows = await waitForFollowersEnd(async () => {
    delayedScrollProbe++;
    return delayedScrollProbe < 3
      ? { scrolled: false, signature: "same-bottom" }
      : { scrolled: true, signature: "new-rows-loaded" };
  }, () => false, 4, async () => {});
  assert.equal(delayedRows.scrolled, true, "resume scrolling when Facebook reveals more rows after a delay");
  assert.equal(delayedRows.exhausted, false, "a temporary no-scroll result must not be called an exhausted list");
  assert.equal(delayedRows.probes, 3);
  const confirmedEnd = await waitForFollowersEnd(
    async () => ({ scrolled: false, signature: "same-bottom-and-same-profiles" }),
    () => false, 4, async () => {},
  );
  assert.equal(confirmedEnd.exhausted, true, "refresh only after four unchanged no-scroll checks");
  assert.equal(confirmedEnd.probes, 4);
  let loadedIdentityProbe = 0;
  const loadingAtBottom = await waitForFollowersEnd(async () => ({
    scrolled: false,
    signature: loadedIdentityProbe++ === 0 ? "old-profiles" : "new-profiles",
  }), () => false, 3, async () => {});
  assert.equal(loadingAtBottom.probes, 4, "newly loaded profile identities reset the end-of-list stability check");
  console.log("PASS: follower rows wait for delayed loading and require a stable end before refresh.");
}
{
  const pane = {
    clientHeight: 600, clientWidth: 600, scrollHeight: 1400, scrollTop: 0,
    style: { overflowY: "auto" }, querySelectorAll: () => [],
  };
  const makeAnchor = id => ({
    href: `https://www.facebook.com/profile.php?id=${id}`,
    parentElement: pane,
    style: { visibility: "visible", display: "block" },
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 80, height: 30 }),
    querySelectorAll: () => [],
  });
  const content = {
    clientHeight: 600, clientWidth: 800, scrollHeight: 600, scrollTop: 0,
    querySelectorAll: selector => selector === "a[href]" ? [makeAnchor(101), makeAnchor(102)] : [],
  };
  const documentElement = { clientHeight: 600, scrollHeight: 600, scrollTop: 0 };
  const body = { clientHeight: 600, scrollHeight: 600, scrollTop: 0 };
  globalThis.document = {
    body, documentElement, scrollingElement: documentElement,
    querySelector: () => content,
  };
  globalThis.window = { innerHeight: 600, scrollY: 0, scrollTo: (_x, y) => { globalThis.window.scrollY = y; } };
  globalThis.getComputedStyle = element => element.style ?? { overflowY: "visible" };
  const scroll = scrollFollowers();
  assert.equal(scroll.scrolled, true, "scroll a profile-list pane even when Facebook omits its Followers heading");
  assert.equal(scroll.target, "profile-list");
  assert(scroll.top > 0 && pane.scrollTop > 0, "move the actual nested list instead of the page shell");
  delete globalThis.document;
  delete globalThis.window;
  delete globalThis.getComputedStyle;
  console.log("PASS: locate and scroll Facebook's nested profile list when its Followers heading is absent.");
}
{
  const oldGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = element => element.style ?? { overflowY: "visible" };
  const anchors = [];
  const pane = {
    clientHeight: 600, clientWidth: 600, scrollHeight: 2400, scrollTop: 900,
    style: { overflowY: "auto" },
    getBoundingClientRect: () => ({ width: 600, height: 600, top: 0 }),
    querySelectorAll: selector => selector === "a[href]" ? anchors : selector === "*" ? [pane] : [],
  };
  anchors.push(
    {
      href: "https://www.facebook.com/profile.php?id=101", getAttribute: () => null,
      getBoundingClientRect: () => ({ width: 80, height: 30, top: 940 - pane.scrollTop }),
    },
    {
      href: "https://www.facebook.com/profile.php?id=102", getAttribute: () => null,
      getBoundingClientRect: () => ({ width: 80, height: 30, top: 1020 - pane.scrollTop }),
    },
  );
  const documentElement = { clientHeight: 600, scrollHeight: 600, scrollTop: 0 };
  globalThis.document = {
    body: documentElement, documentElement, scrollingElement: documentElement,
    querySelector: () => pane,
  };
  globalThis.window = { innerHeight: 600, scrollY: 0, scrollTo: (_x, y) => { globalThis.window.scrollY = y; } };

  const saved = captureFollowersScroll();
  assert.equal(saved.top, 900, "record the nested list offset the run was working from");
  assert.equal(saved.target, "profile-list");
  assert.equal(saved.anchor, anchors[0].href, "record the profile link at the top of the list viewport");
  assert.equal(saved.anchorOffset, 40);

  // Closing the chat panel can drop the list back to the top; the return must put
  // it back on the same row instead of scrolling the whole list again.
  pane.scrollTop = 0;
  const restored = restoreFollowersScroll(saved);
  assert.equal(restored.anchorFound, true);
  assert.equal(restored.restored, true);
  assert.equal(pane.scrollTop, 900, "restore the same row of the Followers list after the return");

  // When the anchor row is not rendered yet, the recorded offset is used instead.
  anchors.length = 0;
  pane.scrollTop = 0;
  const numeric = restoreFollowersScroll(saved);
  assert.equal(numeric.anchorFound, false);
  assert.equal(numeric.restored, true);
  assert.equal(pane.scrollTop, 900, "restore the recorded offset when the anchor row is missing");

  // A Followers list that scrolls with the page is restored through the window.
  const flat = {
    clientHeight: 600, clientWidth: 800, scrollHeight: 3000, scrollTop: 0,
    style: { overflowY: "visible" }, querySelectorAll: () => [],
  };
  globalThis.document = { body: flat, documentElement: flat, scrollingElement: flat, querySelector: () => flat };
  globalThis.window.scrollY = 700;
  const pageSaved = captureFollowersScroll();
  assert.equal(pageSaved.target, "page");
  assert.equal(pageSaved.top, 700);
  globalThis.window.scrollY = 0;
  const pageRestored = restoreFollowersScroll(pageSaved);
  assert.equal(globalThis.window.scrollY, 700, "restore the page offset when the list scrolls with the page");
  assert.equal(pageRestored.restored, true);

  delete globalThis.document;
  delete globalThis.window;
  globalThis.getComputedStyle = oldGetComputedStyle;
  console.log("PASS: the Followers position is captured and restored so the list resumes at the same user.");
}
{
  const {
    classifyGoogleChromeDmHistoryScreenshot: classify,
    googleChromeDmScreenshotContainsConfiguredMessage: containsConfiguredMessage,
    googleChromeDmScreenshotContainsText: contains,
  } = screenshotModule;
  assert.equal(
    classify("Messenger Haven rose When you send a message, Haven rose will see your public info. Aa Close chat", "Haven rose"),
    "empty",
    "only a clearly rendered new-thread screenshot proves an empty conversation",
  );
  assert.equal(
    classify("Messenger Haven rose Hello there When you send a message, Haven rose will see your public info. Aa", "Haven rose"),
    "existing",
    "any readable conversation text prevents a send",
  );
  assert.equal(
    classify(
      "Messenger Ele Meko 1.3K people follow this Model When you send a message, Ele Meko will see your public info. Aa Close chat",
      "Ele Meko",
    ),
    "empty",
    "Facebook's profile summary in a new-thread card is not prior conversation text",
  );
  assert.equal(
    classify(
      "Messenger Ele Meko Hello there 1.3K people follow this Model When you send a message, Ele Meko will see your public info. Aa",
      "Ele Meko",
    ),
    "existing",
    "actual message text above the new-thread notice still prevents a send",
  );
  assert.equal(
    classify(
      "Ele Meko 1.3K people follow this Model When you send a message, Ele Meko will see your public info. VNN Aa ® W",
      "Ele Meko",
    ),
    "empty",
    "OCR noise from the composer toolbar below a clear new-thread notice is not old message text",
  );
  assert.equal(
    classify("Messenger Haven rose Aa Close chat", "Haven rose"),
    "unknown",
    "an unclear screenshot never gets treated as an empty conversation",
  );
  assert.equal(contains("Hello, Haven Rose!", "Haven Rose"), true);
  assert.equal(contains("Hello, Haven Rose!", "Unrelated"), false);
  assert.equal(
    containsConfiguredMessage("Hello, Haven!", "Haven Rose", ["First [FIRSTNAME]", "Hello [FIRSTNAME]!"]),
    true,
    "match a visible outgoing message against the configured choices after first-name personalization",
  );
  assert.equal(
    containsConfiguredMessage("Ele Meko 1.3K people follow this Model When you send a message, Ele Meko will see your public info.", "Ele Meko", ["Hello [FIRSTNAME]", "How are you?"]),
    false,
    "Facebook's default profile information does not match configured message choices",
  );
  const sharp = (await import("sharp")).default;
  const svg = Buffer.from(
    '<svg width="900" height="180" xmlns="http://www.w3.org/2000/svg">' +
    '<rect width="100%" height="100%" fill="white"/>' +
    '<text x="20" y="55" font-family="DejaVu Sans" font-size="28" fill="black">' +
    'Messenger Haven rose</text><text x="20" y="105" font-family="DejaVu Sans" font-size="24" fill="black">' +
    'When you send a message, Haven rose will see your public info.</text></svg>',
  );
  const screenshotOcr = await screenshotModule.recognizeGoogleChromeDmScreenshot(await sharp(svg).png().toBuffer());
  assert.equal(classify(screenshotOcr, "Haven rose"), "empty", `actual screenshot OCR failed: ${screenshotOcr}`);
  const profileCardSvg = Buffer.from(
    '<svg width="900" height="220" xmlns="http://www.w3.org/2000/svg">' +
    '<rect width="100%" height="100%" fill="white"/>' +
    '<text x="20" y="45" font-family="DejaVu Sans" font-size="28" fill="black">Ele Meko</text>' +
    '<text x="20" y="90" font-family="DejaVu Sans" font-size="24" fill="black">1.3K people follow this Model</text>' +
    '<text x="20" y="140" font-family="DejaVu Sans" font-size="24" fill="black">' +
    'When you send a message, Ele Meko will see your public info.</text></svg>',
  );
  const profileCardOcr = await screenshotModule.recognizeGoogleChromeDmScreenshot(
    await sharp(profileCardSvg).png().toBuffer(),
  );
  assert.equal(
    classify(profileCardOcr, "Ele Meko"),
    "empty",
    `Facebook's empty-thread profile card was misread as a conversation: ${profileCardOcr}`,
  );
  const existingSvg = Buffer.from(
    '<svg width="900" height="180" xmlns="http://www.w3.org/2000/svg">' +
    '<rect width="100%" height="100%" fill="white"/>' +
    '<text x="20" y="65" font-family="DejaVu Sans" font-size="30" fill="black">' +
    'Messenger Haven rose Hello there, are you available?</text></svg>',
  );
  const existingOcr = await screenshotModule.recognizeGoogleChromeDmScreenshot(await sharp(existingSvg).png().toBuffer());
  assert.equal(classify(existingOcr, "Haven rose"), "existing", `actual existing-message OCR failed: ${existingOcr}`);
  console.log("PASS: screenshot OCR classifies existing, clearly empty, and unknown chats fail-closed.");
}
{
  const { googleChromeDmRecipientKey: key, readGoogleChromeDmContacts: readContacts,
    readGoogleChromeDmPendingContacts: readPending, recordGoogleChromeDmContacts: recordContacts,
    recordGoogleChromeDmPendingContacts: recordPending, clearGoogleChromeDmContacts: clearContacts,
    inspectGoogleChromeDmHistory: inspect } = historyModule;
  assert.equal(key("https://www.facebook.com/profile.php?id=600&sk=about#x"), "id:600");
  assert.equal(key("https://m.facebook.com/people/Someone/600/"), "id:600");
  assert.equal(key("https://www.facebook.com/groups/123/user/600/"), "id:600");
  assert.equal(key("https://facebook.com.evil.test/profile.php?id=600"), null);
  const file = path.join(historyDirectory, "ledger-test.json");
  recordContacts(file, "1", ["https://facebook.com/profile.php?id=600"]);
  assert(readContacts(file, "1").has("id:600"), "reload persisted contacts from disk");
  recordPending(file, "1", ["https://facebook.com/profile.php?id=601"]);
  assert(readPending(file, "1").has("id:601"), "an uncertain send is reserved separately");
  assert(!readContacts(file, "1").has("id:601"), "pending attempts are not misreported as sent");
  recordContacts(file, "1", ["https://facebook.com/profile.php?id=601"]);
  assert(!readPending(file, "1").has("id:601"), "confirmed sends clear their pending marker");
  assert(readContacts(file, "1").has("id:601"), "confirmed sends become durable history");
  clearContacts(file, "1", ["https://facebook.com/profile.php?id=601"]);
  assert(!readContacts(file, "1").has("id:601"), "a screenshot-confirmed empty conversation clears stale send history");
  assert.equal(readContacts(file, "2").size, 0, "sender accounts have independent histories");
  await fs.writeFile(file, "{broken");
  assert.throws(() => readContacts(file, "1"), /could not be read/);
  assert.throws(() => recordContacts(file, "1", ["https://facebook.com/profile.php?id=601"]), /could not be read/);
  const close = {
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
    style: { display: "block", visibility: "visible" },
    getAttribute: attr => attr === "aria-label" ? "Close chat" : null,
  };
  const composer = {
    style: { visibility: "visible", display: "block" },
    getBoundingClientRect: () => ({ width: 10, height: 10 }),
    getAttribute: () => null,
  };
  const heading = text => ({
    innerText: text, textContent: text,
    getBoundingClientRect: () => ({ width: 100, height: 20 }),
    style: { display: "block", visibility: "visible" },
  });
  const encryptionNotice = {
    innerText: "Learn more",
    textContent: "Learn more",
    getAttribute: attr => attr === "aria-label" ? "Learn more about end-to-end encryption" : null,
    getBoundingClientRect: () => ({ width: 67, height: 17 }),
    style: { display: "block", visibility: "visible" },
  };
  let rows = [], busy = [], otherEditors = [], headings = [], buttons = [close];
  const panel = {
    innerText: "",
    querySelectorAll: selector => selector.includes("contenteditable") ? [composer, ...otherEditors]
      : selector.includes("h1") || selector.includes("[role='heading']") ? headings
      : selector.includes("button") ? buttons
      : selector.includes("data-message-id") ? rows : busy,
  };
  composer.parentElement = panel;
  const row = (text, media = false) => ({
    innerText: text, contains: () => false, querySelector: () => media ? {} : null,
  });
  const oldStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = node => node.style;
  rows = [row("You sent: Hi, do you sell content?")];
  assert.equal(inspect(composer, "Haven rose"), "existing", "detect old outgoing message before typing");
  rows = [row("I'm only just working with onlyfans")];
  assert.equal(inspect(composer, "Haven rose"), "existing", "detect existing incoming reply");
  rows = [row("", true)];
  assert.equal(inspect(composer, "Haven rose"), "existing", "media-only history is not a new conversation");
  rows = [];
  assert.equal(inspect(composer, "Haven rose"), false, "missing rows do not prove a new thread");
  panel.innerText = "Haven rose 1.3K people follow this Model. When you send a message, Haven rose will see your public info.";
  assert.equal(inspect(composer, "Haven rose"), false, "new-thread notice must settle");
  composer.__auraDmEmptySince = Date.now() - 2500;
  assert.equal(inspect(composer, "Haven rose"), "empty");
  panel.innerText += " Check Link Below to Talk with me https://comechat.vip/mex12omi";
  assert.equal(inspect(composer, "Haven rose"), "empty",
    "profile text beside the explicit new-thread notice does not block the composer");
  panel.innerText = "Messages Dahlia Mae Messages and calls are secured with end-to-end encryption.";
  headings = [heading("Dahlia Mae"), heading("Dahlia Mae")];
  buttons = [close, encryptionNotice];
  delete composer.__auraDmEmptySince;
  assert.equal(inspect(composer, "Dahlia Mae"), false,
    "the newer profile-only empty chat must remain settled before it is accepted");
  composer.__auraDmEmptySince = Date.now() - 2500;
  assert.equal(inspect(composer, "Dahlia Mae"), "empty",
    "recognize the exported Facebook layout with two recipient headings and the encryption control");
  headings = [heading("Dahlia Mae")];
  delete composer.__auraDmEmptySince;
  assert.equal(inspect(composer, "Dahlia Mae"), false,
    "the new-thread marker is insufficient without both recipient headings");
  headings = [heading("Dahlia Mae"), heading("Dahlia Mae")];
  buttons = [close];
  assert.equal(inspect(composer, "Dahlia Mae"), false,
    "the new-thread marker is insufficient without the exact encryption control");
  buttons = [close, encryptionNotice];
  rows = [row("Earlier message")];
  assert.equal(inspect(composer, "Dahlia Mae"), "existing",
    "a prior message still blocks sending even when the empty-state markers are present");
  rows = [];
  headings = [];
  buttons = [close];
  panel.innerText =
    "Victoria Quinlan Victoria Quinlan You’re not friends on Facebook. Lives in Saint Petersburg, Florida.";
  delete composer.__auraDmEmptySince;
  assert.equal(inspect(composer, "Victoria Quinlan"), false,
    "the non-friend profile intro must remain settled before it is accepted as an empty chat");
  composer.__auraDmEmptySince = Date.now() - 2500;
  assert.equal(inspect(composer, "Victoria Quinlan"), "empty",
    "recognize the group-member chat's repeated recipient profile card and non-friend intro");
  rows = [row("Earlier message")];
  assert.equal(inspect(composer, "Victoria Quinlan"), "existing",
    "a previous message still takes precedence over the non-friend profile intro");
  rows = [];
  composer.innerText = "Draft not sent";
  delete composer.__auraDmEmptySince;
  assert.equal(inspect(composer, "Victoria Quinlan"), false,
    "a composer containing a draft must not be classified as an empty thread");
  delete composer.innerText;
  console.log("PASS: group-member profile-intro cards identify settled empty chats without overriding history or drafts.");
  rows = [];
  headings = [];
  buttons = [close];
  panel.innerText = "Haven rose 1.3K people follow this Model. When you send a message, Haven rose will see your public info.";
  rows = [row("Previous conversation message")];
  assert.equal(inspect(composer, "Haven rose"), "existing",
    "an actual conversation row still wins over the new-thread notice");
  rows = [];
  rows = [row(
    "Haven rose 1.3K people follow this Model. When you send a message, Haven rose will see your public info.",
    true,
  )];
  composer.__auraDmEmptySince = Date.now() - 2500;
  assert.equal(inspect(composer, "Haven rose"), "empty",
    "a profile-information card inside a generic row does not override the new-thread notice");
  rows = [row("You sent: Hello there")];
  assert.equal(inspect(composer, "Haven rose"), "existing",
    "actual message text in a row still wins over the nearby profile card");
  rows = [row("Model")];
  assert.equal(inspect(composer, "Haven rose"), "existing", "a message row still wins over profile-card text");
  rows = [];
  busy = [close];
  assert.equal(inspect(composer, "Haven rose"), false, "loading history must never pass as empty");
  busy = [];
  otherEditors = [close];
  assert.equal(inspect(composer, "Haven rose"), false, "never inspect a shared multi-chat ancestor");
  globalThis.getComputedStyle = oldStyle;
  console.log("PASS: canonical IDs, account-scoped disk history, corrupt-history fail-closed handling, old text/media and unknown/loading chat guards.");
}
class Node {
  constructor(kind, label = "", children = []) {
    this.kind = kind;
    this.label = label;
    this.children = children;
    this.style = { visibility: "visible", display: "block" };
    for (const child of children) child.parentElement = this;
  }
  getBoundingClientRect() {
    return this.rect ?? { left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 };
  }
  getAttribute(name) {
    if (name === "aria-label") return this.label;
    if (name === "title") return this.title ?? null;
    if (name === "aria-disabled") return this.ariaDisabled ? "true" : null;
    return null;
  }
  contains(node) {
    return this.children.some(child => child === node || child.contains?.(node));
  }
  querySelectorAll(selector) {
    const matches = [];
    for (const node of this.children) {
      if (selector.includes("[role='listitem']")
        ? ["text", "row", "span", "heading", "button"].includes(node.kind)
        : selector.includes("contenteditable") ? node.kind === "editor"
        : selector.includes("h1,") ? node.kind === "heading" || node.kind === "button"
        : selector.includes("a[href]") ? node.kind === "link" || node.kind === "button"
        : selector.includes("button") ? node.kind === "button"
        : false) matches.push(node);
      matches.push(...node.querySelectorAll(selector));
    }
    return matches;
  }
}
{
  const oldStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = node => node.style;
  const messageButton = new Node("button", "Message");
  messageButton.innerText = "Message";
  messageButton.textContent = "Message";
  const followControl = new Node("button", "Follow");
  const addFriendControl = new Node("button", "Add friend");
  const pageComposer = new Node("editor");
  const profileMain = new Node("container", "", [messageButton, followControl, addFriendControl, pageComposer]);
  globalThis.document = {
    querySelector: () => profileMain,
    querySelectorAll: selector => profileMain.querySelectorAll(selector),
  };
  assert.equal(
    findMessageButton(),
    messageButton,
    "select the exact Message button even when a nearby post/comment composer shares its page container",
  );
  profileMain.children = [new Node("button", "Message"), new Node("button", "Message")];
  for (const child of profileMain.children) {
    child.innerText = "Message";
    child.textContent = "Message";
  }
  for (const child of profileMain.children) child.parentElement = profileMain;
  assert.equal(findMessageButton(), false, "do not click when multiple exact Message buttons make the target ambiguous");
  profileMain.children = [new Node("button", "Follow this page")];
  profileMain.children[0].innerText = "Follow this page";
  profileMain.children[0].textContent = "Follow this page";
  profileMain.children[0].parentElement = profileMain;
  assert.equal(findMessageButton(), false, "a control containing the word Message in a longer label is not a match");

  const noMainMessageButton = new Node("button", "Message");
  noMainMessageButton.innerText = "Message";
  noMainMessageButton.textContent = "Message";
  globalThis.document = {
    querySelector: () => null,
    querySelectorAll: selector => selector.includes("button") ? [noMainMessageButton] : [],
  };
  assert.equal(findMessageButton(), noMainMessageButton,
    "find the exact visible Message button when Facebook exposes no main landmark");
  globalThis.document.querySelectorAll = selector =>
    selector.includes("button") ? [
      noMainMessageButton,
      Object.assign(new Node("button", "Message"), { innerText: "Message", textContent: "Message" }),
    ] : [];
  assert.equal(findMessageButton(), false,
    "do not click when multiple exact Message buttons make the target ambiguous");
  globalThis.document = {
    querySelector: () => null,
    querySelectorAll: selector => selector.includes("button")
      ? [Object.assign(new Node("button", "Message"), { innerText: "Message", textContent: "Message" })]
      : [],
  };
  const ariaOnlyMessage = new Node("button", "Message");
  ariaOnlyMessage.innerText = "Contact";
  ariaOnlyMessage.textContent = "Contact";
  ariaOnlyMessage.parentElement = null;
  globalThis.document.querySelectorAll = selector => selector.includes("button") ? [ariaOnlyMessage] : [];
  assert.equal(findMessageButton(), false,
    "ignore buttons whose accessible label says Message but whose visible text is different");
  delete globalThis.document;

  const sendControl = new Node("button", "Send");
  const closeControl = new Node("button", "Close chat");
  const editor = new Node("editor");
  editor.innerText = "Hello there!";
  const sentRow = new Node("row");
  const rowText = new Node("text");
  sentRow.children.push(rowText);
  rowText.parentElement = sentRow;
  const panel = new Node("container", "", [closeControl, editor, sentRow, sendControl]);
  const root = new Node("container", "", [panel]);
  const viewport = { clientWidth: 800, clientHeight: 600 };
  globalThis.document = { documentElement: viewport, querySelectorAll: selector => root.querySelectorAll(selector) };

  assert.equal(inspectSent("Hello there!"), false, "a draft still in the composer is not a sent message");
  editor.innerText = "";
  assert.equal(inspectSent("Hello there!"), false, "an empty composer alone is not delivery proof");
  rowText.innerText = "You sent: Hello there!";
  assert.equal(inspectSent("Hello there!"), true, "confirm the exact text in a rendered conversation row");
  rowText.innerText = "You sent: Something else";
  assert.equal(inspectSent("Hello there!"), false, "a different message is not delivery proof");
  rowText.innerText = "Hello there!";
  rowText.rect = { left: 20, top: 900, right: 320, bottom: 960, width: 300, height: 60 };
  assert.equal(inspectSent("Hello there!"), false, "offscreen content is not visibly rendered");
  rowText.rect = undefined;

  // Facebook markup changes must not stop a delivered message being counted.
  const secondClose = new Node("button", "Close chat");
  secondClose.parentElement = panel;
  panel.children.push(secondClose);
  assert.equal(inspectSent("Hello there!"), true, "exact text in a chat surface survives an unidentifiable panel");
  panel.children.pop();
  assert.equal(inspectSent("Hello there!"), true, "the identified panel still confirms the send");

  // The same text on the page behind the chat is never proof of a send.
  const pageText = new Node("text");
  pageText.innerText = "Hello there!";
  const pageRoot = new Node("container", "", [new Node("container", "", [pageText])]);
  globalThis.document = { documentElement: viewport, querySelectorAll: selector => pageRoot.querySelectorAll(selector) };
  assert.equal(inspectSent("Hello there!"), false, "text outside a chat surface is never proof of a send");

  globalThis.document = { documentElement: viewport, querySelectorAll: selector => root.querySelectorAll(selector) };
  const clicks = [];
  sendControl.click = () => clicks.push("send");
  editor.innerText = "Hello there!";
  assert.equal(clickSend("Hello there!"), true, "a draft still in its composer is submitted again");
  assert.deepEqual(clicks, ["send"], "click the conversation's own Send control once");
  editor.innerText = "";
  assert.equal(clickSend("Hello there!"), false, "never click Send when no composer holds the message");
  assert.deepEqual(clicks, ["send"], "do not click Send a second time without a live draft");

  editor.innerText = "Hello there!";
  const diagnostics = diagnoseSend("Hello there!");
  assert.equal(diagnostics.visibleComposers, 1, "diagnostics report the live composer count");
  assert.deepEqual(diagnostics.composerTexts, ["Hello there!"], "diagnostics report the draft still in the composer");
  assert.equal(diagnostics.identifiedPanels, 1, "diagnostics report whether the chat panel could be identified");
  assert(diagnostics.containsMatches >= 1, "diagnostics report whether the message text is rendered at all");

  // These functions are serialised into the Facebook page by Puppeteer, so each
  // one must be self-contained and must not close over module scope.
  for (const [label, fn, arg] of [
    ["send confirmation", inspectSent, "Hello there!"],
    ["Send re-click", clickSend, "Hello there!"],
    ["send diagnostics", diagnoseSend, "Hello there!"],
  ]) {
    const detached = new Function(`return (${fn.toString()})`)();
    assert.doesNotThrow(() => detached(arg), `${label} must be self-contained for the browser`);
  }

  globalThis.document = undefined;
  globalThis.getComputedStyle = oldStyle;
  console.log("PASS: send confirmation works from the live document, closing each chat's own control and reporting what the page looked like when it cannot confirm.");
}
const photoUrl = "https://images.example.test/personal-picture.jpg";
const internationalNames = JSON.parse(await fs.readFile(
  new URL("../src/instagram/data/internationalGivenNames/names.json", import.meta.url), "utf8",
));
assert(internationalNames.female.length >= 16_000);
assert(internationalNames.maleOrAmbiguous.length >= 26_000);
for (const name of [
  "Sarita", "Sarita Bb", "Saritabb", "Eulália", "Agnieszka", "Ayşe",
  "Zofia", "Saoirse", "Siobhán", "Graciela", "Eunice", "Francine",
  "Soraya", "Ainhoa", "Özlem", "Özge", "Isidora", "Nadine", "Fleur", "Belén",
]) {
  assert.equal(reject({ name, photoUrl }), null, `international name: ${name}`);
  assert(reject({ name }), `international name still needs a photo: ${name}`);
}
for (const name of ["Kazimierz", "Toshihiro", "Abdulrahman", "Bartosz", "Svetozar",
  "LinaToshihiro", "SaritaShop", "Saritabb12", "Unknownusername", "banana"]) {
  assert(reject({ name, photoUrl }), `broader data must not weaken guards: ${name}`);
}
console.log(`PASS: ${internationalNames.female.length} international female-labelled entries and ${internationalNames.maleOrAmbiguous.length} male/ambiguous entries; Sarita and cross-language regressions passed.`);
for (const name of ["Haven rose", "Alice", "Luna Zamorano", "Luna", "Bambi", "Anya Sweete", "María García", "Anne-Marie Smith", "عائشة حسن", "Анна Иванова"]) {
  // The Arabic surname حسن is also a known male name and must fail the user's
  // any-name-token rule, even when it can legitimately be someone's surname.
  if (name === "عائشة حسن") { assert(reject({ name, photoUrl })); continue; }
  assert.equal(reject({ name, photoUrl }), null, name);
}
for (const name of [
  "Sebastián", "SEBASTIAN", "Sébastien", "Pretty Girls Around The World",
  "Sonorense sierreño", "Nibabi Mo’s", "Mécanique", "Maria John",
  "Maria Unknown Third", "Alice123", "Alice 💗", "Unknownname Smith",
  "محمد", "Иван", "Andrea Rossi", "Jean Martin",
]) assert(reject({ name, photoUrl }), name);
for (const picture of [undefined, "", "https://example.test/default-avatar.png",
  "https://www.facebook.com/rsrc.php/default.jpg", "data:image/png;base64,AAA"]) {
  assert(reject({ name: "Haven rose", photoUrl: picture }), `missing/default picture: ${picture}`);
}
for (const name of [
  "KELLIHATYOFF", "kellinyattof", "LinaVale", "linavale", "Bellapetricia",
  "Anaispiesdecanela", "lovelyemily", "Gabriella", "Christina", "Eva", "Lina.Vale",
]) {
  assert.equal(reject({ name, photoUrl }), null, `allowed name/username: ${name}`);
  assert(reject({ name }), `username still needs a picture: ${name}`);
}
for (const name of [
  "L1NAVAL3", "KE11I", "Kelli123", "Lina_Vale", "Kelli💗",
  "banana", "Unknownusername", "LinaSebastian", "SebastianLina",
  "Mariano", "Julien", "MariaOfficial", "KelliShop", "Bellaboutique", "Modellero",
  "Unknown Lina", "Unknown Kelli", "Kellihat Yoff", "Lina Vale Extra",
]) assert(reject({ name, photoUrl }), `rejected username: ${name}`);
console.log("PASS: joined names and letters-only female-name usernames; digits, symbols, business fragments, known male names and missing photos remain blocked.");
for (const name of [
  "Lívia Monteiro", "Nicole Misfit", "Alkaline Atropos", "Laura.Flores",
  "miss belcalis", "MISS BELCALIS", "Miss. Belcalis", "Miss Laura Flores",
]) {
  assert.equal(reject({ name, photoUrl }), null, `user-confirmed profile format: ${name}`);
  assert(reject({ name }), `confirmed profile still requires a photo: ${name}`);
}
for (const name of [
  "Miss", "Miss John", "Miss Sebastián", "Miss Belcalis123", "Miss Beauty Studio",
  "Miss Belcalis Shop", "Miss Laura Flores Extra", "Laura..Flores", ".Laura",
  "Laura.", "Laura.Flores.Extra", "Laura.John", "L4ura.Flores", "Atech.Dev",
]) assert(reject({ name, photoUrl }), `title/dot handling must not bypass guards: ${name}`);
console.log("PASS: all five accepted screenshot targets, Miss titles and dotted names; photo, male-name, numeric, business and name-count guards preserved.");
for (const name of [
  "Luna Zamorano", "Bambi", "Anya Sweete", "Freya", "Poppy", "Elsie", "Bonnie",
  "Alessandra", "Chiara", "Vittoria", "Alejandra", "Ximena", "Rocío",
  "Luana", "Fernanda", "Darya", "Ksenia", "Amira", "Zainab", "Priya",
  "Deepika", "Anushka", "Chioma", "Wanjiku", "Aiko", "Keiko",
]) {
  // Amira was not covered by the original small list either.
  assert.equal(reject({ name, photoUrl }), null, `broader female-name coverage: ${name}`);
  assert(reject({ name }), `broader names still require a picture: ${name}`);
}
for (const name of ["Luna Beauty Studio", "BambiShop", "Bambi123", "Florin", "Florian", "Sebastián"]) {
  assert(reject({ name, photoUrl }), `coverage must not weaken exclusions: ${name}`);
}
console.log("PASS: Luna, Bambi and Anya plus broader international female-name coverage; picture and male/business exclusions preserved.");
console.log("PASS: strict positive-name match, one/two name parts, male/ambiguous and unknown-name rejection, multilingual names and required non-placeholder photo.");

globalThis.getComputedStyle = node => node.style;
{
  const { findGoogleChromeDmComposer: findComposer } = composerModule;
  const editor = new Node("editor");
  editor.label = "Aa";
  const close = new Node("button", "Close chat");
  const heading = new Node("heading", "Haven rose");
  const chat = new Node("container", "Haven rose\nYou sent: Hello\nAa", [heading, close, editor]);
  globalThis.document = { querySelectorAll: selector => chat.querySelectorAll(selector) };
  assert.equal(findComposer("Haven rose"), editor,
    "find recipient chat by heading even when composer has no Write to label");
  assert.equal(findComposer("Someone else"), false, "never reuse a different recipient's composer");
  const secondEditor = new Node("editor");
  const otherHeading = new Node("heading", "Haven rose");
  const otherChat = new Node("container", "Haven rose", [otherHeading, new Node("button", "Close chat"), secondEditor]);
  const root = new Node("container", "", [chat, otherChat]);
  globalThis.document = { querySelectorAll: selector => root.querySelectorAll(selector) };
  assert.equal(findComposer("Haven rose"), false, "two matching chats are ambiguous");
  const oldDocument = globalThis.document;
  globalThis.document = oldDocument;
  console.log("PASS: composer matched by exact conversation header when Facebook omits the recipient-specific input label; wrong and ambiguous chats rejected.");
}
{
  const oldDocument = globalThis.document;
  const editor = {
    tagName: "DIV", style: { visibility: "visible", display: "block" },
    getBoundingClientRect: () => ({ width: 20, height: 20 }),
    getAttribute: name => name === "role" ? "textbox"
      : name === "aria-label" ? "Write to Haven rose" : null,
    matches: selector => selector.includes("[contenteditable='true'][role='textbox']"),
  };
  const close = {
    innerText: "", style: { visibility: "visible", display: "block" },
    getBoundingClientRect: () => ({ width: 20, height: 20 }),
    getAttribute: name => name === "aria-label" ? "Close chat" : null,
  };
  const heading = {
    innerText: "Haven rose", textContent: "Haven rose",
    style: { visibility: "visible", display: "block" },
    getBoundingClientRect: () => ({ width: 20, height: 20 }),
    getAttribute: () => null,
  };
  globalThis.document = {
    location: { pathname: "/profile.php" },
    querySelectorAll: selector => selector.startsWith("[contenteditable")
      ? [editor] : selector === "button,[role='button']" ? [close] : [heading],
  };
  assert.deepEqual(diagnoseComposer("Haven rose"), {
    path: "/profile.php", visibleEditors: 1, supportedEditors: 1,
    recipientLabelEditors: 1, visibleCloseControls: 1, recipientHeaderMatched: true,
  }, "diagnostics expose readiness signals without returning profile or message text");
  globalThis.document = oldDocument;
  console.log("PASS: composer diagnostics report only selector counts and recipient-match booleans.");
}
{
  const oldDocument = globalThis.document;
  const editor = new Node("editor");
  editor.getAttribute = name => name === "role" ? "textbox" : null;
  const close = new Node("button", "Close chat");
  const heading = new Node("heading", "Ele Meko");
  const chat = new Node("container", "", [heading, close, editor]);
  chat.innerText = [
    "Ele Meko",
    "1.3K people follow this",
    "Check Link Below to Talk with me",
    "https://comechat.vip/mex12omi",
    "When you send a message, Ele Meko will see your public info.",
    "Aa",
  ].join("\n");
  editor.__auraDmEmptySince = Date.now() - 3_000;
  globalThis.document = { querySelectorAll: selector => chat.querySelectorAll(selector) };
  assert.equal(historyModule.inspectGoogleChromeDmHistory(editor, "Ele Meko"), "empty",
    "the explicit new-chat notice stays authoritative when unrelated profile details share the panel");
  chat.innerText = "Maria Rodriguez Maria can't access this chat yet. You'll be able to send messages when Maria next logs into Messenger.";
  assert.equal(historyModule.inspectGoogleChromeDmHistory(editor, "Maria Rodriguez"), "inaccessible",
    "recognize Facebook's chat-unavailable notice separately from an empty conversation");
  const notice = new Node("text", "Maria can't access this chat yet. You'll be able to send messages when Maria next logs into Messenger.");
  notice.innerText = notice.label;
  const unavailablePanel = new Node("container", "", [new Node("button", "Close chat"), notice]);
  unavailablePanel.innerText = "Maria Rodriguez Maria can't access this chat yet. You'll be able to send messages when Maria next logs into Messenger.";
  globalThis.document = { querySelectorAll: selector => selector === "body *" ? [notice] : [] };
  assert.equal(historyModule.findGoogleChromeDmUnavailableChat("Maria Rodriguez"), true,
    "detect the unavailable notice even when Facebook does not render a composer");
  globalThis.document = oldDocument;
  console.log("PASS: Messenger's empty-chat notice and inaccessible-chat notice are distinguished.");
}
{
  const oldDocument = globalThis.document;
  const oldGetComputedStyle = globalThis.getComputedStyle;
  const makeButton = (label, backgroundColor) => ({
    innerText: label,
    textContent: label,
    style: { visibility: "visible", display: "block", backgroundColor },
    getBoundingClientRect: () => ({ width: 60, height: 24 }),
    getAttribute: name => name === "aria-label" ? label : null,
    querySelectorAll: () => [],
    parentElement: null,
  });
  const messageButton = makeButton("Message", "rgb(240, 242, 245)");
  const followButton = makeButton("Follow", "rgb(8, 102, 255)");
  const addFriendButton = makeButton("Add friend", "rgb(8, 102, 255)");
  let profileButtons = [messageButton, followButton, addFriendButton];
  const main = {
    innerText: "LinaVale 9 followers 10 following Digital creator",
    contains: node => profileButtons.includes(node),
    querySelectorAll: selector => selector.includes("contenteditable") ? [] : profileButtons,
  };
  messageButton.parentElement = main;
  followButton.parentElement = main;
  addFriendButton.parentElement = main;
  globalThis.document = {
    querySelector: () => main,
    querySelectorAll: () => [messageButton, followButton, addFriendButton],
  };
  globalThis.getComputedStyle = element => element.style;
  assert.equal(findMessageButton(), messageButton,
    "select a grey Message button instead of the blue Follow and Add friend buttons");
  const duplicateMessageButton = makeButton("Message", "rgb(8, 102, 255)");
  duplicateMessageButton.parentElement = main;
  profileButtons = [messageButton, duplicateMessageButton, followButton, addFriendButton];
  globalThis.document.querySelectorAll = selector =>
    selector.includes("contenteditable") ? [] : profileButtons;
  assert.equal(findMessageButton(), false, "two exact Message buttons in the profile are ambiguous");
  profileButtons = [followButton, addFriendButton];
  globalThis.document.querySelectorAll = selector =>
    selector.includes("contenteditable") ? [] : profileButtons;
  assert.equal(findMessageButton(), false, "blue Follow/Add friend actions are never treated as Message");
  globalThis.getComputedStyle = oldGetComputedStyle;
  globalThis.document = oldDocument;
  console.log("PASS: Facebook profile actions require one exact visible Message button.");
}
{
  const labelled = text => ({ innerText: text, textContent: text, getAttribute: () => null });
  for (const text of ["Sign up", "Sign Up", "Log in", "Register", "Join Facebook", "Create new account"]) {
    assert.equal(isSignupControl(labelled(text)), true, `${text} is a Sign up / Log in control`);
  }
  for (const text of ["Message", "Follow", "Search", "Send", "See all"]) {
    assert.equal(isSignupControl(labelled(text)), false, `${text} is not a Sign up control`);
  }
  assert.equal(isSignupControl({ innerText: "", getAttribute: name => name === "aria-label" ? "Sign up" : null }), true,
    "the aria-label alone identifies a Sign up control");
  assert.equal(isSignupControl(null), false, "a missing control is never treated as Sign up");
  console.log("PASS: the blue primary control is rejected only when it is a Sign up / Log in control.");
}
{
  const labelled = text => ({ innerText: text, textContent: text, getAttribute: () => null });
  for (const text of ["WhatsApp", "Whatsapp", "Whats App", "Send WhatsApp message", "Message on WhatsApp", "Chat on WhatsApp"]) {
    assert.equal(isWhatsappControl(labelled(text)), true, `${text} is a WhatsApp control`);
  }
  for (const text of ["Message", "Follow", "Sign up", "WhatsApp about", "See all"]) {
    assert.equal(isWhatsappControl(labelled(text)), false, `${text} is not a WhatsApp control`);
  }
  assert.equal(isWhatsappControl({ innerText: "", getAttribute: name => name === "aria-label" ? "WhatsApp" : null }), true,
    "the aria-label alone identifies a WhatsApp control");
  assert.equal(isWhatsappControl(null), false, "a missing control is never treated as WhatsApp");
  console.log("PASS: the blue primary control is recognised as WhatsApp so that user can be skipped.");
}
{
  const oldDocument = globalThis.document;
  const makePanel = () => {
    const composer = new Node("editor");
    const close = new Node("button", "Close chat");
    const minimize = new Node("button", "Minimize chat");
    const panel = new Node("container", "", [minimize, close, composer]);
    return { composer, close, minimize, panel };
  };
  const first = makePanel();
  const second = makePanel();
  const root = new Node("container", "", [first.panel, second.panel]);
  globalThis.document = { querySelectorAll: selector => root.querySelectorAll(selector) };
  const clicked = [];
  first.close.click = () => { clicked.push("first"); first.composer.style.display = "none"; };
  second.close.click = () => { clicked.push("second"); second.composer.style.display = "none"; };
  first.minimize.click = () => clicked.push("minimize");
  second.minimize.click = () => clicked.push("minimize");
  assert.deepEqual(closeChats(), { clicked: 2, remaining: 0, closeLabels: [] },
    "close every open chat window, not just one");
  assert.deepEqual(clicked, ["first", "second"], "click each chat's own Close control and never Minimize");

  const sharedEditor = new Node("editor");
  const sharedClose = new Node("button", "Close chat");
  const shared = new Node("container", "", [sharedClose, sharedEditor, new Node("editor")]);
  globalThis.document = { querySelectorAll: selector => shared.querySelectorAll(selector) };
  sharedClose.click = () => clicked.push("shared");
  const ambiguous = closeChats();
  assert.equal(ambiguous.clicked, 0, "never close through a container that holds another chat");
  assert.equal(ambiguous.remaining, 2, "leave both chats open when the panel cannot be isolated");

  // A Page chat panel labels its ✕ "Hide chat"; that still closes the window.
  const hideControl = new Node("button", "Hide chat");
  const hideComposer = new Node("editor");
  const hidePanel = new Node("container", "", [new Node("button", "Minimize"), hideControl, hideComposer]);
  hideControl.click = () => { hideComposer.style.display = "none"; };
  globalThis.document = { querySelectorAll: selector => hidePanel.querySelectorAll(selector) };
  const hiddenChat = closeChats();
  assert.equal(hiddenChat.clicked, 1, "a Page panel's Hide chat control closes the chat window");
  assert.equal(hiddenChat.remaining, 0);

  // A panel whose control cannot be identified must stay open and say what it
  // offered, so the log can explain a chat that remains docked.
  const oddComposer = new Node("editor");
  const oddPanel = new Node("container", "", [new Node("button", "Dismiss panel"), oddComposer]);
  globalThis.document = { querySelectorAll: selector => oddPanel.querySelectorAll(selector) };
  const oddChat = closeChats();
  assert.equal(oddChat.clicked, 0, "an unrecognised control never closes a chat window");
  assert.equal(oddChat.remaining, 1, "the panel is left open when no Close control is identifiable");
  assert.deepEqual(oddChat.closeLabels, ["Dismiss panel"],
    "report what the open panel offered instead of a recognisable Close control");
  globalThis.document = oldDocument;
  console.log("PASS: every open chat window is closed after a message, and ambiguous panels are left alone.");
}

for (const label of ["Send", "Press Enter to send", "Send message", "Send (Enter)"]) {
  const editor = new Node("editor");
  const send = new Node("button", label);
  const close = new Node("button", "Close chat");
  const panel = new Node("container", "", [close, new Node("container", "", [editor, send])]);
  assert.equal(find(editor, "send"), send, label);
  assert.equal(find(editor, "close"), close);
  send.ariaDisabled = true;
  assert.equal(find(editor, "send"), null, "disabled Send is rejected");
  send.ariaDisabled = false;
  send.style.visibility = "hidden";
  assert.equal(find(editor, "send"), null, "hidden Send is rejected");
}
{
  const editor = new Node("editor");
  new Node("container", "", [editor, new Node("button", "Send"), new Node("button", "Press Enter to send")]);
  assert.equal(find(editor, "send"), null, "ambiguous Send is rejected");
}
{
  const editor = new Node("editor");
  const ownPanel = new Node("container", "", [editor]);
  const otherEditor = new Node("editor");
  const otherPanel = new Node("container", "", [
    otherEditor, new Node("button", "Send"), new Node("button", "Close chat"),
  ]);
  new Node("container", "", [ownPanel, otherPanel, new Node("button", "Close")]);
  assert.equal(find(editor, "send"), null, "never borrows another chat's Send");
  assert.equal(find(editor, "close"), null, "never borrows another chat's Close");
}
{
  const editor = new Node("editor");
  new Node("container", "", [editor, new Node("button", "Send a photo"), new Node("button", "Close")]);
  assert.equal(find(editor, "send"), null, "attachment send is not message Send");
  assert.equal(find(editor, "close"), null, "generic page Close is rejected");
}
console.log("PASS: Facebook Send-label variants, matching chat Close, disabled/hidden controls, ambiguity and cross-chat isolation.");

// Execute the production dispatcher with browser-boundary stubs. No real account,
// network request or message is used by this regression.
const browserSource = await fs.readFile(new URL("../src/instagram/browserSession.ts", import.meta.url), "utf8");
const googleChromeControllerSource = await fs.readFile(
  new URL("../../dannys-bot/src/components/GoogleChromeController.tsx", import.meta.url),
  "utf8",
);
const instagramRoutesSource = await fs.readFile(
  new URL("../src/routes/instagram.ts", import.meta.url),
  "utf8",
);
assert.match(browserSource, /Google Chrome is still starting; a second browser window was not opened/);
assert.match(browserSource, /Google Chrome startup was cancelled by Stop/);
assert.match(browserSource, /blocked a duplicate browser launch/);
assert.match(googleChromeControllerSource, /onClick=\{\(\) => void stop\(\)\}/);
assert.doesNotMatch(googleChromeControllerSource, /disabled=\{!running && !nextRunAt\}/);
assert.match(googleChromeControllerSource, /send-dms\/status/);
assert.match(googleChromeControllerSource, /setServerRunActive\(result\.active\)/);
assert.match(instagramRoutesSource, /send-dms\/status/);
assert.match(instagramRoutesSource, /const active = isGoogleChromeDmRunActive\(profileId\)/);
assert.match(instagramRoutesSource, /active,/);
assert.match(browserSource, /export function isGoogleChromeDmRunActive\(profileId: number\)/);
assert.match(browserSource, /if \(current !== session \|\| current\.ws\) return;/,
  "an old detached WebSocket timer cannot close a replacement Chrome session");
assert.match(browserSource, /if \(sessions\.get\(profileId\) === s\) sessions\.delete\(profileId\);/,
  "a slow close operation cannot remove a newer Chrome session from the session map");
assert.match(browserSource, /sessions\.delete\(profileId\);\s+\/\/ This browser is already disconnected[\s\S]*?void existing\.browser\.close\(\)\.catch\(\(\) => \{\}\);/,
  "stale-session cleanup does not yield before claiming the Chrome launch lock");
console.log("PASS: Google Chrome controls restore active state from the server after remounts.");
const collectStart = browserSource.indexOf("const collectEligibleProfiles = async () => session.page.evaluate");
const collectEnd = browserSource.indexOf("\n    const collectGroupMembers = async () =>", collectStart);
assert(collectStart > 0 && collectEnd > collectStart);
const visibleNode = {
  style: { visibility: "visible", display: "block" },
  getBoundingClientRect: () => ({ width: 50, height: 50, left: 0, top: 0, right: 50, bottom: 50 }),
};
const picture = {
  ...visibleNode, tagName: "IMG", complete: true, naturalWidth: 50, currentSrc: photoUrl,
  getAttribute: () => null,
};
const svgPicture = {
  ...visibleNode, tagName: "image",
  getAttribute: name => name === "xlink:href" ? "https://images.example.test/sebastian.jpg" : null,
};
const anchor = (id, name, images = []) => ({
  ...visibleNode, href: `https://www.facebook.com/profile.php?id=${id}`, innerText: name,
  getAttribute: () => null,
  querySelectorAll: selector => selector === "img" ? images.filter(image => image.tagName === "IMG") : images,
});
const anchors = [
  anchor("123", "Haven rose"), anchor("123", "", [picture]),
  anchor("456", "Sebastián", [svgPicture]), anchor("789", "Alice Smith"),
];
const section = { querySelectorAll: () => anchors };
const heading = { ...visibleNode, innerText: "Followers", parentElement: section, querySelectorAll: () => [] };
globalThis.document = {
  location: { href: "https://www.facebook.com/test/followers" },
  querySelector: () => ({ querySelectorAll: () => [heading] }),
};
const collectorCode = await transform(
  "const session = { page: { evaluate: fn => fn() } }; export " + browserSource.slice(collectStart, collectEnd),
  { loader: "ts", format: "esm" },
);
const { collectEligibleProfiles } = await import(`data:text/javascript;base64,${Buffer.from(collectorCode.code).toString("base64")}`);
const collected = await collectEligibleProfiles();
assert.equal(collected.find(candidate => candidate.name === "Haven rose").photoUrl, photoUrl);
assert.equal(collected.find(candidate => candidate.name === "Sebastián").photoUrl, "https://images.example.test/sebastian.jpg");
assert.equal(collected.find(candidate => candidate.name === "Alice Smith").photoUrl, undefined);
picture.complete = false;
const collectingWithLoadingPhoto = await collectEligibleProfiles();
assert.equal(collectingWithLoadingPhoto.length, 3, "keep readable follower names while an avatar is still loading");
assert.equal(
  collectingWithLoadingPhoto.find(candidate => candidate.name === "Haven rose").photoPending,
  true,
  "identify which user's photo is still loading so the name filter can report the exact reason",
);
picture.complete = true;
globalThis.document.querySelector = () => ({ querySelectorAll: selector => selector === "span" ? [heading] : [] });
assert.equal((await collectEligibleProfiles()).length, 3, "a span-based Followers label remains scoped to the same follower list");
delete globalThis.document;
console.log("PASS: production follower collector pairs HTML/SVG photos by exact profile ID, never borrows a neighbour's image, and excludes unloaded pictures.");
const start = browserSource.indexOf("export async function runGoogleChromeDm(");
const end = browserSource.indexOf("// ── Send a DM through the live browser session", start);
assert(start >= 0 && end > start);
assert.match(browserSource, /--disable-backgrounding-occluded-windows/);
assert.match(browserSource, /--disable-features=CalculateNativeWinOcclusion/);
assert.match(browserSource, /if \(isStandaloneGoogleChrome\)\s*\{\s*await installGoogleChromeDmBackgroundVisibility\(page, profileId\);/);
assert.match(browserSource, /await installGoogleChromeDmBackgroundVisibility\(session\.page, profileId\);/);
assert.match(browserSource, /await installGoogleChromeDmBackgroundVisibility\(workTab, profileId\);/);
assert.doesNotMatch(browserSource.slice(start, end), /\.screenshot\s*\(/,
  "the Send DMs flow must not require a foreground compositor screenshot");
assert.match(googleChromeControllerSource, /disabled=\{!runStatusLoaded \|\| chromeRunActive \|\| hasScheduledRun \|\| !isDesktopApp\}/,
  "Play stays disabled while a run or repeated schedule is active");
assert.match(googleChromeControllerSource, /disabled=\{!runStatusLoaded \|\| \(!chromeRunActive && !hasScheduledRun\)\}/,
  "Stop is disabled when no run or scheduled run is active");
assert.match(googleChromeControllerSource, /Next run scheduled for .*Press Stop to cancel/s,
  "the user can see that the next scheduled batch is pending");
assert.match(googleChromeControllerSource, /button-export-google-chrome-debug-log/,
  "the debug dialog exposes a downloadable log");
assert.doesNotMatch(googleChromeControllerSource, /reset\s*:\s*true|writeDebugLog\([^;]*,\s*true\)/,
  "starting a run must not clear previous debug history");
assert.doesNotMatch(googleChromeControllerSource, /clear.*debug|clear.*log/i,
  "the Google Chrome debug history has no automatic clear action");
assert.doesNotMatch(googleChromeControllerSource, /scrollTop\s*=\s*element\.scrollHeight/,
  "new log entries must not override the user's scroll position");
const events = [];
const editor = new Node("editor");
editor.isConnected = true;
editor.innerText = "";
editor.click = async () => events.push("composer");
editor.type = async text => { editor.innerText = text; };
let messageRendered = true;
let renderMessageOnSend = true;
let sentMessageText = "";
const sentRecipientIds = [];
let failComposerEvaluateHandle = false;
const pageListeners = new Map();
const emitPageEvent = (event, ...args) => {
  for (const listener of pageListeners.get(event) ?? []) listener(...args);
};
const sendScrollPasses = [];
const send = new Node("button", "Press Enter to send");
let swallowedFirstSend = false;
let stopDuringSendConfirmation = false;
send.click = async () => {
  events.push("send");
  sendScrollPasses.push(scrollPasses);
  if (stopDuringSendConfirmation) {
    stopDuringSendConfirmation = false;
    const activeRun = globalThis.__chromeDmFixture?.activeRuns?.get(10_000_000);
    if (activeRun) activeRun.stopped = true;
  }
  if (swallowedFirstSend) {
    swallowedFirstSend = false;
    return;
  }
  sentMessageText = editor.innerText;
  lastSentRecipientId = new URL(location).searchParams.get("id") ?? "";
  sentRecipientIds.push(lastSentRecipientId);
  editor.innerText = "";
  messageRendered = renderMessageOnSend;
};
const close = new Node("button", "Close chat");
close.click = async () => { events.push("close"); editor.isConnected = false; };
new Node("container", "", [close, new Node("container", "", [editor, send])]);
const wrap = value => ({
  asElement: () => value && typeof value === "object" ? {
    ...value,
    click: () => value.click(),
    type: text => value.type(text),
    evaluate: async fn => fn(value),
    evaluateHandle: async (fn, ...args) => {
      if (failComposerEvaluateHandle && value === editor && location.includes("id=620")) {
        throw new Error("Runtime.callFunctionOn timed out");
      }
      return wrap(fn(value, ...args));
    },
  } : null,
  jsonValue: async () => value,
  dispose: async () => {},
});
let detachNextMessageClick = false;
let notClickableNextMessageClick = false;
let delayedMessageButtonWaits = 0;
let messageButtonAvailableAfterTimeouts = 0;
// Profile IDs whose blue primary control is a Sign up / Log in control instead
// of Facebook's Message button.
const signupOnlyProfileIds = [];
// Profiles whose Message control never resolves, and profiles whose live page
// diagnostics report a blue Sign up / Log in control.
const messageButtonMissingProfileIds = [];
const signupControlVisibleProfileIds = [];
// Profile IDs whose blue primary control is WhatsApp instead of Message, and
// profiles whose live page diagnostics report a blue WhatsApp control.
const whatsappOnlyProfileIds = [];
const whatsappControlVisibleProfileIds = [];
const signupControlVisibleFor = () => signupControlVisibleProfileIds.some(id => location.includes(`id=${id}`));
const whatsappControlVisibleFor = () => whatsappControlVisibleProfileIds.some(id => location.includes(`id=${id}`));
const messageButtonLabel = () => whatsappOnlyProfileIds.some(id => location.includes(`id=${id}`))
  ? "WhatsApp"
  : signupOnlyProfileIds.some(id => location.includes(`id=${id}`))
  ? "Sign up"
  : "Message";
const composerWaitTimeouts = [];
const message = {
  getAttribute: name => name === "aria-label" ? messageButtonLabel() : null,
  click: async () => {
  if (notClickableNextMessageClick) {
    notClickableNextMessageClick = false;
    events.push("message-not-clickable");
    throw new Error("Node is either not clickable or not an Element");
  }
  if (detachNextMessageClick) {
    detachNextMessageClick = false;
    events.push("message-detached");
    throw new Error("Node is detached from document");
  }
  events.push("message");
  editor.isConnected = true;
  const request = {
    url: () => "https://www.facebook.com/api/graphql",
    method: () => "POST",
    resourceType: () => "xhr",
  };
  emitPageEvent("request", request);
  emitPageEvent("response", { request: () => request, status: () => 200 });
  emitPageEvent("requestfinished", request);
} };
let waits = 0;
let location = "";
let followersLocation = "";
let latestCandidates = [];
let viewportScreenshotCount = 0;
let chatScreenshotCount = 0;
let followersReturnCount = 0;
let backLocationOverride = "";
let lastSentRecipientId = "";
let scrollPasses = 0;
let scrollPages = [];
const scrollLocations = [];
let consecutiveEmptyScrolls = 0;
let historyVerdict = "empty";
let sourcePopupOpen = false;
let sourcePopupCloseCount = 0;
let unavailableNoticeProfileIds = [];
let composerUnavailableProfileIds = [];
let screenshotHistoryOverride = "";
let screenshotOcrUnavailable = false;
let hideSentTextInScreenshot = false;
let senderId = "42";
let facebookCookieMissing = false;
let collectFixture = null;
let fixtureCandidates = [
  { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
  { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
];
latestCandidates = fixtureCandidates;
// Each selected profile is worked in its own tab, so the fixture models real tabs:
// the Followers tab keeps its URL for the whole run while a profile tab navigates.
// followersTabNavigations records what the Followers tab itself was sent to, which
// proves the run never re-navigates it (and so never loses its scroll position).
const followersTabNavigations = [];
const profileTabNavigations = [];
const profileNavigationRedirects = new Map();
// Each tab tracks its own URL, and `location` mirrors whichever tab navigated last
// so the recipient/verdict helpers see the page the run is actually working on.
let followersTabLocation = "";
let workTabLocation = "";
const gotoImpl = async url => {
  location = url;
  if (!url.includes("sk=followers")) lastSentRecipientId = "";
  if (url.includes("sk=followers")) followersLocation = url;
  events.push("navigate");
};
const page = {
  metrics: async () => ({
    TaskDuration: 2, ScriptDuration: 1, LayoutDuration: 0.1,
    RecalcStyleDuration: 0.1, JSHeapUsedSize: 20 * 1024 * 1024, Nodes: 100, Frames: 1,
  }),
  on: (event, listener) => {
    const listeners = pageListeners.get(event) ?? new Set();
    listeners.add(listener);
    pageListeners.set(event, listeners);
  },
  once: (event, listener) => {
    const wrapped = (...args) => {
      pageListeners.get(event)?.delete(wrapped);
      listener(...args);
    };
    const listeners = pageListeners.get(event) ?? new Set();
    listeners.add(wrapped);
    pageListeners.set(event, listeners);
  },
  off: (event, listener) => pageListeners.get(event)?.delete(listener),
  cookies: async () => facebookCookieMissing ? [] : [{ name: "c_user", value: senderId }],
  goto: async url => { followersTabLocation = url; followersTabNavigations.push(url); return gotoImpl(url); },
  goBack: async () => {
    location = backLocationOverride || followersLocation;
    followersTabLocation = location;
    backLocationOverride = "";
    followersReturnCount++;
  },
  url: () => followersTabLocation,
  isClosed: () => false,
  close: async () => {},
  setUserAgent: async () => {},
  setViewport: async () => {},
  evaluateOnNewDocument: async () => {},
  screenshot: async options => {
    if (options?.clip) chatScreenshotCount++;
    else viewportScreenshotCount++;
    return Buffer.from(options?.clip ? "chat-screenshot" : "viewport-screenshot");
  },
  evaluate: async function(fn, ...args) {
    const evaluatePageUrl = typeof this?.url === "function" ? this.url() : page.url();
    const text = fn.toString();
    if (text.includes("__chromeDmFixture.scroll(")) return globalThis.__chromeDmFixture.scroll(evaluatePageUrl);
    if (fn === globalThis.__chromeDmFixture.closeChats) return globalThis.__chromeDmFixture.closeChatsRun(evaluatePageUrl);
    if (fn === globalThis.__chromeDmFixture.sentModule.inspectGoogleChromeDmSentMessage) {
      if (events[events.length - 1] !== "render") events.push("render");
      return messageRendered && editor.innerText === "";
    }
    if (fn === globalThis.__chromeDmFixture.diagnoseMessageTarget) {
      return {
        readyState: "complete", hasMain: true, visibleControls: 3, blueControls: 1,
        blueLabels: signupControlVisibleFor() ? ["Sign up"] : whatsappControlVisibleFor() ? ["WhatsApp"] : ["Message"], blueInMain: false,
        messageControlVisible: !signupControlVisibleFor() && !whatsappControlVisibleFor(),
        exactMessageButtons: !signupControlVisibleFor() && !whatsappControlVisibleFor() ? 1 : 0,
        whatsappControlVisible: whatsappControlVisibleFor(), signupControlVisible: signupControlVisibleFor(),
      };
    }
    if (fn === globalThis.__chromeDmFixture.historyModule.findGoogleChromeDmUnavailableChat) {
      return unavailableNoticeProfileIds.some(id => location.includes(`id=${id}`));
    }
    if (fn === globalThis.__chromeDmFixture.captureFollowersScroll) return captureFollowersPositionFixture();
    if (fn === globalThis.__chromeDmFixture.restoreFollowersScroll) return restoreFollowersPositionFixture();
    if (fn === globalThis.__chromeDmFixture.sentModule.clickGoogleChromeDmSend) return clickSendFixture();
    if (fn === globalThis.__chromeDmFixture.sentModule.diagnoseGoogleChromeDmSendState) return sendDiagnosticsFixture(args[0]);
    if (text.includes("closePattern") && text.includes("editorSelector")) {
      return { x: 0, y: 0, width: 320, height: 500 };
    }
    if (text.includes("requestAnimationFrame")) return;
    if (text.includes("visibleEditors") && text.includes("recipientHeaderMatched")) {
      return {
        path: "/profile.php", visibleEditors: 0, supportedEditors: 0,
        recipientLabelEditors: 0, visibleCloseControls: 1, recipientHeaderMatched: true,
      };
    }
    if (text.includes("domContentLoadedEventEnd") && text.includes("readyState")) {
      return { readyState: "interactive", domContentLoadedMs: 100, loadEventMs: null };
    }
    if (text.includes("scrollHeight")) return 1000;
    if (text.includes("scrollTo")) return;
    if (collectFixture) {
      latestCandidates = collectFixture();
      return latestCandidates;
    }
    latestCandidates = fixtureCandidates;
    return fixtureCandidates;
  },
  evaluateHandle: async () => wrap(message),
  waitForFunction: async (fn, options, ...args) => {
    if (fn === findMessageButton) {
      if (messageButtonMissingProfileIds.some(id => location.includes(`id=${id}`))) {
        throw new Error("Execution context was destroyed, most likely because of a navigation");
      }
      if (delayedMessageButtonWaits < messageButtonAvailableAfterTimeouts) {
        delayedMessageButtonWaits++;
        const error = new Error("Waiting failed: timeout exceeded");
        error.name = "TimeoutError";
        throw error;
      }
      return wrap(message);
    }
    if (fn === globalThis.__chromeDmFixture.composerModule.findGoogleChromeDmComposer) {
      composerWaitTimeouts.push(options?.timeout);
      if (globalThis.__chromeDmFixture.composerUnavailable ||
          composerUnavailableProfileIds.some(id => location.includes(`id=${id}`))) {
        throw new Error("Composer fixture did not render");
      }
      return wrap(editor);
    }
    if (fn === historyModule.inspectGoogleChromeDmHistory) {
      events.push("history");
      const verdict = typeof historyVerdict === "function" ? historyVerdict(location) : historyVerdict;
      if (!verdict) throw new Error("History loading timeout");
      return wrap(verdict);
    }
    if (fn === globalThis.__chromeDmFixture.find) return wrap(fn(editor, args[1]));
    if (fn.toString().includes("const focused = doc.activeElement")) return wrap(true);
    if (fn.toString().includes("const actual = String(element.innerText")) {
      return wrap(editor.innerText === args[1]);
    }
    if (fn.toString().includes("=> !element.isConnected")) {
      waits += 3; // Skip the normal send/confirmation steps when closing a skipped chat.
      return wrap(!editor.isConnected);
    }
    if (fn.toString().includes("if (!element.isConnected) return true")) {
      return wrap(!editor.isConnected);
    }
    return wrap(true); // Verified profile identity.
  },
};
// A profile tab: its own URL and closed state, the same handlers as the Followers tab.
let workTabClosed = false;
const workTabBackgroundOptions = [];
const makeWorkTab = () => {
  workTabClosed = false;
  return {
    ...page,
    goto: async url => {
      profileTabNavigations.push(url);
      workTabLocation = profileNavigationRedirects.get(url) ?? url;
      return gotoImpl(workTabLocation);
    },
    url: () => workTabLocation,
    isClosed: () => workTabClosed,
    close: async () => { workTabClosed = true; },
  };
};
const browser = {
  newPage: async options => {
    workTabBackgroundOptions.push(options);
    return makeWorkTab();
  },
};
const dispatcherScreenshotModule = {
  ...screenshotModule,
  recognizeGoogleChromeDmScreenshot: async image => {
    const kind = Buffer.from(image).toString();
    const id = new URL(location).searchParams.get("id") ?? "";
    const current = latestCandidates.find(candidate =>
      new URL(candidate.url).searchParams.get("id") === id,
    ) ?? fixtureCandidates.find(candidate =>
      new URL(candidate.url).searchParams.get("id") === id,
    );
    const name = current?.name ?? "Haven rose";
    if (kind === "viewport-screenshot") return name;
    events.push("chat-ocr");
    if (screenshotOcrUnavailable) throw new Error("spawn tesseract ENOENT");
    if (screenshotHistoryOverride === "empty-once") {
      screenshotHistoryOverride = "";
      return `${name} When you send a message, ${name} will see your public info. Aa Close chat`;
    }
    if (screenshotHistoryOverride === "configured-message") {
      return `${name} Model Aa Close chat`;
    }
    if (screenshotHistoryOverride === "existing") {
      return `${name} Screenshot-visible previous message Aa Close chat`;
    }
    if (screenshotHistoryOverride === "empty") {
      return `${name} When you send a message, ${name} will see your public info. Aa Close chat`;
    }
    const verdict = typeof historyVerdict === "function" ? historyVerdict(location) : historyVerdict;
    if (lastSentRecipientId === id && messageRendered && sentMessageText) {
      if (hideSentTextInScreenshot) return `${name} Aa Close chat`;
      return `${name} ${sentMessageText} Aa Close chat`;
    }
    if (verdict === "existing") return `${name} Previous conversation message Aa Close chat`;
    if (verdict === "empty") return `${name} When you send a message, ${name} will see your public info. Aa Close chat`;
    return `${name} Aa Close chat`;
  },
};
const scrollFixture = (activePageUrl) => {
  scrollLocations.push(activePageUrl ?? location);
  if (!scrollPages.length) {
    consecutiveEmptyScrolls++;
    if (globalThis.__chromeDmFixture.autoStopAtEnd) {
      const activeRun = globalThis.__chromeDmFixture.activeRuns?.get(10_000_000);
      if (activeRun) activeRun.stopped = true;
    }
    return { scrolled: false, atBottom: true, target: "none", top: 0, maxTop: 0 };
  }
  consecutiveEmptyScrolls = 0;
  const nextViewport = scrollPages.shift();
  scrollPasses++;
  collectFixture = () => nextViewport;
  return { scrolled: true, atBottom: false, target: "profile-list", top: 450, maxTop: 1200 };
};
const gaps = [];
const checkpointWaits = [];
const fixedMessageWaits = [];
const captureFollowersPositionFixture = () => ({
  top: 450, maxTop: 1200, target: "profile-list", anchor: null, anchorOffset: 0,
});
let followersPositionRestoreCalls = 0;
const restoreFollowersPositionFixture = () => {
  followersPositionRestoreCalls++;
  return { restored: true, top: 450, target: "profile-list", anchorFound: false, delta: 0 };
};
const closeChatsFixture = pageUrl => {
  if (globalThis.__chromeDmFixture.chatRefusesToClose) return { clicked: 0, remaining: 1 };
  if (String(pageUrl ?? "").includes("sk=followers")) {
    if (!sourcePopupOpen) return { clicked: 0, remaining: 0 };
    sourcePopupOpen = false;
    sourcePopupCloseCount++;
    return { clicked: 1, remaining: 0 };
  }
  events.push("close");
  editor.isConnected = false;
  return { clicked: 1, remaining: 0 };
};
// Mirrors the browser-side retry: only clicks Send when the draft is still sitting in a composer.
const clickSendFixture = () => {
  if (!editor.innerText) return false;
  return Promise.resolve(send.click()).then(() => true);
};
const sendDiagnosticsFixture = () => ({
  visibleComposers: editor.innerText ? 1 : 0,
  composerTexts: editor.innerText ? [editor.innerText] : [],
  identifiedPanels: 1,
});
globalThis.__chromeDmFixture = {
  waitFollowers,
  waitFollowersEnd: waitForFollowersEnd,
  historyModule, historyDirectory, path, payloadModule,
  composerModule,
  sentModule: { inspectGoogleChromeDmSentMessage: inspectSent, clickGoogleChromeDmSend: clickSend, diagnoseGoogleChromeDmSendState: diagnoseSend },
  screenshotModule: dispatcherScreenshotModule,
  personalizationModule,
  page, find: (_handle, action) => find(editor, action),
  findMessageButton, findGoogleChromeDmMessageButton: findMessageButton, isSignupControl, isWhatsappControl,
  browser,
  diagnoseMessageTarget,
  captureFollowersScroll, restoreFollowersScroll: restoreFollowersPositionFixture,
  closeChats, closeChatsRun: closeChatsFixture, chatRefusesToClose: false,
  composerUnavailable: false, browserLogs: [], diagnosticLogs: [], pausedScreencastProfiles: new Set(),
  workTabBackgroundOptions,
  autoStopAtEnd: true,
  windowSelection: "selected",
  scroll: scrollFixture,
  checkpoint: async (seconds, stopped) => {
    if (!stopped()) checkpointWaits.push(seconds);
    return {
      targetMs: seconds * 1000,
      elapsedMs: seconds * 1000,
      timerSlices: 0,
      interrupted: stopped(),
    };
  },
  waitFixedMessage: async seconds => {
    fixedMessageWaits.push(seconds);
  },
  reject,
  wait: async (seconds, stopped) => {
    const started = Date.now();
    await waitForGoogleChromeDmDelay(seconds, stopped);
    gaps.push({ seconds, elapsed: Date.now() - started });
    events.push("delay");
  },
};
const prelude = `
const waitForGoogleChromeDmFollowers = (read, stopped) => globalThis.__chromeDmFixture.waitFollowers(read, stopped, 1000, async () => {});
const waitForGoogleChromeDmFollowersEnd = (probe, stopped, stableSamplesRequired) =>
  globalThis.__chromeDmFixture.waitFollowersEnd(probe, stopped, stableSamplesRequired, async () => {});
const setTimeout = callback => globalThis.setTimeout(callback, 0);
const { googleChromeDmRecipientKey, readGoogleChromeDmContacts, readGoogleChromeDmPendingContacts, recordGoogleChromeDmContacts, recordGoogleChromeDmPendingContacts, clearGoogleChromeDmContacts, clearGoogleChromeDmPendingContacts, inspectGoogleChromeDmHistory } = globalThis.__chromeDmFixture.historyModule;
const findGoogleChromeDmUnavailableChat = globalThis.__chromeDmFixture.historyModule.findGoogleChromeDmUnavailableChat;
const { findGoogleChromeDmComposer, diagnoseGoogleChromeDmComposer } = globalThis.__chromeDmFixture.composerModule;
const { inspectGoogleChromeDmSentMessage, clickGoogleChromeDmSend, diagnoseGoogleChromeDmSendState } = globalThis.__chromeDmFixture.sentModule;
const diagnoseGoogleChromeDmMessageTarget = globalThis.__chromeDmFixture.diagnoseMessageTarget;
const captureGoogleChromeDmFollowersScroll = globalThis.__chromeDmFixture.captureFollowersScroll;
const restoreGoogleChromeDmFollowersScroll = globalThis.__chromeDmFixture.restoreFollowersScroll;
const { classifyGoogleChromeDmHistoryScreenshot, getGoogleChromeDmChatScreenshotBounds, googleChromeDmScreenshotContainsConfiguredMessage, googleChromeDmScreenshotContainsText, recognizeGoogleChromeDmScreenshot } = globalThis.__chromeDmFixture.screenshotModule;
const { personalizeGoogleChromeDmMessage } = globalThis.__chromeDmFixture.personalizationModule;
const { hasGoogleChromeDmSendContent, normalizeGoogleChromeDmMessages } = globalThis.__chromeDmFixture.payloadModule;
const { findGoogleChromeDmMessageButton } = globalThis.__chromeDmFixture;
const isGoogleChromeDmSignupControl = globalThis.__chromeDmFixture.isSignupControl;
const isGoogleChromeDmWhatsappControl = globalThis.__chromeDmFixture.isWhatsappControl;
const sendTabsUpdate = () => {};
const stopScreencast = async () => {};
const startScreencast = async () => {};
const applyStealthScripts = async () => {};
const installGoogleChromeDmBackgroundVisibility = async page => {
  await page.evaluateOnNewDocument(() => {});
  await page.evaluate(() => {});
};
const selectGoogleChromeDmTab = async () => globalThis.__chromeDmFixture.windowSelection;
const installGoogleChromePageInspector = async () => {};
const buildUAMetadata = () => undefined;
const pendingFileChoosers = new Map();
const closeGoogleChromeDmChats = globalThis.__chromeDmFixture.closeChats;
const scrollGoogleChromeDmFollowers = () => globalThis.__chromeDmFixture.scroll(fixtureSession.page.url());
const COOKIES_DIR = globalThis.__chromeDmFixture.historyDirectory;
const path = globalThis.__chromeDmFixture.path;
const GOOGLE_CHROME_BROWSER_PROFILE_ID = 10000000;
const activeGoogleChromeDmRuns = new Map();
const activeGoogleChromeDmDiagnosticRunIds = new Map();
const appendGoogleChromeDmDiagnostic = (...args) => globalThis.__chromeDmFixture.diagnosticLogs.push(args);
globalThis.__chromeDmFixture.activeRuns = activeGoogleChromeDmRuns;
const pausedScreencastProfiles = globalThis.__chromeDmFixture.pausedScreencastProfiles;
const fixtureSession = {
  page: globalThis.__chromeDmFixture.page,
  pages: [globalThis.__chromeDmFixture.page],
  activePage: 0,
  lastUrl: "",
  userAgent: "",
  userAgentApi: null,
  resolvedTZ: "UTC",
  browser: globalThis.__chromeDmFixture.browser,
};
const sessions = new Map([[10000000, fixtureSession]]);
const findGoogleChromeDmControl = globalThis.__chromeDmFixture.find;
const waitForGoogleChromeDmDelay = globalThis.__chromeDmFixture.wait;
const waitForGoogleChromeDmCheckpoint = globalThis.__chromeDmFixture.checkpoint;
const waitForGoogleChromeDmFixedDelay = globalThis.__chromeDmFixture.waitFixedMessage;
const googleChromeGirlsOnlyRejection = globalThis.__chromeDmFixture.reject;
const wsWrite = () => {};
const log = message => globalThis.__chromeDmFixture.browserLogs.push(message);
`;
const flow = await transform(prelude + browserSource.slice(start, end), { loader: "ts", format: "esm" });
const { runGoogleChromeDm } = await import(`data:text/javascript;base64,${Buffer.from(flow.code).toString("base64")}`);
const followersReturnsBefore = followersReturnCount;
checkpointWaits.length = 0;
composerWaitTimeouts.length = 0;
const result = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 1,
});
assert.equal(result.sent, 1, JSON.stringify({ result, events, logs: globalThis.__chromeDmFixture.browserLogs }));
assert.equal(result.failed, 0);
assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
  line.includes("Message chat network trace: 1 responses received, 1 bodies fully downloaded, 0 failed, 0 still downloading")),
"record complete Facebook response downloads after the Message click");
for (const stage of [
  "before-configured-url", "configured-url-domcontentloaded", "initial-followers-collected",
  "before-profile-navigation", "profile-domcontentloaded", "before-message-click",
  "message-click-plus-wait", "message-chat-ready", "chat-history-checked",
  "composer-typed", "send-clicked", "followers-return-domcontentloaded", "followers-return-settled",
]) {
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes(`Workflow render probe ${stage}:`) && line.includes('"taskDeltaMs"')),
  `record renderer workload at ${stage}`);
}
assert.deepEqual(events, ["navigate", "navigate", "message", "history", "composer", "send", "render", "close"]);
assert.equal(viewportScreenshotCount + chatScreenshotCount, 0, "the background-safe workflow does not request compositor screenshots");
assert.equal(globalThis.__chromeDmFixture.pausedScreencastProfiles.size, 0, "resume browser streaming after the run exits");
assert.equal(followersReturnCount - followersReturnsBefore, 0,
  "the Followers tab is never navigated away from, so no browser Back is needed");
assert(followersTabNavigations.every(url => url.includes("sk=followers")),
  "the Followers tab is only ever sent to the configured Followers URL");
assert(profileTabNavigations.some(url => url.includes("id=123")),
  "open the selected profile in its own tab instead of the Followers tab");
assert.equal(workTabBackgroundOptions[0]?.background, false,
  "create the recipient tab in the foreground when Chrome is known visible");
assert(checkpointWaits[0] >= 5 && checkpointWaits[0] <= 10,
  "wait 5–10 randomized seconds after the configured URL loads");
assert(checkpointWaits[1] >= 3 && checkpointWaits[1] <= 5,
  "wait 3–5 randomized seconds after the profile settles, before the Message button");
assert.equal(fixedMessageWaits[0], 20,
  "hold for a fixed, uninterrupted 20 seconds after clicking Message");
assert.equal(checkpointWaits[2], 3,
  "wait 3 seconds after the verified message text is typed and before pressing Send");
assert.equal(checkpointWaits[3], 3,
  "wait 3 seconds after pressing Send and before closing the user's chat");
assert(checkpointWaits[4] >= 5 && checkpointWaits[4] <= 10,
  "wait 5–10 randomized seconds after returning to the configured Followers URL");
{
  const logs = globalThis.__chromeDmFixture.browserLogs;
  const indexOf = phrase => logs.findIndex(line => line.includes(phrase));
  const typed = indexOf("message text verified in the matching composer");
  const beforeSend = indexOf("Random wait after verifying the typed message and before pressing Send completed");
  const send = indexOf("clicking Send in the matching conversation");
  const afterSend = indexOf("Random wait after pressing Send and before closing the user's chat completed");
  const close = indexOf("closed 1 chat control(s); 0 chat composer(s) still open");
  assert(typed >= 0 && typed < beforeSend && beforeSend < send && send < afterSend && afterSend < close,
    "wait 3 seconds between typing and Send, then wait 3 seconds before closing the chat");
}
assert.equal(composerWaitTimeouts[0], 30_000,
  "poll for the recipient composer for at most 30 seconds after the initial pause");
assert.equal(editor.isConnected, false);
assert.equal(gaps.length, 0, "no delay before first or after last recipient");
{
  const firstUrl = "https://www.facebook.com/profile.php?id=780";
  const secondUrl = "https://www.facebook.com/profile.php?id=781";
  fixtureCandidates = [
    { url: firstUrl, name: "Redirected Recipient" },
    { url: secondUrl, name: "Next Recipient" },
  ];
  profileNavigationRedirects.set(firstUrl, "https://www.facebook.com/profile.php?id=999");
  profileTabNavigations.length = 0;
  workTabBackgroundOptions.length = 0;
  globalThis.__chromeDmFixture.windowSelection = "minimized";
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const redirected = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 2,
  });
  assert.equal(redirected.sent, 0);
  assert.equal(redirected.failed, 1);
  assert.match(redirected.notice, /stopped because Facebook opened a different profile/i);
  assert.deepEqual(profileTabNavigations, [firstUrl],
    "stop immediately on the first identity mismatch instead of rapidly opening later recipients");
  assert.equal(workTabBackgroundOptions[0]?.background, true,
    "keep the recipient tab in the background when Chrome is minimized");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("expected=id:780, recipientTab=id:999")),
  "record the selected and actual recipient identities for the mismatch");
  profileNavigationRedirects.clear();
  globalThis.__chromeDmFixture.windowSelection = "selected";
  console.log("PASS: stop after a recipient-tab identity mismatch and do not open more profiles.");
}
{
  const configuredUrl = "https://www.facebook.com/profile.php?id=999&sk=followers";
  facebookCookieMissing = true;
  events.length = 0;
  await assert.rejects(
    () => runGoogleChromeDm(10_000_000, {
      url: configuredUrl, message: "Local fixture only", amount: 1,
    }),
    /configured URL opened.*signed-in Facebook account could not be verified/,
  );
  assert.deepEqual(events, ["navigate"], "open the configured URL before refusing an unverified sender account");
  assert.equal(location, configuredUrl, "leave the browser on the configured URL for inspection");
  assert(!events.includes("message"), "never attempt messaging without a verified sender account");
  facebookCookieMissing = false;
  console.log("PASS: open the configured page before blocking an unverified Facebook account.");
}
{
  fixtureCandidates = [];
  collectFixture = null;
  scrollPages = [[{ url: "https://www.facebook.com/profile.php?id=918", name: "Initially Hidden User" }]];
  scrollPasses = 0;
  scrollLocations.length = 0;
  checkpointWaits.length = 0;
  fixedMessageWaits.length = 0;
  events.length = 0;
  waits = 0;
  const initialScroll = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(initialScroll.sent, 1, JSON.stringify({ initialScroll, events, logs: globalThis.__chromeDmFixture.browserLogs.slice(-10) }));
  assert.equal(scrollPasses, 1, "make one verified Followers-list scroll before retrying an empty initial viewport");
  assert.equal(sendScrollPasses.at(-1), 1, "do not attempt a recipient until the initial scroll reveals a stable row");
  assert(scrollLocations.every(url => url === followersLocation), "initial fallback scroll stays on the configured Followers URL");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line => line.includes("Scrolled the Followers list")));
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  collectFixture = null;
  scrollPages = [];
  scrollPasses = 0;
  console.log("PASS: an empty opening viewport scrolls the Followers list before waiting for rows.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=913", name: "No Tesseract" }];
  screenshotOcrUnavailable = true;
  historyVerdict = "empty";
  events.length = 0; waits = 0;
  const withoutTesseract = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(withoutTesseract.sent, 1,
    "a Facebook DOM-confirmed empty chat can be typed into and sent without the Tesseract executable");
  assert.equal(sentMessageText, "Local fixture only", "the intended text was in the composer when Send was clicked");
  assert.deepEqual(events, ["navigate", "navigate", "message", "history", "composer", "send", "render", "close"]);
  assert(!events.includes("chat-ocr"), "skip OCR entirely when Facebook confirms the chat is empty");
  screenshotOcrUnavailable = false;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=914", name: "Unclassified History" }];
  historyVerdict = false;
  events.length = 0; waits = 0;
  const unclassified = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(unclassified.sent, 0);
  assert.equal(unclassified.failed, 0);
  assert.equal(unclassified.skipped, 1,
    "skip an unclassifiable chat without relying on a screenshot from minimized Chrome");
  assert(!events.includes("composer") && !events.includes("send") && !events.includes("chat-ocr"),
    "do not type, send, or OCR an unclassifiable conversation");
  assert.equal(viewportScreenshotCount + chatScreenshotCount, 0,
    "no viewport or chat screenshot is requested when the browser may be minimized");

  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=915", name: "Existing Thread" }];
  historyVerdict = "existing";
  events.length = 0; waits = 0;
  const existingThread = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(existingThread.sent, 0,
    "DOM-confirmed message rows still block sending when the screenshot looks empty");
  assert(!events.includes("composer") && !events.includes("send"),
    "never type into or send from a conversation with existing message rows");

  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=916", name: "Template Match" }];
  historyVerdict = "existing";
  events.length = 0; waits = 0;
  const configuredMessage = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    messages: ["Hello [FIRSTNAME]", "Model"], amount: 1,
  });
  assert.equal(configuredMessage.sent, 0);
  assert.equal(configuredMessage.skipped, 1,
    "a screenshot match to a configured Message to DM phrase plus actual message rows confirms an existing chat");
  assert(!events.includes("composer") && !events.includes("send"),
    "a previous configured message is not sent twice");

  historyVerdict = "empty";
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=777", name: "Unrendered Recipient" }];
  collectFixture = null;
  scrollPages.length = 0;
  globalThis.__chromeDmFixture.autoStopAtEnd = true;
  renderMessageOnSend = false;
  stopDuringSendConfirmation = true;
  events.length = 0; waits = 0;
  const unrendered = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 2,
  });
  assert.equal(unrendered.sent, 0, "an emptied composer without a rendered message is not counted as sent");
  assert.equal(unrendered.failed, 0, "a manual Stop during confirmation is not misreported as a send failure");
  assert.equal(unrendered.attempted, 1, "never retry the same recipient after an unconfirmed Send");
  assert.equal(unrendered.stopped, true, "the fixture models an explicit Stop while the target remains unmet");
  assert(events.includes("message") && events.includes("history") && events.includes("composer") && events.includes("send"));
  assert(!events.includes("render"), "Stop interrupts confirmation without counting an unrendered message");
  assert.equal(readPendingContacts(path.join(historyDirectory, "google-chrome-dm-history.json"), senderId).has("id:777"), true,
    "keep an uncertain attempt pending for conversation reconciliation");
  assert.equal(readContactsFromHistory(path.join(historyDirectory, "google-chrome-dm-history.json"), senderId).has("id:777"), false,
    "do not report an unrendered attempt as a sent contact");

  renderMessageOnSend = true;
  historyVerdict = "empty";
  events.length = 0; waits = 0;
  const retry = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, skipAlreadyMessaged: true,
  });
  assert.equal(retry.sent, 1, "an empty conversation safely clears the pending marker and retries");
  assert.equal(readPendingContacts(path.join(historyDirectory, "google-chrome-dm-history.json"), senderId).has("id:777"), false);
  assert.equal(readContactsFromHistory(path.join(historyDirectory, "google-chrome-dm-history.json"), senderId).has("id:777"), true);
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: a cleared composer without a visible outgoing message stays unconfirmed, keeps its chat open and reconciles safely on retry.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=777", name: "Swallowed Send Recipient" }];
  historyVerdict = "empty";
  renderMessageOnSend = true;
  swallowedFirstSend = true;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const recovered = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(recovered.sent, 1, "a swallowed Send click is retried once and the message is still counted");
  assert.equal(recovered.failed, 0, "a retried send never fails the run");
  assert.equal(events.filter(event => event === "send").length, 2, "click Send again while the draft stays in the composer");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Send was clicked again because the message was still sitting in its composer")),
  "log that Send was clicked a second time");
  swallowedFirstSend = false;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: a Send click that leaves the draft in the composer is clicked once more instead of ending the run.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=912", name: "Screenshot Missing Send" }];
  historyVerdict = "empty";
  hideSentTextInScreenshot = true;
  renderMessageOnSend = true;
  events.length = 0; waits = 0;
  const domConfirmed = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(domConfirmed.sent, 1, "the exact visible message row confirms a send without OCR");
  assert.equal(domConfirmed.failed, 0);
  assert(events.includes("send") && events.includes("close") && !events.includes("chat-ocr"),
    "confirm and close the chat using Facebook's visible message row without screenshot OCR");
  hideSentTextInScreenshot = false;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: Facebook's chat-panel history and exact visible outgoing row work without screenshot OCR.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=620", name: "Already Messaged" },
    { url: "https://www.facebook.com/profile.php?id=621", name: "Next Recipient" },
  ];
  historyVerdict = url => url.includes("id=620") ? "existing" : "empty";
  failComposerEvaluateHandle = true;
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  const returnsBefore = followersReturnCount;
  const afterExistingChat = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, skipAlreadyMessaged: true,
    delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(afterExistingChat.sent, 1,
    "an existing chat must be skipped and the next eligible user processed");
  assert.equal(afterExistingChat.skipped, 1);
  assert.equal(afterExistingChat.failed, 0);
  assert.deepEqual(sentRecipientIds, ["621"]);
  assert.equal(followersReturnCount - returnsBefore, 0,
    "return to the Followers tab by closing the profile tab, never through browser history");
  assert.equal(profileTabNavigations.filter(url => url.includes("id=620") || url.includes("id=621")).length, 2,
    "open each selected profile in its own tab");
  assert(afterExistingChat.processedUrls.some(url => url.includes("id=620")));
  assert(afterExistingChat.processedUrls.some(url => url.includes("id=621")));
  assert(!globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("id:620") && line.includes("Message attempt failed")),
  "never attempt the timed-out Close-control evaluation for an existing chat");
  assert(events.includes("close"),
    "close the chat window opened for the existing conversation instead of leaving it docked");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("existing conversation, before returning to the Followers list")),
  "record the close that happens before leaving the skipped chat");
  failComposerEvaluateHandle = false;
  historyVerdict = "empty";
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: existing chats are skipped without the timed-out Close lookup, then scanning continues.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=630", name: "Chat Unavailable" },
    { url: "https://www.facebook.com/profile.php?id=631", name: "Next Recipient" },
  ];
  historyVerdict = "empty";
  unavailableNoticeProfileIds = ["630"];
  composerUnavailableProfileIds = ["630"];
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  const unavailable = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(unavailable.sent, 1,
    "an inaccessible Messenger chat must skip just that user and continue to the next recipient");
  assert.equal(unavailable.skipped, 1);
  assert.equal(unavailable.failed, 0);
  assert.deepEqual(sentRecipientIds, ["631"], "never send to the inaccessible chat");
  assert(unavailable.processedUrls.some(url => url.includes("id=630")),
    "mark the inaccessible recipient handled for this run");
  assert(events.includes("close"), "close the inaccessible chat before leaving its profile");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("chat unavailable until the recipient next logs into Messenger")),
  "log the specific Facebook restriction as a per-user skip");
  historyVerdict = "empty";
  unavailableNoticeProfileIds = [];
  composerUnavailableProfileIds = [];
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: an unavailable Messenger chat is closed and skipped, and the next user receives the message.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=640", name: "Signup Only User" },
    { url: "https://www.facebook.com/profile.php?id=641", name: "Next Recipient" },
  ];
  signupOnlyProfileIds.push("640");
  historyVerdict = "empty";
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const returnsBeforeSignup = followersReturnCount;
  const afterSignup = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(afterSignup.sent, 1,
    "a blue Sign up control aborts only that user and the next user is still messaged");
  assert.equal(afterSignup.skipped, 1);
  assert.equal(afterSignup.failed, 0, "a Sign up button is not a failed step for the whole run");
  assert.deepEqual(sentRecipientIds, ["641"], "continue with the next eligible user after the skipped one");
  assert.equal(followersReturnCount - returnsBeforeSignup, 0,
    "return to the Followers tab by closing the profile tab after the skipped user too");
  assert(profileTabNavigations.some(url => url.includes("id=640")),
    "open the skipped user's profile in its own tab");
  assert(afterSignup.processedUrls.some(url => url.includes("id=640")));
  assert(!globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("id:640") && line.includes("Message attempt failed")),
  "never click a Sign up control as if it were the Message button");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("skipping only this user")),
  "record that only the Sign up user was skipped");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Closed the profile tab after Signup Only User")),
  "close the profile tab to return to the untouched Followers list");
  signupOnlyProfileIds.length = 0;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: a blue Sign up control aborts only that user and the scan continues.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=660", name: "Unresolved Signup User" },
    { url: "https://www.facebook.com/profile.php?id=661", name: "Next Recipient" },
  ];
  // Facebook's Message lookup never resolves for id=660 and the live page shows
  // the blue Sign up control instead; the run must skip just that user.
  messageButtonMissingProfileIds.push("660");
  signupControlVisibleProfileIds.push("660");
  historyVerdict = "empty";
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const afterUnresolvedSignup = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(afterUnresolvedSignup.sent, 1,
    "a profile whose Message lookup never resolves is skipped, not fatal");
  assert.equal(afterUnresolvedSignup.failed, 0,
    "the run keeps going once the live page proves a blue Sign up control");
  assert.equal(afterUnresolvedSignup.skipped, 1);
  assert.deepEqual(sentRecipientIds, ["661"], "continue with the next eligible user");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("id:660") && line.includes("primaryControl=") && line.includes('"signupControlVisible":true')),
  "log the live-page diagnostics that decided the skip");
  messageButtonMissingProfileIds.length = 0;
  signupControlVisibleProfileIds.length = 0;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: an unresolved Message control is skipped when the live page proves the blue Sign up control.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=700", name: "WhatsApp User" },
    { url: "https://www.facebook.com/profile.php?id=701", name: "Next Recipient" },
  ];
  // The profile's filled blue control is WhatsApp, so the run must not click it.
  whatsappOnlyProfileIds.push("700");
  historyVerdict = "empty";
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const afterWhatsapp = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(afterWhatsapp.sent, 1,
    "a blue WhatsApp control skips only that user and the next user is still messaged");
  assert.equal(afterWhatsapp.skipped, 1);
  assert.equal(afterWhatsapp.failed, 0, "a WhatsApp button is not a failed step for the whole run");
  assert.deepEqual(sentRecipientIds, ["701"], "continue with the next eligible user after the skipped one");
  assert.equal(events.filter(event => event === "message").length, 1,
    "never click a WhatsApp control as if it were the Message button");
  assert(afterWhatsapp.processedUrls.some(url => url.includes("id=700")));
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("id:700") && line.includes("the blue primary control is WhatsApp")),
  "record why the WhatsApp user was skipped");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("WhatsApp User shows a WhatsApp button instead of Message; skipping this user and continuing.")),
  "explain the skip to the user");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Closed the profile tab after WhatsApp User")),
  "return to the untouched Followers tab after skipping the WhatsApp user");
  whatsappOnlyProfileIds.length = 0;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: a blue WhatsApp control skips that user and the run continues.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=710", name: "Unresolved WhatsApp User" },
    { url: "https://www.facebook.com/profile.php?id=711", name: "Next Recipient" },
  ];
  // Facebook's Message lookup never resolves for id=710 and the live page shows
  // the blue WhatsApp control instead; the run must skip just that user.
  messageButtonMissingProfileIds.push("710");
  whatsappControlVisibleProfileIds.push("710");
  historyVerdict = "empty";
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const afterUnresolvedWhatsapp = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(afterUnresolvedWhatsapp.sent, 1,
    "a profile whose Message lookup never resolves is skipped, not fatal");
  assert.equal(afterUnresolvedWhatsapp.failed, 0,
    "the run keeps going once the live page proves a blue WhatsApp control");
  assert.equal(afterUnresolvedWhatsapp.skipped, 1);
  assert.deepEqual(sentRecipientIds, ["711"], "continue with the next eligible user");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("id:710") && line.includes("primaryControl=") && line.includes('"whatsappControlVisible":true')),
  "log the live-page diagnostics that decided the skip");
  messageButtonMissingProfileIds.length = 0;
  whatsappControlVisibleProfileIds.length = 0;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: an unresolved Message control is skipped when the live page proves the blue WhatsApp control.");
}
{
  // If a profile tab cannot be opened, do not send from the Followers tab.
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=690", name: "No Second Tab" }];
  historyVerdict = "empty";
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const openTab = globalThis.__chromeDmFixture.browser.newPage;
  globalThis.__chromeDmFixture.browser.newPage = async () => { throw new Error("no extra tabs available"); };
  const returnsBeforeFallback = followersReturnCount;
  const singleTab = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  globalThis.__chromeDmFixture.browser.newPage = openTab;
  assert.equal(singleTab.sent, 0, "a run without a profile tab must not send from the Followers tab");
  assert.equal(singleTab.failed, 1);
  assert.equal(followersReturnCount - returnsBeforeFallback, 0,
    "do not navigate the Followers tab when a dedicated profile tab cannot be opened");
  assert(!events.includes("send"), "no message can be sent when recipient-tab creation failed");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Followers tab was left untouched")),
  "log that the Followers tab stayed untouched");
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: a run that cannot open a profile tab fails closed without sending from the Followers tab.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=650", name: "Stuck Chat User" }];
  historyVerdict = "empty";
  globalThis.__chromeDmFixture.chatRefusesToClose = true;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const stuckClose = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(stuckClose.sent, 1, "a confirmed send is counted even when the chat will not close");
  assert.equal(stuckClose.failed, 0, "a chat that will not close must never fail the run");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("closed 0 chat control(s); 1 chat composer(s) still open")),
  "record the chat that stayed open");
  globalThis.__chromeDmFixture.chatRefusesToClose = false;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: a chat that cannot be closed no longer aborts the run after the first message.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=670", name: "Stuck Chat Sender" },
    { url: "https://www.facebook.com/profile.php?id=671", name: "Second Sender" },
  ];
  historyVerdict = "empty";
  globalThis.__chromeDmFixture.chatRefusesToClose = true;
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const carriedChat = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 2, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(carriedChat.sent, 2, "a chat that will not close never stops the run across profiles");
  assert.equal(carriedChat.failed, 0);
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("id:670: after the confirmed send: closed 0 chat control(s); 1 chat composer(s) still open")),
  "record the chat that stayed open after the send");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Closed the profile tab after Stuck Chat Sender")),
  "close the profile tab so a docked chat cannot follow the run to the next user");
  globalThis.__chromeDmFixture.chatRefusesToClose = false;
  sentRecipientIds.length = 0;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: an uncloseable chat is closed with its profile tab and never ends the run.");
}
{
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=680", name: "First Sender" },
    { url: "https://www.facebook.com/profile.php?id=681", name: "Second Sender" },
  ];
  historyVerdict = "empty";
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  followersPositionRestoreCalls = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const savedPosition = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 2, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(savedPosition.sent, 2);
  assert.equal(followersPositionRestoreCalls, 0,
    "do not apply an anchor restore to the live source tab when only the separate recipient tab was navigated");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("saved the Followers position")),
  "record where the Followers list stood before opening a profile");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Kept the live source-list scroll position")),
  "leave the live source list at its current position after returning from a recipient tab");
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  console.log("PASS: the live Followers list is not repositioned after closing a separate recipient tab.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=123", name: "Previously Processed" }];
  scrollPages = [[{ url: "https://www.facebook.com/profile.php?id=456", name: "Resume Recipient" }]];
  scrollPasses = 0;
  collectFixture = null;
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  const resumed = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
    processedUrls: ["https://www.facebook.com/profile.php?id=123"],
    startScrollPasses: 1,
  });
  assert.equal(resumed.sent, 1);
  assert.deepEqual(sentRecipientIds, ["456"],
    "resume at the saved scroll position instead of processing the first viewport again");
  assert.equal(resumed.scrollPasses, 1);
  assert(resumed.processedUrls.some(url => url.includes("id=123")));
  assert(resumed.processedUrls.some(url => url.includes("id=456")));
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  scrollPages = [];
  collectFixture = null;
  scrollPasses = 0;
  console.log("PASS: saved scroll count and processed profile identities resume the list without reprocessing prior users.");
}
{
  const configuredUrl = "https://www.facebook.com/profile.php?id=999&sk=followers";
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=943", name: "Already Processed Here" }];
  scrollPages = [[{ url: "https://www.facebook.com/profile.php?id=944", name: "Scheduled Next User" }]];
  collectFixture = null;
  followersTabLocation = configuredUrl;
  followersLocation = configuredUrl;
  location = configuredUrl;
  scrollPasses = 0;
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  const navigationBaseline = followersTabNavigations.length;
  const resumed = await runGoogleChromeDm(10_000_000, {
    url: configuredUrl,
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
    processedUrls: ["https://www.facebook.com/profile.php?id=943"],
    startScrollPasses: 3,
    preserveSourceViewport: true,
  });
  assert.equal(resumed.sent, 1);
  assert.deepEqual(sentRecipientIds, ["944"], "continue with the next user visible after the saved list position");
  assert.equal(followersTabNavigations.length, navigationBaseline,
    "a scheduled repeat reuses the already-open source tab instead of navigating to the configured URL");
  assert.equal(resumed.scrollPasses, 4,
    "keep prior scroll progress and count only the new scroll performed during this execution");
  assert(globalThis.__chromeDmFixture.diagnosticLogs.some(entry =>
    entry[1] === "source-viewport-reused"),
  "record that the scheduled run reused the existing source viewport");
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  scrollPages = [];
  collectFixture = null;
  scrollPasses = 0;
  console.log("PASS: scheduled repeats keep the already-scrolled source tab and continue from its visible users.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=941", name: "Handled Before Scroll" }];
  scrollPages = [[{ url: "https://www.facebook.com/profile.php?id=942", name: "User After Reply Popup" }]];
  collectFixture = null;
  sourcePopupOpen = true;
  const closedBefore = sourcePopupCloseCount;
  sentRecipientIds.length = 0;
  events.length = 0; waits = 0;
  const scrolledPastReply = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, delayMinSeconds: 0, delayMaxSeconds: 0,
    processedUrls: ["https://www.facebook.com/profile.php?id=941"],
  });
  assert.equal(scrolledPastReply.sent, 1);
  assert.deepEqual(sentRecipientIds, ["942"]);
  assert.equal(sourcePopupCloseCount, closedBefore + 1,
    "close a reply chat found on the source page immediately after scrolling");
  assert(globalThis.__chromeDmFixture.diagnosticLogs.some(entry =>
    entry[1] === "source-list-scroll-chat-check" &&
    entry[2]?.closedChatControls === 1 &&
    entry[2]?.remainingChatComposers === 0),
  "log the source-list popup check and successful close");
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  scrollPages = [];
  collectFixture = null;
  scrollPasses = 0;
  console.log("PASS: a Messenger reply popup is closed after source-list scrolling before scanning continues.");
}
{
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=910", name: "First Scroll User" }];
  collectFixture = null;
  scrollPages = [[{ url: "https://www.facebook.com/profile.php?id=911", name: "Second Scroll User" }]];
  scrollPasses = 0;
  scrollLocations.length = 0;
  checkpointWaits.length = 0;
  sendScrollPasses.length = 0;
  events.length = 0; waits = 0;
  const incremental = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 2, delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(incremental.sent, 2);
  assert.deepEqual(sendScrollPasses, [0, 1], "send from the current viewport before scrolling for the next user");
  assert.equal(scrollPasses, 1, "scroll exactly once between the two users");
  assert(checkpointWaits[0] >= 5 && checkpointWaits[0] <= 10,
    "wait 5–10 randomized seconds after the configured URL loads");
  assert(checkpointWaits[1] >= 3 && checkpointWaits[1] <= 5,
    "use the shorter pre-Message range before the first Message click");
  assert.equal(fixedMessageWaits[0], 20,
    "use the fixed 20-second Message wait after the first click");
  assert.equal(fixedMessageWaits[1], 20,
    "use the fixed 20-second Message wait after the second click");
  assert.equal(checkpointWaits[2], 3);
  assert.equal(checkpointWaits[3], 3);
  assert(checkpointWaits[4] >= 5 && checkpointWaits[4] <= 10,
    "wait 5–10 randomized seconds after returning to the configured Followers URL");
  assert(checkpointWaits[5] >= 5 && checkpointWaits[5] <= 10,
    "wait 5–10 randomized seconds after the Followers scroll");
  assert(checkpointWaits[6] >= 3 && checkpointWaits[6] <= 5,
    "use the shorter pre-Message range before the second Message click");
  assert.equal(checkpointWaits[7], 3);
  assert.equal(checkpointWaits[8], 3);
  assert(checkpointWaits[9] >= 5 && checkpointWaits[9] <= 10,
    "use the randomized Followers-return wait after the second message");
  assert(scrollLocations.every(url => url === followersLocation), "scroll only while the configured Followers URL is active");
  assert(incremental.attemptedUrls[0].endsWith("id=910"));
  assert(incremental.attemptedUrls[1].endsWith("id=911"));
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
  collectFixture = null;
  scrollPages = [];
  scrollPasses = 0;
  console.log("PASS: Send DMs now processes each stable, rendered follower viewport before the next scroll.");
}
{
  events.length = 0; waits = 0;
  detachNextMessageClick = true;
  const retried = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(retried.sent, 1, "re-resolve a detached Message button and use one fresh native click");
  assert.deepEqual(events, [
    "navigate", "navigate", "message-detached", "message", "history", "composer", "send", "render", "close",
  ]);
}
{
  events.length = 0; waits = 0;
  notClickableNextMessageClick = true;
  const retried = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(retried.sent, 1, "re-resolve and retry a Message control with no clickable point");
  assert.deepEqual(events, [
    "navigate", "navigate", "message-not-clickable", "message", "history", "composer", "send", "render", "close",
  ]);
}
{
  events.length = 0; waits = 0; delayedMessageButtonWaits = 0;
  messageButtonAvailableAfterTimeouts = 4;
  const delayed = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1,
  });
  assert.equal(delayed.sent, 1, "continue looking for the profile Message control after repeated timeouts");
  assert.equal(delayedMessageButtonWaits, 4);
  assert.deepEqual(events, ["navigate", "navigate", "message", "history", "composer", "send", "render", "close"]);
  messageButtonAvailableAfterTimeouts = 0;
}
{
  globalThis.__chromeDmFixture.composerUnavailable = true;
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=700", name: "No Composer" }];
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  composerWaitTimeouts.length = 0;
  events.length = 0; waits = 0;
  const noComposer = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 2,
  });
  assert.equal(noComposer.attempted, 1, "skip only the profile whose composer never renders");
  assert.equal(noComposer.failed, 1);
  assert.deepEqual(events, ["navigate", "navigate", "message"]);
  assert.equal(composerWaitTimeouts[0], 30_000,
    "bound the additional readiness polling window to 30 seconds");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes("Skipping this profile and continuing") &&
    line.includes("visibleEditors=0") && line.includes("visibleCloseControls=1")),
  "record actionable composer diagnostics without exposing message text or recipient names");
  globalThis.__chromeDmFixture.composerUnavailable = false;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=123", name: "Test Recipient" },
    { url: "https://www.facebook.com/profile.php?id=456", name: "Second Recipient" },
  ];
}
events.length = 0;
waits = 0;
gaps.length = 0;
const two = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 2, delayMinSeconds: 0.03, delayMaxSeconds: 0.05,
});
assert.equal(two.sent, 2);
assert.equal(gaps.length, 1, "one random gap between two successful messages");
assert(gaps[0].seconds >= 0.03 && gaps[0].seconds <= 0.05);
assert(gaps[0].elapsed >= 29);
  assert.deepEqual(events, [
  "navigate", "navigate", "message", "history", "composer", "send", "render", "close",
  "delay", "navigate", "message", "history", "composer", "send", "render", "close",
]);
fixtureCandidates = [
  { url: "https://www.facebook.com/profile.php?id=123", name: "Haven rose", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=456", name: "Sebastián", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=789", name: "Pretty Girls Around The World", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=890", name: "Sonorense sierreño", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=901", name: "Mécanique", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=912", name: "Nibabi Mo’s", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=923", name: "Alice Smith" },
];
for (const mode of [{ girlsOnly: true }, { excludedNameTokens: ["sebastian"] }]) {
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const strict = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 10, ...mode,
  });
  assert.equal(strict.sent, 1);
  assert.equal(strict.totalEligible, 1);
  assert.equal(strict.skipped, 6);
  assert.deepEqual(strict.sentUrls, ["https://www.facebook.com/profile.php?id=123"]);
  assert.equal(events.filter(event => event === "send").length, 1);
  const scanLines = globalThis.__chromeDmFixture.browserLogs.filter(line => line.includes("Scanned user "));
  assert.equal(scanLines.length, 7, "log one screening decision for each unique profile in the visible list");
  assert(scanLines.some(line =>
    line.includes('Scanned user "Sebastián"') && line.includes("Rejected by Girls Only: Known male or ambiguous name")),
  "include the exact Girls Only rejection reason beside the user's name");
  assert(scanLines.some(line =>
    line.includes('"Alice Smith"') && line.includes("A loaded, non-placeholder profile picture is required")),
  "include the failed photo requirement beside the user's name");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes('User outcome "Haven rose"') && line.includes("SENT — Facebook displayed the outgoing message text")),
  "record the final confirmed-send outcome for the eligible user");
}
console.log("PASS: real dispatcher with Girls Only (new and legacy clients) sends solely to Haven rose; excludes all other screenshot examples and a female-name profile without a photo.");
{
  const filteredCandidates = fixtureCandidates;
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=124", name: "Bambi", photoUrl },
    { url: "https://www.facebook.com/profile.php?id=125", name: "Alice", photoUrl },
  ];
  events.length = 0; waits = 0;
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const excludedName = await runGoogleChromeDm(10_000_000, {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Local fixture only", amount: 1, girlsOnly: false, excludedNameTokens: ["bambi"],
    delayMinSeconds: 0, delayMaxSeconds: 0,
  });
  assert.equal(excludedName.sent, 1);
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes('Scanned user "Bambi"') && line.includes("Matches a configured excluded-name filter")),
  "explain when a user is skipped by the configured excluded-name filter");
  fixtureCandidates = filteredCandidates;
}
fixtureCandidates = fixtureCandidates.slice(1);
events.length = 0; waits = 0;
const none = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 10, girlsOnly: true,
});
assert.equal(none.sent, 0);
assert.deepEqual(events, ["navigate"], "no Message/Send click when no profile qualifies");
events.length = 0; waits = 0;
const disabled = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 1, girlsOnly: false,
});
assert.equal(disabled.sent, 1, "unchecked Girls Only preserves ordinary targeting");
assert.deepEqual(disabled.sentUrls, ["https://www.facebook.com/profile.php?id=456"]);
fixtureCandidates = [
  { url: "https://www.facebook.com/profile.php?id=101", name: "KELLIHATYOFF", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=102", name: "LinaVale", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=103", name: "L1NAVAL3", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=104", name: "KE11I", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=105", name: "Kellinyattof" },
  { url: "https://www.facebook.com/profile.php?id=106", name: "KelliShop", photoUrl },
];
events.length = 0; waits = 0;
const usernames = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 10, girlsOnly: true,
  delayMinSeconds: 0, delayMaxSeconds: 0,
});
assert.equal(usernames.sent, 2);
assert.equal(usernames.skipped, 4);
assert.deepEqual(usernames.sentUrls, [
  "https://www.facebook.com/profile.php?id=101", "https://www.facebook.com/profile.php?id=102",
]);
console.log("PASS: real Girls Only dispatcher accepts the two letters-only username examples and never targets their numeric, missing-picture or shop variants.");
fixtureCandidates = [
  { url: "https://www.facebook.com/profile.php?id=201", name: "Luna Zamorano", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=202", name: "Bambi", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=203", name: "Anya Sweete", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=204", name: "Anna the swedish girl", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=205", name: "breadboy667", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=206", name: "Kristal Beauty Studio", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=207", name: "Rpro gaming", photoUrl },
];
events.length = 0; waits = 0;
const correctedNames = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 10, girlsOnly: true,
  delayMinSeconds: 0, delayMaxSeconds: 0,
});
assert.equal(correctedNames.sent, 3);
assert.equal(correctedNames.skipped, 4);
assert.deepEqual(correctedNames.sentUrls, [201, 202, 203].map(id => `https://www.facebook.com/profile.php?id=${id}`));
console.log("PASS: production dispatcher selects Luna, Bambi and Anya while preserving the screenshot's word-count, numeric and business exclusions.");
fixtureCandidates = [
  { url: "https://www.facebook.com/profile.php?id=301", name: "Sarita Bb", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=302", name: "Agnieszka", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=303", name: "Toshihiro", photoUrl },
  { url: "https://www.facebook.com/profile.php?id=304", name: "Sarita" },
];
events.length = 0; waits = 0;
const international = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 10, girlsOnly: true,
  delayMinSeconds: 0, delayMaxSeconds: 0,
});
assert.equal(international.sent, 2);
assert.equal(international.skipped, 2);
assert.deepEqual(international.sentUrls, [301, 302].map(id => `https://www.facebook.com/profile.php?id=${id}`));
fixtureCandidates = [
  "Lívia Monteiro", "Nicole Misfit", "Alkaline Atropos", "Laura.Flores", "miss belcalis",
  "Andrea Patricia Borja", "Miss John", "Miss Beauty Studio",
].map((name, index) => ({ name, photoUrl, url: `https://www.facebook.com/profile.php?id=${401 + index}` }));
events.length = 0; waits = 0;
const approvedFormats = await runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/profile.php?id=999&sk=followers",
  message: "Local fixture only", amount: 10, girlsOnly: true,
  delayMinSeconds: 0, delayMaxSeconds: 0,
});
assert.equal(approvedFormats.sent, 5);
assert.equal(approvedFormats.skipped, 3);
assert.deepEqual(approvedFormats.sentUrls, [401, 402, 403, 404, 405].map(id => `https://www.facebook.com/profile.php?id=${id}`));
console.log("PASS: production dispatcher targets all five user-confirmed profiles and excludes three-part, male-name and business variants.");
{
  const options = {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Fixture only", amount: 10, skipAlreadyMessaged: true,
    delayMinSeconds: 0, delayMaxSeconds: 0,
  };
  const runWith = async (id, verdict) => {
    fixtureCandidates = [{ url: `https://www.facebook.com/profile.php?id=${id}`, name: "Haven rose", photoUrl }];
    historyVerdict = verdict;
    events.length = 0; waits = 0;
    return runGoogleChromeDm(10_000_000, options);
  };
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const oldThread = await runWith(600, "existing");
  assert.equal(oldThread.sent, 0);
  assert.equal(oldThread.skipped, 1);
  assert.deepEqual(events, ["navigate", "navigate", "message", "history", "close"],
    "close the chat window opened for the skipped existing conversation");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes('User outcome "Haven rose"') &&
    line.includes("SKIPPED — Skip already messaged users is enabled") &&
    line.includes("Facebook showed existing conversation messages")),
  "explain that a prior conversation prevented a new message");
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=612", name: "Repeat Existing" }];
  historyVerdict = "existing";
  events.length = 0; waits = 0;
  const repeatAllowed = await runGoogleChromeDm(10_000_000, {
    ...options,
    amount: 1,
    skipAlreadyMessaged: false,
  });
  assert.equal(repeatAllowed.sent, 1,
    "an existing Facebook conversation can receive a new message when Skip already messaged users is off");
  assert(events.includes("send"), "the unchecked skip setting reaches the Send action for an existing thread");
  const persisted = await runWith(600, "existing");
  assert.equal(persisted.sent, 0);
  assert(events.includes("message") && !events.includes("send"),
    "disk history is still confirmed against the live conversation before skipping");
  fixtureCandidates = [{ url: "https://m.facebook.com/people/Haven/600/?ref=followers", name: "Haven rose", photoUrl }];
  events.length = 0; waits = 0;
  assert.equal((await runGoogleChromeDm(10_000_000, options)).sent, 0);
  assert(events.includes("message") && !events.includes("send"),
    "URL aliases still open the chat and confirm existing text from the screenshot");
  const unknown = await runWith(601, false);
  assert.equal(unknown.sent, 0);
  assert.equal(unknown.failed, 0,
    "a chat that cannot be classified must not be counted as a failed step or end the run");
  assert.equal(unknown.skipped, 1);
  assert(!events.includes("composer") && !events.includes("send"), "unknown history never types or sends");
  const newThread = await runWith(602, "empty");
  assert.equal(newThread.sent, 1);
  const nextRun = await runWith(602, "existing");
  assert.equal(nextRun.sent, 0, "later live chat history prevents another send");
  senderId = "43";
  const otherSender = await runWith(607, "empty");
  assert.equal(otherSender.sent, 1, "different sender is not incorrectly blocked by another account's record");
  senderId = "";
  await assert.rejects(() => runWith(603, "empty"), /account could not be verified/);
  senderId = "42";
  historyVerdict = "existing";
  const imported = await runGoogleChromeDm(10_000_000, {
    ...options, alreadyMessagedUrls: ["https://facebook.com/people/Someone/603/?tracking=old"],
  });
  assert.equal(imported.sent, 0, "legacy frontend history is imported and ID-normalised");
  // Keep a pending attempt after a click exception; inspect the live conversation
  // before deciding whether a retry would duplicate an already accepted message.
  const originalSend = send.click;
  send.click = async () => { events.push("send"); throw new Error("Browser disconnected during Send"); };
  const uncertain = await runWith(604, "empty");
  assert.equal(uncertain.sent, 0);
  assert.equal(uncertain.failed, 1);
  send.click = originalSend;
  const retry = await runWith(604, "existing");
  assert.equal(retry.sent, 0);
  assert.equal(retry.skipped, 1, "pending attempt with a rendered history becomes confirmed without resending");
  assert(!events.includes("send"), "an interrupted send with existing chat history is not repeated");
  fixtureCandidates = [605, 606].map(id => ({
    url: `https://facebook.com/profile.php?id=${id}`, name: "Haven rose", photoUrl,
  }));
  historyVerdict = url => url.includes("id=605") ? "existing" : "empty";
  events.length = 0; waits = 0;
  const skipThenSend = await runGoogleChromeDm(10_000_000, { ...options, amount: 1 });
  assert.equal(skipThenSend.sent, 1, "a skipped existing conversation does not consume the requested amount");
  assert.deepEqual(skipThenSend.sentUrls, ["https://facebook.com/profile.php?id=606"]);
  historyVerdict = "empty";
  // A chat that cannot be classified must skip that user and keep the run alive:
  // one unreadable conversation previously ended the whole run with nothing sent.
  fixtureCandidates = [608, 609].map(id => ({
    url: `https://facebook.com/profile.php?id=${id}`, name: "Haven rose", photoUrl,
  }));
  historyVerdict = url => url.includes("id=608") ? false : "empty";
  events.length = 0; waits = 0;
  const unclassifiedThenSend = await runGoogleChromeDm(10_000_000, { ...options, amount: 1 });
  assert.equal(unclassifiedThenSend.failed, 0, "an unclassified chat is not a failed step and does not end the run");
  assert.equal(unclassifiedThenSend.skipped, 1);
  assert.equal(unclassifiedThenSend.sent, 1, "the run continues to the next profile after skipping an unclassifiable chat");
  assert.deepEqual(unclassifiedThenSend.sentUrls, ["https://facebook.com/profile.php?id=609"]);
  historyVerdict = "empty";
  console.log("PASS: production skip flow handles existing replies, repeated runs, URL aliases, unknown history, imported history, account isolation and interrupted sends.");
}
{
  const options = {
    url: "https://www.facebook.com/profile.php?id=999&sk=followers",
    message: "Fixture only", amount: 1, skipAlreadyMessaged: true,
    delayMinSeconds: 0, delayMaxSeconds: 0,
  };
  let reads = 0;
  collectFixture = () => ++reads < 4 ? [] : [{
    url: "https://www.facebook.com/profile.php?id=702", name: "Luna", photoUrl,
  }];
  globalThis.__chromeDmFixture.autoStopAtEnd = false;
  consecutiveEmptyScrolls = 0;
  consecutiveEmptyScrolls = 0;
  events.length = 0; waits = 0;
  const delayed = await runGoogleChromeDm(10_000_000, options);
  assert.equal(delayed.sent, 1, "late-rendered followers proceed to messaging rather than a silent empty scan");
  assert(reads >= 4, "continue collecting after the first late-rendered row while checking for replacement recipients");
  reads = 0;
  collectFixture = () => [{
    url: `https://www.facebook.com/profile.php?id=${++reads === 1 ? 702 : 703}`, name: "Luna", photoUrl,
  }];
  events.length = 0; waits = 0;
  const moreRows = await runGoogleChromeDm(10_000_000, options);
  assert.equal(moreRows.sent, 1, "all-known first rows do not prevent scanning the next loaded rows");
  assert.deepEqual(moreRows.sentUrls, ["https://www.facebook.com/profile.php?id=703"]);
  collectFixture = null;
  globalThis.__chromeDmFixture.autoStopAtEnd = true;
  fixtureCandidates = [{ url: "https://www.facebook.com/profile.php?id=704", name: "Sebastián", photoUrl }];
  events.length = 0; waits = 0;
  const excluded = await runGoogleChromeDm(10_000_000, { ...options, girlsOnly: true });
  assert.equal(excluded.sent, 0);
  assert.match(excluded.notice, /Send target not reached/);
  assert(!events.includes("message"));
  fixtureCandidates = [
    { url: "https://www.facebook.com/profile.php?id=705", name: "Luna", photoUrl },
    { url: "https://www.facebook.com/profile.php?id=706", name: "Anya", photoUrl },
  ];
  events.length = 0; waits = 0;
  const alreadyHandled = await runGoogleChromeDm(10_000_000, {
    ...options,
    processedUrls: fixtureCandidates.map(candidate => candidate.url),
  });
  assert.equal(alreadyHandled.sent, 0);
  assert.equal(alreadyHandled.attempted, 0);
  assert.match(alreadyHandled.notice, /already handled in saved “Continue where left off” progress/);
  assert(!events.includes("message"), "saved processed recipients are not opened or messaged");
  globalThis.__chromeDmFixture.browserLogs.length = 0;
  const loggedAlreadyHandled = await runGoogleChromeDm(10_000_000, {
    ...options,
    processedUrls: fixtureCandidates.map(candidate => candidate.url),
  });
  assert.equal(loggedAlreadyHandled.sent, 0);
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes('Scanned user "Luna"') && line.includes("Already handled in saved “Continue where left off” progress")),
  "explain why saved continuation progress kept each user from being reopened");
  assert(globalThis.__chromeDmFixture.browserLogs.some(line =>
    line.includes('Scanned user "Anya"') && line.includes("Already handled in saved “Continue where left off” progress")),
  "include an individual reason for every saved-progress user");

  globalThis.__chromeDmFixture.autoStopAtEnd = false;
  consecutiveEmptyScrolls = 0;
  const navigationBaseline = followersTabNavigations.length;
  const initialProcessed = [{ url: "https://www.facebook.com/profile.php?id=707", name: "Luna", photoUrl }];
  const newlyAvailable = [708, 709, 710].map(id => ({
    url: `https://www.facebook.com/profile.php?id=${id}`, name: "Luna", photoUrl,
  }));
  scrollPages.length = 0;
  collectFixture = () => followersTabNavigations.length - navigationBaseline <= 1
    ? initialProcessed
    : newlyAvailable;
  events.length = 0; waits = 0;
  const targetAfterRefresh = await runGoogleChromeDm(10_000_000, {
    ...options,
    amount: 3,
    maxUsers: 1,
    stopAfterMinutes: 0.001,
    processedUrls: initialProcessed.map(candidate => candidate.url),
  });
  assert.equal(
    targetAfterRefresh.sent,
    3,
    `the run refreshes an exhausted list and stays active until its send target is met: ${JSON.stringify({
      result: targetAfterRefresh,
      logs: globalThis.__chromeDmFixture.browserLogs.slice(-20),
      events: events.slice(-30),
    })}`,
  );
  assert.deepEqual(targetAfterRefresh.sentUrls, newlyAvailable.map(candidate => candidate.url));
  assert.equal(targetAfterRefresh.scrollPasses, 0, "the refresh itself does not reset saved scroll progress");
  assert(
    globalThis.__chromeDmFixture.browserLogs.some(line =>
      line.includes("Followers position after refresh: restored=true") && line.includes("top=450")),
    "the Followers refresh restores the captured list position before collecting the next viewport",
  );
  assert(
    globalThis.__chromeDmFixture.browserLogs.some(line =>
      line.includes("Time and user limits will not end this run before its successful-message target")),
    "configured time/user caps cannot end the run early",
  );
  globalThis.__chromeDmFixture.autoStopAtEnd = true;
  collectFixture = null;
  scrollPages.length = 0;

  fixtureCandidates = [711, 712].map(id => ({
    url: `https://www.facebook.com/profile.php?id=${id}`, name: "Luna", photoUrl,
  }));
  messageButtonMissingProfileIds.push("711");
  events.length = 0; waits = 0;
  const failedThenSend = await runGoogleChromeDm(10_000_000, { ...options, amount: 1 });
  messageButtonMissingProfileIds.splice(messageButtonMissingProfileIds.indexOf("711"), 1);
  assert.equal(failedThenSend.failed, 1);
  assert.equal(failedThenSend.sent, 1, "a failed profile is skipped without ending the run before the target");
  assert.deepEqual(failedThenSend.sentUrls, ["https://www.facebook.com/profile.php?id=712"]);
  console.log("PASS: target remains pending across exhausted lists and per-profile failures; only confirmed sends satisfy it.");
}
await assert.rejects(() => runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/", message: "Fixture", delayMinSeconds: 4, delayMaxSeconds: 1,
}), /valid minimum and maximum/);
await assert.rejects(() => runGoogleChromeDm(10_000_000, {
  url: "https://www.facebook.com/", message: "Fixture",
}), /successful-message target/);
const stoppedAt = Date.now();
await waitForGoogleChromeDmDelay(60, () => true);
assert(Date.now() - stoppedAt < 100, "already stopped wait exits immediately");
let stopped = false;
const timer = setTimeout(() => { stopped = true; }, 10);
const duringWait = Date.now();
await waitForGoogleChromeDmDelay(60, () => stopped);
clearTimeout(timer);
assert(Date.now() - duringWait < 1000, "Stop interrupts an active gap");
delete globalThis.__chromeDmFixture;
await fs.rm(historyDirectory, { recursive: true, force: true });
if (previousDebugDir === undefined) delete process.env.EQUINOX_DATA_DIR;
else process.env.EQUINOX_DATA_DIR = previousDebugDir;
await fs.rm(debugDir, { recursive: true, force: true });
console.log("PASS: production send/close flow, one random inter-message gap, invalid range and responsive Stop.");
