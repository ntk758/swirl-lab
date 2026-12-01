// ベンチマーク: node bench/run.mjs --engine legacy|new [--subset N] [--bases a,b] [--hq] [--out name]
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { loadImg, rows, truthParams, fileBytes, FIX } from './io.mjs';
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
export async function evalRow(row, engine, { hq = false, jpegBytes = true } = {}) {
  const y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t);
  const out = { id: row.id, base: row.base, model: row.model, jpeg: row.jpeg };
  out.truthSimple = E.psnr(o, E.warp(y, t, -1, 'bilinear').img, m);
  const t0 = Date.now(); const p = await estimateWith(engine, y); out.sec = (Date.now() - t0) / 1000;
  out.est = p ? { model: p.model, A: p.A, xn: p.cx / (y.w - 1), yn: p.cy / (y.h - 1), rn: p.R / Math.min(y.w, y.h) } : null;
  out.estSimple = p ? E.psnr(o, E.warp(y, p, -1, 'bilinear').img, m) : E.psnr(o, y, m);
  if (engine !== 'legacy' && estimateWith.last) { const L = estimateWith.last; out.noSwirl = L.noSwirl; out.cues = L.cands[0]?.cues; out.cands = L.cands.map(c => ({ np: { ...c.np, knots: c.np.knots ? Array.from(c.np.knots) : undefined }, cues: c.cues, score: c.score, psnr: E.psnr(o, E.warp(y, c.p, -1, 'bilinear').img, m) })); }
  if (hq && E.reconstruct) {
    const jp = row.jpeg && jpegBytes && E.parseJpeg ? E.parseJpeg(fileBytes(row.file)) : null;
    const jopt = jp ? { info: jp, offset: { ox: 0, oy: 0 } } : undefined;
    out.truthHQ = E.psnr(o, E.reconstruct(y, t, { jpeg: jopt }).x, m);
    if (row.jpeg && jopt) out.truthHQnoJ = E.psnr(o, E.reconstruct(y, t, {}).x, m);
    if (p) out.estHQ = E.psnr(o, E.reconstruct(y, p, { jpeg: jopt }).x, m);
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
if (import.meta.url === `file://${process.argv[1]}`) {
  const sel = pick(rows(), { subset: args.subset, bases: args.bases && args.bases.split(',') });
  const res = [];
  for (const [i, row] of sel.entries()) {
    const r = await evalRow(row, engine, { hq: !!args.hq }); res.push(r);
    process.stderr.write(`${i + 1}/${sel.length} ${r.id} truth ${r.truthSimple.toFixed(2)} est ${r.estSimple.toFixed(2)}${r.truthHQ != null ? ` hq ${r.truthHQ.toFixed(2)}` : ''} ${r.sec.toFixed(1)}s\n`);
  }
  const name = args.out || engine;
  writeFileSync(path.join(path.dirname(FIX), `out-${name}.json`), JSON.stringify(res));
  const title = `${name} (${new Date().toISOString().slice(0, 10)}, n=${res.length}${args.subset ? ', subset' : ''})`;
  const file = path.join(path.dirname(FIX), 'RESULTS.md');
  const prev = existsSync(file) ? readFileSync(file, 'utf8') : '# ベンチマーク結果\n\n指標: 渦の円内のPSNR(dB)。「within −0.5dB」は推定パラメータで戻した結果が正解パラメータで戻した結果から0.5dB以内に入った割合。tune=重み調整に使った写真(astronaut, coffee)、report=調整に使っていない写真(chelsea, camera)。\n';
  writeFileSync(file, prev + summarize(res, title));
  console.log(summarize(res, title));
}
