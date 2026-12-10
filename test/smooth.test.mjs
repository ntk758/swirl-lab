import test from 'node:test';
import assert from 'node:assert/strict';
import { E } from './helpers.mjs';
import { loadImg, situationRows, truthParams } from '../bench/io.mjs';

const sit = (stem, s) => situationRows().find(r => r.stem === stem && r.situation === s);
const jAt = (y, np, region, iters = 20) => { const p = E.toPixel(np, y.w, y.h), r = E.reconstruct(y, p, { iters, lambda: E.SMOOTH.lambda, huber: E.SMOOTH.huber }); return E.smoothJ(r.x, region || E.smoothRegion([np], y.w, y.h)); };

// 縮小画像では J の最適は正解からずれる（台帳 Task 4 のゲート計測）ので、なめらかさ詰めは痕跡の仕上げの足場としてだけ使う。
// ここでは縮小していない画像で、J が正解の付近で下がることを確かめる。
test('J lower at truth than at 0.9 and 1.1 strength', async () => {
  const row = sit('astronaut_quad_360_n', 'png'), y = await loadImg(row.file), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h);
  const reg = E.smoothRegion([t], y.w, y.h), j = jAt(y, t, reg), lo = jAt(y, E.scaleCurve(t, 0.9), reg), hi = jAt(y, E.scaleCurve(t, 1.1), reg);
  assert.ok(j < lo && j < hi, `J truth ${j.toFixed(4)} ×0.9 ${lo.toFixed(4)} ×1.1 ${hi.toFixed(4)}`);
});

test('smoothRefine reduces strength error on non-resized', async () => {
  let e0 = 0, eS = 0, eC = 0;
  for (const stem of ['astronaut_quad_720_p', 'coffee_exp_25_n', 'coffee_lin_360_p']) {
    const row = sit(stem, 'png'), y = await loadImg(row.file), t = E.toNorm(truthParams(row, y.w, y.h), y.w, y.h);
    const start = E.scaleCurve(t, 0.9, 1.05), err = q => Math.abs(q.A / t.A - 1);
    const s = await E.smoothRefine(y, start);
    const prep = E.prepare(E.grayPyramid(y, [640])[0], { blur: E.HI_BLUR }), c = E.refineParams(prep, start, { wide: true });
    e0 += err(start); eS += err(s); eC += err(c);
  }
  assert.ok(eS < e0 && eS < eC, `mean |A ratio−1|: start ${(e0 / 3).toFixed(4)} smooth ${(eS / 3).toFixed(4)} C1 ${(eC / 3).toFixed(4)}`);
});

test('mixed stacking is not labeled trace', async () => {
  // quad(A=3, R=.42) の後に lin(A=2.5, R=.2) を同じ中心でかけた画像。最後の1回分（lin）にだけ痕跡が合っても、全体を「精密」としない
  const o = await loadImg('astronaut.png'), c = { xn: 0.5, yn: 0.5, k: 1 };
  const y1 = E.warp(o, E.toPixel({ ...c, model: 'quad', A: 3, rn: 0.42 }, o.w, o.h), 1).img;
  const y = E.warp(y1, E.toPixel({ ...c, model: 'lin', A: 2.5, rn: 0.2 }, o.w, o.h), 1).img;
  for (let i = 0; i < y.data.length; i++) y.data[i] = Math.round(y.data[i]);
  const prep = E.prepare(E.grayPyramid(y, [512])[0], { blur: E.HI_BLUR });
  const free = E.fitFree(prep, E.fitParametric(prep, { xn: 0.5, yn: 0.5, rn: 0.42 }, 'quad', 1));
  const reg = E.smoothRegion([free], y.w, y.h), r = await E.traceRefine(E.tracePrep(y), free, async np => jAt(y, np, reg));
  assert.ok(r === null || Math.abs(r.np.knots ? r.np.knots[0] : r.np.A) > 4.5, `labeled trace with curve ${r && (r.np.knots ? r.np.knots[0] : r.np.A)}`);
});
