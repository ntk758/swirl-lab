import test from 'node:test';
import assert from 'node:assert/strict';
import { E } from './helpers.mjs';
import { loadImg, fixture, situationRows, truthParams } from '../bench/io.mjs';

const sit = (stem, s) => situationRows().find(r => r.stem === stem && r.situation === s);
const truthN = (row, img) => E.toNorm(truthParams(row, img.w, img.h), img.w, img.h);

test('HK endpoints', () => {
  for (const k of ['bilinear', 'bicubic', 'bspline']) {
    assert.ok(Math.abs(E.HK(k, 0) - 1) < 1e-9, k + ' f=0');
    assert.ok(Math.abs(E.HK(k, 0.5)) < 1e-9, k + ' f=0.5');
  }
  assert.ok(Math.abs(E.HK('bilinear', 0.25) - 0.5) < 1e-12);
});

test('trace peaks at truth', async () => {
  const row = fixture('astronaut_quad_360_n'), y = await loadImg(row.file), ctx = E.tracePrep(y), t = truthN(row, y);
  const f0 = E.traceScore(ctx, t), fc = E.traceScore(ctx, { ...t, xn: t.xn + 1 / (y.w - 1) }), fa = E.traceScore(ctx, { ...t, A: t.A * 1.02 });
  assert.ok(f0 > fc && f0 > fa, `truth ${f0.toFixed(4)} center+1px ${fc.toFixed(4)} A×1.02 ${fa.toFixed(4)}`);
});

test('extent is used for exp', async () => {
  const row = fixture('chelsea_exp_10_p'), y = await loadImg(row.file), ctx = E.tracePrep(y), t = truthN(row, y);
  const fs = [0.86, 0.93, 1, 1.07].map(s => E.traceScore(ctx, { ...t, A: t.A * s }));
  assert.equal(fs.indexOf(Math.max(...fs)), 2, fs.map(v => v.toFixed(4)).join(' '));
});

test('trace is significant on png and absent when resized', async () => {
  const row = fixture('astronaut_quad_360_n'), y = await loadImg(row.file);
  const z1 = E.traceZ(E.tracePrep(y), truthN(row, y)).z;
  assert.ok(z1 >= E.TRACE.zThr, `png z ${z1.toFixed(2)}`);
  const rr = sit('astronaut_quad_360_n', 'rs075'), yr = await loadImg(rr.file);
  const z2 = E.traceZ(E.tracePrep(yr), truthN(rr, yr)).z;
  assert.ok(z2 < E.TRACE.zThr, `rs075 z ${z2.toFixed(2)}`);
});

test('no trace on unswirled photo', async () => {
  const y = await loadImg('coffee.png');
  const z = E.traceZ(E.tracePrep(y), { model: 'quad', A: 3, xn: 0.4, yn: 0.5, rn: 0.3, k: 1 }).z;
  assert.ok(z < E.TRACE.zThr, `z ${z.toFixed(2)}`);
});

const pxErr = (a, b, img) => Math.hypot((a.xn - b.xn) * (img.w - 1), (a.yn - b.yn) * (img.h - 1));
test('polish converges from offset', async () => {
  // 捕捉範囲は参照元の変位で 1〜4px 分（台帳 Task 3）。最大変位 119px の渦で、中心 0.5px・強さ 1.5%（≈1.8px 分）ずらして始める
  const row = fixture('astronaut_quad_360_n'), y = await loadImg(row.file), ctx = E.tracePrep(y), t = truthN(row, y);
  const start = { ...t, xn: t.xn + 0.5 / (y.w - 1), A: t.A * 1.015 };
  const r = E.tracePolish(ctx, start);
  assert.ok(pxErr(r.np, t, y) < 0.15, `center err ${pxErr(r.np, t, y).toFixed(3)}px`);
  assert.ok(Math.abs(r.np.A / t.A - 1) < 0.004, `A ratio ${(r.np.A / t.A).toFixed(4)}`);
  assert.ok(r.z >= E.TRACE.zThr, `z ${r.z.toFixed(2)}`);
});
test('stacking detected', async () => {
  const row = sit('astronaut_quad_720_p', 'stack2png'), y = await loadImg(row.file), ctx = E.tracePrep(y), t = truthN(row, y);
  const r = await E.traceRefine(ctx, t);
  assert.ok(r, 'no trace found');
  assert.equal(r.n, 2);
  assert.ok(Math.abs(r.np.A / t.A - 1) < 0.01, `A ratio ${(r.np.A / t.A).toFixed(4)}`);
});
test('single application n=1', async () => {
  const row = sit('coffee_quad_360_p', 'png'), y = await loadImg(row.file), ctx = E.tracePrep(y), t = truthN(row, y);
  const r = await E.traceRefine(ctx, t);
  assert.ok(r, 'no trace found');
  assert.equal(r.n, 1);
});
