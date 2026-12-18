/**
 * Find the composer only inside the one visible chat for the verified profile.
 * Facebook changes composer accessibility labels between Messenger variants,
 * so recipient identity is validated from that chat's header instead.
 */
export function findGoogleChromeDmComposer(expectedName: string): any {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle;
  const editorSelector = "[contenteditable='true'],[role='textbox'],textarea,input[type='text']";
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return !!rect.width && !!rect.height && style.visibility !== "hidden" && style.display !== "none";
  };
  const writable = (node: any) => {
    if (!node?.isConnected || node.disabled || node.readOnly || node.getAttribute("aria-disabled") === "true") return false;
    if (node.getAttribute("contenteditable") === "true" || node.isContentEditable === true) return true;
    if (node.getAttribute("role") === "textbox") return true;
    return node.tagName === "TEXTAREA" || (node.tagName === "INPUT" && node.type === "text");
  };
  const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
  const expected = normalize(expectedName);
  const matchesHeader = (value: string) => {
    const label = normalize(value);
    return label === expected || label.startsWith(`${expected} active now`) ||
      label.startsWith(`${expected} active`) || label.startsWith(`${expected} available`);
  };
  const closePattern = /^close (?:chat|conversation)(?: with .+)?$/i;
  const chatActionPattern = /^(?:send(?: message)?(?: \((?:press )?enter\))?|press enter to send|attach(?: a)? file(?: up to .+)?|attach media)$/i;
  const editors = (Array.from(doc.querySelectorAll(editorSelector)) as any[])
    .filter(editor => visible(editor) && writable(editor));
  const matched: any[] = [];
  for (const editor of editors) {
    let panel = editor.parentElement;
    for (let depth = 0; panel && depth < 12; depth++, panel = panel.parentElement) {
      const panelEditors = (Array.from(panel.querySelectorAll(
        editorSelector,
      )) as any[]).filter(node => visible(node) && writable(node));
      if (panelEditors.length !== 1 || panelEditors[0] !== editor) continue;
      const controls = (Array.from(panel.querySelectorAll("button,[role='button']")) as any[])
        .filter(button => visible(button));
      const closeControls = controls.filter(button => [
          button.getAttribute("aria-label"), button.getAttribute("title"), button.innerText,
        ].some(label => closePattern.test(String(label ?? "").replace(/\s+/g, " ").trim())));
      const hasChatAction = controls.some(button => [
        button.getAttribute("aria-label"), button.getAttribute("title"),
        button.getAttribute("data-tooltip-content"), button.innerText,
      ].some(label => chatActionPattern.test(String(label ?? "").replace(/\s+/g, " ").trim())));
      const labels = Array.from(panel.querySelectorAll(
        "h1,h2,h3,h4,h5,h6,[role='heading'],button,[role='button'],[title],[aria-label]",
      )) as any[];
      const headerMatches = labels.some(node => visible(node) && [
        node.getAttribute("aria-label"), node.getAttribute("title"), node.innerText, node.textContent,
      ].some(value => matchesHeader(String(value ?? ""))));
      const leadingText = String(panel.innerText || "").replace(/^\s+/, "");
      const recipientMatches = headerMatches || matchesHeader(leadingText.split(/\n/u, 1)[0] ?? "");
      if (recipientMatches && (closeControls.length === 1 || hasChatAction)) {
        matched.push(editor);
      }
      break;
    }
  }
  return matched.length === 1 ? matched[0] : false;
}

/**
 * Return selector diagnostics without recording message text or recipient names.
 * Used only when a clicked Message control fails to reveal a verified composer.
 */
export function diagnoseGoogleChromeDmComposer(expectedName: string): {
  path: string;
  visibleEditors: number;
  supportedEditors: number;
  recipientLabelEditors: number;
  visibleCloseControls: number;
  recipientHeaderMatched: boolean;
} {
  const doc = (globalThis as any).document;
  if (!doc) {
    return {
      path: "",
      visibleEditors: 0,
      supportedEditors: 0,
      recipientLabelEditors: 0,
      visibleCloseControls: 0,
      recipientHeaderMatched: false,
    };
  }
  const getStyle = (globalThis as any).getComputedStyle as (element: any) => any;
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return !!rect.width && !!rect.height && style.visibility !== "hidden" && style.display !== "none";
  };
  const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
  const expected = normalize(expectedName);
  const editors = Array.from(doc.querySelectorAll(
    "[contenteditable='true'],[role='textbox'],textarea,input",
  ) as any[]).filter(visible);
  const supported = editors.filter(element =>
    element.matches?.("[contenteditable='true'][role='textbox'],textarea"),
  );
  const recipientLabels = supported.filter(element => {
    const label = [
      element.getAttribute("aria-label"),
      element.getAttribute("placeholder"),
      element.getAttribute("data-placeholder"),
    ].filter(Boolean).join(" ");
    return normalize(label).includes(expected);
  });
  const closeControls = (Array.from(doc.querySelectorAll("button,[role='button']")) as any[])
    .filter(button => visible(button) && [
      button.getAttribute("aria-label"), button.getAttribute("title"), button.innerText,
    ].some(label => /^close (?:chat|conversation)(?: with .+)?$/i.test(String(label ?? "").trim())));
  const headerNodes = Array.from(doc.querySelectorAll(
    "h1,h2,h3,h4,h5,h6,[role='heading'],button,[role='button'],[title],[aria-label]",
  ) as any[]);
  const recipientHeaderMatched = headerNodes.some(node => visible(node) && [
    node.getAttribute("aria-label"), node.getAttribute("title"), node.innerText, node.textContent,
  ].some(value => {
    const label = normalize(String(value ?? ""));
    return label === expected || label.startsWith(`${expected} active`) ||
      label.startsWith(`${expected} available`);
  }));
  return {
    path: String(doc.location?.pathname ?? "").slice(0, 120),
    visibleEditors: editors.length,
    supportedEditors: supported.length,
    recipientLabelEditors: recipientLabels.length,
    visibleCloseControls: closeControls.length,
    recipientHeaderMatched,
  };
}
