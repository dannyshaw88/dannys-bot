type InFlightCapture = {
  revision: number;
  promise: Promise<string>;
};

export type CaptureDisposition = "shared" | "waited-for-fresh";

const revisionBySerial = new Map<string, number>();
const inFlightBySerial = new Map<string, InFlightCapture>();

/** Mark the device UI as changed after a UiAutomator2 input completes. */
export function markUiStateChanged(serial: string): void {
  revisionBySerial.set(serial, (revisionBySerial.get(serial) ?? 0) + 1);
}

/**
 * Share a running hierarchy read only while no completed phone input has
 * changed the screen. A caller after an input waits for the old read to finish
 * and then captures a fresh hierarchy instead of reusing stale UI.
 */
export async function captureUiHierarchy(
  serial: string,
  capture: () => Promise<string>,
  onDisposition?: (disposition: CaptureDisposition) => void,
): Promise<string> {
  let waitedForStaleCapture = false;

  while (true) {
    const revision = revisionBySerial.get(serial) ?? 0;
    const existing = inFlightBySerial.get(serial);
    if (existing) {
      if (existing.revision === revision) {
        if (!waitedForStaleCapture) onDisposition?.("shared");
        const xml = await existing.promise;
        if ((revisionBySerial.get(serial) ?? 0) === revision) return xml;
        continue;
      }
      if (!waitedForStaleCapture) {
        onDisposition?.("waited-for-fresh");
        waitedForStaleCapture = true;
      }
      await existing.promise.catch(() => "");
      continue;
    }

    const current: InFlightCapture = {
      revision,
      promise: Promise.resolve().then(capture),
    };
    inFlightBySerial.set(serial, current);
    try {
      const xml = await current.promise;
      if ((revisionBySerial.get(serial) ?? 0) === revision) return xml;
    } finally {
      if (inFlightBySerial.get(serial) === current) {
        inFlightBySerial.delete(serial);
      }
    }
  }
}
