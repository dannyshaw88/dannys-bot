import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "snapchat-hierarchy-parser-"));
const outfile = path.join(directory, "runtime.mjs");
try {
  await build({
    entryPoints: [path.join(apiRoot, "src/mobile/hst/snapchat/runtime.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "silent",
    plugins: [{
      name: "device-boundary",
      setup(builder) {
        builder.onResolve({ filter: /androidManager|dismissIncomingCall/ }, args => ({
          path: args.path,
          namespace: "fixture",
        }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: importPath }) => ({
          contents: importPath.endsWith("androidManager")
            ? "export const tap=async()=>{};"
            : "export const dismissIncomingCallIfPresent=async(_context,state)=>state;",
          loader: "js",
        }));
      },
    }],
  });

  const { describeXmlShape, parseNodes } = await import(pathToFileURL(outfile).href);
  const driverXml = `<hierarchy rotation="0">
    <android.widget.FrameLayout package="com.snapchat.android" class="android.widget.FrameLayout" resource-id="root" bounds="[0,0][720,1600]">
      <android.widget.ImageView package="com.snapchat.android" resource-id="com.snapchat.android:id/neon_header_avatar" class="android.widget.ImageView" clickable="true" bounds="[28.5,126][127,225]"/>
    </android.widget.FrameLayout>
  </hierarchy>`;
  const nodes = parseNodes(driverXml);

  assert.equal(nodes.length, 2, "class-named UiAutomator2 XML elements are parsed");
  assert.equal(nodes[1].packageName, "com.snapchat.android");
  assert.equal(nodes[1].resourceId, "com.snapchat.android:id/neon_header_avatar");
  assert.equal(nodes[1].className, "android.widget.ImageView");
  assert.deepEqual(nodes[1].bounds, [29, 126, 127, 225]);
  assert.equal(nodes[1].clickable, true);
  const shape = describeXmlShape(`<hierarchy><node package="com.snapchat.android" bounds="[0,0][1,1]" text="private message"/></hierarchy>`);
  assert.match(shape, /tags=node:1/);
  assert.match(shape, /boundsAttrs=1/);
  assert.match(shape, /hasSnapchatPackage=true/);
  assert.doesNotMatch(shape, /private message/);
  console.log("PASS: UiAutomator2 class-tag XML is parsed into live Snapchat nodes and bounds.");
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
