// G2b 試作2（局所スペクトル法）の前提の確認: 窓（32×32）ごとに、正解パラメータでの痕跡の相関（=局所的に読める信号の強さ）を測る。
// 窓ごとに局所的な写像を読むには、正解でも窓ごとの相関が雑音（≈1/√画素数）より十分大きい必要がある。
import { loadImg, situationRows, truthParams } from './io.mjs';
const E = globalThis.SwirlEngine;
for (const stem of ['astronaut_quad_360_n', 'coffee_exp_10_p', 'coffee_lin_360_p', 'astronaut_exp_25_n']) {
  const row = situationRows().find(r => r.stem === stem && r.situation === 'png'), y = await loadImg(row.file), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h), p = E.toPixel(t, y.w, y.h);
  const vals = [];
  for (let wy = Math.max(0, Math.floor(p.cy - p.R)); wy + 32 <= Math.min(y.h, p.cy + p.R); wy += 32) for (let wx = Math.max(0, Math.floor(p.cx - p.R)); wx + 32 <= Math.min(y.w, p.cx + p.R); wx += 32) {
    const lum = { lum: true, w: y.w, h: y.h, x0: wx, y0: wy, cw: 32, ch: 32, data: new Float32Array(1024) };
    for (let j = 0; j < 32; j++) for (let i = 0; i < 32; i++) { const k = ((wy + j) * y.w + wx + i) * 3; lum.data[j * 32 + i] = 0.299 * y.data[k] + 0.587 * y.data[k + 1] + 0.114 * y.data[k + 2]; }
    E.TRACE.minPix = 200; const F = E.traceScore(E.tracePrep(lum), t); E.TRACE.minPix = 2000;
    if (!Number.isNaN(F)) vals.push(F);
  }
  const m = vals.reduce((a, b) => a + b, 0) / vals.length, sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length);
  console.log(stem.padEnd(22), `windows ${vals.length}  mean corr ${m.toFixed(3)}  sd ${sd.toFixed(3)}  noise≈1/√900=${(1 / 30).toFixed(3)}  windows with corr>3·noise: ${(100 * vals.filter(v => v > 0.1).length / vals.length).toFixed(0)}%`);
}
