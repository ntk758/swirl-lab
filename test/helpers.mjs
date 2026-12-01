await import('../src/engine.js');
export const E = globalThis.SwirlEngine;
export function smoothImg(w, h, c = 3, seed = 1) {
  const img = E.newImg(w, h, c);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < c; k++)
    img.data[(y * w + x) * c + k] = 128 + 60 * Math.sin(x * 0.21 + k + seed) * Math.cos(y * 0.17 - k * 0.5) + 30 * Math.sin((x + y) * 0.05 * (k + 1));
  return img;
}
export function diskMask(w, h, cx, cy, R) {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= R * R) m[y * w + x] = 1;
  return m;
}
