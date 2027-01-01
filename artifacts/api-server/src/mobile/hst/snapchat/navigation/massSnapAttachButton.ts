export type MassSnapAttachButtonColor = "blue" | "yellow";

export type MassSnapScreenPixels = {
  width: number;
  height: number;
  channels: number;
  pixels: Uint8Array;
};

export type MassSnapAttachButtonMatch = {
  point: { x: number; y: number };
  bounds: [number, number, number, number];
  color: MassSnapAttachButtonColor;
};

function matchesColor(
  red: number,
  green: number,
  blue: number,
): MassSnapAttachButtonColor | null {
  if (
    blue >= 120 &&
    green >= 90 &&
    blue - red >= 45 &&
    green - red >= 30 &&
    blue >= green * 0.92
  ) {
    return "blue";
  }
  if (
    red >= 150 &&
    green >= 130 &&
    blue <= 150 &&
    red - blue >= 55 &&
    green - blue >= 40
  ) {
    return "yellow";
  }
  return null;
}

export function scanMassSnapAttachButton(
  image: MassSnapScreenPixels,
): { match?: MassSnapAttachButtonMatch; count: number } {
  const { width, height, channels, pixels } = image;
  if (
    width <= 0 ||
    height <= 0 ||
    channels < 3 ||
    pixels.length < width * height * channels
  ) {
    return { count: 0 };
  }

  // Snapchat can place Attach to Snap above the open keyboard or near the
  // bottom of the editor, so scan the central lower half instead of only the
  // bottom quarter.
  const left = Math.floor(width * 0.15);
  const right = Math.ceil(width * 0.85);
  const top = Math.floor(height * 0.42);
  const bottom = Math.ceil(height * 0.97);
  const scanWidth = right - left;
  const scanHeight = bottom - top;
  const mask = new Uint8Array(scanWidth * scanHeight);
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);

  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const pixel = (y * width + x) * channels;
      const color = matchesColor(
        pixels[pixel],
        pixels[pixel + 1],
        pixels[pixel + 2],
      );
      if (color) mask[(y - top) * scanWidth + (x - left)] = color === "blue" ? 1 : 2;
    }
  }

  const matches: MassSnapAttachButtonMatch[] = [];
  for (let start = 0; start < mask.length; start++) {
    const colorMark = mask[start];
    if (!colorMark || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    let area = 0;
    let minX = scanWidth;
    let maxX = -1;
    let minY = scanHeight;
    let maxY = -1;

    while (head < tail) {
      const index = queue[head++];
      const x = index % scanWidth;
      const y = Math.floor(index / scanWidth);
      area++;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (
            nextX < 0 ||
            nextX >= scanWidth ||
            nextY < 0 ||
            nextY >= scanHeight
          ) {
            continue;
          }
          const next = nextY * scanWidth + nextX;
          if (mask[next] !== colorMark || visited[next]) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }

    const boxWidth = maxX - minX + 1;
    const boxHeight = maxY - minY + 1;
    const centerX = left + (minX + maxX) / 2;
    const centerY = top + (minY + maxY) / 2;
    if (
      area >= Math.max(250, Math.round(width * height * 0.00025)) &&
      boxWidth >= width * 0.22 &&
      boxWidth <= width * 0.7 &&
      boxHeight >= height * 0.012 &&
      boxHeight <= height * 0.09 &&
      boxWidth / boxHeight >= 2.4 &&
      centerX >= width * 0.34 &&
      centerX <= width * 0.66 &&
      centerY >= height * 0.45 &&
      centerY <= height * 0.96
    ) {
      const bounds: [number, number, number, number] = [
        left + minX,
        top + minY,
        left + maxX + 1,
        top + maxY + 1,
      ];
      matches.push({
        point: {
          x: Math.round((bounds[0] + bounds[2]) / 2),
          y: Math.round((bounds[1] + bounds[3]) / 2),
        },
        bounds,
        color: colorMark === 1 ? "blue" : "yellow",
      });
    }
  }

  return matches.length === 1
    ? { match: matches[0], count: 1 }
    : { count: matches.length };
}
