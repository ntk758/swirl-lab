// ベンチマーク: node bench/run.mjs --engine legacy|new [--subset N] [--bases a,b] [--hq] [--out name]
import { writeFileSync, readFileSync, existsSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { loadImg, rows, situationRows, truthParams, fileBytes, FIX } from './io.mjs';
import { legacyEstimate, legacyGray } from './legacy.js';
const E = globalThis.SwirlEngine;
const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => a.startsWith('--') ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true] : null).filter(Boolean));
const engine = args.engine || 'legacy';
export const TUNE = ['astronaut', 'coffee'], REPORT = ['chelsea', 'camera'];

function disk(w, h, p) { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; }
export function pick(all, { subset, bases }) {
  let r = bases ? all.filter(x => bases.includes(x.base)) : all;
  if (subset) { const n = +subset, step = r.length / n; r = Array.from({ length: Math.min(n, r.length) }, (_, i) => r[Math.min(r.length - 1, Math.floor(i * step) + (step >= 3 ? i % 3 : 0))]); }
  return r;
}
export async function estimateWith(engine, y, opts = {}) {
  if (engine === 'legacy') return E.toPixel(legacyEstimate(legacyGray(y, 140), legacyGray(y, 280)), y.w, y.h);
  const res = await E.estimate(y, { autoCenter: true, ...opts });
  estimateWith.last = res;
  return res.cands[0] ? res.cands[0].p : null;
}
// 推定と正解の違い: 中心のずれ(px)と、回転カーブの相対的な違い（ρ で重み付けした ∫|a_est−a_true| ÷ ∫|a_true|、範囲は正解の影響範囲）
export function paramErrors(p, t) {
  const ext = E.extent(t), n = 200; let num = 0, den = 0;
  for (let i = 0; i < n; i++) { const r = (i + 0.5) / n * ext, a = E.angleAt(t, r), b = E.angleAt(p, r); num += Math.abs(a - b) * r; den += Math.abs(a) * r; }
  return { centerErr: Math.hypot(p.cx - t.cx, p.cy - t.cy), curveErr: den > 0 ? num / den : 0 };
}
// 高精度復元の設定（アプリと同じ）: 推定の状況と、JPEG ならその品質の表（E.reconOpts）。PNG なら状況だけ。
export function hqOptsFor(row, y, situation, { jpegBytes = true } = {}) {
  const info = jpegBytes && E.parseJpeg ? E.parseJpeg(fileBytes(row.file)) : null;
  const prof = info && E.jpegProfile ? E.jpegProfile(info, { scaled: false, w: y.w, h: y.h }) : null;
  return E.reconOpts ? E.reconOpts(situation, prof) : {};
}
export async function evalRow(row, engine, { hq = false, jpegBytes = true } = {}) {
  const y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t);
  const out = { id: row.id, base: row.base, model: row.model, jpeg: row.jpeg, situation: row.situation, traceExpected: row.traceExpected, n: row.n };
  out.truthSimple = E.psnr(o, E.warp(y, t, -1, 'bilinear').img, m);
  const t0 = Date.now(); const p = await estimateWith(engine, y); out.sec = (Date.now() - t0) / 1000;
  out.est = p ? { model: p.model, A: p.A, xn: p.cx / (y.w - 1), yn: p.cy / (y.h - 1), rn: p.R / Math.min(y.w, y.h) } : null;
  out.estSimple = p ? E.psnr(o, E.warp(y, p, -1, 'bilinear').img, m) : E.psnr(o, y, m);
  if (p) Object.assign(out, paramErrors(p, t));
  if (engine !== 'legacy' && estimateWith.last) { const L = estimateWith.last; out.noSwirl = L.noSwirl; out.estSituation = L.situation; out.trace = L.trace ? { z: L.trace.z, kernel: L.trace.kernel, n: L.trace.n } : null; out.cues = L.cands[0]?.cues; out.cands = L.cands.map(c => ({ np: { ...c.np, knots: c.np.knots ? Array.from(c.np.knots) : undefined }, cues: c.cues, score: c.score, psnr: E.psnr(o, E.warp(y, c.p, -1, 'bilinear').img, m) })); }
  if (hq && E.reconstruct) {
    // 正解パラメータでも推定パラメータでも、アプリと同じ設定（推定の状況＋JPEG の品質の表）で戻す。
    // truthHQnoJ: JPEG の表を使わない設定（状況だけ）で戻した時。表の効き目を見るため、設定が違う時だけ。
    const sit = engine !== 'legacy' && estimateWith.last ? estimateWith.last.situation : undefined;
    const ho = hqOptsFor(row, y, sit, { jpegBytes }), plain = E.reconOpts ? E.reconOpts(sit, null) : {};
    out.truthHQ = E.psnr(o, E.reconstruct(y, t, ho).x, m);
    if (JSON.stringify(plain) !== JSON.stringify(ho)) out.truthHQnoJ = E.psnr(o, E.reconstruct(y, t, plain).x, m);
    if (p) out.estHQ = E.psnr(o, E.reconstruct(y, p, ho).x, m);
  }
  return out;
}
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
export function summarize(res, title) {
  const groups = {};
  for (const r of res) for (const k of [`model=${r.model}`, `jpeg=${r.jpeg ?? 'none'}`, `split=${TUNE.includes(r.base) ? 'tune' : 'report'}`, 'all']) (groups[k] ||= []).push(r);
  let s = `\n### ${title}\n\n| group | n | within −0.5dB of truth | within −3dB | within −6dB | no-swirl flagged | median truth simple | median est simple |${res[0]?.truthHQ != null ? ' median HQ−simple (truth) | median est HQ |' : ''} median sec |\n|---|---|---|---|---|---|---|---|${res[0]?.truthHQ != null ? '---|---|' : ''}---|\n`;
  for (const [k, g] of Object.entries(groups)) {
    const ok = g.filter(r => r.estSimple >= r.truthSimple - 0.5).length;
    const pc = th => (100 * g.filter(r => r.estSimple >= r.truthSimple - th).length / g.length).toFixed(0) + '%';
    s += `| ${k} | ${g.length} | ${(100 * ok / g.length).toFixed(0)}% | ${pc(3)} | ${pc(6)} | ${g.filter(r => r.noSwirl).length} | ${med(g.map(r => r.truthSimple)).toFixed(2)} | ${med(g.map(r => r.estSimple)).toFixed(2)} |`;
    if (res[0]?.truthHQ != null) s += ` ${med(g.map(r => r.truthHQ - r.truthSimple)).toFixed(2)} | ${med(g.filter(r => r.estHQ != null).map(r => r.estHQ)).toFixed(2)} |`;
    s += ` ${med(g.map(r => r.sec)).toFixed(1)} |\n`;
  }
  return s;
}
// 状況別の集計（situations セット用）
export function summarizeSituations(res, title, base) {
  const byId = base ? new Map(base.map(r => [r.id, r])) : null;
  const groups = {};
  for (const r of res) for (const k of [`sit=${r.situation}`, `split=${TUNE.includes(r.base) ? 'tune' : 'report'}`, `traceExpected=${r.traceExpected}`, 'all']) (groups[k] ||= []).push(r);
  const pc = (g, f) => (100 * g.filter(f).length / g.length).toFixed(0) + '%';
  const hasHQ = res.some(r => r.estHQ != null);
  let s = `\n### ${title}\n\n| group | n | 正解比 −0.5dB | −3dB | −6dB | 中心 10px 超 | 痕跡 z≥閾値 | 痕跡＋中心0.5px・カーブ2% | 単純 中央値 (正解) | 単純 中央値 (推定) |${hasHQ ? ' 高精度 中央値 (推定) |' : ''}${byId ? ' 現行比 単純 | 現行比 高精度 |' : ''} 秒 |\n|---|---|---|---|---|---|---|---|---|---|${hasHQ ? '---|' : ''}${byId ? '---|---|' : ''}---|\n`;
  for (const [k, g] of Object.entries(groups)) {
    s += `| ${k} | ${g.length} | ${pc(g, r => r.estSimple >= r.truthSimple - 0.5)} | ${pc(g, r => r.estSimple >= r.truthSimple - 3)} | ${pc(g, r => r.estSimple >= r.truthSimple - 6)} | ${pc(g, r => !(r.centerErr <= 10))} | ${pc(g, r => !!r.trace)} | ${pc(g, r => !!r.trace && r.centerErr <= 0.5 && r.curveErr <= 0.02)} | ${med(g.map(r => r.truthSimple)).toFixed(2)} | ${med(g.map(r => r.estSimple)).toFixed(2)} |`;
    if (hasHQ) s += ` ${med(g.filter(r => r.estHQ != null).map(r => r.estHQ)).toFixed(2)} |`;
    if (byId) { const d = (f) => { const v = g.filter(r => byId.has(r.id) && f(r) != null && f(byId.get(r.id)) != null).map(r => f(r) - f(byId.get(r.id))); return v.length ? (med(v) >= 0 ? '+' : '') + med(v).toFixed(2) : '—'; }; s += ` ${d(r => r.estSimple)} | ${d(r => r.estHQ)} |`; }
    s += ` ${med(g.map(r => r.sec)).toFixed(1)} |\n`;
  }
  return s;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const sits = args.set === 'situations';
  const sel = pick(sits ? situationRows() : rows(), { subset: args.subset, bases: args.bases && args.bases.split(',') });
  const name = args.out || engine, jl = path.join(path.dirname(FIX), `out-${name}.jsonl`);
  const done = new Map(existsSync(jl) ? readFileSync(jl, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => [r.id, r]) : []);
  const res = [];
  // --shard k/n: 2 つ目以降のプロセスと行を分け合う（結果は同じ jsonl に追記。集計は shard なしでもう一度走らせて作る）
  const [sk, sn] = args.shard ? String(args.shard).split('/').map(Number) : [0, 1];
  for (const [i, row] of sel.entries()) {
    if (done.has(row.id)) { res.push(done.get(row.id)); continue; }
    if (i % sn !== sk) continue;
    const r = await evalRow(row, engine, { hq: !!args.hq }); res.push(r); appendFileSync(jl, JSON.stringify(r) + '\n');
    process.stderr.write(`${i + 1}/${sel.length} ${r.id} truth ${r.truthSimple.toFixed(2)} est ${r.estSimple.toFixed(2)}${r.truthHQ != null ? ` hq ${r.truthHQ.toFixed(2)}` : ''} ${r.sec.toFixed(1)}s\n`);
  }
  if (args.shard) process.exit(0);
  writeFileSync(path.join(path.dirname(FIX), `out-${name}.json`), JSON.stringify(res));
  const title = `${name} (${new Date().toISOString().slice(0, 10)}, n=${res.length}${args.subset ? ', subset' : ''})`;
  const file = path.join(path.dirname(FIX), 'RESULTS.md');
  const prev = existsSync(file) ? readFileSync(file, 'utf8') : '# ベンチマーク結果\n\n指標: 渦の円内のPSNR(dB)。「within −0.5dB」は推定パラメータで戻した結果が正解パラメータで戻した結果から0.5dB以内に入った割合。tune=重み調整に使った写真(astronaut, coffee)、report=調整に使っていない写真(chelsea, camera)。\n';
  const base = args.base && existsSync(path.join(path.dirname(FIX), `out-${args.base}.json`)) ? JSON.parse(readFileSync(path.join(path.dirname(FIX), `out-${args.base}.json`), 'utf8')) : null;
  const text = sits ? summarizeSituations(res, title, base) : summarize(res, title);
  writeFileSync(file, prev + text);
  console.log(text);
}
