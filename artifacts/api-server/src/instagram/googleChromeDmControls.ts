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

/** Resolve the first blue primary control from the rendered profile's main content. */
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
  const main = doc.querySelector("main,[role='main']");
  if (!main) return false;
  return (Array.from(main.querySelectorAll("button,[role='button']")) as any[])
    .find(isFacebookBlue) ?? false;
}

/**
 * Runs in the browser via Puppeteer. Closes every Messenger chat panel that is
 * currently rendered — the floating panel can also be stacked, so more than one
 * chat may be open at a time. Works from the document alone (no element handle),
 * because a handle-based close lookup can time out on Facebook's renderer.
 * Returns how many close controls were clicked and how many chat composers are
 * still visible afterwards.
 */
export function closeGoogleChromeDmChats(): { clicked: number; remaining: number } {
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
  const isCloseControl = (button: any) => {
    if (!visible(button) || button.disabled || button.getAttribute("aria-disabled") === "true") return false;
    const labels = [
      button.getAttribute("aria-label"), button.getAttribute("title"),
      button.getAttribute("data-tooltip-content"),
      (button.innerText || "").replace(/\s+/g, " ").trim(),
    ].filter(Boolean).map((label: string) => String(label).replace(/\s+/g, " ").trim());
    return labels.some(label => /^close\b/i.test(label) &&
      !/minimi[sz]e|collapse|expand|maximi[sz]e|close other/i.test(label));
  };
  const composers = (Array.from(doc.querySelectorAll(editors)) as any[]).filter(visible);
  let clicked = 0;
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
  const remaining = (Array.from(doc.querySelectorAll(editors)) as any[]).filter(visible).length;
  return { clicked, remaining };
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
