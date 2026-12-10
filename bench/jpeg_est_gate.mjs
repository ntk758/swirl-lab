// 使い方: node bench/jpeg_est_gate.mjs — 推定（精密段階なし）を、JPEG の入力そのままと、ノイズ除去後の入力で比べる（Task 3 のゲート G3）
import { loadImg, ladderRows, truthParams, fileBytes } from './io.mjs';
import { paramErrors } from './run.mjs';
const E = globalThis.SwirlEngine;
const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if ((xx - p.cx) ** 2 + (yy - p.cy) ** 2 <= p.R * p.R) m[yy * w + xx] = 1; return m; };
const rows = ladderRows().filter(r => ['astronaut', 'coffee'].includes(r.base) && [50, 30].includes(r.q) && r.sampling === '4:2:0' && !r.orientation), D = [];
for (const row of rows) {
  const y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t), yd = E.jpegDenoise(y, E.parseJpeg(fileBytes(row.file)));
  const r = {};
  for (const [nm, img] of [['y', y], ['dn', yd]]) { const res = await E.estimate(img, { autoCenter: true, scaled: true }), c = res.cands[0], e = paramErrors(c.p, t); r[nm] = { c: e.centerErr, curve: e.curveErr, simple: E.psnr(o, E.warp(y, c.p, -1).img, m) }; }
  D.push(r); console.log(row.id.padEnd(30), `y: c ${r.y.c.toFixed(2)} curve ${r.y.curve.toFixed(3)} simple ${r.y.simple.toFixed(2)} | dn: c ${r.dn.c.toFixed(2)} curve ${r.dn.curve.toFixed(3)} simple ${r.dn.simple.toFixed(2)}`);
}
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
console.log(`median simple PSNR at the estimate: y ${med(D.map(r => r.y.simple)).toFixed(2)} dn ${med(D.map(r => r.dn.simple)).toFixed(2)}; Δ median ${med(D.map(r => r.dn.simple - r.y.simple)).toFixed(2)}; curve err median y ${med(D.map(r => r.y.curve)).toFixed(3)} dn ${med(D.map(r => r.dn.curve)).toFixed(3)}`);
