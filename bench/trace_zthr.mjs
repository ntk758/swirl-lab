// 使い方: node bench/trace_zthr.mjs — 仕上げ（n=1..4）後の z を、縮小行・渦のない写真（帰無）と縮小なし行で記録する（zThr の決定、Task 3）
import { loadImg, situationRows, truthParams } from './io.mjs';
import { writeFileSync } from 'node:fs';
const E = globalThis.SwirlEngine;
const rows = situationRows().filter(r => ['astronaut', 'coffee'].includes(r.base) && ['rs075', 'rs050j85', 'png', 'q90', 'q75', 'q50'].includes(r.situation) && r.n === 1);
const out = [];
for (const [i, row] of rows.entries()) {
  const y = await loadImg(row.file), ctx = E.tracePrep(y), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h);
  // 開始点: 正解から強さ +1%・中心 0.3px（捕捉範囲内）。縮小行は「探索後の帰無」の測定になる
  const st = E.scaleCurve(t, 1.01, 1, 0.3 / (y.w - 1), 0);
  const zs = [1, 2, 3, 4].map(n => E.tracePolish(ctx, E.scaleCurve(st, 1 / n)).z);
  out.push({ id: row.id, situation: row.situation, zs }); if (i % 10 === 0) process.stderr.write(i + '/' + rows.length + '\n');
}
// 渦のない写真に、ありがちな θ を当てた時（帰無）
for (const base of ['astronaut', 'coffee']) { const y = await loadImg(base + '.png'), ctx = E.tracePrep(y);
  for (const model of ['exp', 'quad', 'lin']) for (const [xn, yn, rn] of [[.5, .5, .3], [.35, .6, .4], [.6, .4, .25]]) { const np = { model, A: model === 'exp' ? 12 : 4, xn, yn, rn, k: 1 }; out.push({ id: base + '-none', situation: 'none', zs: [1, 2, 3, 4].map(n => E.tracePolish(ctx, E.scaleCurve(np, 1 / n)).z) }); } }
writeFileSync('bench/out-trace-zthr.json', JSON.stringify(out));
