import fs from "node:fs";
import path from "node:path";

/** Compare Facebook user IDs, not tracking parameters or profile URL spelling. */
export function googleChromeDmRecipientKey(value: string): string | null {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || !/(^|\.)facebook\.com$/i.test(url.hostname)) return null;
    const id = /^\/profile\.php\/?$/i.test(url.pathname)
      ? url.searchParams.get("id")
      : url.pathname.match(/^\/people\/[^/]+\/(\d+)\/?$/i)?.[1]
        ?? url.pathname.match(/^\/groups\/\d+\/user\/(\d+)\/?$/i)?.[1];
    return id && /^\d+$/.test(id) ? `id:${id}` : null;
  } catch { return null; }
}

/** Build Facebook's native Messenger thread route only from a verified numeric profile ID. */
export function googleChromeDmMessengerThreadUrl(profileUrl: string): string | null {
  const recipientKey = googleChromeDmRecipientKey(profileUrl);
  const recipientId = recipientKey?.match(/^id:(\d+)$/)?.[1];
  return recipientId ? `https://www.facebook.com/messages/t/${recipientId}` : null;
}

type History = {
  version: 1;
  accounts: Record<string, Record<string, string>>;
  pendingAccounts?: Record<string, Record<string, string>>;
};

/** Browser-side check for Facebook's non-sendable Messenger notice, even without a composer. */
export function findGoogleChromeDmUnavailableChat(expectedName: string): boolean {
  const doc = (globalThis as any).document;
  const getStyle = (globalThis as any).getComputedStyle;
  if (!doc || !getStyle) return false;
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = getStyle(node);
    return !!rect.width && !!rect.height && style.display !== "none" && style.visibility !== "hidden";
  };
  const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
  const expected = normalize(expectedName);
  if (!expected) return false;
  const isUnavailable = (value: string) =>
    /\b(?:can't|cannot|can’t) access this chat yet\b/i.test(value) &&
    /\byou(?:'|’)ll be able to send messages when .{1,120}\bnext logs? into messenger\b/i.test(value);
  const noticeNodes = (Array.from(doc.querySelectorAll("body *")) as any[])
    .filter(node => visible(node) && isUnavailable(String(node.innerText || node.textContent || "")));
  for (const noticeNode of noticeNodes) {
    let panel = noticeNode;
    for (let depth = 0; panel && depth < 10; depth++, panel = panel.parentElement) {
      if (!visible(panel)) continue;
      const panelText = String(panel.innerText || panel.textContent || "").replace(/\s+/g, " ");
      if (!isUnavailable(panelText) || !normalize(panelText).includes(expected)) continue;
      const hasCloseControl = (Array.from(panel.querySelectorAll("button,[role='button']")) as any[])
        .some(button => visible(button) && [
          button.getAttribute("aria-label"), button.getAttribute("title"), button.innerText, button.textContent,
        ].some(label => /^(?:close|close chat|close conversation(?: with .+)?)$/i.test(
          String(label ?? "").replace(/\s+/g, " ").trim(),
        )));
      if (hasCloseControl) return true;
    }
  }
  return false;
}

function read(file: string): History {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    const validAccounts = (accounts: unknown) => !!accounts && typeof accounts === "object" &&
      !Array.isArray(accounts) && !Object.values(accounts as object).some(account =>
        !account || typeof account !== "object" || Array.isArray(account) ||
        Object.entries(account).some(([key, at]) => !/^id:\d+$/.test(key) || typeof at !== "string"));
    if (data.version !== 1 || !data.accounts || typeof data.accounts !== "object" ||
        !validAccounts(data.accounts) ||
        (data.pendingAccounts !== undefined && !validAccounts(data.pendingAccounts))) {
      throw new Error("Invalid contact history format");
    }
    return data;
  } catch (error: any) {
    if (error.code === "ENOENT") return { version: 1, accounts: {} };
    throw new Error("Saved message history could not be read; sending was stopped to avoid duplicates.");
  }
}

function write(file: string, data: History): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

export function readGoogleChromeDmContacts(file: string, account: string): Set<string> {
  return new Set(Object.keys(read(file).accounts[account] ?? {}));
}

/** Pending recipients are rechecked against Facebook's live conversation before any retry. */
export function readGoogleChromeDmPendingContacts(file: string, account: string): Set<string> {
  return new Set(Object.keys(read(file).pendingAccounts?.[account] ?? {}));
}

/** Reserve before clicking Send so an interrupted attempt cannot be blindly repeated. */
export function recordGoogleChromeDmPendingContacts(file: string, account: string, urls: string[]): void {
  if (!/^\d+$/.test(account)) throw new Error("Cannot save contact history without a verified Facebook account.");
  const data = read(file);
  const contacts = data.pendingAccounts ??= {};
  const pending = contacts[account] ??= {};
  let changed = false;
  for (const url of urls) {
    const key = googleChromeDmRecipientKey(url);
    if (!key) throw new Error("Cannot record an unverified Facebook recipient.");
    if (data.accounts[account]?.[key]) continue;
    if (!pending[key]) { pending[key] = new Date().toISOString(); changed = true; }
  }
  if (changed) write(file, data);
}

/** Confirmed sends and existing conversations move from pending into saved history. */
export function recordGoogleChromeDmContacts(file: string, account: string, urls: string[]): void {
  if (!/^\d+$/.test(account)) throw new Error("Cannot save contact history without a verified Facebook account.");
  const data = read(file);
  const contacts = data.accounts[account] ??= {};
  let changed = false;
  for (const url of urls) {
    const key = googleChromeDmRecipientKey(url);
    if (!key) throw new Error("Cannot record an unverified Facebook recipient.");
    if (!contacts[key]) { contacts[key] = new Date().toISOString(); changed = true; }
    if (data.pendingAccounts?.[account]?.[key]) {
      delete data.pendingAccounts[account][key];
      changed = true;
    }
  }
  if (!changed) return;
  write(file, data);
}

/** Remove a pending marker only after Facebook confirms the thread is still empty. */
export function clearGoogleChromeDmPendingContacts(file: string, account: string, urls: string[]): void {
  const data = read(file);
  const pending = data.pendingAccounts?.[account];
  if (!pending) return;
  let changed = false;
  for (const url of urls) {
    const key = googleChromeDmRecipientKey(url);
    if (key && pending[key]) {
      delete pending[key];
      changed = true;
    }
  }
  if (changed) write(file, data);
}

/** Remove a stale "already sent" marker only after a live screenshot proves the thread is empty. */
export function clearGoogleChromeDmContacts(file: string, account: string, urls: string[]): void {
  if (!/^\d+$/.test(account)) throw new Error("Cannot clear contact history without a verified Facebook account.");
  const data = read(file);
  const contacts = data.accounts[account];
  if (!contacts) return;
  let changed = false;
  for (const url of urls) {
    const key = googleChromeDmRecipientKey(url);
    if (key && contacts[key]) {
      delete contacts[key];
      changed = true;
    }
  }
  if (changed) write(file, data);
}

/**
 * Browser-side only. Inspect the verified composer's chat, never a sibling chat.
 * False means "still unknown"; waitForFunction must time out rather than send.
 */
export function inspectGoogleChromeDmHistory(
  element: any,
  expectedName = "",
): "existing" | "empty" | "inaccessible" | false {
  const visible = (node: any) => {
    const rect = node.getBoundingClientRect();
    const style = (globalThis as any).getComputedStyle(node);
    return !!rect.width && !!rect.height && style.display !== "none" && style.visibility !== "hidden";
  };
  let chatPanel: any = null;
  let container = element.parentElement;
  for (let depth = 0; container && depth < 12; depth++, container = container.parentElement) {
    const editors = Array.from(container.querySelectorAll("[contenteditable='true'][role='textbox'],textarea"))
      .filter(visible);
    if (editors.length !== 1 || editors[0] !== element) continue;
    const closeButtons = Array.from(container.querySelectorAll("button,[role='button']"))
      .filter((button: any) => visible(button) && [
        button.getAttribute("aria-label"), button.getAttribute("title"), button.innerText,
      ].some(label => /^close (?:chat|conversation)(?: with .+)?$/i.test(String(label ?? "").trim())));
    if (closeButtons.length === 1) {
      chatPanel = container;
      break;
    }
  }
  if (!chatPanel) return false;

  const text = String(chatPanel.innerText || chatPanel.textContent || "").replace(/\s+/g, " ");
  const inaccessibleNotice =
    /\b(?:can't|cannot|can’t) access this chat yet\b/i.test(text) &&
    /\byou(?:'|’)ll be able to send messages when .{1,120}\bnext logs? into messenger\b/i.test(text);
  if (inaccessibleNotice) return "inaccessible";

  // Facebook exposes message rows inside this chat's message log/grid.
  // Inspect only the nearest panel uniquely owning this composer and close
  // control; generic "Messages" regions elsewhere on the page can contain
  // unrelated inbox text and must not mark this conversation as existing.
  const rows = Array.from(chatPanel.querySelectorAll(
    "[role='row'],[data-message-id],[data-messageid],[data-testid='message-container']",
  ));
  if (rows.some((row: any) => {
    if (row.contains(element)) return false;
    const text = String(row.innerText || row.textContent || "").replace(/\s+/g, " ").trim();
    const defaultProfileCard = /people follow this|when you send a message,?\s+.+?\s+(?:will|can) see your public info/i
      .test(text);
    const messageText = defaultProfileCard
      ? text
        .replace(/when you send a message,?\s+.+?\s+(?:will|can) see your public info/ig, " ")
        .replace(new RegExp(expectedName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ")
        .replace(/\b\d+(?:[.,]\d+)?\s*[kmb]?\s+people follow this\b/ig, " ")
        .replace(/\bmodel\b/ig, " ")
        .replace(/\b(?:active now|available|close chat|send|more options|aa)\b/ig, " ")
        .replace(/[\s:·•.,!?-]+/g, "").trim()
      : text;
    const hasMedia = !!row.querySelector("img,image,video,audio,[role='img']");
    return !!messageText || (hasMedia && !defaultProfileCard);
  })) return "existing";
  if (Array.from(chatPanel.querySelectorAll("[aria-busy='true'],[role='progressbar']"))
    .some(visible)) { delete element.__auraDmEmptySince; return false; }

  // Do not infer an empty thread merely from an empty textbox or missing rows.
  // Require Facebook's explicit new-conversation notice, settled across polls.
  // Messenger can include profile-card details in this same panel; those are
  // not conversation history and must not block the explicit empty-thread marker.
  const notice = text.match(/when you send a message,?\s+.+?\s+(?:will|can) see your public info/i);
  if (notice) {
    element.__auraDmEmptySince ??= Date.now();
    return Date.now() - element.__auraDmEmptySince >= 2000 ? "empty" : false;
  }

  // Facebook's newer profile-launched Messenger panel replaces the old
  // "When you send a message..." notice with a centered recipient card and an
  // end-to-end-encryption information control. Require both visible recipient
  // headings (chat header + centered new-thread card), the exact encryption
  // control, and the already-checked absence of message rows before accepting
  // this as an empty thread.
  const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ").trim().toLowerCase();
  const expected = normalize(expectedName);
  const normalizedPanelText = normalize(text);
  const escapedExpected = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const recipientMentions = expected
    ? (normalizedPanelText.match(new RegExp(`(?:^|\\s)${escapedExpected}(?=$|\\s)`, "g")) ?? []).length
    : 0;
  const composerDraft = String(
    element.value ?? element.innerText ?? element.textContent ?? "",
  ).replace(/\s+/g, " ").trim();
  const hasNonFriendProfileIntro =
    /\byou(?:'|’)re not friends on facebook\b/i.test(text) &&
    /\blives in\s+[\p{L}\d]/iu.test(text);
  if (
    expected &&
    recipientMentions >= 2 &&
    hasNonFriendProfileIntro &&
    !composerDraft
  ) {
    // Facebook's compact group-member chat uses a profile intro card instead
    // of either the public-info notice or the encryption notice. The repeated
    // exact recipient name ties that card to this verified composer; message
    // rows and loading state were already checked above.
    element.__auraDmEmptySince ??= Date.now();
    return Date.now() - element.__auraDmEmptySince >= 2000 ? "empty" : false;
  }
  const recipientHeadings = (Array.from(chatPanel.querySelectorAll(
    "h1,h2,h3,h4,h5,h6,[role='heading']",
  )) as any[]).filter((node: any) => visible(node) &&
    normalize(String(node.innerText || node.textContent || "")) === expected);
  const hasEncryptionNotice = (Array.from(chatPanel.querySelectorAll("button,[role='button']")) as any[])
    .some((button: any) => visible(button) && [
      button.getAttribute("aria-label"), button.getAttribute("title"),
      button.innerText, button.textContent,
    ].some(label => /^learn more about end-to-end encryption$/i.test(
      String(label ?? "").replace(/\s+/g, " ").trim(),
    )));
  if (expected && recipientHeadings.length >= 2 && hasEncryptionNotice) {
    element.__auraDmEmptySince ??= Date.now();
    return Date.now() - element.__auraDmEmptySince >= 2000 ? "empty" : false;
  }
  delete element.__auraDmEmptySince;
  return false;
}
