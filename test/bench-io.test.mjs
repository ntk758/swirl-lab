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

// 状況別フィクスチャ（bench/make_fixtures.py --situations）
import { situationRows } from '../bench/io.mjs';
const sitRow = (stem, situation) => { const r = situationRows().find(r => r.stem === stem && r.situation === situation); if (!r) throw new Error('no situation row ' + stem + ' ' + situation); return r; };
for (const [stem, sit, kernel, thr] of [['astronaut_quad_360_n', 'png', 'bilinear', 45], ['coffee_lin_360_p', 'bicubic', 'bicubic', 45], ['chelsea_quad_720_n', 'rs075', 'bilinear', 30]]) {
  test(`situation fixture ${stem} ${sit} matches engine forward model`, async () => {
    const row = sitRow(stem, sit), y = await loadImg(row.file), o = await loadImg(row.orig);
    assert.equal(o.w, y.w); assert.equal(o.h, y.h);
    const p = truthParams(row, y.w, y.h), f = E.warp(o, p, 1, kernel).img;
    const v = E.psnr(f, y, diskMask(y.w, y.h, p.cx, p.cy, p.R));
    assert.ok(v > thr, `psnr ${v.toFixed(2)}`);
  });
}
test('situation stack2png equals quad A/2 applied twice', async () => {
  const row = sitRow('astronaut_quad_720_p', 'stack2png'), y = await loadImg(row.file), o = await loadImg(row.orig);
  assert.equal(row.n, 2);
  const t = truthParams(row, y.w, y.h), half = { ...t, A: t.A / 2 };
  const f = E.warp(E.warp(o, half, 1).img, half, 1).img;
  const v = E.psnr(f, y, diskMask(y.w, y.h, t.cx, t.cy, t.R));
  assert.ok(v > 45, `psnr ${v.toFixed(2)}`);
});
test('situation set has 416 rows and traceExpected follows the scoring rule', () => {
  const rs = situationRows();
  assert.equal(rs.length, 416);
  for (const r of rs) assert.equal(r.traceExpected, ['png', 'q90', 'q75', 'bicubic', 'bspline'].includes(r.situation), r.id);
});

// JPEG の品質の階段（bench/make_jpeg_ladder.py）
import { ladderRows, fileBytes } from '../bench/io.mjs';
test('ladder fixtures are JPEGs of the pre-JPEG swirl', async () => {
  for (const stem of ['astronaut_exp_10_p', 'coffee_quad_720_p', 'camera_exp_25_p']) {
    const ps = [];
    for (const q of [95, 50, 20]) {
      const row = ladderRows().find(r => r.stem === stem && r.q === q && r.sampling === '4:2:0'), y = await loadImg(row.file), pre = await loadImg(row.pre);
      ps.push(E.psnr(pre, y));
      const info = E.parseJpeg(new Uint8Array(fileBytes(row.file)));
      assert.ok(Math.abs(info.quality - q) <= 5, `${row.id} quality ${info.quality}`);
    }
    assert.ok(ps[0] > ps[1] && ps[1] > ps[2], `${stem} ${ps.map(v => v.toFixed(2))}`);
  }
});

// ---- 最終レビュー: ベンチが今の版を測っているか ----
test('npm bench applies the JPEG table to JPEG rows', async () => {
  const { hqOptsFor } = await import('../bench/run.mjs');
  const q50 = situationRows().find(r => r.situation === 'q50'), png = situationRows().find(r => r.situation === 'png');
  const y = await loadImg(q50.file);
  assert.equal(hqOptsFor(q50, y, 'notrace').lambda, 3);
  assert.equal(hqOptsFor(png, await loadImg(png.file), 'notrace').lambda, undefined);
});
test('ladder bench loads EXIF-rotated rows in display orientation', async () => {
  const { loadLadderInput } = await import('../bench/jpeg_ladder.mjs');
  const row = ladderRows().find(r => r.orientation === 6), y = await loadLadderInput(row), pre = await loadImg(row.pre);
  assert.equal(y.w, pre.w); assert.equal(y.h, pre.h);
  assert.ok(E.psnr(pre, y) > 25, `psnr ${E.psnr(pre, y).toFixed(2)}`);
});
