// G2b 試作3（軽量版）: 中心は C1 の推定に固定したまま、照合を変位 D 以下の画素に絞った段で
// (強さ, 半径) を総当たり → D を広げて局所総当たり → 既存の針の仕上げ（ここで中心も動く）。
// 実際の C1 候補（中心と式が異なる上位3つ）から始めて、痕跡まで届く割合を測る。
// 使い方: node bench/spike_g2b_lite.mjs [行数]
import { loadImg, situationRows, truthParams } from './io.mjs';
import { paramErrors } from './run.mjs';
const E = globalThis.SwirlEngine;
function gridStage(ctx, seeds, D, aR, aStep, rR, rStep, minPix, keep) {
  const out = [], mp = E.TRACE.minPix; E.TRACE.minPix = minPix;
  for (const s of seeds) for (let a = -aR; a <= aR + 1e-9; a += aStep) for (let r = -rR; r <= rR + 1e-9; r += rStep) {
    const np = E.scaleCurve(s, Math.exp(a), Math.exp(r)), F = E.traceScore(ctx, np, 'bilinear', D);
    if (!Number.isNaN(F)) out.push({ np, F });
  }
  E.TRACE.minPix = mp;
  out.sort((x, y) => y.F - x.F);
  return out.length ? out.slice(0, keep).map(o => o.np) : seeds;
}
export function g2bLite(ctx, start) {
  let seeds = [start];
  seeds = gridStage(ctx, seeds, 24, 0.25, 0.02, 0.1, 0.02, 400, 5);
  seeds = gridStage(ctx, seeds, 64, 0.03, 0.01, 0.02, 0.01, 800, 3);
  seeds = gridStage(ctx, seeds, Infinity, 0.01, 0.0025, 0.005, 0.0025, 2000, 2);
  let best = null;
  for (const s of seeds) { const r = E.tracePolish(ctx, s); if (!best || r.z > best.z) best = r; }
  return best;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = situationRows().filter(r => ['astronaut', 'coffee'].includes(r.base) && ['png', 'q90'].includes(r.situation)).filter((_, i) => i % 4 === 0).slice(0, +(process.argv[2] || 12));
  let ok = 0, okCand = 0;
  for (const row of rows) {
    const y = await loadImg(row.file), t = truthParams(row, y.w, y.h), ctx = E.tracePrep(y), t0 = Date.now();
    const res = await E.estimate(y, { autoCenter: true, scaled: true }), picks = [];
    for (const c of res.cands) { if (picks.every(q => Math.hypot(q.np.xn - c.np.xn, q.np.yn - c.np.yn) >= 0.03 || q.np.model !== c.np.model)) picks.push(c); if (picks.length >= 3) break; }
    const t1 = Date.now(); let best = null;
    for (const c of picks) { const r = g2bLite(ctx, c.np); if (r.z >= E.TRACE.zThr && (!best || r.z > best.z)) best = r; }
    const inPicks = picks.some(c => { const e = paramErrors(c.p, t); return e.centerErr < 3 && e.curveErr < 0.3; });
    const e = best ? paramErrors(E.toPixel(best.np, y.w, y.h), t) : null, good = e && e.centerErr <= 0.5 && e.curveErr <= 0.02;
    ok += good; okCand += inPicks;
    console.log(row.id.padEnd(30), 'picks', picks.map(c => c.np.model).join('/'), inPicks ? 'near' : 'far ', best ? `z ${best.z.toFixed(1)} c ${e.centerErr.toFixed(2)} curve ${(100 * e.curveErr).toFixed(2)}%` : 'no trace', good ? 'OK' : '', ((Date.now() - t1) / 1000).toFixed(0) + 's');
  }
  console.log(`G2b試作3: 痕跡で正解付近（中心0.5px・カーブ2%）${ok}/${rows.length}、候補に正解の近くが入っていた行 ${okCand}/${rows.length}`);
}
