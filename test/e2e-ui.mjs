// node build.mjs && node test/e2e-ui.mjs
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import sharp from '/opt/npm-tools/node_modules/sharp/dist/index.mjs';
import { launch, distUrl } from './browser.mjs';
const browser = await launch();
const results = [];
const t = async (name, fn) => { const t0 = Date.now(); try { await fn(); results.push('ok'); console.log(`ok - ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); } catch (e) { results.push('fail'); console.log(`not ok - ${name}\n    ${e.message.split('\n')[0]}`); } };
async function open(width = 1100) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.goto(distUrl('index.html'));
  await page.waitForFunction(() => document.getElementById('psnrSimple') || document.getElementById('meter').textContent.length > 0, null, { timeout: 30000 });
  return page;
}
const setVal = (page, id, v, ev = 'input') => page.evaluate(([id, v, ev]) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event(ev, { bubbles: true })); }, [id, String(v), ev]);
const num = s => parseFloat(String(s).replace(/[^\d.\-]/g, ''));

await t('sample loads and self-swirl roundtrip', async () => {
  const page = await open();
  await setVal(page, 'undo', 10);
  await page.waitForTimeout(300);
  const v = num(await page.textContent('#psnrSimple'));
  assert.ok(v >= 28, 'psnr ' + v);
  await page.close();
});

let shared;
await t('auto restore quad', async () => {
  const page = shared = await open();
  await setVal(page, 'applyModel', 'quad', 'change');
  await setVal(page, 'apply', 360);
  await setVal(page, 'posX', 40); await setVal(page, 'posY', 55);
  await page.waitForTimeout(600);
  await page.click('#autoBtn');
  await page.waitForSelector('#estModel', { timeout: 120000 });
  const model = await page.textContent('#estModel'), U = await page.evaluate(() => ({ ...__lab.U }));
  assert.equal(model, 'GIMP式', JSON.stringify(U));
  assert.ok(Math.abs(U.xn - 0.4) < 0.03 && Math.abs(U.yn - 0.55) < 0.03, JSON.stringify(U));
  console.log('    estimate:', JSON.stringify({ model: U.model, A: U.A, xn: U.xn, yn: U.yn, rn: U.rn }), 'psnr simple', await page.textContent('#psnrSimple'));
});
// 高精度復元の効果は「正しいパラメータ」で比べる（推定がずれていればどんな復元も元に戻せないため）
await t('hq restore', async () => {
  await shared.close();
  const page = await open();
  await setVal(page, 'applyModel', 'quad', 'change');
  await setVal(page, 'apply', 360);
  await setVal(page, 'posX', 40); await setVal(page, 'posY', 55);
  await setVal(page, 'undo', 360);
  await page.waitForTimeout(600);
  await page.click('#hqBtn');
  await page.waitForFunction(() => !document.getElementById('hqEngine').hidden, null, { timeout: 120000 });
  assert.equal((await page.textContent('#hqEngine')).trim(), 'GPU');
  await page.waitForSelector('#psnrHQ');
  const s = num(await page.textContent('#psnrSimple')), h = num(await page.textContent('#psnrHQ'));
  assert.ok(h > s, `simple ${s} hq ${h}`);
  await page.click('#vConf'); await page.waitForTimeout(200);
  await page.click('#saveBtn'); await page.waitForFunction(() => !document.getElementById('saveBox').hidden && document.getElementById('saveImg').naturalWidth > 0, null, { timeout: 30000 });
  await page.close();
});
await t('large photo', async () => {
  const W = 6000, H = 4000, buf = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 3, v = 128 + 60 * Math.sin(x / 37) * Math.cos(y / 53) + 40 * (((x >> 6) + (y >> 6)) & 1); buf[i] = v; buf[i + 1] = 255 - v; buf[i + 2] = (x * 7 + y * 3) & 255; }
  await sharp(buf, { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 1 }).toFile('/tmp/large.png');
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', '/tmp/large.png');
  await page.waitForFunction(() => /縮小/.test(document.getElementById('loadNote').textContent), null, { timeout: 60000 });
  const t0 = Date.now();
  await page.click('#autoBtn');
  await page.waitForFunction(() => /推定|渦が見つからない|失敗/.test(document.getElementById('autoResult').textContent) && !/探して|合わせて|詰めて|当てはめ|準備|仕上げ/.test(document.getElementById('autoResult').textContent), null, { timeout: 60000 });
  assert.ok(Date.now() - t0 < 60000);
  assert.doesNotMatch(await page.textContent('#autoResult'), /失敗/);
  await page.close();
});
await t('exif rotated jpeg', async () => {
  const b = new Uint8Array(readFileSync(new URL('../bench/fixtures/coffee_lin_360_n_q90.jpg', import.meta.url)));
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0], payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff], len = payload.length + 2;
  writeFileSync('/tmp/rot.jpg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...payload, ...b.slice(2)]));
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', '/tmp/rot.jpg');
  await page.waitForFunction(() => { const c = document.getElementById('cvSwirl'); return c.height > c.width; }, null, { timeout: 30000 });
  await page.click('#hqBtn');
  await page.waitForFunction(() => /向き/.test(document.getElementById('jpegNote').textContent), null, { timeout: 60000 }).catch(async e => { throw new Error(e.message.split('\n')[0] + ' | jpegNote=' + await page.textContent('#jpegNote') + ' | hq=' + await page.textContent('#hqResult') + ' | load=' + await page.textContent('#loadNote')); });
  await page.close();
});
await t('narrow layout', async () => {
  const page = await open(360);
  await page.waitForTimeout(500);
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  await page.screenshot({ path: '/tmp/ui360.png', fullPage: true });
  assert.ok(sw <= 360, 'scrollWidth ' + sw);
  await page.close();
});
await browser.close();
const bad = results.filter(r => r !== 'ok').length;
console.log(`# pass ${results.length - bad}\n# fail ${bad}`);
process.exit(bad ? 1 : 0);
