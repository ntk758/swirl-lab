import test from 'node:test';
import assert from 'node:assert/strict';
import { E, smoothImg } from './helpers.mjs';
// <A x, r> = <x, B r> （B が A の厳密な転置であること）
for (const kernel of ['bilinear', 'bicubic']) test(`opB is the adjoint of opA (${kernel})`, () => {
  const x = smoothImg(48, 40, 3, 1), r = smoothImg(48, 40, 3, 5);
  for (const p of [{ model: 'exp', A: 12, R: 15, cx: 20, cy: 18, k: 1 }, { model: 'lin', A: -5, R: 30, cx: 5, cy: 30, k: 1.3 }]) {
    const reg = E.reconRegion(p, 48, 40), Ax = E.opA(x, p, kernel, reg), Br = E.opB(r, p, kernel, reg);
    let a = 0, b = 0; for (let i = 0; i < x.data.length; i++) { a += Ax.data[i] * r.data[i]; b += x.data[i] * Br.data[i]; }
    assert.ok(Math.abs(a - b) / Math.abs(a) < 1e-5, `${a} vs ${b}`);
  }
});
