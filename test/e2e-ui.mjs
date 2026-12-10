// node build.mjs && node test/e2e-ui.mjs
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import sharp from '/opt/npm-tools/node_modules/sharp/dist/index.mjs';
import { launch, distUrl } from './browser.mjs';
const browser = await launch();
const results = [];
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null; // ONLY='正規表現' で一部だけ走らせる
const t = async (name, fn) => { if (ONLY && !ONLY.test(name)) return; const t0 = Date.now(); try { await fn(); results.push('ok'); console.log(`ok - ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`); } catch (e) { results.push('fail'); console.log(`not ok - ${name}\n    ${e.message.split('\n')[0]}`); } };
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
  // EXIF で回転された JPEG も、保存時の向きの量子化の格子で扱える（品質を表示し、高精度復元も通る）
  await page.waitForFunction(() => /品質/.test(document.getElementById('jpegInfo').textContent), null, { timeout: 60000 }).catch(async e => { throw new Error(e.message.split('\n')[0] + ' | jpegInfo=' + await page.textContent('#jpegInfo') + ' | load=' + await page.textContent('#loadNote')); });
  await page.click('#hqBtn');
  await page.waitForFunction(() => !document.getElementById('hqEngine').hidden, null, { timeout: 120000 });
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
async function selfSwirl(page, jpeg = 0) {
  await setVal(page, 'applyModel', 'quad', 'change');
  await setVal(page, 'apply', 360);
  await setVal(page, 'posX', 40); await setVal(page, 'posY', 55);
  if (jpeg) await setVal(page, 'applyJpeg', jpeg, 'change');
  await page.waitForTimeout(800);
}
await t('situation shown', async () => {
  // 渦をかけた写真（PNG、縮小なし）を読み込む。単体テスト 'png strong swirl reaches truth' と同じ画像で、画面の流れでも痕跡まで届くか
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', new URL('../bench/fixtures/astronaut_quad_720_p.png', import.meta.url).pathname);
  await page.waitForTimeout(1500);
  await page.click('#autoBtn');
  await page.waitForSelector('#estModel', { timeout: 300000 });
  const s = await page.textContent('#situation');
  assert.match(s, /補間の痕跡と一致/, s);
  console.log('    situation:', s.trim());
  await page.close();
});
await t('situation with JPEG 50 does not fail', async () => {
  const page = await open();
  await selfSwirl(page, 50);
  await page.click('#autoBtn');
  await page.waitForSelector('#estModel', { timeout: 300000 });
  // 痕跡が無い時の説明は、縮小・再圧縮が起こり得ない自前の渦でも事実と食い違わない言い方にする（最終レビュー M2）
  assert.match(await page.textContent('#situation'), /補間の痕跡と一致|補間の痕跡は確認できませんでした（縮小・再圧縮で痕跡が消えたか、推定が痕跡を照合できる所まで近づかなかったため）/);
  assert.doesNotMatch(await page.textContent('#autoResult'), /失敗/);
  await page.close();
});
await t('stop returns best so far', async () => {
  const page = await open();
  await selfSwirl(page);
  await page.click('#autoBtn');
  await page.waitForTimeout(1000);
  assert.equal(await page.isVisible('#stopBtn'), true, 'stop button not visible during estimation');
  const t0 = Date.now();
  await page.click('#stopBtn');
  await page.waitForSelector('#estModel', { timeout: 20000 });
  console.log(`    stopped → result in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  assert.equal(await page.isVisible('#stopBtn'), false);
  await page.close();
});
await t('auto controls recover when HQ supersedes the run', async () => {
  // 最終レビュー I4: 自動推定の途中で高精度復元を押すと、自動で戻すが押せないまま・止めるボタンが出たままになっていた
  const page = await open();
  await selfSwirl(page);
  await page.click('#autoBtn');
  await page.waitForTimeout(1500);
  await page.click('#hqBtn');
  await page.waitForFunction(() => !document.getElementById('hqEngine').hidden, null, { timeout: 120000 });
  await page.waitForFunction(() => !document.getElementById('autoBtn').disabled, null, { timeout: 30000 });
  assert.equal(await page.isVisible('#stopBtn'), false, 'stop button still visible');
  assert.equal(await page.isVisible('#autoProg'), false, 'progress still visible');
  await page.close();
});
const resultSum = page => page.evaluate(() => { const c = document.getElementById('cvRestore'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] * 3 + d[i + 1] * 5 + d[i + 2] * 7; return s; });
const ladderFile = name => new URL('../bench/fixtures/jq/' + name, import.meta.url).pathname;
await t('jpeg profile shown', async () => {
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', ladderFile('s_coffee_lin_360_p_q40.jpg'));
  await page.waitForFunction(() => /品質/.test(document.getElementById('jpegInfo').textContent) && /高精度復元/.test(document.getElementById('jpegInfo').textContent), null, { timeout: 30000 });
  console.log('    jpegInfo:', (await page.textContent('#jpegInfo')).trim().slice(0, 120));
  await page.close();
});
await t('self mode jpeg shows profile', async () => {
  const page = await open();
  await setVal(page, 'applyJpeg', 50, 'change');
  await page.waitForFunction(() => /品質/.test(document.getElementById('jpegInfo').textContent), null, { timeout: 30000 });
  await setVal(page, 'applyJpeg', 0, 'change');
  await page.waitForFunction(() => document.getElementById('jpegInfo').textContent.trim() === '', null, { timeout: 30000 });
  await page.close();
});
await t('denoise toggle changes the view', async () => {
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', ladderFile('s_coffee_lin_360_p_q40.jpg'));
  await page.waitForFunction(() => globalThis.__lab.dnActive === true, null, { timeout: 60000 });
  await page.waitForTimeout(300);
  const a = await resultSum(page);
  await page.click('#jpegDn');
  await page.waitForFunction(() => globalThis.__lab.dnActive === false, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const b = await resultSum(page);
  assert.notEqual(a, b, 'view did not change');
  await page.close();
});
await t('denoise result is not reused across images', async () => {
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', ladderFile('s_coffee_lin_360_p_q40.jpg'));
  await page.waitForFunction(() => globalThis.__lab.dnActive === true, null, { timeout: 60000 });
  await page.setInputFiles('#file', new URL('../bench/fixtures/s_coffee_lin_360_p_png.png', import.meta.url).pathname);
  await page.waitForFunction(() => /\.png|PNG|読み込み/.test(document.getElementById('loadNote').textContent) || true, null, { timeout: 5000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => globalThis.__lab.dnActive), false);
  assert.equal((await page.textContent('#jpegInfo')).trim(), '');
  await page.close();
});
// ---- 最終レビューの指摘への修正 ----
await t('self mode denoise is dropped when the swirl changes', async () => {
  const page = await open();
  await setVal(page, 'applyJpeg', 50, 'change');
  await page.waitForFunction(() => globalThis.__lab.dnActive === true, null, { timeout: 60000 });
  await setVal(page, 'posX', 30);
  const after = await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(globalThis.__lab.dnActive))));
  assert.equal(after, false, 'stale denoised input still active after the swirl changed');
  await page.close();
});
await t('auto restore does not cancel the denoise', async () => {
  const page = await open();
  await page.click('#modeGiven');
  await page.setInputFiles('#file', ladderFile('s_coffee_lin_360_p_q40.jpg'));
  await page.click('#autoBtn');
  await page.waitForFunction(() => globalThis.__lab.dnActive === true, null, { timeout: 120000 });
  await page.close();
});
await t('denoise that cannot run does not leave a stuck message', async () => {
  const page = await open();
  await page.click('#modeGiven');
  const buffer = await sharp({ create: { width: 6, height: 6, channels: 3, background: { r: 120, g: 80, b: 40 } } }).jpeg({ quality: 40 }).toBuffer();
  await page.setInputFiles('#file', { name: 'tiny.jpg', mimeType: 'image/jpeg', buffer });
  await page.waitForFunction(() => /品質/.test(document.getElementById('jpegInfo').textContent), null, { timeout: 30000 });
  await page.waitForTimeout(4000);
  const text = (await page.textContent('#jpegInfo')).trim();
  console.log('    jpegInfo:', text.slice(-60));
  assert.ok(!/除いています/.test(text), 'stuck: ' + text);
  await page.close();
});
await browser.close();
const bad = results.filter(r => r !== 'ok').length;
console.log(`# pass ${results.length - bad}\n# fail ${bad}`);
process.exit(bad ? 1 : 0);
