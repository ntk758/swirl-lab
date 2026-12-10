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

test('bicubic fixture prefers bicubic recon', async () => {
  const { loadImg, situationRows, truthParams } = await import('../bench/io.mjs');
  const row = situationRows().find(r => r.stem === 'coffee_quad_360_p' && r.situation === 'bicubic'), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h);
  const m = new Uint8Array(y.w * y.h); for (let yy = 0; yy < y.h; yy++) for (let xx = 0; xx < y.w; xx++) if ((xx - t.cx) ** 2 + (yy - t.cy) ** 2 <= t.R * t.R) m[yy * y.w + xx] = 1;
  const bc = E.psnr(o, E.reconstruct(y, t, { kernel: 'bicubic' }).x, m), bl = E.psnr(o, E.reconstruct(y, t, { kernel: 'bilinear' }).x, m);
  assert.ok(bc >= bl, `bicubic ${bc.toFixed(2)} bilinear ${bl.toFixed(2)}`);
});

test('situation-dependent recon settings beat the old default', async () => {
  const { loadImg, situationRows, truthParams } = await import('../bench/io.mjs');
  for (const [stem, s] of [['astronaut_lin_360_n', 'png'], ['coffee_quad_720_p', 'rs075']]) {
    const row = situationRows().find(r => r.stem === stem && r.situation === s), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h);
    const m = new Uint8Array(y.w * y.h); for (let yy = 0; yy < y.h; yy++) for (let xx = 0; xx < y.w; xx++) if ((xx - t.cx) ** 2 + (yy - t.cy) ** 2 <= t.R * t.R) m[yy * y.w + xx] = 1;
    const sitName = s === 'png' ? 'trace' : 'notrace';
    const nw = E.psnr(o, E.reconstruct(y, t, E.reconOpts(sitName)).x, m), old = E.psnr(o, E.reconstruct(y, t, { lambda: 1, huber: 4, iters: 60 }).x, m);
    assert.ok(nw >= old - 0.05, `${stem} ${s}: new ${nw.toFixed(2)} old ${old.toFixed(2)}`);
  }
});
