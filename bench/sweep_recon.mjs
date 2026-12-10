// 使い方: node bench/sweep_recon.mjs [out.json] — 高精度復元の λ・δ・反復と補間方式を、調整用写真の正解パラメータで掃引する（Task 6）
import { writeFileSync } from 'node:fs';
import { loadImg, situationRows, truthParams } from './io.mjs';
const E = globalThis.SwirlEngine;
const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; };
const all = situationRows().filter(r => ['astronaut', 'coffee'].includes(r.base) && r.n === 1);
const take = (sits, n) => { const g = all.filter(r => sits.includes(r.situation)); return Array.from({ length: n }, (_, i) => g[Math.floor(i * g.length / n)]); };
const rows = [...take(['png', 'q90', 'q75', 'bicubic'], 8), ...take(['rs075', 'rs050j85'], 8)], out = [];
for (const row of rows) {
  const y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t), rec = { id: row.id, situation: row.situation, simple: E.psnr(o, E.warp(y, t, -1).img, m), cfg: {} };
  for (const lambda of [0.5, 1, 2]) for (const huber of [2, 4, 8]) for (const iters of [60, 120]) rec.cfg[`${lambda}/${huber}/${iters}`] = E.psnr(o, E.reconstruct(y, t, { lambda, huber, iters }).x, m);
  rec.bicubic = E.psnr(o, E.reconstruct(y, t, { kernel: 'bicubic' }).x, m);
  out.push(rec); process.stderr.write(`${row.id} simple ${rec.simple.toFixed(2)} default ${rec.cfg['1/4/60'].toFixed(2)} bicubic ${rec.bicubic.toFixed(2)}\n`);
}
writeFileSync(process.argv[2] || 'bench/out-sweep-recon.json', JSON.stringify(out));
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
for (const [name, f] of [['not resized', r => !r.situation.startsWith('rs')], ['resized', r => r.situation.startsWith('rs')], ['all', () => true]]) {
  const g = out.filter(f); console.log(`\n${name} (n=${g.length}) median gain over default 1/4/60:`);
  console.log(Object.keys(g[0].cfg).map(k => `${k}: ${(med(g.map(r => r.cfg[k] - r.cfg['1/4/60'])) >= 0 ? '+' : '')}${med(g.map(r => r.cfg[k] - r.cfg['1/4/60'])).toFixed(2)}`).join('  '));
  console.log(`bicubic kernel (1/4/60) vs bilinear: ${med(g.map(r => r.bicubic - r.cfg['1/4/60'])).toFixed(2)}`);
}
