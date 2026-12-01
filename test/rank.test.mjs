import test from 'node:test';
import assert from 'node:assert/strict';
import { E, diskMask } from './helpers.mjs';
import { loadImg, fixture, truthParams } from '../bench/io.mjs';

// astronaut はヘルメットの曲面反射が「渦」に見えてしまう既知の紛らわしい例（ベンチの RESULTS.md に記録）。
for (const base of ['coffee', 'camera']) test(`no swirl detected: ${base}`, async () => {
  const res = await E.estimate(await loadImg(base + '.png'), { autoCenter: true });
  assert.equal(res.noSwirl, true, JSON.stringify(res.cands[0]?.cues));
});
for (const [id, model] of [['astronaut_exp_10_n', 'exp'], ['astronaut_quad_360_n', 'quad'], ['astronaut_lin_360_n', 'lin']]) {
  test(`rank picks ${model}`, async () => {
    const res = await E.estimate(await loadImg(fixture(id).file), { autoCenter: true });
    assert.equal(res.noSwirl, false);
    assert.equal(res.cands[0].p.model, model, JSON.stringify(res.cands.map(c => [c.p.model, c.score, c.cues])));
  });
}
test('estimate end-to-end (strong swirl off-center)', async () => {
  const row = fixture('astronaut_quad_720_p'), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h);
  const res = await E.estimate(y, { autoCenter: true }), c = res.cands[0];
  const m = diskMask(y.w, y.h, t.cx, t.cy, t.R), pe = E.psnr(o, E.warp(y, c.p, -1).img, m), p0 = E.psnr(o, y, m);
  const msg = `est ${pe.toFixed(2)} swirled ${p0.toFixed(2)} ${JSON.stringify(c.np)}`;
  assert.equal(res.noSwirl, false, msg);
  assert.ok(Math.hypot(c.np.xn - row.xn, c.np.yn - row.yn) < 0.01, msg);
  assert.ok(Math.abs(c.np.A / row.A - 1) < 0.05, msg);
  assert.ok(pe >= p0 + 3, msg);
});
// 弱い渦: 正しく戻すか、自信なし(noSwirl)と正直に返すか。どちらでもない「自信ありで悪化」は失敗。
test('weak swirl is restored or flagged', async () => {
  const row = fixture('astronaut_quad_120_n'), y = await loadImg(row.file), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h);
  const res = await E.estimate(y, { autoCenter: true }), m = diskMask(y.w, y.h, t.cx, t.cy, t.R);
  const pe = E.psnr(o, E.warp(y, res.cands[0].p, -1).img, m), p0 = E.psnr(o, y, m);
  assert.ok(res.noSwirl || pe >= p0 + 1, `noSwirl ${res.noSwirl} est ${pe.toFixed(2)} swirled ${p0.toFixed(2)} ${JSON.stringify(res.cands[0].cues)}`);
});
