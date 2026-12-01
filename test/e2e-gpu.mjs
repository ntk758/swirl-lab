// node build.mjs && node test/e2e-gpu.mjs
import assert from 'node:assert/strict';
import { launch, distUrl } from './browser.mjs';
const browser = await launch(), page = await browser.newPage();
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text()); });
await page.goto(distUrl('harness.html'));
const results = [];
const t = async (name, fn) => { try { await fn(); results.push(['ok', name]); console.log('ok -', name); } catch (e) { results.push(['FAIL', name]); console.log('not ok -', name, '\n   ', e.message); } };

// ページ内の共通部品: 合成画像・PSNR・GPU
await page.evaluate(() => {
  const E = globalThis.SwirlEngine;
  globalThis.T = {
    img(w, h, seed = 1) { const im = E.newImg(w, h, 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) { let v = 128 + 70 * Math.sin(x * 0.23 + k + seed) * Math.cos(y * 0.19 - k) + 40 * ((((x >> 3) + (y >> 3)) & 1) ? 1 : -1); im.data[(y * w + x) * 3 + k] = Math.max(0, Math.min(255, v)); } return im; },
    disk(w, h, p) { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; },
    gpu: createGpu(),
  };
});
await t('gpu available', async () => assert.equal(await page.evaluate(() => !!T.gpu), true));
await t('gpu warp matches cpu', async () => {
  const d = await page.evaluate(() => { const E = SwirlEngine, o = T.img(200, 160), out = [];
    for (const p of [{ model: 'exp', A: 9, R: 50, cx: 90.3, cy: 77.1, k: 1 }, { model: 'quad', A: -5, R: 70, cx: 30, cy: 80, k: 1.3 }]) for (const s of [1, -1]) {
      const a = E.warp(o, p, s, 'bilinear', undefined, E.reconRegion(p, o.w, o.h)).img, b = T.gpu.warp(o, p, s, 'bilinear'); let m = 0; for (let i = 0; i < a.data.length; i++) m = Math.max(m, Math.abs(a.data[i] - b.data[i])); out.push(m); }
    return out; });
  for (const m of d) assert.ok(m < 0.5, 'max diff ' + d);
});
const recCase = async (p, jpeg) => page.evaluate(async ([p, jpeg]) => {
  const E = SwirlEngine, o = T.img(200, 160);
  if (p.model === 'free') p.knots = Float64Array.from(p.knots);
  let y = E.warp(o, p, 1, 'bilinear').img, jo;
  if (jpeg) { // ブラウザの JPEG 書き出しを通す
    const c = document.createElement('canvas'); c.width = y.w; c.height = y.h; const g = c.getContext('2d'), id = g.createImageData(y.w, y.h);
    for (let i = 0; i < y.w * y.h; i++) { for (let k = 0; k < 3; k++) id.data[i * 4 + k] = y.data[i * 3 + k]; id.data[i * 4 + 3] = 255; }
    g.putImageData(id, 0, 0);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.75)), bytes = new Uint8Array(await blob.arrayBuffer());
    const bm = await createImageBitmap(blob); g.drawImage(bm, 0, 0); const dd = g.getImageData(0, 0, y.w, y.h).data;
    y = E.newImg(y.w, y.h, 3); for (let i = 0; i < y.w * y.h; i++) for (let k = 0; k < 3; k++) y.data[i * 3 + k] = dd[i * 4 + k];
    jo = { info: E.parseJpeg(bytes), offset: { ox: 0, oy: 0 } };
  }
  const opts = { iters: 40, jpeg: jo }, cpu = E.reconstruct(y, p, opts), gpu = await T.gpu.reconstruct(y, p, opts), m = T.disk(y.w, y.h, p);
  return { parity: E.psnr(cpu.x, gpu.x), cpuT: E.psnr(o, cpu.x, m), gpuT: E.psnr(o, gpu.x, m), simple: E.psnr(o, E.warp(y, p, -1).img, m) };
}, [p, jpeg]);
for (const [name, p, jpeg] of [
  ['exp', { model: 'exp', A: 10, R: 55, cx: 100, cy: 80, k: 1 }],
  ['quad', { model: 'quad', A: -6, R: 70, cx: 92, cy: 70, k: 1 }],
  ['free', { model: 'free', A: 4, R: 65, cx: 105, cy: 82, k: 1, knots: [4, 3.6, 3.2, 2.7, 2.3, 1.9, 1.6, 1.2, 0.9, 0.6, 0.4, 0.2, 0.1, 0.03, 0] }],
  ['quad+jpeg', { model: 'quad', A: 5, R: 60, cx: 100, cy: 80, k: 1 }, true]]) {
  await t(`gpu recon matches cpu: ${name}`, async () => {
    const r = await recCase(p, jpeg);
    assert.ok(r.parity > 45 && Math.abs(r.cpuT - r.gpuT) < 0.1, JSON.stringify(r));
  });
}
await t('context loss falls back', async () => {
  const code = await page.evaluate(async () => {
    const E = SwirlEngine, g = createGpu(), o = T.img(200, 160), p = { model: 'exp', A: 8, R: 50, cx: 100, cy: 80, k: 1 };
    const y = E.warp(o, p, 1).img, run = g.reconstruct(y, p, { iters: 400 });
    setTimeout(() => g.loseExt.loseContext(), 30);
    try { await run; return 'resolved'; } catch (e) { return e.code; }
  });
  assert.equal(code, 'CONTEXT_LOST');
});
await t('no webgl2', async () => assert.equal(await page.evaluate(() => { const orig = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, ...a) { return k === 'webgl2' ? null : orig.call(this, k, ...a); }; const r = createGpu(); HTMLCanvasElement.prototype.getContext = orig; return r; }), null));
await browser.close();
const bad = results.filter(r => r[0] !== 'ok').length;
console.log(`# pass ${results.length - bad}\n# fail ${bad}`);
process.exit(bad ? 1 : 0);
