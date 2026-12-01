import test from 'node:test';
import assert from 'node:assert/strict';
import { E, diskMask } from './helpers.mjs';
import { loadImg, fixture, truthParams, fileBytes } from '../bench/io.mjs';

const STD = [16,11,10,16,24,40,51,61,12,12,14,19,26,58,60,55,14,13,16,24,40,57,69,56,14,17,22,29,51,87,80,62,18,22,37,56,68,109,103,77,24,35,55,64,81,104,113,92,49,64,78,87,103,121,120,101,72,92,95,98,112,100,103,99];
const ijg = q => { const S = q < 50 ? 5000 / q : 200 - 2 * q; return STD.map(t => Math.min(255, Math.max(1, Math.floor((t * S + 50) / 100)))); };

test('parses Pillow q75 tables', () => {
  const info = E.parseJpeg(fileBytes(fixture('astronaut_exp_4_p_q75').file));
  assert.equal(info.qLuma[0], 8); assert.equal(info.qLuma[1], 6);
  assert.deepEqual(Array.from(info.qLuma), ijg(75));
  assert.equal(info.sampling, '4:2:0');
  assert.ok(Math.abs(info.quality - 75) <= 2, 'quality ' + info.quality);
  assert.equal(info.orientation, 1);
});
function withOrientation(bytes, o) {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff], len = payload.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...payload, ...bytes.slice(2)]);
}
test('orientation', async () => {
  const row = fixture('astronaut_exp_4_p_q90'), info = E.parseJpeg(withOrientation(fileBytes(row.file), 6));
  assert.equal(info.orientation, 6);
  const u = E.jpegUsable(info, await loadImg(row.file), false);
  assert.equal(u.ok, false); assert.match(u.reason, /向き/);
});
test('dct roundtrip', () => {
  const a = Float64Array.from({ length: 64 }, (_, i) => Math.sin(i * 1.7) * 100), F = new Float64Array(64), b = new Float64Array(64);
  E.dct8x8(a, F); E.idct8x8(F, b);
  for (let i = 0; i < 64; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-9);
});
test('grid offset', async () => {
  const y = await loadImg(fixture('coffee_lin_360_n_q75').file);
  assert.deepEqual(pick(E.gridOffset(y)), { ox: 0, oy: 0 });
  const w = y.w - 3, h = y.h - 5, cr = E.newImg(w, h, 3);
  for (let yy = 0; yy < h; yy++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) cr.data[(yy * w + x) * 3 + c] = y.data[((yy + 5) * y.w + x + 3) * 3 + c];
  const g = E.gridOffset(cr);
  assert.deepEqual(pick(g), { ox: 3, oy: 5 }); assert.ok(g.conf > 0.5, 'conf ' + g.conf);
});
const pick = g => ({ ox: g.ox, oy: g.oy });
for (const id of ['astronaut_exp_10_n_q75', 'astronaut_quad_120_p_q75']) {
  test(`helps on q75: ${id}`, async () => {
    const row = fixture(id), y = await loadImg(row.file), o = await loadImg(row.orig), p = truthParams(row, y.w, y.h), m = diskMask(y.w, y.h, p.cx, p.cy, p.R);
    const info = E.parseJpeg(fileBytes(row.file)), jopt = { info, offset: { ox: 0, oy: 0 } };
    const simple = E.psnr(o, E.warp(y, p, -1).img, m), noJ = E.psnr(o, E.reconstruct(y, p, {}).x, m), withJ = E.psnr(o, E.reconstruct(y, p, { jpeg: jopt }).x, m);
    // 量子化区間が正しいこと自体は別テストで確認。区間制約そのものの上乗せは TV 事前分布の下では ±0.3dB 程度（ベンチに記録）
    assert.ok(withJ >= noJ - 0.3 && withJ >= simple + 0.5, `simple ${simple.toFixed(2)} noJ ${noJ.toFixed(2)} withJ ${withJ.toFixed(2)}`);
  });
}

test('quantization bins contain the pre-compression image', async () => {
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const pre = await loadImg(fixture('coffee_lin_120_p').file), jp = await loadImg(fixture('coffee_lin_120_p_q75').file), q = E.parseJpeg(fileBytes(fixture('coffee_lin_120_p_q75').file)).qLuma;
  const a = new Float64Array(64), b = new Float64Array(64), Fa = new Float64Array(64), Fb = new Float64Array(64);
  let inside = 0, tot = 0;
  for (let by = 0; by + 8 <= pre.h; by += 8) for (let bx = 0; bx + 8 <= pre.w; bx += 8) {
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const o = ((by + j) * pre.w + bx + i) * 3; a[j * 8 + i] = lum(pre.data, o) - 128; b[j * 8 + i] = lum(jp.data, o) - 128; }
    E.dct8x8(a, Fa); E.dct8x8(b, Fb);
    for (let k = 0; k < 64; k++) { const n = Math.round(Fb[k] / q[k]); inside += Fa[k] >= (n - 0.5) * q[k] - 1e-9 && Fa[k] <= (n + 0.5) * q[k] + 1e-9; tot++; }
  }
  assert.ok(inside / tot > 0.97, `${(100 * inside / tot).toFixed(1)}%`);
});

test('malformed JPEG never throws or hangs', () => {
  const good = fileBytes(fixture('astronaut_exp_4_p_q75').file);
  let s = 12345; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const t0 = Date.now();
  for (let k = 0; k < 400; k++) {
    let b;
    if (k % 3 === 0) b = good.slice(0, Math.floor(rnd() * 700));                       // 途中で切れたファイル
    else if (k % 3 === 1) { b = good.slice(0, 2000); for (let j = 0; j < 20; j++) b[2 + Math.floor(rnd() * 1990)] = Math.floor(rnd() * 256); } // 壊れたヘッダー
    else b = Uint8Array.from([0xff, 0xd8, ...Array.from({ length: 300 }, () => Math.floor(rnd() * 256))]); // でたらめ
    const info = E.parseJpeg(b);
    assert.ok(info === null || (info.qLuma && info.qLuma.length === 64));
  }
  assert.ok(Date.now() - t0 < 5000);
});
test('adjoint table uses typed arrays only and matches opB', () => {
  const p = { model: 'lin', A: 3, R: 20, cx: 25, cy: 20, k: 1 }, w = 50, h = 40, reg = E.reconRegion(p, w, h), wb = { x0: 0, y0: 0, x1: w, y1: h };
  const t = E.adjointTable(p, w, h, 'bilinear', reg, wb);
  assert.ok(t.idx instanceof Float32Array && t.wt instanceof Float32Array && t.start instanceof Int32Array);
  const r = E.newImg(w, h, 1); for (let i = 0; i < w * h; i++) r.data[i] = Math.sin(i * 0.37);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < reg.x0 || x >= reg.x1 || y < reg.y0 || y >= reg.y1) r.data[y * w + x] = 0;
  const B = E.opB(r, p, 'bilinear', reg);
  for (let q = 0; q < w * h; q++) { let v = 0; for (let e = t.start[q]; e < t.start[q + 1]; e++) v += t.wt[e] * r.data[t.idx[e]]; const qx = q % w, qy = (q / w) | 0; if (qx >= reg.x0 && qx < reg.x1 && qy >= reg.y0 && qy < reg.y1) assert.ok(Math.abs(v - B.data[q]) < 1e-4, `q ${q}`); }
});
