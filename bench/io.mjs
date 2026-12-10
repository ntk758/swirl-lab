import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from '/opt/npm-tools/node_modules/sharp/dist/index.mjs';
await import('../src/engine.js');
const E = globalThis.SwirlEngine;
export const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
let manifest = null;
export function rows() { return manifest ??= JSON.parse(readFileSync(path.join(FIX, 'manifest.json'), 'utf8')); }
export function fixture(id) { const r = rows().find(r => r.id === id); if (!r) throw new Error('no fixture ' + id); return r; }
const cache = new Map();
export async function loadImg(file) {
  if (cache.has(file)) return cache.get(file);
  const { data, info } = await sharp(path.join(FIX, file)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const img = { w: info.width, h: info.height, c: 3, data: Float32Array.from(data) };
  if (cache.size > 40) cache.clear();
  cache.set(file, img);
  return img;
}
export function fileBytes(file) { return new Uint8Array(readFileSync(path.join(FIX, file))); }
export function truthParams(row, w, h) {
  return E.toPixel({ model: row.truthModel, A: row.A, xn: row.xn, yn: row.yn, rn: row.rn, k: row.k }, w, h);
}
let sitManifest = null;
export function situationRows() { return sitManifest ??= JSON.parse(readFileSync(path.join(FIX, 'situations.json'), 'utf8')); }
export function situationRow(id) { const r = situationRows().find(r => r.id === id); if (!r) throw new Error('no situation ' + id); return r; }
let ladManifest = null;
export function ladderRows() { return ladManifest ??= JSON.parse(readFileSync(path.join(FIX, 'jq', 'ladder.json'), 'utf8')); }
