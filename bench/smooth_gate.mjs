// G1 のゲート: 現行の最終推定（ベースライン）から smoothRefine した時に、単純逆変換の PSNR が上がるか
import { loadImg, situationRows, truthParams } from './io.mjs';
import { readFileSync } from 'node:fs';
const E = globalThis.SwirlEngine;
const base = readFileSync('' + (process.argv[2] || 'bench/out-base-situations.jsonl') + '', 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; };
const pick = (f, n) => base.filter(r => ['astronaut', 'coffee'].includes(r.base) && r.cands && f(r.situation)).slice(0, n);
const sel = [...pick(s => s.startsWith('rs'), 6), ...pick(s => ['png', 'q90', 'bicubic'].includes(s), 6)], out = [];
for (const b of sel) {
  const row = situationRows().find(r => r.id === b.id), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t);
  const np0 = b.cands[0].np; if (np0.knots) np0.knots = Float64Array.from(np0.knots);
  const t0 = Date.now(), s = await E.smoothRefine(y, np0), sec = (Date.now() - t0) / 1000;
  const after = E.psnr(o, E.warp(y, E.toPixel(s, y.w, y.h), -1).img, m);
  out.push({ id: b.id, before: b.estSimple, after, truth: b.truthSimple });
  console.log(b.id.padEnd(32), 'before', b.estSimple.toFixed(2), 'after', after.toFixed(2), 'truth', b.truthSimple.toFixed(2), sec.toFixed(0) + 's');
}
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
for (const [k, f] of [['resized', r => r.id.includes('_rs')], ['not resized', r => !r.id.includes('_rs')]]) { const g = out.filter(f); console.log(k, 'median before', med(g.map(r => r.before)).toFixed(2), 'after', med(g.map(r => r.after)).toFixed(2), 'median Δ', med(g.map(r => r.after - r.before)).toFixed(2)); }
