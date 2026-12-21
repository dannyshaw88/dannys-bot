/**
 * Device-level Collision Preventer coordinator.
 *
 * This module deliberately owns the queue outside React. Mounted MobilePage
 * runtimes, Mobile Phone Apps, and hstRunner recovery all import this same
 * module instance, so they cannot accidentally acquire separate per-device
 * locks.
 */

export type CollisionSource = "hst-ui" | "hst-background" | "phone-apps";

export type CollisionConfig = {
  enabled: boolean;
  restMinMin: number;
  restMinMax: number;
};

export type CollisionLease = {
  id: string;
  collisionPrevented: boolean;
  manualOverride: boolean;
};

export type CollisionRequestOptions = {
  source: CollisionSource;
  owner: string;
  slotId?: string;
  onQueued?: () => void;
  /** Explicit user-triggered HST runs bypass the scheduled rest window. */
  manualOverride?: boolean;
};

type CollisionQueueEntry = {
  id: string;
  slotIdx: number;
  slotId?: string;
  slotKey: string;
  readyAt: number;
  queuedAt: number;
  requestOrder: number;
  source: CollisionSource;
  owner: string;
  manualOverride: boolean;
  resolve: (lease: CollisionLease) => void;
};

type CollisionState = {
  config: CollisionConfig;
  configLoadedAt: number;
  configVersion: number;
  configLoading: Promise<CollisionConfig> | null;
  queue: CollisionQueueEntry[];
  // A slot remains pending from the moment it requests a collision lease
  // until that lease is released. This survives React runtime remounts while
  // the request is waiting in the device cooldown queue.
  pendingSlotCounts: Map<string, number>;
  pendingSlotVersions: Map<string, number>;
  busy: boolean;
  activeLeaseId: string | null;
  activeSlot: number | null;
  activeSlotKey: string | null;
  activeSource: CollisionSource | null;
  activeOwner: string | null;
  restTimer: ReturnType<typeof setTimeout> | null;
};

export const DEFAULT_COLLISION_CONFIG: CollisionConfig = {
  enabled: true,
  restMinMin: 5,
  restMinMax: 10,
};

const collisionStates = new Map<string, CollisionState>();
let leaseSequence = 0;
let collisionRequestSequence = 0;

function getCollisionState(serial: string): CollisionState {
  const existing = collisionStates.get(serial);
  if (existing) return existing;
  const created: CollisionState = {
    config: { ...DEFAULT_COLLISION_CONFIG },
    configLoadedAt: 0,
    configVersion: 0,
    configLoading: null,
    queue: [],
    pendingSlotCounts: new Map(),
    pendingSlotVersions: new Map(),
    busy: false,
    activeLeaseId: null,
    activeSlot: null,
    activeSlotKey: null,
    activeSource: null,
    activeOwner: null,
    restTimer: null,
  };
  collisionStates.set(serial, created);
  return created;
}

function nextLeaseId(serial: string): string {
  leaseSequence += 1;
  return `${serial}:${leaseSequence}`;
}

function normalizeConfig(raw: unknown): CollisionConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<CollisionConfig>;
  const min = Number(value.restMinMin);
  const max = Number(value.restMinMax);
  return {
    enabled: value.enabled !== false,
    restMinMin: Number.isFinite(min) ? Math.max(0, min) : DEFAULT_COLLISION_CONFIG.restMinMin,
    restMinMax: Number.isFinite(max) ? Math.max(0, max) : DEFAULT_COLLISION_CONFIG.restMinMax,
  };
}

function describe(source: CollisionSource, owner: string, slotIdx: number): string {
  return `${source}/${owner}/slot${slotIdx}`;
}

function collisionSlotKey(slotIdx: number, slotId?: string): string {
  return slotId ? `id:${slotId}` : `index:${slotIdx}`;
}

function markPending(state: CollisionState, slotKey: string): void {
  state.pendingSlotCounts.set(slotKey, (state.pendingSlotCounts.get(slotKey) ?? 0) + 1);
}

function unmarkPending(state: CollisionState, slotKey: string): void {
  const count = state.pendingSlotCounts.get(slotKey) ?? 0;
  if (count <= 1) state.pendingSlotCounts.delete(slotKey);
  else state.pendingSlotCounts.set(slotKey, count - 1);
}

/** True while a slot owns or is waiting for a collision lease. */
export function hasPendingCollisionSlot(serial: string, slotIdx: number, slotId?: string): boolean {
  return (getCollisionState(serial).pendingSlotCounts.get(collisionSlotKey(slotIdx, slotId)) ?? 0) > 0;
}

function resolveCancelled(entry: CollisionQueueEntry): void {
  entry.resolve({ id: "", collisionPrevented: false, manualOverride: entry.manualOverride });
}

function processCollisionQueue(serial: string): void {
  const state = getCollisionState(serial);
  state.restTimer = null;
  if (state.queue.length === 0) {
    state.busy = false;
    state.activeLeaseId = null;
    state.activeSlot = null;
    state.activeSlotKey = null;
    state.activeSource = null;
    state.activeOwner = null;
    return;
  }

  // Explicit manual toggles retain their priority lane. Within each lane,
  // serve requests in collision-arrival order rather than letting an older
  // scheduled timestamp overtake an account that has already been waiting.
  state.queue.sort((a, b) =>
    Number(b.manualOverride) - Number(a.manualOverride) ||
    a.requestOrder - b.requestOrder,
  );
  const next = state.queue.shift()!;
  state.busy = true;
  state.activeLeaseId = next.id;
  state.activeSlot = next.slotIdx;
  state.activeSlotKey = next.slotKey;
  state.activeSource = next.source;
  state.activeOwner = next.owner;
  const waitMs = Math.max(0, Date.now() - next.queuedAt);
  console.info(
    `[COLLISION] ${serial} acquired queued ${describe(next.source, next.owner, next.slotIdx)} ` +
    `lease=${next.id} queueOrder=${next.requestOrder} ` +
    `due=${new Date(next.readyAt).toISOString()} waitedMs=${waitMs}`,
  );
  next.resolve({
    id: next.id,
    collisionPrevented: !next.manualOverride,
    manualOverride: next.manualOverride,
  });
}

function applyCollisionConfig(serial: string, config: CollisionConfig): CollisionConfig {
  const state = getCollisionState(serial);
  state.config = config;
  state.configLoadedAt = Date.now();
  state.configVersion += 1;

  // Disabling the feature removes only the post-cycle rest. An active cycle
  // still owns the device, and queued turns are released when that cycle
  // finishes, so disabling can never create an overlap.
  if (!config.enabled && state.restTimer !== null) {
    clearTimeout(state.restTimer);
    state.restTimer = null;
    if (state.activeLeaseId === null) processCollisionQueue(serial);
  }
  return config;
}

async function loadCollisionConfig(serial: string): Promise<CollisionConfig> {
  const state = getCollisionState(serial);
  if (state.configLoading) return state.configLoading;
  if (Date.now() - state.configLoadedAt < 2_000) return state.config;

  const requestedVersion = state.configVersion;
  state.configLoading = fetch(
    `/api/mobile/devices/${encodeURIComponent(serial)}/collision-preventer`,
  ).then(async response => {
    const body = await response.json().catch(() => null);
    const config = normalizeConfig(body?.config);
    // A settings save may have completed while this GET was in flight. Do
    // not let the older response overwrite the user's newer configuration.
    if (state.configVersion !== requestedVersion) return state.config;
    // A missing config retains the fail-closed default. The settings panel
    // initializes new devices separately.
    return applyCollisionConfig(serial, config ?? state.config);
  }).catch(() => {
    state.configLoadedAt = Date.now();
    return state.config;
  }).finally(() => {
    state.configLoading = null;
  });
  return state.configLoading;
}

export function setCollisionConfig(serial: string, raw: unknown): CollisionConfig {
  return applyCollisionConfig(serial, normalizeConfig(raw) ?? { ...DEFAULT_COLLISION_CONFIG });
}

export async function requestCollisionSlot(
  serial: string,
  slotIdx: number,
  readyAt: number,
  options: CollisionRequestOptions,
): Promise<CollisionLease> {
  // Capture arrival before awaiting configuration so concurrent requests are
  // ordered by when the collision happened, not by network response timing.
  const queuedAt = Date.now();
  collisionRequestSequence += 1;
  const requestOrder = collisionRequestSequence;
  const pendingState = getCollisionState(serial);
  const slotKey = collisionSlotKey(slotIdx, options.slotId);
  const slotVersion = pendingState.pendingSlotVersions.get(slotKey) ?? 0;
  markPending(pendingState, slotKey);
  await loadCollisionConfig(serial);
  const state = getCollisionState(serial);
  if ((state.pendingSlotVersions.get(slotKey) ?? 0) !== slotVersion) {
    unmarkPending(state, slotKey);
    return { id: "", collisionPrevented: false, manualOverride: options.manualOverride === true };
  }
  const id = nextLeaseId(serial);

  return new Promise<CollisionLease>(resolve => {
    if (!state.busy) {
      state.busy = true;
      state.activeLeaseId = id;
      state.activeSlot = slotIdx;
      state.activeSlotKey = slotKey;
      state.activeSource = options.source;
      state.activeOwner = options.owner;
      console.info(
        `[COLLISION] ${serial} acquired immediate ${describe(options.source, options.owner, slotIdx)} ` +
        `lease=${id} due=${new Date(readyAt).toISOString()}`,
      );
      resolve({
        id,
        collisionPrevented: false,
        manualOverride: options.manualOverride === true,
      });
      return;
    }

    state.queue.push({
      id,
      slotIdx,
      ...(options.slotId ? { slotId: options.slotId } : {}),
      slotKey,
      readyAt,
      queuedAt,
      requestOrder,
      source: options.source,
      owner: options.owner,
      manualOverride: options.manualOverride === true,
      resolve,
    });
    console.info(
      `[COLLISION] ${serial} queued ${describe(options.source, options.owner, slotIdx)} ` +
      `${options.manualOverride ? "manual-override " : ""}` +
      `lease=${id} queueOrder=${requestOrder} due=${new Date(readyAt).toISOString()} ` +
      `active=${state.activeSource}/${state.activeOwner}/slot${state.activeSlot ?? "none"} ` +
      `queueLength=${state.queue.length}`,
    );
    // A manual request may skip an idle device rest window immediately. It
    // still queues behind a currently-running cycle so two callers never send
    // simultaneous ADB input to the same phone.
    if (options.manualOverride && state.activeLeaseId === null) {
      if (state.restTimer !== null) {
        clearTimeout(state.restTimer);
        state.restTimer = null;
      }
      processCollisionQueue(serial);
    } else if (!options.manualOverride) {
      options.onQueued?.();
    }
  });
}

export function releaseCollisionSlot(
  serial: string,
  lease: CollisionLease | null | undefined,
  skipRest = false,
): void {
  if (!lease?.id) return;
  const state = getCollisionState(serial);
  if (state.activeLeaseId !== lease.id) {
    console.info(
      `[COLLISION] ${serial} ignored stale release lease=${lease.id} ` +
      `active=${state.activeLeaseId ?? "none"}`,
    );
    return;
  }

  const released = describe(
    state.activeSource ?? "hst-background",
    state.activeOwner ?? "unknown",
    state.activeSlot ?? -1,
  );
  const releasedSlot = state.activeSlot;
  const releasedSlotKey = state.activeSlotKey;
  state.activeLeaseId = null;
  state.activeSlot = null;
  state.activeSlotKey = null;
  state.activeSource = null;
  state.activeOwner = null;
  if (releasedSlotKey !== null) unmarkPending(state, releasedSlotKey);

  const manualQueued = state.queue.some(entry => entry.manualOverride);
  if (skipRest || lease.manualOverride || !state.config.enabled || manualQueued) {
    console.info(`[COLLISION] ${serial} released ${released}; continuing without rest`);
    processCollisionQueue(serial);
    return;
  }

  if (state.restTimer !== null) return;
  const min = Math.min(state.config.restMinMin, state.config.restMinMax);
  const max = Math.max(state.config.restMinMin, state.config.restMinMax);
  const restMs = (min + Math.random() * Math.max(0, max - min)) * 60_000;
  console.info(
    `[COLLISION] ${serial} released ${released}; restMs=${Math.round(restMs)} ` +
    `queued=${state.queue.length}`,
  );
  state.restTimer = setTimeout(() => processCollisionQueue(serial), Math.round(restMs));
}

export function cancelCollisionSlot(
  serial: string,
  slotIdx: number,
  source?: CollisionSource,
  slotId?: string,
): void {
  const state = getCollisionState(serial);
  const slotKey = collisionSlotKey(slotIdx, slotId);
  state.pendingSlotVersions.set(slotKey, (state.pendingSlotVersions.get(slotKey) ?? 0) + 1);
  const cancelled = state.queue.filter(entry =>
    (slotId ? entry.slotId === slotId : entry.slotIdx === slotIdx) &&
    (!source || entry.source === source),
  );
  if (cancelled.length === 0) return;
  state.queue = state.queue.filter(entry =>
    !((slotId ? entry.slotId === slotId : entry.slotIdx === slotIdx) &&
      (!source || entry.source === source)),
  );
  console.info(
    `[COLLISION] ${serial} cancelled ${cancelled.length} queued turn(s) ` +
    `slot=${slotIdx}${source ? ` source=${source}` : ""}`,
  );
  for (const entry of cancelled) resolveCancelled(entry);
  for (const entry of cancelled) unmarkPending(state, entry.slotKey);
}

export function resetCollision(serial: string): void {
  const state = getCollisionState(serial);
  if (state.restTimer !== null) clearTimeout(state.restTimer);
  for (const entry of state.queue) resolveCancelled(entry);
  state.queue = [];
  state.pendingSlotCounts.clear();
  state.pendingSlotVersions.clear();
  state.restTimer = null;
  state.busy = false;
  state.activeLeaseId = null;
  state.activeSlot = null;
  state.activeSlotKey = null;
  state.activeSource = null;
  state.activeOwner = null;
  console.info(`[COLLISION] ${serial} reset`);
}