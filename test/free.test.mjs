import test from 'node:test';
import assert from 'node:assert/strict';
import { E } from './helpers.mjs';
import { loadImg, fixture } from '../bench/io.mjs';

// 放射状の模様（輪ごとに同じ）＋斑点。乱数は固定。
function radialTexture(w, h, seed = 7) {
  let s = seed; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const img = E.newImg(w, h, 1), cx = (w - 1) / 2, cy = (h - 1) / 2, ph = Array.from({ length: 6 }, rnd), blobs = Array.from({ length: 60 }, () => [rnd() * w, rnd() * h, 2 + 4 * rnd(), rnd() * 120 - 60]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = Math.atan2(y - cy, x - cx);
    let v = 128 + 40 * Math.sin(7 * t + 6 * ph[0]) + 25 * Math.sin(13 * t + 6 * ph[1]) + 15 * Math.sin(29 * t + 6 * ph[2]);
    for (const [bx, by, br, bv] of blobs) v += bv * Math.exp(-((x - bx) ** 2 + (y - by) ** 2) / (2 * br * br));
    img.data[y * w + x] = v;
  }
  return img;
}

test('ring shifts integrate to the true curve', () => {
  const w = 240, h = 240, R = 0.4 * 240, p = { model: 'quad', A: 4, R, cx: 119.5, cy: 119.5, k: 1 };
  const sw = E.warp(radialTexture(w, h), p, 1, 'bilinear').img;
  const prep = E.prepare(E.toGray(sw));
  const rs = E.ringShifts(prep, 0.5, 0.5, 0.45, {});
  const a = E.integrateShifts(rs);
  let err = 0, n = 0;
  for (let i = 0; i < rs.rho.length; i++) if (rs.rho[i] >= 0.2 * R && rs.rho[i] <= 0.9 * R) { err += Math.abs(a[i] - E.angleAt(p, rs.rho[i])); n++; }
  assert.ok(n > 10 && err / n < 0.25, `MAE ${err / n} over ${n} rings`);
});

test('double application recovered', async () => {
  const row = fixture('astronaut_free_360_n'), y = await loadImg(row.file);
  const prep = E.prepare(E.grayPyramid(y, [320])[0]);
  const q = E.fitParametric(prep, { xn: row.xn, yn: row.yn, rn: 0.3 }, 'quad', -1);
  const f = E.fitFree(prep, q);
  assert.equal(f.model, 'free');
  assert.ok(f.c1 <= q.c1 + 1e-3, `free ${f.c1} quad ${q.c1}`);
  const k = f.knots; assert.equal(k[14], 0);
  for (let i = 0; i < 15; i++) assert.ok(k[i] <= 0, 'same sign');
  for (let i = 1; i < 15; i++) assert.ok(Math.abs(k[i]) <= Math.abs(k[i - 1]) + 1e-12, 'monotone');
});

test('mixed double application beats parametric', async () => {
  const o = await loadImg('astronaut.png');
  const p1 = { model: 'quad', A: 3, R: 0.42 * 512, cx: 255.5, cy: 255.5, k: 1 }, p2 = { model: 'lin', A: 2.5, R: 0.2 * 512, cx: 255.5, cy: 255.5, k: 1 };
  const sw = E.warp(E.warp(o, p1, 1, 'bilinear').img, p2, 1, 'bilinear').img;
  const prep = E.prepare(E.grayPyramid(sw, [320])[0]);
  const q = E.fitParametric(prep, { xn: 0.5, yn: 0.5, rn: 0.3 }, 'quad', 1);
  const f = E.fitFree(prep, q);
  assert.ok(f.c1 < q.c1 - 0.002, `free ${f.c1} quad ${q.c1}`);
});
