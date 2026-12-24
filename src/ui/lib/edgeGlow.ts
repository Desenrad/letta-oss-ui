/** Average colour of the pixels around a media element's edges (for ambient glow). */
export function sampleEdgeGlow(source: HTMLImageElement | HTMLVideoElement): string | null {
  try {
    const width = 32;
    const height = 24;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    const add = (x: number, y: number) => {
      const index = (y * width + x) * 4;
      const alpha = data[index + 3] ?? 255;
      if (alpha < 32) return;
      r += data[index] ?? 0;
      g += data[index + 1] ?? 0;
      b += data[index + 2] ?? 0;
      count += 1;
    };
    for (let x = 0; x < width; x += 1) {
      add(x, 0);
      add(x, height - 1);
    }
    for (let y = 1; y < height - 1; y += 1) {
      add(0, y);
      add(width - 1, y);
    }
    if (count === 0) return null;
    r = Math.round(r / count);
    g = Math.round(g / count);
    b = Math.round(b / count);
    if (r + g + b < 24) return null;
    return `${r}, ${g}, ${b}`;
  } catch {
    return null;
  }
}
