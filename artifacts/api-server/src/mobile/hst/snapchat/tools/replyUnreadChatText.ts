export function normalizeSnapchatContactLabel(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{P}\p{S}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

export function resolveReplySpinSyntax(
  text: string,
  random: () => number = Math.random,
): string {
  return text.replace(/\{([^{}]+)\}|\[([^[\]]+)\]/g, (match, curly: string | undefined, square: string | undefined) => {
    const content = curly ?? square ?? "";
    if (!content.includes("|")) return match;
    const choices = content.split("|");
    const index = Math.min(choices.length - 1, Math.floor(random() * choices.length));
    return choices[index];
  });
}

export function stripSnapchatPeerNamePrefix(value: string, peerName: string): string | undefined {
  const separator = value.indexOf(":");
  if (separator < 0) return undefined;
  const label = value.slice(0, separator).trim();
  if (
    !label ||
    normalizeSnapchatContactLabel(label) !==
      normalizeSnapchatContactLabel(peerName)
  ) {
    return undefined;
  }
  const message = value.slice(separator + 1).trim();
  return message || undefined;
}
