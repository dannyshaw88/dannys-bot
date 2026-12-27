import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const modulePath = path.join(apiRoot, "node_modules", ".cache", "screen-timeout-lease-policy.mjs");

await build({
  entryPoints: [path.join(apiRoot, "src/mobile/screenTimeoutLeasePolicy.ts")],
  outfile: modulePath,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});

const {
  addUsbStayAwakeBit,
  revalidateActiveScreenTimeoutLease,
  SCREEN_TIMEOUT_LEASE_TARGET_MS,
  USB_STAY_AWAKE_BIT,
} =
  await import(pathToFileURL(modulePath).href);

assert.equal(USB_STAY_AWAKE_BIT, 2);
assert.equal(addUsbStayAwakeBit("0"), "2");
assert.equal(addUsbStayAwakeBit("1"), "3");
assert.equal(addUsbStayAwakeBit("2"), "2");
assert.equal(addUsbStayAwakeBit("3"), "3");
assert.equal(addUsbStayAwakeBit("invalid"), null);
assert.equal(addUsbStayAwakeBit("-1"), null);

function fakeSettings(initialValue, { writeFails = false, readFails = false } = {}) {
  let value = initialValue;
  const writes = [];
  const reads = [];
  return {
    writes,
    reads,
    read: async () => {
      reads.push(value);
      if (readFails && reads.length === 1) throw new Error("read failed");
      return value;
    },
    write: async next => {
      writes.push(next);
      if (writeFails) throw new Error("write failed");
      value = next;
    },
  };
}

{
  const settings = fakeSettings(SCREEN_TIMEOUT_LEASE_TARGET_MS);
  const result = await revalidateActiveScreenTimeoutLease(
    SCREEN_TIMEOUT_LEASE_TARGET_MS,
    settings.read,
    settings.write,
  );
  assert.deepEqual(result, {
    observedTimeoutMs: SCREEN_TIMEOUT_LEASE_TARGET_MS,
    effectiveTimeoutMs: SCREEN_TIMEOUT_LEASE_TARGET_MS,
    reasserted: false,
    verified: true,
  });
  assert.equal(settings.writes.length, 0, "a healthy active lease must not rewrite the setting");
}

{
  const settings = fakeSettings("30000");
  const result = await revalidateActiveScreenTimeoutLease(
    SCREEN_TIMEOUT_LEASE_TARGET_MS,
    settings.read,
    settings.write,
  );
  assert.deepEqual(result, {
    observedTimeoutMs: "30000",
    effectiveTimeoutMs: SCREEN_TIMEOUT_LEASE_TARGET_MS,
    reasserted: true,
    verified: true,
  });
  assert.deepEqual(settings.writes, [SCREEN_TIMEOUT_LEASE_TARGET_MS]);
}

{
  const settings = fakeSettings("30000", { writeFails: true });
  const result = await revalidateActiveScreenTimeoutLease(
    SCREEN_TIMEOUT_LEASE_TARGET_MS,
    settings.read,
    settings.write,
  );
  assert.equal(result.reasserted, true);
  assert.equal(result.verified, false, "a failed write must remain unverified");
  assert.equal(result.effectiveTimeoutMs, "30000");
}

{
  const settings = fakeSettings(null, { readFails: true });
  const result = await revalidateActiveScreenTimeoutLease(
    SCREEN_TIMEOUT_LEASE_TARGET_MS,
    settings.read,
    settings.write,
  );
  assert.equal(result.observedTimeoutMs, null);
  assert.equal(result.reasserted, true, "an unreadable active lease must be reasserted");
  assert.equal(result.verified, true, "a successful write and read-back must restore verification");
  assert.equal(settings.reads.length, 2);
}

console.log("Screen timeout lease revalidation passed.");
