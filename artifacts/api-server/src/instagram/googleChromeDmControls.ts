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

/** Find the live file-attachment button inside the verified recipient's chat. */
export function findGoogleChromeDmAttachFileControl(composer: any): any {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle;
  if (!doc || !composer?.isConnected) return false;
  const editors = "[contenteditable='true'][role='textbox'],textarea";
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const labelsOf = (button: any) => {
    const nodes = [button, ...Array.from(
      button.querySelectorAll?.("[aria-label],[title],[data-tooltip-content]") ?? [],
    ) as any[]];
    return nodes.flatMap(node => [
      node.getAttribute?.("aria-label"),
      node.getAttribute?.("title"),
      node.getAttribute?.("data-tooltip-content"),
      node.innerText,
      node.textContent,
    ]).filter(Boolean).map((label: string) => String(label).replace(/\s+/g, " ").trim());
  };
  let container = composer.parentElement;
  for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
    if ((Array.from(container.querySelectorAll(editors)) as any[])
      .some(node => node !== composer && visible(node))) return false;
    const matches = (Array.from(container.querySelectorAll("button,[role='button']")) as any[])
      .filter(button => {
        if (!visible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") return false;
        const labels = labelsOf(button);
        return labels.some(label => /\battach\b/i.test(label) && /\bfiles?\b/i.test(label));
      });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return false;
  }
  return false;
}

/** Verify the selected video input belongs to the still-live recipient composer. */
export function inspectGoogleChromeDmVideoDraft(composer: any, expectedFileName: string): boolean {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle;
  if (!doc || !composer?.isConnected) return false;
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };

  // Messenger may have several chats/editors open. Identify this recipient's
  // panel from the supplied composer and its own close control; never require
  // the whole Facebook page to contain only one editor.
  const composerRect = composer.getBoundingClientRect();
  let container = composer.parentElement;
  let chatPanel: any = null;
  for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
    const visibleEditors = (Array.from(container.querySelectorAll(
      "[contenteditable='true'][role='textbox'],textarea",
    )) as any[]).filter(visible);
    if (visibleEditors.length !== 1 || visibleEditors[0] !== composer) continue;
    const closeControls = (Array.from(container.querySelectorAll("button,[role='button']")) as any[])
      .filter(button => visible(button) && [
        button.getAttribute("aria-label"), button.getAttribute("title"),
        button.getAttribute("data-tooltip-content"), button.innerText,
      ].filter(Boolean).some((label: string) =>
        /^close (?:chat|conversation)(?: with .+)?$/i.test(label.replace(/\s+/g, " ").trim()),
      ));
    if (closeControls.length === 1) {
      chatPanel = container;
      break;
    }
  }
  if (!chatPanel) return false;

  const expected = String(expectedFileName ?? "").trim().toLowerCase();
  if (!expected) return false;
  const populatedInputs = (Array.from(chatPanel.querySelectorAll("input[type='file']")) as any[])
    .filter(input => Array.from(input.files ?? []).length > 0);
  const matchingInputs = populatedInputs
    .filter(input => Array.from(input.files ?? []).some((file: any) =>
      String(file?.name ?? "").toLowerCase() === expected,
    ));
  if (matchingInputs.length === 1) return true;
  if (populatedInputs.length > 0) return false;

  // Facebook consumes the selected File into its React draft and may clear
  // input.files immediately. In that state, the rendered attachment preview
  // adjacent to this composer is the durable evidence that the video is queued.
  const previews = (Array.from(chatPanel.querySelectorAll("img,video,[role='img']")) as any[])
    .filter(node => {
      if (!visible(node)) return false;
      const rect = node.getBoundingClientRect();
      const size = Math.min(rect.width, rect.height);
      const nearComposer = rect.bottom <= composerRect.top + 72 &&
        rect.bottom >= composerRect.top - 300 &&
        rect.right >= composerRect.left - 24 &&
        rect.left <= composerRect.right + 24;
      return size >= 32 && nearComposer;
    });
  return previews.length > 0;
}

/** Confirm a sent video is visible in the same chat whose composer is still open. */
export function inspectGoogleChromeDmSentVideo(expectedFileName: string): boolean {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle;
  if (!doc) return false;
  const editorSelector = "[contenteditable='true'][role='textbox'],textarea";
  const visible = (node: any) => {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const editors = (Array.from(doc.querySelectorAll(editorSelector)) as any[]).filter(visible);
  if (editors.length !== 1) return false;
  const editor = editors[0];
  let panel: any = null;
  let container = editor.parentElement;
  for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
    const panelEditors = (Array.from(container.querySelectorAll(editorSelector)) as any[]).filter(visible);
    if (panelEditors.length !== 1 || panelEditors[0] !== editor) continue;
    const closeControls = (Array.from(container.querySelectorAll("button,[role='button']")) as any[])
      .filter(button => visible(button) && [
        button.getAttribute("aria-label"), button.getAttribute("title"),
        button.getAttribute("data-tooltip-content"), button.innerText,
      ].filter(Boolean).some((label: string) =>
        /^close (?:chat|conversation)(?: with .+)?$/i.test(label.replace(/\s+/g, " ").trim()),
      ));
    if (closeControls.length === 1) {
      panel = container;
      break;
    }
    if (closeControls.length > 1) return false;
  }
  if (!panel) return false;

  const expected = String(expectedFileName ?? "").trim().toLowerCase();
  if (expected) {
    const textNodes = (Array.from(panel.querySelectorAll("div,span,p,li,a,[role='img'],[aria-label],[title]")) as any[]);
    if (textNodes.some(node => visible(node) && [
      node.innerText, node.textContent, node.getAttribute("aria-label"), node.getAttribute("title"),
    ].filter(Boolean).some((value: string) => value.toLowerCase().includes(expected)))) return true;
  }
  return (Array.from(panel.querySelectorAll("video")) as any[])
    .some(visible);
}

/** Find the exact, live Message button; colour and position are not identifiers. */
export function findGoogleChromeDmMessageButton(): any {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  if (!doc || typeof doc.querySelectorAll !== "function") return false;
  // Facebook group-member profile pages may render Message as a plain link and
  // omit a semantic <main>. Include links, then rely on exact labels and a unique
  // visible candidate rather than on the tag or an assumed page landmark.
  const controls = "button,[role='button'],a[href]";
  const editors = "[contenteditable='true'][role='textbox'],textarea";
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const enabled = (node: any) => !node.disabled && node.getAttribute?.("aria-disabled") !== "true";
  const isExactMessage = (node: any) => [
    node.getAttribute?.("aria-label"), node.getAttribute?.("title"),
    node.getAttribute?.("data-tooltip-content"), node.innerText, node.textContent,
  ].filter(Boolean).some((value: unknown) => /^message$/i.test(String(value).replace(/\s+/g, " ").trim()));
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
  const main = typeof doc?.querySelector === "function" ? doc.querySelector("main,[role='main']") : null;
  const messageControls = (Array.from(doc.querySelectorAll(controls)) as any[])
    .filter(node => typeof node.getBoundingClientRect === "function" && visible(node) &&
      enabled(node) && !insideOpenChat(node) && isExactMessage(node));
  const inProfile = main?.contains
    ? messageControls.filter(node => main.contains(node))
    : [];
  if (inProfile.length === 1) return inProfile[0];
  if (inProfile.length > 1) return false;
  return messageControls.length === 1 ? messageControls[0] : false;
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
  const exactMessageNodes = nodes.filter(node => labelsOf(node).some(value => /^message$/i.test(value)));
  const blue = nodes.filter(isBlue);
  const main = typeof doc.querySelector === "function" ? doc.querySelector("main,[role='main']") : null;
  return {
    readyState: doc.readyState ?? "unknown",
    hasMain: !!main,
    visibleControls: nodes.length,
    blueControls: blue.length,
    blueLabels: blue.slice(0, 6).map(node => labelsOf(node)[0] ?? ""),
    blueInMain: main?.contains ? blue.some(node => main.contains(node)) : false,
    messageControlVisible: exactMessageNodes.length > 0,
    exactMessageCandidates: exactMessageNodes.length,
    messageCandidateTags: exactMessageNodes.map(node => String(node.tagName ?? "unknown").toLowerCase()),
    whatsappControlVisible: blue.some(node => labelsOf(node).some(value =>
      /^(?:send\s+|message\s+(?:on|via)\s+|chat\s+(?:on|via)\s+)?whats\s?app(?:\s+message)?$/i.test(value))),
    signupControlVisible: blue.some(node => labelsOf(node).some(value =>
      /(?:^|\b)(?:sign\s?up|log\s?in|register|join(?:\s+facebook)?|create\s+(?:new\s+)?account)(?:\b|$)/i.test(value))),
  };
}
