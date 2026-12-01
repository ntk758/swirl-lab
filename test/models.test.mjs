import test from 'node:test';
import assert from 'node:assert/strict';
import { E, smoothImg, diskMask } from './helpers.mjs';
const P = o => Object.assign({ model: 'exp', A: 1, R: 100, cx: 0, cy: 0, k: 1 }, o);

test('exp model decays to ~1/1000 at R', () => {
  const v = E.angleAt(P({ model: 'exp', A: 10, R: 100 }), 100) / 10;
  assert.ok(Math.abs(v - 0.00074) < 0.00002, String(v));
});
test('quad model', () => {
  const p = P({ model: 'quad', A: 2, R: 100 });
  assert.ok(Math.abs(E.angleAt(p, 50) - 0.5) < 1e-12);
  assert.equal(E.angleAt(p, 100), 0); assert.equal(E.angleAt(p, 150), 0);
});
test('lin model', () => {
  const p = P({ model: 'lin', A: 2, R: 100 });
  assert.ok(Math.abs(E.angleAt(p, 50) - 1) < 1e-12);
  assert.equal(E.angleAt(p, 100), 0); assert.equal(E.angleAt(p, 130), 0);
});
test('free knots monotone', () => {
  const knots = E.makeFree(100, [0.3, 0.1, 0, 0.2, 0, 0, 0.05, 0, 0, 0, 0.1, 0, 0, 0.02], 1);
  assert.equal(knots.length, 15); assert.equal(knots[14], 0);
  for (let i = 1; i < 15; i++) assert.ok(Math.abs(knots[i]) <= Math.abs(knots[i - 1]) + 1e-12);
  const p = P({ model: 'free', R: 100, knots });
  let prev = Infinity;
  for (let r = 0; r <= 100; r += 0.5) { const a = E.angleAt(p, r); assert.ok(a <= prev + 1e-12, `r=${r}`); prev = a; }
  assert.equal(E.angleAt(p, 120), 0);
});
test('freeKnotsFrom matches parametric', () => {
  for (const model of ['quad', 'lin']) {
    const p = P({ model, A: 3, R: 100 });
    const f = P({ model: 'free', R: 100, knots: E.freeKnotsFrom(p) });
    for (let i = 0; i <= 50; i++) { const r = i * 2; assert.ok(Math.abs(E.angleAt(f, r) - E.angleAt(p, r)) < 0.02 * 3, `${model} r=${r}`); }
  }
});
test('mapPoint inverse', () => {
  for (const model of ['exp', 'quad', 'lin']) for (const k of [1, 1.5]) for (const s of [1, -1]) {
    const p = P({ model, A: 4 * s, R: 50, cx: 31.3, cy: 22.7, k });
    for (const [x, y] of [[10, 10], [40, 30], [31.3, 22.7], [60, 5]]) {
      const [a, b] = E.mapPoint(p, x, y, 1); const [u, v] = E.mapPoint(p, a, b, -1);
      assert.ok(Math.hypot(u - x, v - y) < 1e-9, `${model} k=${k}`);
    }
  }
});
test('warp roundtrip', () => {
  for (const c of [3, 1]) {
    const img = smoothImg(64, 48, c);
    const p = P({ model: 'exp', A: 8, R: 20, cx: 32, cy: 24 });
    const s = E.warp(img, p, 1, 'bilinear').img, r = E.warp(s, p, -1, 'bilinear').img;
    const v = E.psnr(img, r, diskMask(64, 48, 32, 24, 20));
    assert.ok(v > 30, `c=${c} psnr=${v}`);
  }
});
test('warp valid mask', () => {
  const img = smoothImg(64, 48);
  const p = P({ model: 'lin', A: 3, R: 30, cx: 2, cy: 24 });
  const { valid } = E.warp(img, p, 1, 'bilinear');
  assert.ok(valid.includes(0));
  for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) if (Math.hypot(x - 2, y - 24) > 30) assert.equal(valid[y * 64 + x], 1);
});
test('tiny image', () => {
  const img = smoothImg(8, 8);
  E.warp(img, P({ A: 3, R: 4, cx: 3.5, cy: 3.5 }), 1, 'bicubic');
});
