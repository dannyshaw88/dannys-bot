import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(
  new URL("../src/mobile/hst/snapchat/navigation/massSnapSnapEditor.ts", import.meta.url),
  "utf8",
);
const linkFlow = source.slice(
  source.indexOf("async function attachMassSnapLink"),
  source.indexOf("async function addMassSnapCaption"),
);

const enterCall = linkFlow.match(
  /android\.tapCalibratedKeyboardKey\(\s*context\.serial,\s*"enter",([\s\S]*?)\n\s*\)\)/,
);
assert.ok(
  enterCall,
  "Mass Snap URL submission must request the Enter key",
);
assert.match(
  enterCall[1],
  /directSavedCalibration:\s*true/,
  "Mass Snap URL submission must tap this device's saved Enter calibration directly",
);
assert.doesNotMatch(
  linkFlow,
  /android\.tapCalibratedKeyboardKey\(\s*context\.serial,\s*"search"/,
  "Mass Snap URL submission must not request the separate Search key",
);

console.log("PASS: Mass Snap submits its URL with the device's saved Enter calibration.");
