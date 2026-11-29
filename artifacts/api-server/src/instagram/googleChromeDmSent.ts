/**
 * Confirms that a DM really appeared in a conversation before the run counts it.
 *
 * Every function here runs inside the Facebook page, so each one must stay
 * self-contained: Puppeteer serialises the function source, and any reference to
 * a module-level binding would throw inside the browser frame.
 *
 * The check is also deliberately document-scoped. Facebook re-creates the
 * composer node when a message is submitted, so an element handle captured
 * before the Send click is usually detached by the time the result is read. The
 * old element-scoped check failed forever because of that, and the run stopped
 * after the first message even though Facebook had delivered it.
 */

/**
 * Runs in the browser via Puppeteer. True when the exact outgoing text is
 * visibly rendered in a conversation and no composer still holds it as a draft.
 */
export function inspectGoogleChromeDmSentMessage(expectedText: string): boolean {
  const doc = (globalThis as any).document;
  if (!doc) return false;
  const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
  const normalize = (value: unknown) => String(value ?? "")
    .replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
  const expected = normalize(expectedText);
  if (!expected) return false;

  const editorSelector = "[contenteditable='true'][role='textbox'],textarea";
  const textNodes = "div,span,p,li,section,h1,h2,h3,button,[role='row'],[role='listitem'],[data-message-id],[data-messageid]";
  const viewportWidth = doc.documentElement?.clientWidth ?? (globalThis as any).innerWidth ?? 0;
  const viewportHeight = doc.documentElement?.clientHeight ?? (globalThis as any).innerHeight ?? 0;
  const visible = (node: any) => {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 &&
      rect.right > 0 && rect.bottom > 0 &&
      (!viewportWidth || rect.left < viewportWidth) &&
      (!viewportHeight || rect.top < viewportHeight) &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const text = (node: any) => normalize(node?.innerText ?? node?.textContent ?? node?.value);
  const editors = () => (Array.from(doc.querySelectorAll(editorSelector)) as any[]).filter(visible);
  const insideEditor = (node: any) => editors().some(editor => editor === node || editor.contains?.(node));
  const closeLabels = (node: any) => [
    node?.getAttribute?.("aria-label"), node?.getAttribute?.("title"),
    node?.getAttribute?.("data-tooltip-content"), text(node),
  ].filter(Boolean).map(value => normalize(value));
  const isCloseControl = (button: any) => visible(button) && closeLabels(button)
    .some(value => /^close\b/i.test(value) && !/minimi[sz]e|collapse|expand|maximi[sz]e|close other/i.test(value));
  /** The chat panel that owns this composer: exactly one visible composer, one close control. */
  const panelFor = (editor: any) => {
    let container = editor.parentElement;
    for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
      const panelEditors = (Array.from(container.querySelectorAll(editorSelector)) as any[]).filter(visible);
      if (panelEditors.length !== 1 || panelEditors[0] !== editor) continue;
      const closes = (Array.from(container.querySelectorAll("button,[role='button']")) as any[]).filter(isCloseControl);
      if (closes.length === 1) return container;
      if (closes.length > 1) return null;
    }
    return null;
  };
  /** Any ancestor that looks like a chat surface: it holds a composer or a chat close control. */
  const insideChatPanel = (node: any) => {
    let container = node?.parentElement;
    for (let depth = 0; container && depth < 14; depth++, container = container.parentElement) {
      if ((Array.from(container.querySelectorAll(editorSelector)) as any[]).some(visible)) return true;
      const closes = (Array.from(container.querySelectorAll("button,[role='button']")) as any[]).filter(isCloseControl);
      if (closes.length && (container.querySelectorAll("img") as any[]).length) return true;
    }
    return false;
  };

  // Text still sitting in an open composer means the message was never submitted.
  if (editors().some(editor => text(editor).includes(expected))) return false;

  // Preferred: the exact text rendered anywhere inside the chat panel that owns
  // the (now empty) composer — row markup varies between Facebook builds.
  for (const editor of editors()) {
    const panel = panelFor(editor);
    if (!panel) continue;
    const rendered = (Array.from(panel.querySelectorAll(textNodes)) as any[])
      .some(node => visible(node) && !insideEditor(node) && text(node).includes(expected));
    if (rendered) return true;
  }

  // Fallback for panel markup we cannot identify: the innermost visible element
  // whose whole text is exactly the message, inside a chat surface, never a composer.
  return (Array.from(doc.querySelectorAll(textNodes)) as any[]).some(node => {
    if (!visible(node) || insideEditor(node) || text(node) !== expected) return false;
    const nested = (Array.from(node.children) as any[]).some(child => text(child) === expected);
    return !nested && insideChatPanel(node);
  });
}

/**
 * Runs in the browser via Puppeteer. Re-clicks Send when the message is still
 * sitting in its composer, which is what a swallowed click looks like. Returns
 * true only when a Send control was actually clicked.
 */
export function clickGoogleChromeDmSend(expectedText: string): boolean {
  const doc = (globalThis as any).document;
  if (!doc) return false;
  const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
  const normalize = (value: unknown) => String(value ?? "")
    .replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
  const expected = normalize(expectedText);
  if (!expected) return false;

  const editorSelector = "[contenteditable='true'][role='textbox'],textarea";
  const viewportWidth = doc.documentElement?.clientWidth ?? (globalThis as any).innerWidth ?? 0;
  const viewportHeight = doc.documentElement?.clientHeight ?? (globalThis as any).innerHeight ?? 0;
  const visible = (node: any) => {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
      (!viewportWidth || rect.left < viewportWidth) &&
      (!viewportHeight || rect.top < viewportHeight) &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const text = (node: any) => normalize(node?.innerText ?? node?.textContent ?? node?.value);
  const isSendControl = (button: any) => {
    if (!visible(button) || button.disabled || button.getAttribute?.("aria-disabled") === "true") return false;
    return [
      button.getAttribute?.("aria-label"), button.getAttribute?.("title"),
      button.getAttribute?.("data-tooltip-content"), text(button),
    ].filter(Boolean).map(value => normalize(value))
      .some(value => /^(?:send(?: message)?(?: \((?:press )?enter\))?|press enter to send)$/i.test(value));
  };

  const editor = (Array.from(doc.querySelectorAll(editorSelector)) as any[])
    .filter(visible).find(node => text(node).includes(expected));
  if (!editor) return false;
  let container = editor.parentElement;
  for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
    const others = (Array.from(container.querySelectorAll(editorSelector)) as any[])
      .some(node => node !== editor && visible(node));
    if (others) break;
    const controls = (Array.from(container.querySelectorAll("button,[role='button']")) as any[]).filter(isSendControl);
    if (controls.length === 1) {
      try { controls[0].click(); return true; } catch { return false; }
    }
    if (controls.length > 1) return false;
  }
  return false;
}

/**
 * Runs in the browser via Puppeteer. Reports what the page looked like when a
 * send could not be confirmed, so the debug log explains the next failure
 * instead of only saying that confirmation timed out.
 */
export function diagnoseGoogleChromeDmSendState(expectedText: string): Record<string, unknown> {
  const doc = (globalThis as any).document;
  const normalize = (value: unknown) => String(value ?? "")
    .replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
  const expected = normalize(expectedText);
  if (!doc) return { error: "no-document" };
  const getStyle = (globalThis as any).getComputedStyle as (node: any) => any;
  const editorSelector = "[contenteditable='true'][role='textbox'],textarea";
  const textNodes = "div,span,p,li,section,h1,h2,h3,button,[role='row'],[role='listitem'],[data-message-id],[data-messageid]";
  const viewportWidth = doc.documentElement?.clientWidth ?? (globalThis as any).innerWidth ?? 0;
  const viewportHeight = doc.documentElement?.clientHeight ?? (globalThis as any).innerHeight ?? 0;
  const visible = (node: any) => {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
      (!viewportWidth || rect.left < viewportWidth) &&
      (!viewportHeight || rect.top < viewportHeight) &&
      style.visibility !== "hidden" && style.display !== "none";
  };
  const text = (node: any) => normalize(node?.innerText ?? node?.textContent ?? node?.value);
  const editors = () => (Array.from(doc.querySelectorAll(editorSelector)) as any[]).filter(visible);
  const isCloseControl = (button: any) => visible(button) && [
    button.getAttribute?.("aria-label"), button.getAttribute?.("title"), text(button),
  ].filter(Boolean).map(value => normalize(value))
    .some(value => /^close\b/i.test(value) && !/minimi[sz]e|collapse|expand|maximi[sz]e|close other/i.test(value));
  const panelFor = (editor: any) => {
    let container = editor.parentElement;
    for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
      const panelEditors = (Array.from(container.querySelectorAll(editorSelector)) as any[]).filter(visible);
      if (panelEditors.length !== 1 || panelEditors[0] !== editor) continue;
      if ((Array.from(container.querySelectorAll("button,[role='button']")) as any[]).filter(isCloseControl).length === 1) return container;
    }
    return null;
  };
  const textNodesFound = Array.from(doc.querySelectorAll(textNodes)) as any[];
  return {
    expectedLength: expected.length,
    visibleComposers: editors().length,
    composerTexts: editors().map(editor => text(editor).slice(0, 60)),
    identifiedPanels: editors().filter(editor => panelFor(editor)).length,
    closeLabels: (Array.from(doc.querySelectorAll("button,[role='button']")) as any[])
      .filter(isCloseControl).slice(0, 6).map(node => text(node).slice(0, 30)),
    containsMatches: textNodesFound.filter(node => text(node).includes(expected)).length,
    exactMatches: textNodesFound.filter(node => text(node) === expected).length,
    renderedRows: (Array.from(doc.querySelectorAll("[role='row'],[data-message-id],[data-messageid]")) as any[]).length,
  };
}
