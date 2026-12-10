// G2b 試作1（合否判定用）: 粗い推定（中心 ±3px・強さ ±15%・半径 ±8%）から、痕跡だけで針に入れるか。
// 方式: 照合に使う画素を「変位 D 以下の外周の帯」に絞って (中心, 強さ, 半径) を総当たり → 上位の種を D を広げながら
// 局所総当たりで狭める → 既存の針の仕上げ。帯の画素は ρ の範囲で選ぶので、1回の照合が速い。
// 使い方: node bench/spike_g2b.mjs [rows] — 合否基準（設計書 6.3）: 縮小なし PNG・q90 の中強度で「中心 0.5px かつ強さ 2% 以内」60% 以上、
// 縮小ありの誤検出（z ≥ zThr）5% 以下、1 候補 60 秒以内。
import { loadImg, situationRows, truthParams } from './io.mjs';
const E = globalThis.SwirlEngine;
// 外周の帯（ρ ≥ ρpeak かつ変位 ≤ D）だけで痕跡スコア
function bandScore(ctx, np, D) {
  const p = E.toPixel(np, ctx.w, ctx.h), f = E.profile(p), ext = E.extent(p);
  let rp = 0, mp = 0; for (let i = 1; i <= 100; i++) { const r = ext * i / 100, d = Math.abs(f(r)) * r; if (d > mp) { mp = d; rp = r; } }
  let r0 = rp; if (isFinite(D)) { let lo = rp, hi = ext; for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if (Math.abs(f(m)) * m > D) lo = m; else hi = m; } r0 = hi; } else r0 = 0;
  return E.traceScore(ctx, np, 'bilinear', D, r0);
}
export function g2b(ctx, start, { Ds = [12, 32, 96, Infinity] } = {}) {
  const ux = 1 / (ctx.w - 1), uy = 1 / (ctx.h - 1), t0 = Date.now();
  let seeds = [{ np: start, F: -1 }];
  // 段1: 中心 ±3px (0.5px)、強さ ±15%、半径 ±8%（刻みは D1 での変位 0.5px）
  const D1 = Ds[0], md = E.maxDisp(start, ctx.w, ctx.h), sa = Math.min(0.04, 0.5 / Math.min(D1, md));
  const As = []; for (let v = -0.15; v <= 0.15 + 1e-9; v += sa) As.push(v);
  const Rs = []; for (let v = -0.08; v <= 0.08 + 1e-9; v += sa / 2) Rs.push(v);
  const cand = [];
  for (const a of As) for (const r of Rs) for (let dx = -3; dx <= 3; dx += 0.5) for (let dy = -3; dy <= 3; dy += 0.5) {
    const np = E.scaleCurve(start, 1 + a, 1 + r, dx * ux, dy * uy), F = bandScore(ctx, np, D1);
    if (!Number.isNaN(F)) cand.push({ np, F, step: [sa, sa / 2, 0.5] });
  }
  cand.sort((a, b) => b.F - a.F); seeds = cand.length ? cand.slice(0, 8) : [{ np: start, F: 0, step: [sa, sa / 2, 0.5] }];
  // 段2以降: 種ごとに刻みを半分にして ±2 刻みの局所総当たり
  for (const D of Ds.slice(1)) {
    const next = [];
    for (const s of seeds) {
      const [ea, er, ec] = s.step.map(v => v / 2);
      for (const a of [-2, -1, 0, 1, 2]) for (const r of [-1, 0, 1]) for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
        const np = E.scaleCurve(s.np, 1 + a * ea, 1 + r * er, dx * ec * ux, dy * ec * uy), F = bandScore(ctx, np, D);
        if (!Number.isNaN(F)) next.push({ np, F, step: [ea, er, ec] });
      }
    }
    next.sort((a, b) => b.F - a.F); if (next.length) seeds = next.slice(0, 4);
  }
  const best = E.tracePolish(ctx, seeds[0].np);
  return { ...best, sec: (Date.now() - t0) / 1000 };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const all = situationRows().filter(r => ['astronaut', 'coffee'].includes(r.base) && r.n === 1);
  const pos = all.filter(r => ['png', 'q90'].includes(r.situation) && ['exp_10', 'quad_360', 'lin_360'].some(k => r.stem.includes(k))).filter((_, i) => i % 3 === 0).slice(0, +(process.argv[2] || 8));
  const neg = all.filter(r => r.situation.startsWith('rs')).filter((_, i) => i % 6 === 0).slice(0, +(process.argv[2] || 8));
  let ok = 0, fp = 0, secs = [];
  for (const row of [...pos, ...neg]) {
    const y = await loadImg(row.file), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h), ctx = E.tracePrep(y);
    const start = E.scaleCurve(t, 1.1, 0.95, 2 / (y.w - 1), -1.5 / (y.h - 1)), r = g2b(ctx, start);
    const ce = Math.hypot((r.np.xn - t.xn) * (y.w - 1), (r.np.yn - t.yn) * (y.h - 1)), ae = Math.abs(r.np.A / t.A - 1), sig = r.z >= E.TRACE.zThr;
    if (pos.includes(row) && sig && ce <= 0.5 && ae <= 0.02) ok++;
    if (neg.includes(row) && sig) fp++;
    secs.push(r.sec);
    console.log(row.id.padEnd(30), `center ${ce.toFixed(2)}px A ${(100 * ae).toFixed(2)}% z ${r.z.toFixed(1)} ${r.sec.toFixed(0)}s`);
  }
  console.log(`G2b試作1: 成功 ${ok}/${pos.length}（基準 60%）、誤検出 ${fp}/${neg.length}（基準 5%）、時間 中央値 ${secs.sort((a, b) => a - b)[secs.length >> 1].toFixed(0)}s（基準 60s）`);
}
