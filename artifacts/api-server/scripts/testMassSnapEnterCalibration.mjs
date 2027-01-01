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

const searchCall = linkFlow.match(
  /const searchActionTapped = await android\.tapCalibratedKeyboardKey\(\s*context\.serial,\s*"search",([\s\S]*?)\n\s*\);/,
);
assert.ok(
  searchCall,
  "Mass Snap must first target the keyboard's Search/magnifier action",
);
assert.match(
  linkFlow,
  /if \(!searchActionTapped\) \{[\s\S]*?android\.tapCalibratedKeyboardKey\(\s*context\.serial,\s*"enter",[\s\S]*?\{\s*directSavedCalibration:\s*true\s*\}/,
  "Mass Snap must fall back to this device's saved Enter calibration when Search is unavailable",
);
assert.match(
  linkFlow,
  /if \(usingEnterAction\) \{\s*context\.onLog\("Mass Snap: Enter action selected; skipping the Attach to Snap tap\."\);/,
  "Mass Snap must skip the Attach tap when it uses Enter",
);
const enterBranch = linkFlow.match(/if \(usingEnterAction\) \{([\s\S]*?)\} else if \(attachedByKeyboardAction\)/);
assert.ok(
  enterBranch,
  "Mass Snap must keep Enter handling separate from the Search/Attach branch",
);
assert.doesNotMatch(
  enterBranch[1],
  /scanMassSnapAttachButton|Snapchat: attach the Mass Snap link preview/,
  "The Enter branch must not scan or tap Attach to Snap",
);
assert.match(
  linkFlow,
  /const attachedByKeyboardAction =\s*Boolean\(findLabel\(state\.nodes,\s*\["Remove attachment"\]\)\)\s*\|\|\s*Boolean\(findLabel\(state\.nodes,\s*\["Send To"\]\)\s*&&\s*findMassSnapLinkCardCenter\(state\.xml\)\)/,
  "Mass Snap must detect attachment from the live removal control or editor card",
);
assert.match(
  linkFlow,
  /else if \(attachedByKeyboardAction\) \{\s*context\.onLog\("Mass Snap: keyboard action already attached the URL; skipping the Attach to Snap tap\."\);/,
  "The Search branch must skip a duplicate Attach tap when the URL is already attached",
);

console.log("PASS: Mass Snap uses Search plus Attach or saved Enter without an Attach tap.");
