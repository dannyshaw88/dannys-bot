import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "test-accessibility-tree-quality-"));
const bundlePath = path.join(directory, "accessibilityTreeQuality.mjs");

await build({
  entryPoints: [path.resolve(apiRoot, "src/mobile/accessibilityTreeQuality.ts")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});

const { countUsefulAccessibilityNodes } = await import(pathToFileURL(bundlePath).href);
const oldPhoneSystemOnlyTree = `<hierarchy>
  <node package="com.snapchat.android" resource-id="content" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="0_resource_name_obfuscated" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="base_open_view" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="status_bar_container" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="phone_status_bar_contents_container" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="clock" text="21:10" content-desc=""/>
  <node package="com.snapchat.android" resource-id="vpn" text="" content-desc="VPN on."/>
  <node package="com.snapchat.android" resource-id="battery_image" text="" content-desc="Battery 79 percent."/>
  <node package="com.android.systemui" resource-id="status_bar" text="" content-desc=""/>
  <node package="com.android.systemui" resource-id="clock" text="21:10" content-desc=""/>
  <node package="com.android.systemui" resource-id="battery_image" text="" content-desc="Battery 79 percent."/>
</hierarchy>`;
const normalSnapchatTree = `<hierarchy>
  <node package="com.snapchat.android" resource-id="content" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="neon_header_avatar" text="" content-desc=""/>
  <node package="com.snapchat.android" resource-id="profile-username" text="cpeters99x" content-desc=""/>
</hierarchy>`;
const driverTagTree = `<hierarchy>
  <android.widget.ImageView package="com.snapchat.android" resource-id="com.snapchat.android:id/neon_header_avatar" text="" content-desc="" bounds="[28.5,126][127,225]"/>
</hierarchy>`;

assert.equal(countUsefulAccessibilityNodes(oldPhoneSystemOnlyTree), 0);
assert.equal(countUsefulAccessibilityNodes(normalSnapchatTree), 2);
assert.equal(countUsefulAccessibilityNodes(driverTagTree), 1);
console.log("PASS: shell and UiAutomator2 element-tag trees are counted; empty app roots and system nodes trigger fallback.");

await fs.rm(directory, { recursive: true, force: true });
