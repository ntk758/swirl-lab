import test from 'node:test';
import assert from 'node:assert/strict';
import { E, diskMask } from './helpers.mjs';
import { loadImg, fixture, truthParams } from '../bench/io.mjs';

// 規約（中心座標・R換算・回転の向き）が Python 側と一致していれば、元画像にエンジンで渦をかけた結果が
// フィクスチャと丸め誤差の範囲で一致する。
for (const id of ['astronaut_exp_10_p', 'coffee_quad_360_p', 'chelsea_lin_360_n']) {
  test(`${id} matches engine forward warp with true params`, async () => {
    const row = fixture(id), y = await loadImg(row.file), o = await loadImg(row.orig);
    const p = truthParams(row, y.w, y.h);
    const f = E.warp(o, p, 1, 'bilinear').img;
    const v = E.psnr(f, y, diskMask(y.w, y.h, p.cx, p.cy, p.R));
    assert.ok(v > 50, `psnr ${v.toFixed(2)}`);
  });
}
test('exp fixture inverts with true params', async () => {
  const row = fixture('astronaut_exp_10_p'), y = await loadImg(row.file), o = await loadImg(row.orig);
  const p = truthParams(row, y.w, y.h);
  assert.ok(E.psnr(o, E.warp(y, p, -1, 'bilinear').img, diskMask(y.w, y.h, p.cx, p.cy, p.R)) > 28);
});
