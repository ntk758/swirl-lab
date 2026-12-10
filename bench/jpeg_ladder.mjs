// 使い方: node bench/jpeg_ladder.mjs [--sweep] [--out name] [--stems a,b] [--shard k/n]
// JPEG の品質の階段で、正解パラメータの 単純逆変換・高精度復元 を比べる（推定の誤差を除いた、復元だけの差）。
//   既定: base = 今の既定の高精度復元、jpeg = E.reconOpts('notrace', E.jpegProfile(...))、
//         simple = 入力のまま、simpleDn = E.jpegDenoise 後（あれば）、hqDn = 除去後の入力で高精度復元（ゲート用）。
//   --sweep: 高精度復元の λ×δ の掃引（Task 2 の表を決める）。
import { readFileSync, appendFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from '/opt/npm-tools/node_modules/sharp/dist/index.mjs';
import { loadImg, ladderRows, truthParams, fileBytes, FIX } from './io.mjs';
const E = globalThis.SwirlEngine;
const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => a.startsWith('--') ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true] : null).filter(Boolean));
const TUNE = ['astronaut', 'coffee'];
const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if ((xx - p.cx) ** 2 + (yy - p.cy) ** 2 <= p.R * p.R) m[yy * w + xx] = 1; return m; };
const med = a => { const s = a.filter(v => v != null && !Number.isNaN(v)).sort((x, y) => x - y); if (!s.length) return NaN; return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
export const SWEEP = [[0.5, 8], [1, 8], [2, 8], [3, 8], [4, 8], [6, 8], [2, 16], [4, 16]];
// 入力の JPEG を、ブラウザと同じく EXIF の向きを当てて読む（向きのない行は loadImg と同じ）
export async function loadLadderInput(row) {
  if (!row.orientation || row.orientation === 1) return loadImg(row.file);
  const { data, info } = await sharp(path.join(FIX, row.file)).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, c: 3, data: Float32Array.from(data) };
}
export async function evalLadderRow(row, { sweep = false } = {}) {
  const y = await loadLadderInput(row), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t);
  const info = E.parseJpeg(fileBytes(row.file)), out = { id: row.id, stem: row.stem, base: row.base, q: row.q, sampling: row.sampling, est: info && info.quality };
  if (sweep) { out.v = {}; for (const [lambda, huber] of SWEEP) out.v[`${lambda}/${huber}`] = E.psnr(o, E.reconstruct(y, t, { lambda, huber }).x, m); return out; }
  out.simple = E.psnr(o, E.warp(y, t, -1).img, m);
  out.hq = E.psnr(o, E.reconstruct(y, t).x, m);
  const prof = E.jpegProfile ? E.jpegProfile(info, { scaled: false, w: y.w, h: y.h }) : null;
  if (prof) { out.profile = { usable: prof.usable, quality: prof.quality }; out.hqJpeg = E.psnr(o, E.reconstruct(y, t, E.reconOpts('notrace', prof)).x, m); }
  if (E.jpegDenoise) {
    const t0 = Date.now(), yd = E.jpegDenoise(y, info); out.dnSec = (Date.now() - t0) / 1000;
    if (yd) { const pre = await loadImg(row.pre); out.preY = E.psnr(pre, y); out.preDn = E.psnr(pre, yd); out.simpleDn = E.psnr(o, E.warp(yd, t, -1).img, m); out.hqDn = E.psnr(o, E.reconstruct(yd, t, prof ? E.reconOpts('notrace', prof) : {}).x, m); }
  }
  return out;
}
export function summarizeLadder(res, title) {
  const diffs = res[0] && res[0].v ? Object.keys(res[0].v).map(k => [k, r => r.v[k] - r.v['1/8']]) : [['高精度(JPEG設定)−既定', r => r.hqJpeg - r.hq], ['単純(除去後)−単純', r => r.simpleDn - r.simple], ['入力領域(除去後)−入力', r => r.preDn - r.preY], ['高精度(除去後入力)−高精度(JPEG設定)', r => r.hqDn - r.hqJpeg]];
  let s = `\n### ${title}\n\n| q | 範囲 | n | ${diffs.map(d => d[0]).join(' | ')} |\n|---|---|---|${diffs.map(() => '---|').join('')}\n`;
  const qs = [...new Set(res.map(r => r.q))].sort((a, b) => b - a);
  for (const q of qs) for (const [nm, f] of [['調整', r => TUNE.includes(r.base)], ['確認', r => !TUNE.includes(r.base)]]) {
    const g = res.filter(r => r.q === q && r.sampling === '4:2:0' && f(r)); if (!g.length) continue;
    s += `| ${q} | ${nm} | ${g.length} | ${diffs.map(([, d]) => { const v = med(g.map(d)), mn = Math.min(...g.map(d).filter(x => !Number.isNaN(x))); return Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)} (最小 ${mn >= 0 ? '+' : ''}${mn.toFixed(2)})`; }).join(' | ')} |\n`;
  }
  return s;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const name = args.out || (args.sweep ? 'jpeg-sweep' : 'jpeg-ladder'), jl = path.join(path.dirname(FIX), `out-${name}.jsonl`);
  const done = new Map(existsSync(jl) ? readFileSync(jl, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => [r.id, r]) : []);
  const stems = args.stems ? String(args.stems).split(',') : null, [sk, sn] = args.shard ? String(args.shard).split('/').map(Number) : [0, 1];
  const rows = ladderRows().filter(r => (!stems || stems.includes(r.stem)) && (args.sweep ? r.sampling === '4:2:0' && !r.orientation : true)), res = [];
  for (const [i, row] of rows.entries()) {
    if (done.has(row.id)) { res.push(done.get(row.id)); continue; }
    if (i % sn !== sk) continue;
    const r = await evalLadderRow(row, { sweep: !!args.sweep }); res.push(r); appendFileSync(jl, JSON.stringify(r) + '\n');
    process.stderr.write(`${i + 1}/${rows.length} ${row.id}\n`);
  }
  if (args.shard) process.exit(0);
  const text = summarizeLadder(res, `${name} (${new Date().toISOString().slice(0, 10)}, n=${res.length})`);
  const file = path.join(path.dirname(FIX), 'RESULTS.md');
  writeFileSync(file, (existsSync(file) ? readFileSync(file, 'utf8') : '') + text);
  console.log(text);
}
