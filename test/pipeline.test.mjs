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
