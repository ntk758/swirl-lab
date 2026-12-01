import test from 'node:test';
import assert from 'node:assert/strict';
import { E } from './helpers.mjs';
import { loadImg, fixture } from '../bench/io.mjs';

async function prepOf(id, side = 320) {
  const row = fixture(id), y = await loadImg(row.file);
  return { row, prep: E.prepare(E.grayPyramid(y, [side])[0]) };
}
const truthCand = r => ({ xn: r.xn, yn: r.yn, rn: 0.3 });

for (const [id, model] of [['astronaut_exp_10_n', 'exp'], ['astronaut_quad_360_n', 'quad'], ['astronaut_lin_360_n', 'lin']]) {
  test(`fits ${model} on clean fixture`, async () => {
    const { row, prep } = await prepOf(id);
    const f = E.fitParametric(prep, truthCand(row), model, Math.sign(row.A));
    const msg = JSON.stringify({ A: f.A, xn: f.xn, yn: f.yn, rn: f.rn, truth: [row.A, row.xn, row.yn, row.rn] });
    assert.ok(Math.hypot(f.xn - row.xn, f.yn - row.yn) < 0.02, 'center ' + msg);
    assert.ok(Math.abs(f.A / row.A - 1) < 0.15, 'A ' + msg);
    assert.ok(Math.abs(f.rn - row.rn) < 0.06, 'rn ' + msg);
  });
}
test('reverse direction', async () => {
  const { row, prep } = await prepOf('astronaut_exp_10_n');
  const neg = E.fitParametric(prep, truthCand(row), 'exp', -1), pos = E.fitParametric(prep, truthCand(row), 'exp', 1);
  assert.ok(neg.c1 < pos.c1, `neg ${neg.c1} pos ${pos.c1}`);
});
test('gimp ellipse', async () => {
  const o = await loadImg('astronaut.png');
  const w = 320, h = 200, img = E.newImg(w, h, 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) img.data[(y * w + x) * 3 + c] = o.data[((y + 40) * 512 + x + 96) * 3 + c];
  const p = { model: 'quad', A: 4, R: 0.45 * h * 1.6, cx: 160, cy: 100, k: w / h };
  const sw = E.warp(img, p, 1, 'bilinear').img;
  const prep = E.prepare(E.grayPyramid(sw, [320])[0]);
  const f = E.fitParametric(prep, { xn: 0.5, yn: 0.5, rn: 0.4 }, 'quad', 1);
  assert.ok(Math.abs(f.k - 1.6) < 1e-9, 'k=' + f.k);
});
test('edge center found', async () => {
  const row = fixture('astronaut_lin_360_p'), y = await loadImg(row.file);
  const cs = E.findCenters(E.centerPrep(E.grayPyramid(y, [256])[0]), { K: 4 });
  assert.ok(cs.some(c => Math.hypot(c.xn - row.xn, c.yn - row.yn) < 0.05), JSON.stringify(cs));
});
