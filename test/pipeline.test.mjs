import test from 'node:test';
import assert from 'node:assert/strict';
import { E, smoothImg } from './helpers.mjs';
import { loadImg, fixture, situationRows, truthParams } from '../bench/io.mjs';

const sit = (stem, s) => situationRows().find(r => r.stem === stem && r.situation === s);
const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; };

test('png strong swirl reaches truth', async () => {
  const row = fixture('astronaut_quad_720_p'), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), tn = E.toNorm(t, y.w, y.h);
  const res = await E.estimate(y, { autoCenter: true }), c = res.cands[0], m = disk(y.w, y.h, t);
  assert.equal(res.situation, 'trace');
  assert.ok(Math.hypot(c.p.cx - t.cx, c.p.cy - t.cy) < 0.5, `center err ${Math.hypot(c.p.cx - t.cx, c.p.cy - t.cy).toFixed(2)}`);
  assert.ok(Math.abs(c.np.A / tn.A - 1) < 0.01, `A ratio ${(c.np.A / tn.A).toFixed(4)}`);
  const est = E.psnr(o, E.warp(y, c.p, -1).img, m), tru = E.psnr(o, E.warp(y, t, -1).img, m);
  assert.ok(est >= tru - 0.5, `est ${est.toFixed(2)} truth ${tru.toFixed(2)}`);
});

test('resized has no trace', async () => {
  const row = sit('coffee_quad_360_p', 'rs075'), y = await loadImg(row.file);
  const res = await E.estimate(y, { autoCenter: true });
  assert.equal(res.situation, 'notrace'); assert.equal(res.trace, null);
});

test('scaled input skips trace', async () => {
  const row = sit('coffee_quad_360_p', 'png'), y = await loadImg(row.file), stages = [];
  const res = await E.estimate(y, { autoCenter: true, scaled: true }, E.localRunner, s => stages.push(s));
  assert.ok(!stages.includes('trace') && !stages.includes('smooth'), stages.join(','));
  assert.equal(res.situation, 'notrace');
});

test('stop returns best so far', async () => {
  const row = sit('astronaut_exp_25_n', 'png'), y = await loadImg(row.file);
  let stop = false;
  const res = await E.estimate(y, { autoCenter: true, shouldStop: () => stop }, E.localRunner, s => { if (s === 'trace' || s === 'smooth') stop = true; });
  assert.ok(res.cands.length >= 1 && res.cands[0].p, 'no candidate');
});

test('tiny and gray images run', async () => {
  for (const c of [1, 3]) {
    const img = smoothImg(40, 30, c);
    const res = await E.estimate(img, { autoCenter: true });
    assert.ok(Array.isArray(res.cands));
    assert.ok(res.situation === 'trace' || res.situation === 'notrace');
  }
});

test('stop requested at once returns the first fitted candidates', async () => {
  const row = sit('coffee_quad_360_p', 'png'), y = await loadImg(row.file), stages = [];
  const res = await E.estimate(y, { autoCenter: true, shouldStop: () => true }, E.localRunner, s => stages.push(s));
  assert.ok(res.cands.length >= 1 && res.cands[0].p, 'no candidate');
  assert.ok(!stages.includes('free') && !stages.includes('refine'), stages.join(','));
});

// ---- 最終レビューの指摘への修正 ----
test('single bicubic swirl is not labeled stacked', async () => {
  // ベンチで n=2（重ねがけ）と誤判定された行（z=8.0、カーブ 6% ずれ）
  const row = sit('astronaut_quad_720_n', 'bicubic'), y = await loadImg(row.file);
  const res = await E.estimate(y, { autoCenter: true });
  assert.ok(!(res.trace && res.trace.n > 1), JSON.stringify(res.trace));
});

test('stop during smooth refine costs at most one more reconstruction', async () => {
  // 最終レビュー I3: なめらかさ詰めは探索の一巡（最大 8 回の復元）ごとにしか止める指示を見ていなかった
  const row = sit('coffee_quad_360_p', 'png'), y = await loadImg(row.file);
  for (const k of [17, 18, 19]) { // 1 + 15 点の格子の後、パターン探索の一巡の途中で止める
    let calls = 0, stopAt = -1;
    const recon = async (yy, p, o) => { calls++; if (calls === k) stopAt = calls; return E.reconstruct(yy, p, o); };
    await E.smoothRefine(y, E.toNorm(truthParams(row, y.w, y.h), y.w, y.h), { recon, shouldStop: () => stopAt > 0 });
    assert.ok(stopAt > 0, `only ${calls} reconstructions`);
    assert.ok(calls - stopAt <= 1, `stop at ${k}: ${calls - stopAt} reconstructions after stop`);
  }
});

test('large unscaled crop skips trace', async () => {
  // 長辺 2400px の写真（アプリは縮小しない）に大きな渦: 痕跡の照合範囲が 1.5M 画素を超えるので照合しない
  const W = 2400, H = 1800, img = E.newImg(W, H, 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3, v = 128 + 60 * Math.sin(x / 7.3) * Math.cos(y / 9.1) + 40 * Math.sin((x + 2 * y) / 23); img.data[i] = v; img.data[i + 1] = 255 - v; img.data[i + 2] = (x * 7 + y * 3) & 255; }
  const y = E.warp(img, E.toPixel({ model: 'quad', A: 4, xn: 0.5, yn: 0.5, rn: 0.42, k: 1 }, W, H), 1).img, stages = [];
  let stop = false;
  const res = await E.estimate(y, { autoCenter: false, hint: { xn: 0.5, yn: 0.5 }, shouldStop: () => stop }, E.localRunner, s => { stages.push(s); if (s === 'trace') stop = true; });
  assert.ok(!stages.includes('trace'), stages.join(','));
  assert.equal(res.traceSkipped, 'large');
});

test('unswirled photos are not labeled trace', async () => {
  for (const f of ['astronaut.png', 'coffee.png', 'chelsea.png', 'camera.png']) {
    const y = await loadImg(f), res = await E.estimate(y, { autoCenter: true });
    assert.equal(res.situation, 'notrace', `${f}: ${JSON.stringify(res.trace)}`);
  }
});
