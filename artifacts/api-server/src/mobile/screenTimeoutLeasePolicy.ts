export const SCREEN_TIMEOUT_LEASE_TARGET_MS = "2147483647";
export const USB_STAY_AWAKE_BIT = 2;

export function addUsbStayAwakeBit(value: string): string | null {
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  const hasUsbBit = Math.floor(parsed / USB_STAY_AWAKE_BIT) % 2 === 1;
  return hasUsbBit ? value : String(parsed + USB_STAY_AWAKE_BIT);
}

export type ActiveScreenTimeoutLeaseCheck = {
  observedTimeoutMs: string | null;
  effectiveTimeoutMs: string | null;
  reasserted: boolean;
  verified: boolean;
};

/**
 * An in-memory lease can outlive the setting it originally verified. Re-read
 * the device value whenever an existing lease is acquired, and repair drift
 * before the caller relies on the display staying awake.
 */
export async function revalidateActiveScreenTimeoutLease(
  requestedTimeoutMs: string,
  readTimeout: () => Promise<string | null>,
  writeTimeout: (timeoutMs: string) => Promise<void>,
): Promise<ActiveScreenTimeoutLeaseCheck> {
  let observedTimeoutMs: string | null = null;
  try {
    observedTimeoutMs = await readTimeout();
  } catch {
    // Attempt to reassert, then use the read-back to determine whether it worked.
  }

  if (observedTimeoutMs === requestedTimeoutMs) {
    return {
      observedTimeoutMs,
      effectiveTimeoutMs: observedTimeoutMs,
      reasserted: false,
      verified: true,
    };
  }

  try {
    await writeTimeout(requestedTimeoutMs);
  } catch {
    // The read-back below distinguishes a rejected write from a recovered lease.
  }

  let effectiveTimeoutMs: string | null = null;
  try {
    effectiveTimeoutMs = await readTimeout();
  } catch {
    // Keep the lease unverified if the device cannot confirm the new value.
  }

  return {
    observedTimeoutMs,
    effectiveTimeoutMs,
    reasserted: true,
    verified: effectiveTimeoutMs === requestedTimeoutMs,
  };
}
