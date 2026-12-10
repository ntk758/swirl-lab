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

// ---- 入力の JPEG ノイズ除去（輝度の MAP 復号＋色を輝度で整える）----
import sharp from '/opt/npm-tools/node_modules/sharp/dist/index.mjs';
import { readFileSync } from 'node:fs';
import { ladderRows, FIX } from '../bench/io.mjs';
const lad = (stem, q, sampling = '4:2:0', extra = r => !r.orientation) => ladderRows().find(r => r.stem === stem && r.q === q && r.sampling === sampling && extra(r));
// ブラウザと同じく EXIF の向きを当て、グレースケールも RGB にして読む
async function loadDisplay(file) {
  const { data, info } = await sharp(`${FIX}/${file}`).rotate().toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { w: info.width, h: info.height, c: 3, data: Float32Array.from(data) };
}
const lumaOf = img => { const Y = new Float32Array(img.w * img.h); for (let i = 0; i < Y.length; i++) Y[i] = 0.299 * img.data[i * 3] + 0.587 * img.data[i * 3 + 1] + 0.114 * img.data[i * 3 + 2]; return Y; };

test('recovered luma coefficients match the file', async () => {
  const gt = JSON.parse(readFileSync(`${FIX}/jq/luma_coefs.json`, 'utf8'));
  for (const [f, g] of Object.entries(gt)) {
    const y = await loadDisplay(`jq/${f}`), info = E.parseJpeg(fileBytes(`jq/${f}`)), r = E.lumaCoefsFromPixels(lumaOf(y), y.w, y.h, info.qLuma);
    assert.equal(r.bx, g.bx); assert.equal(r.by, g.by);
    let same = 0; for (let i = 0; i < g.data.length; i++) if (r.data[i] === g.data[i]) same++;
    assert.ok(same / g.data.length >= 0.99, `${f}: ${(100 * same / g.data.length).toFixed(2)}%`);
  }
});

test('denoise improves the pre-JPEG match', async () => {
  for (const [stem, q, need] of [['astronaut_exp_10_p', 50, 0.3], ['coffee_quad_720_p', 50, 0.3], ['camera_exp_25_p', 50, 0.3], ['astronaut_exp_10_p', 95, -0.02]]) {
    const row = lad(stem, q), y = await loadDisplay(row.file), pre = await loadImg(row.pre), d = E.jpegDenoise(y, E.parseJpeg(fileBytes(row.file)));
    const gain = E.psnr(pre, d) - E.psnr(pre, y);
    assert.ok(gain >= need, `${row.id}: ${gain.toFixed(3)} dB`);
  }
});

test('luma stays inside the quantization cells', async () => {
  const row = lad('coffee_lin_360_p', 40), y = await loadDisplay(row.file), info = E.parseJpeg(fileBytes(row.file)), d = E.jpegDenoise(y, info);
  const n0 = E.lumaCoefsFromPixels(lumaOf(y), y.w, y.h, info.qLuma), Yd = lumaOf(d), b = new Float64Array(64), F = new Float64Array(64);
  let ok = 0, tot = 0;
  for (let by = 0; by < n0.by; by++) for (let bx = 0; bx < n0.bx; bx++) {
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) b[j * 8 + i] = Yd[(by * 8 + j) * y.w + bx * 8 + i] - 128;
    E.dct8x8(b, F);
    for (let k = 0; k < 64; k++) { const q = info.qLuma[k], n = n0.data[(by * n0.bx + bx) * 64 + k]; tot++; if (F[k] >= (n - 0.5) * q - 1 && F[k] <= (n + 0.5) * q + 1) ok++; }
  }
  assert.ok(ok / tot >= 0.99, `${(100 * ok / tot).toFixed(2)}%`);
});

test('rotated jpeg denoise uses the stored grid', async () => {
  const row = lad('coffee_quad_720_p', 50, '4:2:0', r => r.orientation === 6), y = await loadDisplay(row.file), pre = await loadImg(row.pre), info = E.parseJpeg(fileBytes(row.file));
  assert.equal(info.orientation, 6); assert.equal(y.w, pre.w);
  const d = E.jpegDenoise(y, info);
  assert.ok(d, 'refused a rotated JPEG');
  assert.ok(E.psnr(pre, d) - E.psnr(pre, y) >= 0.3, `gain ${(E.psnr(pre, d) - E.psnr(pre, y)).toFixed(3)}`);
});

test('denoise refuses scaled or mismatched size', async () => {
  const row = lad('coffee_quad_720_p', 50), y = await loadDisplay(row.file), info = E.parseJpeg(fileBytes(row.file));
  assert.equal(E.jpegDenoise(y, info, { scaled: true }), null);
  assert.equal(E.jpegDenoise(E.resizeImg(y, 300), info), null);
  assert.equal(E.jpegDenoise(y, null), null);
});

test('gray and odd sizes', async () => {
  const g = lad('camera_exp_25_p', 50, 'gray'), yg = await loadDisplay(g.file), dg = E.jpegDenoise(yg, E.parseJpeg(fileBytes(g.file)));
  assert.ok(dg && E.psnr(await loadImg(g.pre), dg) > E.psnr(await loadImg(g.pre), yg), 'gray did not improve');
  // 8 の倍数でない大きさ（chelsea は 451×300）: 端の不完全なブロックの画素は入力のまま
  const row = lad('chelsea_quad_720_n', 50), y = await loadDisplay(row.file), d = E.jpegDenoise(y, E.parseJpeg(fileBytes(row.file)));
  assert.equal(y.w % 8 !== 0 || y.h % 8 !== 0, true);
  const x0 = Math.floor(y.w / 8) * 8, y0 = Math.floor(y.h / 8) * 8;
  let same = true;
  for (let yy = 0; yy < y.h; yy++) for (let xx = 0; xx < y.w; xx++) if ((xx >= x0 || yy >= y0)) { const L = i => 0.299 * i[0] + 0.587 * i[1] + 0.114 * i[2], o = (yy * y.w + xx) * 3; if (Math.abs(L(d.data.subarray(o, o + 3)) - L(y.data.subarray(o, o + 3))) > 1e-3) same = false; }
  assert.ok(same, 'edge pixels outside full blocks changed (luma)');
});

// ---- 品質に応じた高精度復元の設定 ----
const profOf = async (row, extra = {}) => { const y = await loadDisplay(row.file); return { y, prof: E.jpegProfile(E.parseJpeg(fileBytes(row.file)), { scaled: false, w: y.w, h: y.h, ...extra }) }; };
test('low quality jpeg strengthens regularization', async () => {
  const { prof } = await profOf(lad('coffee_lin_360_p', 50));
  assert.ok(prof.usable && prof.quality <= 55, JSON.stringify(prof));
  assert.ok(E.reconOpts('notrace', prof).lambda > 1);
  assert.ok(E.reconOpts('trace', prof).lambda > 1, 'trace λ0.5 must not apply to low-quality JPEG');
});
test('high quality and png keep defaults', async () => {
  const { prof } = await profOf(lad('coffee_lin_360_p', 95));
  assert.deepEqual(E.reconOpts('notrace', prof), {});
  assert.deepEqual(E.reconOpts('notrace', null), {});
  assert.deepEqual(E.reconOpts('trace', prof), E.reconOpts('trace'));
  assert.equal(E.jpegProfile(null, {}), null);
});
test('scaled photo keeps default settings', async () => {
  const { prof } = await profOf(lad('coffee_lin_360_p', 40), { scaled: true });
  assert.equal(prof.usable, false);
  assert.deepEqual(E.reconOpts('notrace', prof), {});
});
test('jpeg settings beat defaults at truth on low quality', async () => {
  for (const stem of ['astronaut_exp_10_p', 'coffee_quad_720_p']) {
    const row = lad(stem, 40), { y, prof } = await profOf(row), o = await loadImg(row.orig), t = truthParams(row, y.w, y.h), m = diskMask(y.w, y.h, t.cx, t.cy, t.R);
    const gain = E.psnr(o, E.reconstruct(y, t, E.reconOpts('notrace', prof)).x, m) - E.psnr(o, E.reconstruct(y, t).x, m);
    assert.ok(gain >= 0.2, `${row.id}: ${gain.toFixed(3)} dB`);
  }
});

// ---- 最終レビューの指摘への修正 ----
test('traced jpeg below quality 90 does not get the trace λ0.5', async () => {
  const { prof } = await profOf(lad('coffee_lin_360_p', 85));
  assert.ok(prof.usable && prof.quality >= 80 && prof.quality < 90, JSON.stringify(prof));
  assert.deepEqual(E.reconOpts('trace', prof), {});
});
test('denoise refuses images above 2 megapixels', async () => {
  const row = lad('coffee_lin_360_p', 50), base = E.parseJpeg(fileBytes(row.file)), W = 1500, H = 1400;
  const img = E.newImg(W, H, 3); for (let i = 0; i < img.data.length; i++) img.data[i] = (i * 37) % 251;
  assert.equal(E.JPEG_DN.maxPix <= 2e6, true);
  // assert.equal(大きな画像, null) は失敗した時に配列全体を文字列にしてメモリを食いつぶすので使わない
  assert.ok(E.jpegDenoise(img, { ...base, width: W, height: H, orientation: 1 }) === null, 'not refused');
});
test('denoise still improves colour-managed decodes', async () => {
  // 台帳の実測: γ0.9/1.1・P3→sRGB・Adobe RGB→sRGB の色変換をした復号でも +0.25〜+0.84 dB（そのままの復号は +0.41〜+0.89）。
  // 画素が量子化の格子からずれていても悪化しなかったので、画素では拒まない（拒むのは成分 1 が輝度でない JPEG だけ）。
  const row = lad('astronaut_exp_10_p', 50), y = await loadDisplay(row.file), pre = await loadImg(row.pre), info = E.parseJpeg(fileBytes(row.file));
  const g = img => { const o = E.cloneImg(img); for (let i = 0; i < o.data.length; i++) o.data[i] = Math.round(255 * Math.pow(o.data[i] / 255, 0.9)); return o; };
  const cy = g(y), cp = g(pre), d = E.jpegDenoise(cy, info);
  assert.ok(d !== null, 'refused');
  const gain = E.psnr(cp, d) - E.psnr(cp, cy);
  assert.ok(gain >= 0.3, 'gain ' + gain.toFixed(2));
});
// libjpeg-turbo（src/jdapimin.c の default_decompress_parms）と同じ判定: JFIF があれば YCbCr、なければ Adobe の transform、
// それもなければ成分 ID（1,2,3 → YCbCr、'R','G','B' → RGB）。4 成分は Adobe transform 2 なら YCCK、それ以外は CMYK。
const insertAfterSoi = (b, seg) => Uint8Array.from([0xff, 0xd8, ...seg, ...b.slice(2)]);
const adobe = t => [0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, t];
function segments(b) { const out = []; for (let i = 2; i + 4 <= b.length;) { if (b[i] !== 0xff) { i++; continue; } const mk = b[i + 1]; if (mk === 0xda) break; const len = (b[i + 2] << 8) | b[i + 3]; out.push({ mk, at: i, end: i + 2 + len }); i += 2 + len; } return out; }
function dropApp0(b) { const a = segments(b).find(g => g.mk === 0xe0); return Uint8Array.from([...b.slice(0, a.at), ...b.slice(a.end)]); }
function setCompIds(b, ids) { const o = Uint8Array.from(b), f = segments(o).find(g => g.mk >= 0xc0 && g.mk <= 0xc2); ids.forEach((id, k) => { o[f.at + 4 + 6 + 3 * k] = id; }); return o; }
const cmykOf = async row => new Uint8Array(await sharp(`${FIX}/${row.pre}`).toColourspace('cmyk').jpeg({ quality: 50 }).toBuffer());
test('JPEG colour space follows libjpeg-turbo', async () => {
  const jf = fileBytes(lad('coffee_lin_360_p', 50).file), bare = dropApp0(jf);
  assert.equal(E.parseJpeg(jf).color, 'ycc');
  assert.equal(E.parseJpeg(fileBytes(lad('camera_exp_25_p', 50, 'gray').file)).color, 'gray');
  assert.equal(E.parseJpeg(bare).color, 'ycc');
  assert.equal(E.parseJpeg(insertAfterSoi(bare, adobe(0))).color, 'rgb');
  assert.equal(E.parseJpeg(insertAfterSoi(bare, adobe(1))).color, 'ycc');
  assert.equal(E.parseJpeg(insertAfterSoi(jf, adobe(0))).color, 'ycc');
  assert.equal(E.parseJpeg(setCompIds(bare, [82, 71, 66])).color, 'rgb');
  const cm = await cmykOf(lad('coffee_lin_360_p', 50));
  assert.equal(E.parseJpeg(cm).color, 'cmyk');
  assert.equal(E.parseJpeg(insertAfterSoi(dropAdobe(cm), adobe(2))).color, 'ycck');
});
function dropAdobe(b) { const a = segments(b).find(g => g.mk === 0xee); return Uint8Array.from([...b.slice(0, a.at), ...b.slice(a.end)]); }
test('CMYK and RGB-stored JPEGs get no denoise and no JPEG table', async () => {
  const row = lad('coffee_lin_360_p', 50), cm = await cmykOf(row), info = E.parseJpeg(cm);
  const { data, info: si } = await sharp(Buffer.from(cm)).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const y = { w: si.width, h: si.height, c: 3, data: Float32Array.from(data) };
  assert.ok(E.jpegDenoise(y, info) === null, 'denoised a CMYK JPEG');
  const prof = E.jpegProfile(info, { scaled: false, w: y.w, h: y.h });
  assert.equal(prof.usable, false); assert.match(prof.reason, /CMYK/);
  assert.deepEqual(E.reconOpts('notrace', prof), {});
  const rgb = E.parseJpeg(insertAfterSoi(dropApp0(fileBytes(row.file)), adobe(0))), y2 = await loadDisplay(row.file);
  assert.ok(E.jpegDenoise(y2, rgb) === null, 'denoised an RGB-stored JPEG');
  assert.equal(E.jpegProfile(rgb, { scaled: false, w: y2.w, h: y2.h }).usable, false);
});
