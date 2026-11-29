import sharp from "sharp";

const file = process.argv[2];
const y = Number(process.argv[3]);
const x0 = Number(process.argv[4]);
const x1 = Number(process.argv[5]);
const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
const ch = info.channels;
let last = "";
let start = x0;
for (let x = x0; x <= x1; x += 1) {
  const i = (y * info.width + x) * ch;
  const r = data[i], g = data[i + 1], b = data[i + 2];
  const key = `${r},${g},${b}`;
  if (key !== last) {
    if (last) console.log(`${start}-${x - 1}: rgb(${last})`);
    last = key;
    start = x;
  }
}
console.log(`${start}-${x1}: rgb(${last})`);
