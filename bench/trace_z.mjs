// 使い方: node bench/trace_z.mjs [bases] [out.json] — 正解パラメータでの痕跡の z を、予測（nyq/band）× 高周波量（e/e_n）の4通りで記録する（Task 2 の設定決め）
// 正解パラメータでの z を、状況ごと・設定ごとに集める（調整用 = astronaut, coffee）
import { loadImg, situationRows, truthParams } from './io.mjs';
import { writeFileSync } from 'node:fs';
const E = globalThis.SwirlEngine;
const bases = (process.argv[2] || 'astronaut,coffee').split(','), out = [];
const rows = situationRows().filter(r => bases.includes(r.base));
for (const [i, row] of rows.entries()) {
  const y = await loadImg(row.file), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h), ctx = E.tracePrep(y), rec = { id: row.id, situation: row.situation, traceExpected: row.traceExpected, model: row.model };
  for (const un of [false, true]) for (const pred of ['nyq', 'band']) { E.TRACE.useNorm = un; E.TRACE.pred = pred; const tt = row.n > 1 ? { ...t, A: t.A / row.n } : t; rec[`${un ? 'en' : 'e'}_${pred}`] = E.traceZ(ctx, tt).z; }
  out.push(rec); if (i % 20 === 0) process.stderr.write(i + '/' + rows.length + '\n');
}
writeFileSync(process.argv[3] || 'bench/out-trace-z.json', JSON.stringify(out));
