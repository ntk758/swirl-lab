// 使い方: node bench/cand_recall.mjs — 中心検出の候補数（輪郭の減り方 K1 ＋ 全体当てはめ K2）ごとに、
// 真の中心（正規化 0.03 以内）が候補に入る割合と時間を、調整用写真の状況別行で測る（Task 7）
import { loadImg, situationRows, truthParams } from './io.mjs';
const E = globalThis.SwirlEngine;
const rows = situationRows().filter(r => ['astronaut', 'coffee'].includes(r.base)).filter((_, i) => i % 3 === 0);
const L = E.ESTIMATE_LEVELS, res = {};
for (const row of rows) {
  const y = await loadImg(row.file), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h), [gc, , , gf] = E.grayPyramid(y, [L.c, L.lo, L.mid, L.f]);
  const cp = E.centerPrep(gc), pf = E.prepare(gf, { blur: E.EST_BLUR });
  let t0 = Date.now(); const a = E.findCenters(cp, { K: 8 }); const ta = Date.now() - t0;
  t0 = Date.now(); const b = E.findCentersByFit(pf, { K: 4 }); const tb = Date.now() - t0;
  for (const [k1, k2] of [[4, 2], [6, 3], [8, 4]]) {
    const cs = a.slice(0, k1); for (const c of b.slice(0, k2)) if (cs.every(q => Math.hypot(q.xn - c.xn, q.yn - c.yn) > 0.05)) cs.push(c);
    const hit = cs.some(c => Math.hypot(c.xn - t.xn, c.yn - t.yn) < 0.03), key = `${k1}+${k2}`;
    (res[key] ||= { hit: 0, n: 0, cands: 0 }); res[key].hit += hit; res[key].n++; res[key].cands += cs.length;
  }
  (res.time ||= []).push(ta + tb);
}
for (const [k, v] of Object.entries(res)) if (k !== 'time') console.log(k, 'recall', (100 * v.hit / v.n).toFixed(1) + '%', `(${v.hit}/${v.n})`, 'mean candidates', (v.cands / v.n).toFixed(1));
console.log('detection time (K=8+4) median ms', res.time.sort((a, b) => a - b)[res.time.length >> 1]);
