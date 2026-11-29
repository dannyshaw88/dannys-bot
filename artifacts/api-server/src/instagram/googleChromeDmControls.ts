/**
 * Runs in the browser via Puppeteer. Keep all dependencies inside this function.
 * Search outward from the verified composer, never in a different conversation.
 */
export function findGoogleChromeDmControl(element: any, action: "send" | "close"): any {
  const getStyle = (globalThis as any).getComputedStyle;
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const editors = "[contenteditable='true'][role='textbox'],textarea";
  let container = element.parentElement;
  for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
    // Do not escape into a shared container holding another chat or composer.
    if (Array.from(container.querySelectorAll(editors)).some(node => node !== element && visible(node))) return null;
    const matches = (Array.from(container.querySelectorAll("button,[role='button']")) as any[])
      .filter(button => {
        if (!visible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") return false;
        const labels = [
          button.getAttribute("aria-label"), button.getAttribute("title"),
          button.getAttribute("data-tooltip-content"), button.innerText,
        ].filter(Boolean).map((label: string) => label.replace(/\s+/g, " ").trim());
        return labels.some(label => action === "send"
          ? /^(?:send(?: message)?(?: \((?:press )?enter\))?|press enter to send)$/i.test(label)
          : /^close (?:chat|conversation)(?: with .+)?$/i.test(label));
      });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }
  return null;
}

/**
 * Resolve the profile's blue primary control (the blue filled call-to-action).
 *
 * Selection stays colour-only: the label is never used to *find* the control on
 * the profile itself, so a rename cannot silently retarget the click. What can
 * change is where Facebook renders that control. On some profiles it is not
 * inside `main` at all and it is an anchor rather than a button — that is how a
 * logged-out-style header ended up showing a blue Sign up control the run could
 * not see, which made the Message wait time out and stop the whole run.
 *
 * Outside `main` only controls whose label says what they are may be used, so an
 * unrelated blue control can never be clicked by mistake: a blue Message control
 * stays clickable, and a blue Sign up / Log in control is returned so the caller
 * can skip just that user.
 */
export function findGoogleChromeDmMessageButton(): any {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  const isFacebookBlue = (element: any) => {
    const styledNodes = [element, ...Array.from(element.querySelectorAll("*") as any[]).slice(0, 80)];
    return styledNodes.some(node => {
      const background = String(getStyle(node).backgroundColor ?? "");
      const match = background.match(/rgba?\(([^)]+)\)/i);
      if (!match) return false;
      const channels = match[1].match(/[\d.]+/g)?.map(Number) ?? [];
      if (channels.length < 3 || (channels[3] ?? 1) < 0.5) return false;
      const [red, green, blue] = channels;
      const max = Math.max(red, green, blue);
      const min = Math.min(red, green, blue);
      if (max < 100 || max === min) return false;
      let hue: number;
      if (max === red) hue = ((green - blue) / (max - min)) % 6;
      else if (max === green) hue = (blue - red) / (max - min) + 2;
      else hue = (red - green) / (max - min) + 4;
      hue = (hue * 60 + 360) % 360;
      return hue >= 195 && hue <= 235 && (max - min) / max >= 0.5;
    });
  };
  const controls = "button,[role='button'],a[href]";
  const editors = "[contenteditable='true'][role='textbox'],textarea";
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const enabled = (node: any) => !node.disabled && node.getAttribute?.("aria-disabled") !== "true";
  const labelsOf = (node: any) => [
    node.getAttribute?.("aria-label"), node.getAttribute?.("title"),
    node.getAttribute?.("data-tooltip-content"), node.innerText, node.textContent,
  ].filter(Boolean).map((value: unknown) => String(value).replace(/\s+/g, " ").trim());
  const isMessageControl = (node: any) => labelsOf(node).some(value => /^message$/i.test(value));
  const isSignupControl = (node: any) => labelsOf(node).some(value =>
    /(?:^|\b)(?:sign\s?up|log\s?in|register|join(?:\s+facebook)?|create\s+(?:new\s+)?account)(?:\b|$)/i.test(value));
  // A control inside an already-open chat belongs to that chat, not to the profile
  // whose page is being read.
  const insideOpenChat = (node: any) => {
    let container = node?.parentElement;
    for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
      if (typeof container.querySelectorAll !== "function") continue;
      if ((Array.from(container.querySelectorAll(editors)) as any[]).some(editor =>
        typeof editor.getBoundingClientRect === "function" && visible(editor))) return true;
    }
    return false;
  };
  const blueControls = (scope: any) => scope && typeof scope.querySelectorAll === "function"
    ? (Array.from(scope.querySelectorAll(controls)) as any[])
      .filter(node => typeof node.getBoundingClientRect === "function" && visible(node) && enabled(node) &&
        !insideOpenChat(node) && isFacebookBlue(node))
    : [];

  // The profile's own primary control inside main — the normal case.
  const main = typeof doc?.querySelector === "function" ? doc.querySelector("main,[role='main']") : null;
  const fromMain = blueControls(main)[0];
  if (fromMain) return fromMain;

  // Otherwise accept, from anywhere on the page, the blue control whose label
  // identifies it: a Message control stays clickable, a Sign up / Log in control
  // is handed back so the caller skips this user instead of ending the run.
  const identified = blueControls(doc).filter(node => isMessageControl(node) || isSignupControl(node));
  return identified.find(isMessageControl) ?? identified[0] ?? false;
}

/**
 * Runs in the browser via Puppeteer. Closes every Messenger chat panel that is
 * currently rendered — the floating panel can also be stacked, so more than one
 * chat may be open at a time. Works from the document alone (no element handle),
 * because a handle-based close lookup can time out on Facebook's renderer.
 * Returns how many close controls were clicked and how many chat composers are
 * still visible afterwards.
 */
export function closeGoogleChromeDmChats(): { clicked: number; remaining: number; closeLabels: string[] } {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
  const visible = (node: any) => {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const editors = "[contenteditable='true'][role='textbox'],textarea";
  const labelsOf = (node: any) => [
    node?.getAttribute?.("aria-label"), node?.getAttribute?.("title"),
    node?.getAttribute?.("data-tooltip-content"),
    (node?.innerText || "").replace(/\s+/g, " ").trim(),
  ].filter(Boolean).map((label: unknown) => String(label).replace(/\s+/g, " ").trim());
  // Facebook labels its chat close control "Close" / "Close chat"; some Page
  // panels use "Hide chat" for the same ✕. Both close the window; Minimize and
  // the other chat controls must never be used.
  const isCloseControl = (button: any) => {
    if (!visible(button) || button.disabled || button.getAttribute?.("aria-disabled") === "true") return false;
    return labelsOf(button).some(label => /^(?:close|hide chat)\b/i.test(label) &&
      !/minimi[sz]e|collapse|expand|maximi[sz]e|close other/i.test(label));
  };
  const composers = (Array.from(doc.querySelectorAll(editors)) as any[]).filter(visible);
  let clicked = 0;
  const unmatchedLabels: string[] = [];
  // Records what a chat panel offered instead of a recognisable Close control, so
  // a panel that stays open explains itself in the debug log.
  const describePanel = (composer: any) => {
    let container = composer.parentElement;
    for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
      if ((Array.from(container.querySelectorAll(editors)) as any[])
        .some(node => node !== composer && visible(node))) break;
      const controls = Array.from(container.querySelectorAll("button,[role='button']")) as any[];
      const labels = controls.flatMap(labelsOf).filter(Boolean).slice(0, 8);
      if (labels.length) return labels;
    }
    return [];
  };
  for (const composer of composers) {
    let container = composer.parentElement;
    for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
      // Never close through a shared container that holds another chat's composer.
      if ((Array.from(container.querySelectorAll(editors)) as any[])
        .some(node => node !== composer && visible(node))) break;
      const controls = (Array.from(container.querySelectorAll("button,[role='button']")) as any[])
        .filter(isCloseControl);
      if (controls.length) {
        if (controls.length === 1) {
          try { controls[0].click(); clicked++; } catch {}
        }
        break;
      }
    }
  }
  const stillOpen = (Array.from(doc.querySelectorAll(editors)) as any[]).filter(visible);
  for (const composer of stillOpen) unmatchedLabels.push(...describePanel(composer));
  return { clicked, remaining: stillOpen.length, closeLabels: [...new Set(unmatchedLabels)].slice(0, 8) };
}

/**
 * Runs in the browser via Puppeteer against the blue control already selected by
 * colour. Facebook sometimes shows a blue "Sign up" / "Log in" control instead of
 * "Message" on profiles it will not let this account message; clicking it opens a
 * registration dialog and derails the run, so the caller skips that user.
 */
export function isGoogleChromeDmSignupControl(element: any): boolean {
  if (!element) return false;
  const labels = [
    element.innerText, element.textContent,
    element.getAttribute?.("aria-label"), element.getAttribute?.("title"),
    element.getAttribute?.("data-tooltip-content"),
  ];
  return labels.filter(Boolean).some((label: string) =>
    /(?:^|\b)(?:sign\s?up|log\s?in|register|join(?:\s+facebook)?|create\s+(?:new\s+)?account)(?:\b|$)/i
      .test(String(label).replace(/\s+/g, " ").trim()),
  );
}

/**
 * Runs in the browser via Puppeteer. True when the blue primary control the run
 * resolved is a WhatsApp control rather than Message. Facebook renders WhatsApp
 * as the filled blue control on profiles that link WhatsApp, and clicking it
 * opens a WhatsApp surface instead of a Messenger composer, so the caller skips
 * that user instead of entering the run's message there.
 */
export function isGoogleChromeDmWhatsappControl(element: any): boolean {
  if (!element) return false;
  const labels = [
    element.innerText, element.textContent,
    element.getAttribute?.("aria-label"), element.getAttribute?.("title"),
    element.getAttribute?.("data-tooltip-content"),
  ];
  return labels.filter(Boolean).some((label: string) =>
    /^(?:send\s+|message\s+(?:on|via)\s+|chat\s+(?:on|via)\s+)?whats\s?app(?:\s+message)?$/i
      .test(String(label).replace(/\s+/g, " ").trim()),
  );
}

/**
 * Runs in the browser via Puppeteer. Reports what the primary-control search saw
 * when no Message control could be clicked, so the debug log separates a control
 * that never rendered from a profile that shows Sign up / Log in instead.
 */
export function diagnoseGoogleChromeDmMessageTarget(): Record<string, unknown> {
  const doc = (globalThis as any).document;
  if (!doc || typeof doc.querySelectorAll !== "function") return { error: "no-document" };
  const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
  const controls = "button,[role='button'],a[href]";
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const isBlue = (node: any) => [node, ...Array.from(node.querySelectorAll("*") as any[]).slice(0, 80)].some(styled => {
    const match = String(getStyle(styled).backgroundColor ?? "").match(/rgba?\(([^)]+)\)/i);
    if (!match) return false;
    const channels = match[1].match(/[\d.]+/g)?.map(Number) ?? [];
    if (channels.length < 3 || (channels[3] ?? 1) < 0.5) return false;
    const [red, green, blue] = channels;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    if (max < 100 || max === min) return false;
    let hue: number;
    if (max === red) hue = ((green - blue) / (max - min)) % 6;
    else if (max === green) hue = (blue - red) / (max - min) + 2;
    else hue = (red - green) / (max - min) + 4;
    hue = (hue * 60 + 360) % 360;
    return hue >= 195 && hue <= 235 && (max - min) / max >= 0.5;
  });
  const labelsOf = (node: any) => [
    node.getAttribute?.("aria-label"), node.getAttribute?.("title"),
    node.getAttribute?.("data-tooltip-content"), node.innerText,
  ].filter(Boolean).map((value: unknown) => String(value).replace(/\s+/g, " ").trim());
  const nodes = (Array.from(doc.querySelectorAll(controls)) as any[])
    .filter(node => typeof node.getBoundingClientRect === "function" && visible(node));
  const blue = nodes.filter(isBlue);
  const main = typeof doc.querySelector === "function" ? doc.querySelector("main,[role='main']") : null;
  return {
    readyState: doc.readyState ?? "unknown",
    hasMain: !!main,
    visibleControls: nodes.length,
    blueControls: blue.length,
    blueLabels: blue.slice(0, 6).map(node => labelsOf(node)[0] ?? ""),
    blueInMain: main?.contains ? blue.some(node => main.contains(node)) : false,
    messageControlVisible: nodes.some(node => labelsOf(node).some(value => /^message$/i.test(value))),
    whatsappControlVisible: blue.some(node => labelsOf(node).some(value =>
      /^(?:send\s+|message\s+(?:on|via)\s+|chat\s+(?:on|via)\s+)?whats\s?app(?:\s+message)?$/i.test(value))),
    signupControlVisible: blue.some(node => labelsOf(node).some(value =>
      /(?:^|\b)(?:sign\s?up|log\s?in|register|join(?:\s+facebook)?|create\s+(?:new\s+)?account)(?:\b|$)/i.test(value))),
  };
}
