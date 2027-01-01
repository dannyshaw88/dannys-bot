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
assert.match(
  linkFlow,
  /const attachedByKeyboardAction = Boolean\(findLabel\(state\.nodes,\s*\["Remove attachment"\]\)\)/,
  "Mass Snap must detect when the keyboard action already attached the link",
);
assert.match(
  linkFlow,
  /if \(attachedByKeyboardAction\) \{\s*context\.onLog\("Mass Snap: keyboard action already attached the URL; skipping the Attach to Snap tap\."\);/,
  "Mass Snap must skip Attach to Snap when Enter already attached the link",
);

console.log("PASS: Mass Snap uses the saved Enter calibration and skips a duplicate Attach tap when already attached.");
