import test from 'node:test';
import assert from 'node:assert/strict';
import { E, diskMask } from './helpers.mjs';
import { loadImg, fixture, truthParams } from '../bench/io.mjs';

async function setup(id) {
  const row = fixture(id), y = await loadImg(row.file), o = await loadImg(row.orig), p = truthParams(row, y.w, y.h);
  return { row, y, o, p, m: diskMask(y.w, y.h, p.cx, p.cy, p.R) };
}
test('outside region unchanged', async () => {
  const { y, p } = await setup('astronaut_quad_120_p');
  const { x, reg } = E.reconstruct(y, p, { iters: 5 });
  for (let yy = 0; yy < y.h; yy++) for (let xx = 0; xx < y.w; xx++) {
    if (xx >= reg.x0 && xx < reg.x1 && yy >= reg.y0 && yy < reg.y1) continue;
    for (let c = 0; c < 3; c++) assert.equal(x.data[(yy * y.w + xx) * 3 + c], y.data[(yy * y.w + xx) * 3 + c]);
  }
});
test('coverage marks lost pixels', async () => {
  const { y, p } = await setup('astronaut_lin_360_p');
  const reg = E.reconRegion(p, y.w, y.h), cov = E.coverage(p, y.w, y.h, 'bilinear', reg);
  let lost = 0;
  for (let yy = 0; yy < y.h; yy++) for (let xx = 0; xx < y.w; xx++) if (cov[yy * y.w + xx] < 0.1) { lost++; assert.ok(Math.hypot(xx - p.cx, yy - p.cy) <= p.R + 1, `lost pixel outside disk at ${xx},${yy}`); }
  assert.ok(lost > 0);
});
for (const id of ['astronaut_exp_10_n', 'astronaut_quad_120_p', 'astronaut_lin_120_p']) {
  test(`beats simple inverse: ${id}`, async () => {
    const { y, o, p, m } = await setup(id);
    const simple = E.psnr(o, E.warp(y, p, -1, 'bilinear').img, m), hq = E.psnr(o, E.reconstruct(y, p, {}).x, m);
    assert.ok(hq - simple >= 1.0, `simple ${simple.toFixed(2)} hq ${hq.toFixed(2)}`);
  });
}
test('no ringing blowup', async () => {
  const { y, p } = await setup('astronaut_quad_360_n');
  const { x } = E.reconstruct(y, p, {});
  let lo = Infinity, hi = -Infinity; for (const v of x.data) { if (v < lo) lo = v; if (v > hi) hi = v; }
  assert.ok(lo >= -8 && hi <= 263, `range ${lo} ${hi}`);
});
