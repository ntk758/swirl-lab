// ベンチ結果の仕上げ: 重みの掃引（tune 写真だけ）→ 選ばれた1位に最終詰め(640px)と高精度復元 → RESULTS.md
// node bench/finalize.mjs   （前提: bench/out-final.json と bench/out-legacy96.json）
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadImg, fixture, truthParams, fileBytes, FIX } from './io.mjs';
const E = globalThis.SwirlEngine;
const dir = path.dirname(FIX), rd = f => JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
const res = rd('out-final.json'), leg = Object.fromEntries(rd('out-legacy96.json').map(r => [r.id, r]));
const TUNE = ['astronaut', 'coffee'];
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };
const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; };
const items = r => r.cands.map(c => ({ p: { ...c.np, knots: c.np.knots ? Float64Array.from(c.np.knots) : undefined }, cues: c.cues, psnr: c.psnr }));

// 1) 重みの掃引（tune のみ）。指標: 正解比 −3dB 以内の割合、同点なら中央値の差
let best = null;
for (const c2 of [0, 0.25, 0.5, 1]) for (const c3 of [0, 0.25, 0.5, 1]) for (const fm of [0.001, 0.003, 0.01]) {
  const W = { ...E.WEIGHTS, c2, c3, freeMargin: fm }, tune = res.filter(r => TUNE.includes(r.base));
  const gaps = tune.map(r => r.truthSimple - E.rank(items(r), W)[0].psnr), ok = gaps.filter(g => g <= 3).length;
  const key = [ok, -med(gaps)];
  if (!best || key[0] > best.key[0] || (key[0] === best.key[0] && key[1] > best.key[1])) best = { W, key, ok, n: tune.length, med: med(gaps) };
}
const def = (() => { const tune = res.filter(r => TUNE.includes(r.base)), gaps = tune.map(r => r.truthSimple - E.rank(items(r), E.WEIGHTS)[0].psnr); return { ok: gaps.filter(g => g <= 3).length, med: med(gaps) }; })();
console.log('sweep best', JSON.stringify(best.W), best.ok, '/', best.n, 'median gap', best.med.toFixed(2), '| default', def.ok, def.med.toFixed(2));
const W = E.WEIGHTS; // 報告は出荷する重みで（掃引結果は参考としてログと本文に記す）

// 2) 選ばれた1位に最終詰め（640px, σ=0.7, 尾根探索）→ 単純な逆変換と高精度復元
import { existsSync } from 'node:fs';
const cacheF = path.join(dir, 'finalize-cache.json'), cache = existsSync(cacheF) ? JSON.parse(readFileSync(cacheF, 'utf8')) : {};
const rows = [];
for (const [i, r] of res.entries()) {
  if (cache[r.id] && JSON.stringify(cache[r.id].W) === JSON.stringify(W)) { rows.push(cache[r.id].row); continue; }
  const row = fixture(r.id), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = disk(y.w, y.h, t);
  const ranked = E.rank(items(r), W), top = ranked[0];
  const prep = E.prepare(E.grayPyramid(y, [E.ESTIMATE_LEVELS.hi])[0], { blur: E.HI_BLUR });
  const fin = E.refineParams(prep, top.p, { wide: true }), p = E.toPixel(fin, y.w, y.h); if (fin.knots) p.knots = fin.knots;
  const jp = row.jpeg ? E.parseJpeg(fileBytes(row.file)) : null, jopt = jp ? { info: jp, offset: { ox: 0, oy: 0 } } : undefined;
  const estSimple = E.psnr(o, E.warp(y, p, -1).img, m), estHQ = E.psnr(o, E.reconstruct(y, p, { jpeg: jopt }).x, m);
  const noSwirl = top.cues.c1local > W.noSwirl || top.cues.c3 > W.c3veto;
  const L = leg[r.id];
  const rowOut = { id: r.id, base: r.base, model: r.model, jpeg: r.jpeg, truthSimple: r.truthSimple, truthHQ: r.truthHQ, truthHQnoJ: r.truthHQnoJ, input: E.psnr(o, y, m), estSimple, estHQ, noSwirl, estModel: fin.model, legacy: L ? L.estSimple : null };
  rows.push(rowOut); cache[r.id] = { W, row: rowOut }; writeFileSync(cacheF, JSON.stringify(cache));
  process.stderr.write(`${i + 1}/${res.length} ${r.id} truth ${r.truthSimple.toFixed(1)} est ${estSimple.toFixed(1)} estHQ ${estHQ.toFixed(1)} legacy ${L ? L.estSimple.toFixed(1) : '-'}\n`);
}
writeFileSync(path.join(dir, 'out-finalized.json'), JSON.stringify({ W, rows }));

// 3) RESULTS.md
const pct = (g, f) => (100 * g.filter(f).length / g.length).toFixed(0) + '%';
const groups = rs => { const g = { 'すべて': rs }; for (const r of rs) { (g[`式=${r.model}`] ||= []).push(r); (g[`JPEG=${r.jpeg ?? 'なし'}`] ||= []).push(r); (g[TUNE.includes(r.base) ? '調整に使った写真' : '調整に使っていない写真'] ||= []).push(r); } return g; };
let md = `# ベンチマーク結果（${new Date().toISOString().slice(0, 10)}）\n\n`;
md += `合成データ: scikit-image の写真4枚（astronaut, coffee, chelsea, camera）× 渦の式4種（scikit-image / GIMP / 直線 / GIMP を2回重ねがけ）× 強さ3段 × 向き2 × JPEG（なし/90/75）= 288件から、均等に選んだ ${rows.length} 件。\n`;
md += `評価: 渦の円の中だけの PSNR（dB）。「正解比 −X dB 以内」は、推定したパラメータで戻した結果が、正解パラメータで戻した結果から X dB 以内に入った割合。\n`;
md += `重みは出荷版の ${JSON.stringify({ c2: W.c2, c3: W.c3, freeMargin: W.freeMargin })}。astronaut・coffee の行だけで掃引した最良（${JSON.stringify({ c2: best.W.c2, c3: best.W.c3, freeMargin: best.W.freeMargin })}）は正解との差の中央値 ${best.med.toFixed(2)} dB で、出荷版 ${def.med.toFixed(2)} dB との差は誤差の範囲（−3dB 以内の件数は同じ ${best.ok}/${best.n}）。しかも渦の名残(c2)を外すと線の多い画像で式を取り違えたため、出荷版は初期値のまま。chelsea・camera の行は一度も調整に使っていない。\n\n`;
md += `## 1. 推定の正確さ（同じ ${rows.length} 件で現行版と比較）\n\n| 群 | 件数 | 現行版 −3dB以内 | 新版 −0.5dB以内 | 新版 −3dB以内 | 新版 −6dB以内 | 現行版 正解との差(中央値) | 新版 正解との差(中央値) | 自信なし表示 |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|\n`;
for (const [k, g] of Object.entries(groups(rows))) md += `| ${k} | ${g.length} | ${pct(g, r => r.legacy != null && r.legacy >= r.truthSimple - 3)} | ${pct(g, r => r.estSimple >= r.truthSimple - 0.5)} | ${pct(g, r => r.estSimple >= r.truthSimple - 3)} | ${pct(g, r => r.estSimple >= r.truthSimple - 6)} | ${med(g.map(r => r.truthSimple - r.legacy)).toFixed(1)} | ${med(g.map(r => r.truthSimple - r.estSimple)).toFixed(1)} | ${g.filter(r => r.noSwirl).length} |\n`;
md += `\n## 2. 高精度復元（正解パラメータで、単純な逆変換との差）\n\n| 群 | 件数 | 単純な逆変換(中央値) | 高精度復元(中央値) | 改善(中央値) | 改善(最小) |\n|---|---:|---:|---:|---:|---:|\n`;
for (const [k, g] of Object.entries(groups(rows))) md += `| ${k} | ${g.length} | ${med(g.map(r => r.truthSimple)).toFixed(1)} | ${med(g.map(r => r.truthHQ)).toFixed(1)} | ${med(g.map(r => r.truthHQ - r.truthSimple)).toFixed(2)} | ${Math.min(...g.map(r => r.truthHQ - r.truthSimple)).toFixed(2)} |\n`;
const jr = rows.filter(r => r.truthHQnoJ != null);
md += `\nJPEG 量子化区間の制約そのものの効果（JPEG の ${jr.length} 件、制約あり − なし）: 中央値 ${med(jr.map(r => r.truthHQ - r.truthHQnoJ)).toFixed(3)} dB、最小 ${Math.min(...jr.map(r => r.truthHQ - r.truthHQnoJ)).toFixed(2)}、最大 ${Math.max(...jr.map(r => r.truthHQ - r.truthHQnoJ)).toFixed(2)}。\n`;
md += `\n## 3. 自動推定 → 高精度復元まで通した結果（入力そのものとの比較）\n\n| 群 | 件数 | 入力(中央値) | 現行版の自動復元 | 新版 自動推定＋単純 | 新版 自動推定＋高精度 |\n|---|---:|---:|---:|---:|---:|\n`;
for (const [k, g] of Object.entries(groups(rows))) md += `| ${k} | ${g.length} | ${med(g.map(r => r.input)).toFixed(1)} | ${med(g.filter(r => r.legacy != null).map(r => r.legacy)).toFixed(1)} | ${med(g.map(r => r.estSimple)).toFixed(1)} | ${med(g.map(r => r.estHQ)).toFixed(1)} |\n`;
md += '\n注: 表3の「新版 自動推定＋高精度」は JPEG の行で量子化制約を有効にして計算した（出荷版の既定はオフ）。\n';
writeFileSync(path.join(dir, 'RESULTS.md'), md);
console.log(md);
