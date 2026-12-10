{
  'use strict';
  const E = globalThis.SwirlEngine, $ = id => document.getElementById(id);
  const PREV = 900, MAX_GIVEN = 4096, MAX_SELF = 1600;
  const cvS = $('cvSwirl'), cvR = $('cvRestore'), ctxS = cvS.getContext('2d'), ctxR = cvR.getContext('2d');
  const MODEL_JA = { exp: 'scikit-image式', quad: 'GIMP式', lin: '直線減衰式', free: '自由カーブ' };
  const unitOf = m => m === 'exp' ? 'strength' : 'deg';
  const toUnit = (m, A) => m === 'exp' ? A : A * 180 / Math.PI, fromUnit = (m, v) => m === 'exp' ? v : v * Math.PI / 180;

  // ---- 状態 ----
  let mode = 'self', orig = null, origPrev = null, scaled = false, fileJpeg = null;
  let swFull = null, swPrev = null, swJpeg = null, swKey = '', swBusy = null;
  let fullTimer = 0;
  const ap = { model: 'exp', A: 10, xn: .5, yn: .5, rn: .4, k: 1 };          // かける側（自分でかけるモード）
  const U = { model: 'exp', A: 0, xn: .5, yn: .5, rn: .4, k: 1, knots: null }; // 戻す側
  let linked = true, hq = null, view = 'simple', holdCompare = false, runToken = 0, lastCands = [], userLoaded = false, gen = 0;
  let imgSituation = null, stopFlag = false; // imgSituation: 自動推定で分かった画像の状況（'trace' = 縮小されていない）。高精度復元の設定に使う

  // ---- 画像ユーティリティ ----
  const imgFromCanvas = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, im = E.newImg(c.width, c.height, 3); for (let i = 0; i < c.width * c.height; i++) for (let k = 0; k < 3; k++) im.data[i * 3 + k] = d[i * 4 + k]; return im; };
  const canvasOf = (im) => { const c = document.createElement('canvas'); c.width = im.w; c.height = im.h; const g = c.getContext('2d'), id = g.createImageData(im.w, im.h); for (let i = 0; i < im.w * im.h; i++) { for (let k = 0; k < 3; k++) id.data[i * 4 + k] = im.data[i * im.c + (im.c === 3 ? k : 0)]; id.data[i * 4 + 3] = 255; } g.putImageData(id, 0, 0); return c; };
  const resizeImg = (im, W, H) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(canvasOf(im), 0, 0, W, H); return imgFromCanvas(c); };
  const fit = (w, h, L) => { const s = Math.min(1, L / Math.max(w, h)); return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]; };
  const disk = (w, h, p) => { const m = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x - p.cx) ** 2 + (y - p.cy) ** 2 <= p.R * p.R) m[y * w + x] = 1; return m; };
  const applyPixel = (w, h) => {
    const base = { xn: ap.xn, yn: ap.yn, rn: ap.rn, k: ap.k };
    return ap.model === 'free2' ? E.toPixel({ ...base, model: 'quad', A: ap.A }, w, h) : E.toPixel({ ...base, model: ap.model, A: ap.A }, w, h);
  };
  const swirlApply = (src) => { // 「答え」の渦をかける。2回重ねがけは GIMP 式を半分ずつ2回（補間も2回入る）
    const p = applyPixel(src.w, src.h);
    if (ap.model === 'free2') { const h = { ...p, A: p.A / 2 }; return E.warp(E.warp(src, h, 1).img, h, 1).img; }
    return E.warp(src, p, 1).img;
  };

  // ---- 読み込み ----
  function setOriginal(im, note) {
    gen++; clearTimeout(fullTimer); orig = im; const [pw, ph] = fit(im.w, im.h, PREV); origPrev = pw === im.w && ph === im.h ? im : resizeImg(im, pw, ph);
    for (const c of [cvS, cvR]) { c.width = pw; c.height = ph; }
    $('loadNote').hidden = !note; $('loadNote').textContent = note || '';
    hq = null; lastCands = []; imgSituation = null; $('cands').hidden = true; $('autoResult').textContent = ''; $('curveBox').hidden = true; runToken++;
    linked = true; U.model = mode === 'self' ? ap.model === 'free2' ? 'quad' : ap.model : U.model; U.knots = null; U.A = 0;
    syncControls(); rebuildSwirl(true);
  }
  async function loadFile(f) {
    userLoaded = true;
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bmp;
    try { bmp = await createImageBitmap(new Blob([bytes]), { imageOrientation: 'from-image' }); } catch (e) { $('loadNote').hidden = false; $('loadNote').textContent = 'この画像は読み込めませんでした。JPEGかPNGの画像を選んでください。'; return; }
    const L = mode === 'given' ? MAX_GIVEN : MAX_SELF, [W, H] = fit(bmp.width, bmp.height, L), c = document.createElement('canvas');
    c.width = W; c.height = H; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, W, H);
    scaled = W !== bmp.width || H !== bmp.height;
    fileJpeg = E.parseJpeg(bytes);
    const note = scaled ? `大きな画像なので ${bmp.width}×${bmp.height} を ${W}×${H} に縮小して処理しています。` : '';
    setOriginal(imgFromCanvas(c), note);
  }

  // ---- 渦のかかった画像（自分でかける: 計算 / 渦巻き済み: 入力そのもの） ----
  function rebuildSwirl(full) {
    if (!orig) return;
    if (mode === 'given') { swFull = orig; swPrev = origPrev; swJpeg = fileJpeg ? { info: fileJpeg } : null; swKey = 'given'; refreshJpeg(); schedule(); return; }
    swPrev = swirlApply(origPrev); schedule();
    if (full) fullSwirlSoon();
  }
  function fullSwirlSoon() { clearTimeout(fullTimer); swFull = null; fullTimer = setTimeout(() => { swBusy = buildFullSwirl(); }, 250); }
  async function buildFullSwirl() {
    if (mode !== 'self') return null;
    const g0 = gen, key = JSON.stringify(ap) + $('applyJpeg').value + orig.w;
    let im = swirlApply(orig), info = null;
    const q = +$('applyJpeg').value;
    if (q) { // ブラウザの JPEG 書き出しを実際に通す
      const blob = await new Promise(r => canvasOf(im).toBlob(r, 'image/jpeg', q / 100)), bytes = new Uint8Array(await blob.arrayBuffer());
      const bmp = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = im.w; c.height = im.h; c.getContext('2d').drawImage(bmp, 0, 0);
      im = imgFromCanvas(c); info = E.parseJpeg(bytes);
    }
    // 計算中にモード・画像・パラメータが変わったら捨てる（古い結果で入力を上書きしない）
    if (mode !== 'self' || g0 !== gen || key !== JSON.stringify(ap) + $('applyJpeg').value + orig.w) return null;
    swFull = im; swKey = key; swJpeg = info ? { info } : null;
    swPrev = q ? resizeImg(im, cvS.width, cvS.height) : swPrev;
    refreshJpeg(); schedule(); return im;
  }
  async function getSwFull() { if (mode === 'given') return swFull; if (!swFull) { clearTimeout(fullTimer); swBusy = buildFullSwirl(); } return swFull || await swBusy || swFull; }

  // ---- JPEG: 品質の表示と、入力のノイズ除去（表示用。入力の画像ごとに 1 回、専用の Worker で）----
  // dn（結果）と dnJob（実行中・失敗）は、どの入力の画像（swFull のオブジェクト）から作ったかを持つ。自分でかけるモードで
  // 渦を変えると swFull はすぐ null になり、作り直すと別のオブジェクトになるので、古い結果が新しい渦に使われることはない。
  let dn = null, dnJob = null;
  function jpegProf() { return swJpeg && swFull ? E.jpegProfile(swJpeg.info, { scaled: mode === 'given' && scaled, w: swFull.w, h: swFull.h }) : null; }
  const dnAllowed = pf => !!(pf && pf.usable && pf.quality <= E.JPEG_DN.maxQuality && swFull.w * swFull.h <= E.JPEG_DN.maxPix);
  const dnActive = () => !!(dn && swFull && dn.src === swFull && $('jpegDn').checked);
  function refreshJpeg() {
    if (dn && dn.src !== swFull) dn = null;
    if (dnJob && dnJob.src !== swFull) { if (dnJob.state === 'running') { dnJob.worker.terminate(); failWaiters(dnJob.worker, cancelledError()); } dnJob = null; }
    const pf = jpegProf(), info = $('jpegInfo');
    if (!pf) { info.textContent = ''; $('jpegDnLabel').hidden = true; return; }
    if (!pf.usable) { info.textContent = `JPEG（品質≈${pf.quality}）ですが、${pf.reason}、JPEG 向けの処理は使っていません。`; $('jpegDnLabel').hidden = true; return; }
    const ro = E.reconOpts(imgSituation, pf), allowed = dnAllowed(pf), failed = !!(dnJob && dnJob.state === 'failed');
    let t = `JPEG（品質≈${pf.quality}・色の間引き ${pf.sampling}）を検出しました。高精度復元は、` + (ro.lambda && pf.quality < 90 ? `JPEG のノイズを持ち上げにくい設定（正則化 ${ro.lambda}）で行います。` : '品質が高いので既定の設定で行います。');
    if (allowed && failed) t += 'ブロックノイズの除去は、この画像ではできませんでした。';
    else if (allowed && $('jpegDn').checked) {
      if (dnActive()) t += '表示は、ブロックノイズと色にじみを除いた入力から戻しています。';
      else { t += '入力のブロックノイズを除いています…'; if (!dnJob) startDn(); }
    }
    info.textContent = t; $('jpegDnLabel').hidden = !allowed || failed;
  }
  function startDn() {
    const src = swFull, img = { ...src, data: Float32Array.from(src.data) }, job = dnJob = { src, worker: makeWorker(), state: 'running' };
    const finish = (state, r) => {
      job.worker.terminate();
      if (dnJob !== job) return;               // 別の画像に移った（その時に止めてある）
      if (src !== swFull) { dnJob = null; return; } // 渦を作り直している最中。できあがった時の refreshJpeg に任せる
      job.state = state; if (r) dn = { src, full: r, prev: resizeImg(r, swPrev.w, swPrev.h) };
      refreshJpeg(); schedule();
    };
    call(job.worker, { op: 'jpegDenoise', img, info: swJpeg.info, opts: { scaled: mode === 'given' && scaled } }, null, [img.data.buffer])
      .then(r => finish(r ? 'done' : 'failed', r))
      .catch(e => { if (e.cancelled) return; console.warn(e); finish('failed', null); });
  }
  $('jpegDn').addEventListener('change', () => { refreshJpeg(); schedule(); });

  // ---- 描画 ----
  let pending = false;
  function schedule() { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; draw(); }); }
  function undoPixel(w, h) { const p = E.toPixel(U, w, h); if (U.model === 'free') p.knots = U.knots; return p; }
  function draw() {
    if (!swPrev) return;
    const w = swPrev.w, h = swPrev.h;
    ctxS.putImageData(toImageData(swPrev), 0, 0);
    const up = undoPixel(w, h);
    ctxS.save(); ctxS.lineWidth = 2; ctxS.strokeStyle = 'rgba(255,255,255,.9)'; ctxS.setLineDash([6, 6]);
    ctxS.beginPath(); ctxS.ellipse(up.cx, up.cy, up.R, up.R / up.k, 0, 0, Math.PI * 2); ctxS.stroke();
    ctxS.setLineDash([]); ctxS.strokeStyle = 'rgba(0,0,0,.65)'; ctxS.beginPath(); ctxS.moveTo(up.cx - 9, up.cy); ctxS.lineTo(up.cx + 9, up.cy); ctxS.moveTo(up.cx, up.cy - 9); ctxS.lineTo(up.cx, up.cy + 9); ctxS.stroke(); ctxS.restore();
    $('capCenter').textContent = `中心 (${Math.round(U.xn * (orig.w - 1))}, ${Math.round(U.yn * (orig.h - 1))})`;
    let shown;
    if (holdCompare) shown = mode === 'self' ? origPrev : swPrev;
    else if (view !== 'simple' && hq && hq.key === hqKey()) shown = hq.prev;
    else shown = E.warp(dnActive() ? dn.prev : swPrev, up, -1).img;
    ctxR.putImageData(toImageData(shown), 0, 0);
    if (!holdCompare && view === 'conf' && hq && hq.key === hqKey()) drawConfidence();
    meter(shown === hq?.prev ? null : shown);
    drawCurve();
  }
  function toImageData(im) { const id = new ImageData(im.w, im.h); for (let i = 0; i < im.w * im.h; i++) { for (let k = 0; k < 3; k++) id.data[i * 4 + k] = im.data[i * im.c + (im.c === 3 ? k : 0)]; id.data[i * 4 + 3] = 255; } return id; }
  function drawConfidence() {
    const { w, h } = swPrev, sx = orig.w / w, sy = orig.h / h, cov = hq.coverage, id = ctxR.getImageData(0, 0, w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = cov[Math.min(orig.h - 1, Math.round(y * sy)) * orig.w + Math.min(orig.w - 1, Math.round(x * sx))];
      if (c < 0.5 && ((x + y) & 7) < 3) { const i = (y * w + x) * 4; id.data[i] = 230; id.data[i + 1] = 60; id.data[i + 2] = 40; }
    }
    ctxR.putImageData(id, 0, 0);
  }
  function meter(simplePrev) {
    const m = $('meter');
    if (mode !== 'self') { m.textContent = '画像のねじれが消えて、まっすぐな線や顔の輪郭が自然に見える値を探してください。'; return; }
    const pa = applyPixel(origPrev.w, origPrev.h), mask = disk(origPrev.w, origPrev.h, pa);
    let html = '';
    const sp = simplePrev || E.warp(swPrev, undoPixel(swPrev.w, swPrev.h), -1).img;
    const v = E.psnr(origPrev, sp, mask), cls = v >= 28 ? 'ok' : 'ng';
    html += `単純な逆変換 PSNR <strong class="${cls}" id="psnrSimple">${v.toFixed(1)} dB</strong>`;
    if (hq && hq.key === hqKey() && hq.psnr != null) html += `　高精度復元 PSNR <strong class="ok" id="psnrHQ">${hq.psnr.toFixed(1)} dB</strong>`;
    html += `<br><span class="hint">渦の円の中で元画像と比べた値（高いほど元に近い。28 dB 以上でほぼ元通り）</span>`;
    m.innerHTML = html;
  }
  function drawCurve() {
    const box = $('curveBox'); if (box.hidden) return;
    const svg = $('curve'), W = svg.clientWidth || 600, H = svg.clientHeight || 150, m = Math.min(orig.w, orig.h);
    const up = undoPixel(orig.w, orig.h), tr = mode === 'self' ? applyPixel(orig.w, orig.h) : null;
    const xmax = Math.max(U.rn, tr ? ap.rn : 0) * 1.3 * m, f1 = E.profile(up), f2 = tr ? E.profile(tr) : null;
    let ymax = 1; for (let i = 0; i <= 60; i++) { const r = xmax * i / 60; ymax = Math.max(ymax, Math.abs(f1(r)) * 180 / Math.PI, f2 ? Math.abs(f2(r)) * 180 / Math.PI : 0); }
    const X = r => 34 + (W - 44) * r / xmax, Y = a => H / 2 - (H / 2 - 12) * (a * 180 / Math.PI) / ymax;
    const path = f => Array.from({ length: 121 }, (_, i) => { const r = xmax * i / 120; return `${i ? 'L' : 'M'}${X(r).toFixed(1)},${Y(f(r)).toFixed(1)}`; }).join('');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<line x1="34" x2="${W - 10}" y1="${H / 2}" y2="${H / 2}" stroke="currentColor" opacity=".25"/>` +
      `<text x="4" y="14" font-size="11" fill="currentColor" opacity=".7">${Math.round(ymax)}°</text><text x="4" y="${H - 4}" font-size="11" fill="currentColor" opacity=".7">−${Math.round(ymax)}°</text>` +
      `<text x="${W - 10}" y="${H / 2 - 4}" font-size="11" text-anchor="end" fill="currentColor" opacity=".7">中心からの距離 →</text>` +
      (f2 ? `<path d="${path(f2)}" fill="none" stroke="var(--warn)" stroke-width="2" stroke-dasharray="5 4"/>` : '') +
      `<path d="${path(f1)}" fill="none" stroke="var(--accent)" stroke-width="2.5"/>`;
    svg.style.color = 'var(--muted)';
    $('lgTruth').hidden = !f2;
  }

  // ---- 操作の同期 ----
  function syncControls() {
    const a = $('apply'), u = $('undo');
    if (unitOf(ap.model === 'free2' ? 'quad' : ap.model) === 'strength') { a.min = -200; a.max = 200; a.step = 0.5; } else { a.min = -1440; a.max = 1440; a.step = 1; }
    a.value = toUnit(ap.model === 'free2' ? 'quad' : ap.model, ap.A);
    $('applyOut').textContent = (+a.value).toFixed(ap.model === 'exp' ? 1 : 0) + (ap.model === 'exp' ? '' : '°');
    if (U.model === 'exp') { u.min = -200; u.max = 200; u.step = 0.1; } else { u.min = -1440; u.max = 1440; u.step = 0.5; }
    u.value = toUnit(U.model, U.A);
    $('undoOut').textContent = (+toUnit(U.model, U.A)).toFixed(1) + (U.model === 'exp' ? '' : '°');
    $('undoModel').value = U.model; $('undoModel').querySelector('[value=free]').disabled = !U.knots;
    const src = linked && mode === 'self' ? ap : U;
    $('posX').value = (src.xn * 100).toFixed(1); $('posY').value = (src.yn * 100).toFixed(1); $('radius').value = (src.rn * 100).toFixed(1); $('aspect').value = src.k;
    $('posXOut').textContent = Math.round(src.xn * 100) + '%'; $('posYOut').textContent = Math.round(src.yn * 100) + '%';
    $('radiusOut').textContent = (src.rn * 100).toFixed(1) + '%'; $('aspectOut').textContent = (+src.k).toFixed(2);
    $('applyBox').hidden = mode !== 'self';
  }
  function setUndoStrength(v) {
    const A = fromUnit(U.model, v);
    if (U.model === 'free' && U.knots) { const s = U.A ? A / U.A : 0; U.knots = Float64Array.from(U.knots, k => k * s || 0); }
    U.A = A; syncControls(); schedule();
  }
  function setGeom(patch) {
    if (mode === 'self' && linked) Object.assign(ap, patch);
    Object.assign(U, patch);
    syncControls();
    if (mode === 'self' && linked) rebuildSwirl(true); else schedule();
  }
  $('apply').addEventListener('input', e => { ap.A = fromUnit(ap.model === 'free2' ? 'quad' : ap.model, +e.target.value); syncControls(); rebuildSwirl(true); });
  $('applyModel').addEventListener('change', e => {
    const was = ap.model === 'free2' ? 'quad' : ap.model; ap.model = e.target.value; const now = ap.model === 'free2' ? 'quad' : ap.model;
    if (unitOf(was) !== unitOf(now)) ap.A = now === 'exp' ? 10 : 2 * Math.PI;
    if (linked) { U.model = now; U.knots = null; }
    syncControls(); rebuildSwirl(true);
  });
  $('applyJpeg').addEventListener('change', () => rebuildSwirl(true));
  $('undo').addEventListener('input', e => setUndoStrength(+e.target.value));
  document.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => { const u = $('undo'); setUndoStrength(Math.min(+u.max, Math.max(+u.min, toUnit(U.model, U.A) + +b.dataset.step))); }));
  $('undoModel').addEventListener('change', e => {
    const m = e.target.value; if (m === U.model) return;
    if (unitOf(m) !== unitOf(U.model)) U.A = m === 'exp' ? 10 * Math.sign(U.A || 1) : 2 * Math.PI * Math.sign(U.A || 1);
    U.model = m; if (m !== 'free') U.knots = U.knots && m === 'free' ? U.knots : U.knots; syncControls(); schedule();
  });
  $('posX').addEventListener('input', e => setGeom({ xn: e.target.value / 100 }));
  $('posY').addEventListener('input', e => setGeom({ yn: e.target.value / 100 }));
  $('radius').addEventListener('input', e => setGeom({ rn: e.target.value / 100 }));
  $('aspect').addEventListener('input', e => setGeom({ k: +e.target.value }));
  let dragging = false;
  const fromEvent = e => { const r = cvS.getBoundingClientRect(); setGeom({ xn: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), yn: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }); };
  cvS.addEventListener('pointerdown', e => { if (!orig) return; dragging = true; try { cvS.setPointerCapture(e.pointerId); } catch (_) {} fromEvent(e); });
  cvS.addEventListener('pointermove', e => { if (dragging) fromEvent(e); });
  ['pointerup', 'pointercancel'].forEach(t => cvS.addEventListener(t, () => { dragging = false; }));
  const hold = v => () => { holdCompare = v; schedule(); };
  cvR.addEventListener('pointerdown', hold(true)); ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => cvR.addEventListener(t, hold(false)));
  function setMode(m) {
    mode = m; runToken++; gen++; clearTimeout(fullTimer); imgSituation = null;
    $('modeSelf').setAttribute('aria-pressed', m === 'self'); $('modeGiven').setAttribute('aria-pressed', m === 'given');
    $('capRestore').textContent = m === 'self' ? '押している間は元画像を表示' : '押している間は入力画像を表示';
    if (m === 'given') { linked = false; Object.assign(U, { xn: ap.xn, yn: ap.yn, rn: ap.rn, k: ap.k }); } else linked = true;
    hq = null; setView('simple'); syncControls(); rebuildSwirl(true);
  }
  $('modeSelf').addEventListener('click', () => setMode('self'));
  $('modeGiven').addEventListener('click', () => setMode('given'));
  $('file').addEventListener('change', e => { const f = e.target.files && e.target.files[0]; if (f) loadFile(f); });

  // ---- Worker プール ----
  let pool = null, msgId = 0;
  const waiters = new Map();
  function getPool() {
    if (pool) return pool;
    const src = $('engine-src').textContent + '\n' + $('worker-src').textContent, url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const n = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2));
    pool = Array.from({ length: n }, () => makeWorker(url));
    return pool;
  }
  let workerUrl = null;
  function makeWorker(url) {
    url = url || workerUrl || (workerUrl = URL.createObjectURL(new Blob([$('engine-src').textContent + '\n' + $('worker-src').textContent], { type: 'text/javascript' })));
    const w = new Worker(url);
    w.onmessage = e => { const h = waiters.get(e.data.id); if (!h) return; if (e.data.progress != null) { h.progress && h.progress(e.data.progress); return; } waiters.delete(e.data.id); e.data.error ? h.reject(new Error(e.data.error)) : h.resolve(e.data.result); };
    // Worker そのものが落ちた（メモリ不足など）時も、待っている呼び出しを終わらせる
    w.onerror = e => { e.preventDefault(); failWaiters(w, new Error(e.message || 'Worker error')); };
    return w;
  }
  const cancelledError = () => Object.assign(new Error('cancelled'), { cancelled: true });
  function failWaiters(w, err) { for (const [id, h] of waiters) if (h.w === w) { waiters.delete(id); h.reject(err); } }
  // プールだけを止める（入力のノイズ除去の Worker は別に持っていて、ここでは止めない）
  function resetPool() { const old = pool || []; pool = null; for (const w of old) { w.terminate(); failWaiters(w, cancelledError()); } }
  const call = (w, msg, progress, transfer) => new Promise((resolve, reject) => { const id = ++msgId; waiters.set(id, { resolve, reject, progress, w }); w.postMessage({ ...msg, id }, transfer || []); });
  async function poolRunner(grays) {
    const P = getPool(); await Promise.all(P.map(w => call(w, { op: 'setup', grays })));
    return tasks => Promise.all(tasks.map((t, i) => call(P[i % P.length], { op: 'task', task: t })));
  }

  // ---- 自動で戻す ----
  const fmtA = np => np.model === 'exp' ? `強さ ${np.A.toFixed(1)}` : `中心の回転 ${(np.A * 180 / Math.PI).toFixed(0)}°`;
  async function autoRestore() {
    if (!orig) return;
    resetPool(); const token = ++runToken, prog = $('autoProg'), stopBtn = $('stopBtn');
    $('autoBtn').disabled = true; prog.hidden = false; prog.value = 0; $('cands').hidden = true;
    stopFlag = false; stopBtn.hidden = false; stopBtn.disabled = false;
    const steps = { centers: [0.05, '渦の中心を2つの方法で探しています…'], fit: [0.35, '式と向き・強さ・半径を合わせています…'], free: [0.6, '自由カーブを当てはめています…'], refine: [0.75, '候補を細かく詰めて、3つの観点で比べています…'], final: [0.85, '一番の候補を高い解像度で仕上げています…'], trace: [0.92, '加工時の補間の痕跡を照合しています…'], smooth: [0.95, '復元のなめらかさで詰めています（痕跡の照合の足場）…'] };
    // なめらかさ詰め・重ねがけ判定の復元は Worker の CPU で行う。GPU 版は準備（逆向きの対応表など）を画面の処理の中で行うため、
    // 数十回続けると画面が固まる（最終レビュー I3）。
    const recon = async (yy, p, o) => {
      const yc = { ...yy, data: Float32Array.from(yy.data) };
      return call(getPool()[0], { op: 'recon', y: yc, p, opts: o }, null, [yc.data.buffer]);
    };
    try {
      $('autoResult').textContent = '準備しています…';
      const y = await getSwFull(); if (token !== runToken) return;
      const traceUsable = !(mode === 'given' && scaled); // アプリが縮小した写真では痕跡は消えている
      const res = await E.estimate(y, { autoCenter: $('autoCenter').checked, hint: { xn: U.xn, yn: U.yn }, scaled: !traceUsable, recon, shouldStop: () => stopFlag || token !== runToken }, poolRunner, s => { if (token !== runToken) return; prog.value = steps[s][0]; $('autoResult').textContent = steps[s][1]; });
      if (token !== runToken) return;
      prog.value = 1; lastCands = res.cands.slice(0, 6); lastRes = { ...res, traceUsable, stopped: stopFlag };
      imgSituation = res.situation;
      renderCands(res);
      choose(0, res.noSwirl);
    } catch (e) { if (!e.cancelled) { $('autoResult').textContent = '推定に失敗しました: ' + e.message; console.error(e); } }
    // 別の操作（高精度復元・読み込み・切り替え）で打ち切られた時も、自動推定のボタン類は必ず元に戻す（最終レビュー I4）
    finally { $('autoBtn').disabled = false; prog.hidden = true; stopBtn.hidden = true; }
  }
  let lastRes = null;
  $('stopBtn').addEventListener('click', () => { stopFlag = true; $('stopBtn').disabled = true; $('autoResult').textContent = '止めています（今の最良の候補を使います）…'; });
  // 推定の状況（補間の痕跡）を言葉にする
  function situationText(res, i) {
    if (!res) return '';
    if (i === 0 && res.trace) {
      const n = res.trace.n;
      return `加工時の補間の痕跡と一致しました（確からしさ z=${res.trace.z.toFixed(1)}）。中心と強さを痕跡で仕上げました。` + (n > 1 ? `同じ設定で${n}回重ねがけされた痕跡です。回転カーブを${n}倍して戻しています。` : '');
    }
    if (res.trace) return '補間の痕跡と一致したのは候補1です。この候補は痕跡では確かめていません。';
    if (res.traceSkipped) return '大きな画像のため、加工時の補間の痕跡は使っていません。輪郭の減り方で推定した値です。数%のずれが残ることがあります。';
    if (res.stopped) return '途中で止めたため、補間の痕跡の照合は終わっていません。';
    return '補間の痕跡は確認できませんでした（縮小・再圧縮で痕跡が消えたか、推定が痕跡を照合できる所まで近づかなかったため）。輪郭の減り方で推定した値です。数%のずれが残ることがあります。';
  }
  function renderCands(res) {
    const box = $('cands'); box.innerHTML = '';
    lastCands.forEach((c, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'cand'; b.id = 'cand' + i;
      const p = E.toPixel(c.np, swPrev.w, swPrev.h); if (c.np.knots) p.knots = c.np.knots;
      const th = canvasOf(E.warp(swPrev, p, -1).img), cv = document.createElement('canvas'), sc = 160 / Math.max(th.width, th.height);
      cv.width = Math.round(th.width * sc); cv.height = Math.round(th.height * sc); cv.getContext('2d').drawImage(th, 0, 0, cv.width, cv.height);
      const l = document.createElement('span'); l.className = 'candLabel'; l.textContent = `候補${i + 1}　${MODEL_JA[c.np.model]}・${fmtA(c.np)}`;
      b.append(cv, l); b.addEventListener('click', () => choose(i, res.noSwirl)); box.append(b);
    });
    box.hidden = lastCands.length < 1;
  }
  function choose(i, noSwirl) {
    const c = lastCands[i]; if (!c) return;
    document.querySelectorAll('.cand').forEach((b, j) => b.setAttribute('aria-pressed', j === i));
    linked = false;
    Object.assign(U, { model: c.np.model, A: c.np.A, xn: c.np.xn, yn: c.np.yn, rn: c.np.rn, k: c.np.k || 1, knots: c.np.knots ? Float64Array.from(c.np.knots) : null });
    syncControls(); hq = null; setView('simple');
    const cu = c.cues, pct = v => ((1 - v) * 100).toFixed(0);
    const sitLine = lastRes ? `<br><span id="situation" class="${i === 0 && lastRes.trace ? 'ok' : 'hint'}">${situationText(lastRes, i)}</span>` : '';
    let t = '';
    if (noSwirl) t += `<span class="warn">渦が見つからないか、ごく弱い渦です（自信なし）。下の候補は参考として表示しています。</span><br>`;
    t += `推定 <strong id="estModel">${MODEL_JA[c.np.model]}</strong>・${c.np.A < 0 ? '逆回り' : '正回り'}・<strong>${fmtA(c.np)}</strong>・中心 <strong id="estCenter">(${(c.np.xn * 100).toFixed(1)}%, ${(c.np.yn * 100).toFixed(1)}%)</strong>・半径 <strong>${(c.np.rn * 100).toFixed(1)}%</strong>${c.np.k !== 1 ? `・縦の伸び ${(+c.np.k).toFixed(2)}` : ''}`;
    t += sitLine;
    if (cu) t += `<br><span class="hint">根拠: 渦の範囲の輪郭 −${pct(cu.c1local)}%・渦の名残 ${(cu.c2 * 100).toFixed(0)}%・輪のずれ ${(cu.c3 * 100).toFixed(0)}%（後ろ2つは戻す前を100%とした残り）</span>`;
    if (mode === 'self') t += `<br>答え　${ap.model === 'free2' ? 'GIMP式を2回重ねがけ' : MODEL_JA[ap.model]}・${fmtA({ model: ap.model === 'free2' ? 'quad' : ap.model, A: ap.A })}・中心 (${(ap.xn * 100).toFixed(1)}%, ${(ap.yn * 100).toFixed(1)}%)・半径 ${(ap.rn * 100).toFixed(1)}%`;
    $('autoResult').innerHTML = t; $('curveBox').hidden = false; schedule();
  }
  $('autoBtn').addEventListener('click', autoRestore);

  // ---- 高精度復元 ----
  let gpu;
  const hqKey = () => JSON.stringify({ ...U, knots: U.knots ? Array.from(U.knots) : null }) + '|' + swKey;
  async function runHQ() {
    if (!orig) return;
    const token = ++runToken, prog = $('hqProg'), btn = $('hqBtn');
    btn.disabled = true; prog.hidden = false; prog.value = 0; $('hqResult').textContent = '計算しています…';
    try {
      const y = await getSwFull(); if (token !== runToken) return;
      const p = undoPixel(y.w, y.h), key = hqKey();
      const onProgress = f => { if (token === runToken) prog.value = f; };
      let r, engine = 'CPU';
      if (gpu === undefined) gpu = createGpu();
      const ro = E.reconOpts(imgSituation, jpegProf()); // JPEG の品質に応じて正則化を強める（JPEG のノイズの持ち上げを抑える）
      if (gpu && !gpu.lost) { try { r = await gpu.reconstruct(y, p, { ...ro, onProgress }); engine = 'GPU'; } catch (e) { if (!['CONTEXT_LOST', 'TOO_LARGE'].includes(e.code)) console.warn(e); if (e.code === 'CONTEXT_LOST') gpu = null; } }
      if (!r) { const w = getPool()[0], yc = { ...y, data: Float32Array.from(y.data) }; r = await call(w, { op: 'recon', y: yc, p, opts: { ...ro } }, onProgress, [yc.data.buffer]); }
      if (token !== runToken) return;
      hq = { x: r.x, coverage: r.coverage, key, prev: resizeImg(r.x, swPrev.w, swPrev.h), psnr: null };
      if (mode === 'self') { const pa = applyPixel(orig.w, orig.h); hq.psnr = E.psnr(orig, r.x, disk(orig.w, orig.h, pa)); }
      let lost = 0; for (let i = 0; i < r.coverage.length; i++) if (r.coverage[i] < 0.5) lost++;
      $('hqEngine').hidden = false; $('hqEngine').textContent = engine; $('hqEngine').id = 'hqEngine';
      $('hqResult').innerHTML = `高精度復元が終わりました（${engine}で計算）。` + (lost ? `渦で画像の外へ出て写っていなかった <strong>${(100 * lost / (orig.w * orig.h)).toFixed(1)}%</strong> の画素は推測で埋めています（信頼度マップの斜線）。` : '写っていない画素はありません。');
      $('vHQ').disabled = false; $('vConf').disabled = false; setView('hq'); $('saveBtn').disabled = false;
    } catch (e) { if (!e.cancelled) { $('hqResult').textContent = '高精度復元に失敗しました: ' + e.message; console.error(e); } }
    finally { if (token === runToken) { btn.disabled = false; prog.hidden = true; } }
  }
  $('hqBtn').addEventListener('click', runHQ);
  function setView(v) {
    view = v; for (const [id, k] of [['vSimple', 'simple'], ['vHQ', 'hq'], ['vConf', 'conf']]) $(id).setAttribute('aria-pressed', v === k);
    if (!hq) { $('vHQ').disabled = true; $('vConf').disabled = true; }
    schedule();
  }
  $('vSimple').addEventListener('click', () => setView('simple'));
  $('vHQ').addEventListener('click', () => setView('hq'));
  $('vConf').addEventListener('click', () => setView('conf'));
  $('saveBtn').addEventListener('click', async () => {
    const y = await getSwFull(); if (!y) return;
    const im = view !== 'simple' && hq && hq.key === hqKey() ? hq.x : E.warp(dnActive() ? dn.full : y, undoPixel(y.w, y.h), -1).img;
    const blob = await new Promise(r => canvasOf(im).toBlob(r, 'image/png'));
    const img = $('saveImg'); if (img.src) URL.revokeObjectURL(img.src); img.src = URL.createObjectURL(blob); $('saveBox').hidden = false;
  });

  // ---- サンプル画像: 方眼と顔の図形（歪みと復元が見やすい） ----
  function sample() {
    if (userLoaded) return; // 読み込みが遅いフォントを待つ間に選ばれた写真を上書きしない
    const c = document.createElement('canvas'); c.width = 640; c.height = 480;
    const g = c.getContext('2d');
    g.fillStyle = '#e9eef1'; g.fillRect(0, 0, 640, 480);
    g.strokeStyle = '#9fb3bf'; g.lineWidth = 1;
    for (let x = 0; x <= 640; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 480); g.stroke(); }
    for (let y = 0; y <= 480; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(640, y); g.stroke(); }
    g.fillStyle = '#f2c9a5'; g.beginPath(); g.ellipse(320, 230, 120, 150, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#3b2a20'; g.beginPath(); g.ellipse(320, 120, 130, 60, 0, Math.PI, 0); g.fill();
    g.fillStyle = '#1b2a33';
    g.beginPath(); g.ellipse(275, 215, 16, 10, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.ellipse(365, 215, 16, 10, 0, 0, Math.PI * 2); g.fill();
    g.fillRect(250, 188, 50, 6); g.fillRect(340, 188, 50, 6);
    g.strokeStyle = '#1b2a33'; g.lineWidth = 5; g.beginPath(); g.moveTo(320, 225); g.lineTo(310, 275); g.lineTo(330, 278); g.stroke();
    g.strokeStyle = '#b3473a'; g.lineWidth = 7; g.beginPath(); g.arc(320, 290, 45, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
    g.fillStyle = '#1b2a33'; g.font = '600 22px ' + getComputedStyle(document.body).fontFamily;
    g.fillText('SAMPLE', 24, 456);
    fileJpeg = null; scaled = false;
    setOriginal(imgFromCanvas(c), '');
  }
  syncControls();
  globalThis.__lab = { get U() { return U; }, get ap() { return ap; }, get hq() { return hq; }, get dnActive() { return dnActive(); } };
  Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 1500))]).then(sample);
}
