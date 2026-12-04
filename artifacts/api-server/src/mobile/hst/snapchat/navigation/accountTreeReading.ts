import type { UiNode, UiState } from "../context";

// Pure, dump-driven readings of the Snapchat tree. Nothing here guesses a
// coordinate: every value is derived from live accessibility nodes, and every
// selected node carries the reason it was selected so the run log explains the
// decision. Kept free of androidManager imports so it can be unit-tested
// against recorded dumps without a device.

export type AvatarCandidate = { node: UiNode; rank: number; why: string };

// Snapchat names the Camera header avatar differently between builds, so any
// avatar-named resource id is accepted instead of one hardcoded id.
const AVATAR_RESOURCE_ID = /avatar/i;
const PROFILE_SEMANTIC = /avatar|profile|my[_ -]?story|story_avatar/i;
const USERNAME_RESOURCE_ID = /username/i;
const HANDLE_VALUE = /^[A-Za-z0-9._]{2,30}$/;
const HANDLE_TEXT = /^@[A-Za-z0-9._]{2,30}$/;

function normalizeHandle(value: string): string {
  return value.trim().replace(/^@/, "").toLowerCase();
}

export const center = (node: UiNode) => ({
  x: Math.round((node.bounds[0] + node.bounds[2]) / 2),
  y: Math.round((node.bounds[1] + node.bounds[3]) / 2),
});

export const nodeArea = (node: UiNode) =>
  (node.bounds[2] - node.bounds[0]) * (node.bounds[3] - node.bounds[1]);

// Candidates come only from live dump nodes. rank 0 = the avatar element
// itself, rank 1 = a labelled profile/avatar control, rank 2 = an unlabelled
// icon button inside the same header zone. Labelled controls that mention
// neither profile nor avatar are never selected, so a named header button can
// not be tapped in place of the avatar.
export function avatarCandidates(state: UiState, width: number, height: number): AvatarCandidate[] {
  const zoneRight = width * 0.25;
  const zoneBottom = height * 0.2;
  const maxArea = width * height * 0.06;
  const candidates: AvatarCandidate[] = [];

  for (const node of state.nodes) {
    const area = nodeArea(node);
    if (area <= 0 || area > maxArea) continue;
    const point = center(node);
    if (point.x > zoneRight || point.y > zoneBottom) continue;
    const id = shortId(node);
    const label = `${node.desc} ${node.text}`.trim();
    if (AVATAR_RESOURCE_ID.test(id)) {
      candidates.push({ node, rank: 0, why: `avatar resource-id "${id}"` });
      continue;
    }
    if (!node.clickable) continue;
    if (PROFILE_SEMANTIC.test(`${id} ${label}`)) {
      candidates.push({ node, rank: 1, why: `labelled control "${label || id}"` });
      continue;
    }
    if (!label) {
      candidates.push({ node, rank: 2, why: `unlabelled icon button "${id || "no resource-id"}"` });
    }
  }

  return candidates.sort((a, b) => a.rank - b.rank || nodeArea(a.node) - nodeArea(b.node));
}

export function describeTopLeftNodes(state: UiState, width: number, height: number, limit = 8): string {
  const rows = state.nodes
    .filter(node => {
      const point = center(node);
      return nodeArea(node) > 0 && point.x <= width * 0.25 && point.y <= height * 0.2;
    })
    .sort((a, b) => a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0])
    .slice(0, limit)
    .map(node => {
      const id = shortId(node) || "no-id";
      const label = `${node.desc} ${node.text}`.trim();
      return `${id}${node.clickable ? "(clickable)" : ""}[${node.bounds.join(",")}]${label ? ` "${label.slice(0, 30)}"` : ""}`;
    });
  return rows.join(" | ") || "none";
}

export function screenSignature(state: UiState, limit = 10): string {
  const ids = [...new Set(state.nodes.map(shortId).filter(Boolean))].slice(0, limit);
  const packages = [...new Set(state.nodes.map(node => node.packageName.trim()).filter(Boolean))].slice(0, 3);
  return `package(s)=${packages.join(", ") || "none"}, resource IDs=${ids.join(", ") || "none"}, nodes=${state.nodes.length}`;
}

export type ProfileUsernameReading = { value: string; source: string; authoritative: boolean };

export function hasSnapchatProfileTabSignature(state: UiState): boolean {
  const labels = state.nodes.flatMap(node => [node.text, node.desc]).join(" ").toLowerCase();
  return /\bmy account\b/.test(labels) && /\bpublic profile\b/.test(labels);
}

// Snapchat's profile exposes the handle on a dedicated Username row. Different
// builds name that row differently, so any username-named row that carries a
// handle-shaped value is accepted, and a visible @handle is accepted as a last
// resort - always reported with its source so a non-standard reading can never
// silently trigger a logout.
export function profileUsernameReading(
  state: UiState,
  expectedUsername?: string,
): ProfileUsernameReading | null {
  const read = (node: UiNode | undefined) =>
    (node?.text.trim() || node?.desc.trim() || "").replace(/^@/, "").trim();

  const explicit = state.nodes.find(node => shortId(node) === "profile-username");
  const explicitValue = read(explicit);
  if (explicitValue) return { value: explicitValue, source: "profile-username", authoritative: true };

  const named = state.nodes.find(node =>
    USERNAME_RESOURCE_ID.test(shortId(node)) && HANDLE_VALUE.test(read(node)),
  );
  const namedValue = read(named);
  if (namedValue) {
    return { value: namedValue, source: `resource-id "${shortId(named!)}"`, authoritative: true };
  }

  const mention = state.nodes.find(node => HANDLE_TEXT.test(node.text.trim()));
  if (mention) {
    return {
      value: mention.text.trim().replace(/^@/, ""),
      source: `visible @handle text ("${shortId(mention) || "no resource-id"}")`,
      authoritative: false,
    };
  }

  const expected = normalizeHandle(expectedUsername ?? "");
  // Some older Snapchat builds expose neither the profile markers nor a
  // Username-labelled row, but do expose the handle as plain text. Accept only
  // the exact configured handle here; the caller must have just navigated from
  // Camera via the live avatar control before using this fallback.
  if (expected && hasSnapchatProfileTabSignature(state)) {
    const exactVisibleHandle = state.nodes.find(node =>
      [node.text, node.desc].some(value =>
        HANDLE_VALUE.test(value.trim().replace(/^@/, "")) &&
        normalizeHandle(value) === expected,
      ),
    );
    if (exactVisibleHandle) {
      return {
        value: expected,
        source: `exact visible handle on the Snapchat profile tabs ("${shortId(exactVisibleHandle) || "no resource-id"}")`,
        authoritative: false,
      };
    }
  }

  if (expected && HANDLE_VALUE.test(expected)) {
    const exactVisibleHandle = state.nodes.find(node =>
      [node.text, node.desc].some(value =>
        HANDLE_VALUE.test(value.trim().replace(/^@/, "")) &&
        normalizeHandle(value) === expected,
      ),
    );
    if (exactVisibleHandle) {
      return {
        value: expected,
        source: `exact configured username text ("${shortId(exactVisibleHandle) || "no resource-id"}")`,
        authoritative: false,
      };
    }
  }

  return null;
}

export function profileSurfaceSignature(state: UiState, limit = 10): string {
  const ids = [...new Set(state.nodes.map(shortId).filter(Boolean))].slice(0, limit);
  const labels = state.nodes
    .map(node => `${node.text} ${node.desc}`.trim())
    .filter(Boolean)
    .slice(0, limit);
  return `resource IDs=${ids.join(", ") || "none"}, labels=${labels.join(" | ") || "none"}`;
}

function shortId(node: UiNode): string {
  return node.resourceId.split("/").pop() ?? node.resourceId;
}
