import sharp from "sharp";
import fs from "fs";
import { execFileSync } from "child_process";

const TESS = "/nix/store/v14yhii5s8vdrlqg3kklzqa92pxdqi4c-tesseract-5.5.0/bin/tesseract";
const out = "/home/runner/workspace/generated-artifacts/ocr";
fs.mkdirSync(out, { recursive: true });

const [file, left, top, width, height, scale] = process.argv.slice(2);
const buf = await sharp(file)
  .extract({ left: +left, top: +top, width: +width, height: +height })
  .resize({ width: Math.round(+width * +scale), kernel: "lanczos3" })
  .grayscale()
  .normalize()
  .png()
  .toBuffer();
const png = `${out}/crop.png`;
fs.writeFileSync(png, buf);
const txt = execFileSync(TESS, [png, "stdout", "--psm", "6"], { encoding: "utf8", maxBuffer: 1 << 26 });
console.log(txt);
