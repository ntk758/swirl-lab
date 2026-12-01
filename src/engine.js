/* SwirlEngine — DOMに依存しない渦巻きの変形・推定・復元。ブラウザ本体・Worker・node で共通に使う。 */
(function () {
  'use strict';
  const E = {};

  // ===================== models =====================
  // 回転角 a(ρ)。出力画素は中心まわりに +a 回した位置の元画素を参照する（全モデル共通）。
  const NK = 14; // 自由カーブの区間数（節点は NK+1）
  E.NK = NK;
  const LN2_5 = Math.LN2 / 5;

  // 単調3次エルミート（Fritsch–Butland）の接線をキャッシュ
  const tanCache = new WeakMap();
  function tangents(knots) {
    let m = tanCache.get(knots);
    if (m) return m;
    m = new Float64Array(NK + 1);
    const d = new Float64Array(NK);
    for (let i = 0; i < NK; i++) d[i] = knots[i + 1] - knots[i];
    m[0] = d[0]; m[NK] = d[NK - 1];
    for (let i = 1; i < NK; i++) {
      const a = d[i - 1], b = d[i];
      m[i] = a * b > 0 ? 2 * a * b / (a + b) : 0;
    }
    // 端の接線も 3·d を超えないように（単調性の十分条件）
    for (let i = 0; i < NK; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const al = m[i] / d[i], be = m[i + 1] / d[i];
      if (al < 0) m[i] = 0; if (be < 0) m[i + 1] = 0;
      const s = al * al + be * be;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * al * d[i]; m[i + 1] = t * be * d[i]; }
    }
    tanCache.set(knots, m);
    return m;
  }
  function freeAt(knots, R, rho) {
    if (rho >= R) return 0;
    const u = rho / R * NK, i = Math.min(NK - 1, Math.floor(u)), t = u - i;
    const m = tangents(knots), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * knots[i] + (t3 - 2 * t2 + t) * m[i] + (-2 * t3 + 3 * t2) * knots[i + 1] + (t3 - t2) * m[i + 1];
  }

  E.angleAt = function (p, rho) {
    const R = p.R;
    switch (p.model) {
      case 'exp': return p.A * Math.exp(-rho / (LN2_5 * R));
      case 'quad': { if (rho >= R) return 0; const f = 1 - rho / R; return p.A * f * f; }
      case 'lin': return rho >= R ? 0 : p.A * (1 - rho / R);
      case 'free': return freeAt(p.knots, R, rho);
      default: throw new Error('unknown model ' + p.model);
    }
  };
  E.profile = function (p) {
    const R = p.R, A = p.A;
    switch (p.model) {
      case 'exp': { const r = LN2_5 * R; return rho => A * Math.exp(-rho / r); }
      case 'quad': return rho => { if (rho >= R) return 0; const f = 1 - rho / R; return A * f * f; };
      case 'lin': return rho => rho >= R ? 0 : A * (1 - rho / R);
      case 'free': { const kn = p.knots; return rho => freeAt(kn, R, rho); }
      default: throw new Error('unknown model ' + p.model);
    }
  };
  // 影響が及ぶ最大半径（exp は |a|·ρ が 0.05px を下回る所まで）
  E.extent = function (p) {
    if (p.model !== 'exp') return p.R;
    const r = LN2_5 * p.R, A = Math.abs(p.A);
    let rho = p.R;
    while (A * Math.exp(-rho / r) * rho > 0.05 && rho < 50 * p.R) rho *= 1.05;
    return rho;
  };

  E.makeFree = function (R, increments, sign) {
    const k = new Float64Array(NK + 1);
    for (let i = NK - 1; i >= 0; i--) k[i] = k[i + 1] + Math.abs(increments[i] || 0);
    if (sign < 0) for (let i = 0; i <= NK; i++) k[i] = -k[i] || 0;
    return k;
  };
  E.freeKnotsFrom = function (p) {
    if (p.model === 'free') return Float64Array.from(p.knots);
    const k = new Float64Array(NK + 1);
    for (let i = 0; i < NK; i++) k[i] = E.angleAt(p, p.R * i / NK);
    k[NK] = 0;
    return k;
  };

  E.mapPoint = function (p, x, y, sign) {
    const k = p.k || 1, dx = x - p.cx, dy = (y - p.cy) * k;
    const a = sign * E.angleAt(p, Math.hypot(dx, dy)), c = Math.cos(a), s = Math.sin(a);
    return [p.cx + c * dx - s * dy, p.cy + (s * dx + c * dy) / k];
  };

  E.toPixel = function (np, w, h) {
    const p = { model: np.model, A: np.A, k: np.k || 1, cx: np.xn * (w - 1), cy: np.yn * (h - 1), R: np.rn * Math.min(w, h) };
    if (np.knots) p.knots = np.knots;
    return p;
  };
  E.toNorm = function (p, w, h) {
    const np = { model: p.model, A: p.A, k: p.k || 1, xn: p.cx / (w - 1), yn: p.cy / (h - 1), rn: p.R / Math.min(w, h) };
    if (p.knots) np.knots = p.knots;
    return np;
  };

  // ===================== images & sampling =====================
  E.newImg = (w, h, c = 3) => ({ w, h, c, data: new Float32Array(w * h * c) });
  E.cloneImg = img => ({ w: img.w, h: img.h, c: img.c, data: Float32Array.from(img.data) });

  // Keys の3次たたみ込み (a = −0.5)
  function keys(t, o) {
    const a = -0.5, t1 = t + 1, u = 1 - t, u1 = 2 - t;
    o[0] = ((a * t1 - 5 * a) * t1 + 8 * a) * t1 - 4 * a;
    o[1] = ((a + 2) * t - (a + 3)) * t * t + 1;
    o[2] = ((a + 2) * u - (a + 3)) * u * u + 1;
    o[3] = ((a * u1 - 5 * a) * u1 + 8 * a) * u1 - 4 * a;
  }
  const kw = [0, 0, 0, 0], kv = [0, 0, 0, 0];
  // 1画素を標本化して dst[o..o+c) に書く。画像外は端でclamp。
  function sample(src, sx, sy, kernel, dst, o) {
    const { w, h, c, data } = src;
    if (kernel === 'bicubic') {
      const x1 = Math.floor(sx), y1 = Math.floor(sy);
      keys(sx - x1, kw); keys(sy - y1, kv);
      for (let ch = 0; ch < c; ch++) dst[o + ch] = 0;
      for (let j = 0; j < 4; j++) {
        const yy = Math.min(h - 1, Math.max(0, y1 - 1 + j)) * w, wy = kv[j];
        for (let i = 0; i < 4; i++) {
          const xx = Math.min(w - 1, Math.max(0, x1 - 1 + i)), wt = wy * kw[i], b = (yy + xx) * c;
          for (let ch = 0; ch < c; ch++) dst[o + ch] += wt * data[b + ch];
        }
      }
      return;
    }
    const cx = Math.min(Math.max(sx, 0), w - 1), cy = Math.min(Math.max(sy, 0), h - 1);
    const x0 = Math.min(w - 2, Math.floor(cx)), y0 = Math.min(h - 2, Math.floor(cy));
    if (w < 2 || h < 2) { const b = (Math.round(cy) * w + Math.round(cx)) * c; for (let ch = 0; ch < c; ch++) dst[o + ch] = data[b + ch]; return; }
    const fx = cx - x0, fy = cy - y0, i00 = (y0 * w + x0) * c, i10 = i00 + c, i01 = i00 + w * c, i11 = i01 + c;
    for (let ch = 0; ch < c; ch++) {
      const a = data[i00 + ch] + (data[i10 + ch] - data[i00 + ch]) * fx;
      const b = data[i01 + ch] + (data[i11 + ch] - data[i01 + ch]) * fx;
      dst[o + ch] = a + (b - a) * fy;
    }
  }
  E.sample = sample;

  // 渦をかける(sign=+1) / 戻す(sign=−1)。reg を渡すとその矩形だけ計算し、外は src をコピー。
  E.warp = function (src, p, sign, kernel = 'bilinear', out, reg) {
    const { w, h, c } = src;
    out = out || E.newImg(w, h, c);
    const valid = new Uint8Array(w * h);
    const f = E.profile(p), k = p.k || 1, pcx = p.cx, pcy = p.cy, eps = 1e-6;
    const x0 = reg ? reg.x0 : 0, y0 = reg ? reg.y0 : 0, x1 = reg ? reg.x1 : w, y1 = reg ? reg.y1 : h;
    if (reg) { out.data.set(src.data); valid.fill(1); }
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const dx = x - pcx, dy = (y - pcy) * k, a = sign * f(Math.hypot(dx, dy));
        const cs = Math.cos(a), sn = Math.sin(a);
        const sx = pcx + cs * dx - sn * dy, sy = pcy + (sn * dx + cs * dy) / k, i = y * w + x;
        valid[i] = sx >= -eps && sy >= -eps && sx <= w - 1 + eps && sy <= h - 1 + eps ? 1 : 0;
        sample(src, sx, sy, kernel, out.data, i * c);
      }
    }
    return { img: out, valid };
  };

  // ===================== pyramid & prep =====================
  const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => n === 1 ? a : a + (b - a) * i / (n - 1));
  const geomspace = (a, b, n) => linspace(Math.log(a), Math.log(b), n).map(Math.exp);
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  E.linspace = linspace; E.geomspace = geomspace;

  // 面積平均による1軸の縮小重み
  function areaWeights(n, N) {
    const s = n / N, out = [];
    for (let o = 0; o < N; o++) {
      const a = o * s, b = (o + 1) * s, idx = [], wt = [];
      for (let i = Math.floor(a); i < Math.min(n, Math.ceil(b)); i++) { const ov = Math.min(b, i + 1) - Math.max(a, i); if (ov > 1e-9) { idx.push(i); wt.push(ov / s); } }
      out.push([idx, wt]);
    }
    return out;
  }
  function resizeGray(g, w, h, W, H) {
    const ax = areaWeights(w, W), ay = areaWeights(h, H), tmp = new Float32Array(W * h), out = new Float32Array(W * H);
    for (let y = 0; y < h; y++) for (let x = 0; x < W; x++) { const [ix, wx] = ax[x]; let v = 0; for (let t = 0; t < ix.length; t++) v += wx[t] * g[y * w + ix[t]]; tmp[y * W + x] = v; }
    for (let y = 0; y < H; y++) { const [iy, wy] = ay[y]; for (let x = 0; x < W; x++) { let v = 0; for (let t = 0; t < iy.length; t++) v += wy[t] * tmp[iy[t] * W + x]; out[y * W + x] = v; } }
    return out;
  }
  E.toGray = function (img) {
    const n = img.w * img.h, g = new Float32Array(n), d = img.data;
    if (img.c === 1) for (let i = 0; i < n; i++) g[i] = d[i] / 255;
    else for (let i = 0; i < n; i++) g[i] = (0.299 * d[i * 3] + 0.587 * d[i * 3 + 1] + 0.114 * d[i * 3 + 2]) / 255;
    return { w: img.w, h: img.h, data: g };
  };
  E.grayPyramid = function (img, sides) {
    const g = E.toGray(img);
    return sides.map(L => {
      const sc = Math.min(1, L / Math.max(img.w, img.h));
      const W = Math.max(8, Math.round(img.w * sc)), H = Math.max(8, Math.round(img.h * sc));
      return W === img.w && H === img.h ? { w: W, h: H, data: Float32Array.from(g.data) } : { w: W, h: H, data: resizeGray(g.data, img.w, img.h, W, H) };
    });
  };

  // 3次Bスプライン補間の前処理（鏡映境界）
  function prefilter(g, w, h) {
    const c = Float32Array.from(g), z = Math.sqrt(3) - 2;
    const run = (off, stride, n) => {
      if (n < 2) return;
      for (let k = 0; k < n; k++) c[off + k * stride] *= 6;
      let sum = c[off], zn = z;
      for (let k = 1; k < Math.min(n, 12); k++) { sum += zn * c[off + k * stride]; zn *= z; }
      c[off] = sum;
      for (let k = 1; k < n; k++) c[off + k * stride] += z * c[off + (k - 1) * stride];
      c[off + (n - 1) * stride] = (z / (z * z - 1)) * (c[off + (n - 1) * stride] + z * c[off + (n - 2) * stride]);
      for (let k = n - 2; k >= 0; k--) c[off + k * stride] = z * (c[off + (k + 1) * stride] - c[off + k * stride]);
    };
    for (let y = 0; y < h; y++) run(y * w, 1, w);
    for (let x = 0; x < w; x++) run(x, w, h);
    return c;
  }
  const bx = [0, 0, 0, 0], by = [0, 0, 0, 0];
  function bw4(t, o) { const t2 = t * t, t3 = t2 * t, u = 1 - t; o[0] = u * u * u / 6; o[1] = (3 * t3 - 6 * t2 + 4) / 6; o[2] = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6; o[3] = t3 / 6; }
  function mir(i, n) { if (n < 2) return 0; const p = 2 * n - 2; i = ((i % p) + p) % p; return i < n ? i : p - i; }
  function bsample(c, w, h, sx, sy) {
    const x1 = Math.floor(sx), y1 = Math.floor(sy); bw4(sx - x1, bx); bw4(sy - y1, by);
    let v = 0;
    if (x1 >= 1 && y1 >= 1 && x1 < w - 2 && y1 < h - 2) {
      for (let j = 0; j < 4; j++) { const r0 = (y1 - 1 + j) * w + x1 - 1; v += by[j] * (bx[0] * c[r0] + bx[1] * c[r0 + 1] + bx[2] * c[r0 + 2] + bx[3] * c[r0 + 3]); }
      return v;
    }
    for (let j = 0; j < 4; j++) { const yy = mir(y1 - 1 + j, h) * w; let r = 0; for (let i = 0; i < 4; i++) r += bx[i] * c[yy + mir(x1 - 1 + i, w)]; v += by[j] * r; }
    return v;
  }
  E.bsample = bsample;

  function gaussBlur(g, w, h, sigma) {
    const r = Math.ceil(3 * sigma), k = [], tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    let s = 0; for (let i = -r; i <= r; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); k.push(v); s += v; }
    for (let i = 0; i < k.length; i++) k[i] /= s;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let i = -r; i <= r; i++) v += k[i + r] * g[y * w + mir(x + i, w)]; tmp[y * w + x] = v; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let i = -r; i <= r; i++) v += k[i + r] * tmp[mir(y + i, h) * w + x]; out[y * w + x] = v; }
    return out;
  }
  E.gaussBlur = gaussBlur;
  E.prepare = function (gray, { blur = 0 } = {}) {
    const { w, h } = gray, g = blur > 0 ? gaussBlur(gray.data, w, h, blur) : gray.data, co = prefilter(g, w, h), G = new Float64Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; G[i] = Math.hypot(g[i + 1] - g[i - 1], g[i + w] - g[i - w]); }
    const I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let rs = 0; for (let x = 0; x < w; x++) { rs += G[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + rs; } }
    const rect = (x0, y0, x1, y1) => I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
    return { w, h, m: Math.min(w, h), g, co, rect, total: rect(0, 0, w, h) + 1e-12, buf: new Float32Array(w * h), evals: 0 };
  };

  // 戻した画像を box 内だけ作る（box 外は入力そのまま）。戻り値 {bx0,by0,bw,bh,buf}
  function unswirlBox(prep, p, x0, y0, x1, y1) {
    const { w, h, co, buf } = prep, f = E.profile(p), k = p.k || 1, cx = p.cx, cy = p.cy, bw = x1 - x0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dx = x - cx, dy = (y - cy) * k, a = f(Math.hypot(dx, dy)), cs = Math.cos(a), sn = Math.sin(a);
      buf[(y - y0) * bw + x - x0] = bsample(co, w, h, cx + cs * dx + sn * dy, cy + (cs * dy - sn * dx) / k);
    }
    return buf;
  }
  E.unswirlGray = function (prep, np) {
    const p = E.toPixel(np, prep.w, prep.h), out = new Float32Array(prep.w * prep.h);
    unswirlBox(prep, p, 0, 0, prep.w, prep.h); out.set(prep.buf.subarray(0, prep.w * prep.h));
    return { w: prep.w, h: prep.h, data: out };
  };
  function boxOf(prep, p) {
    const ext = E.extent(p) + 2, k = p.k || 1;
    return [Math.max(1, Math.floor(p.cx - ext)), Math.max(1, Math.floor(p.cy - ext / k)), Math.min(prep.w - 1, Math.ceil(p.cx + ext) + 1), Math.min(prep.h - 1, Math.ceil(p.cy + ext / k) + 1)];
  }
  // C1: 戻した画像全体の輪郭量（勾配の大きさの合計）の、無変換に対する比。小さいほど渦が取れている。
  E.objectiveC1 = function (prep, np) {
    prep.evals++;
    const p = E.toPixel(np, prep.w, prep.h), [x0, y0, x1, y1] = boxOf(prep, p);
    if (x1 <= x0 || y1 <= y0) return 1;
    const ox = x0 - 1, oy = y0 - 1, bw = x1 - x0 + 2, bh = y1 - y0 + 2;
    const buf = unswirlBox(prep, p, ox, oy, ox + bw, oy + bh);
    let sum = 0;
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) { const q = j * bw + i; sum += Math.hypot(buf[q + 1] - buf[q - 1], buf[q + bw] - buf[q - bw]); }
    return (prep.total - prep.rect(x0, y0, x1, y1) + sum) / prep.total;
  };

  // 中心らしさ: 戻す向き(−s0)と強める向き(+s0)に回した時の輪郭量の差。どちら回りでも中心で大きくなる。
  // 中心らしさ: その点を中心に半径R内を「戻す向き/強める向き」に回し、輪郭量が無変換より減る割合（負ほど中心らしい）。
  // 渦のない場所はどちらに回しても輪郭が増えるので正になる。平坦な所は tau で抑え、画像外を参照する画素は使わない。
  E.centerScore = function (prep, xn, yn, rn, s0, shape) {
    const { w, h, co, g } = prep, cx = xn * (w - 1), cy = yn * (h - 1), R = rn * prep.m;
    const f = E.profile({ model: shape, A: s0, R }), x0 = Math.floor(cx - R) - 1, y0 = Math.floor(cy - R) - 1, bw = Math.ceil(2 * R) + 4;
    const A = new Float32Array(bw * bw), B = new Float32Array(bw * bw), ok = new Uint8Array(bw * bw);
    const inF = (x, y) => x >= 0 && y >= 0 && x <= w - 1 && y <= h - 1;
    for (let j = 0; j < bw; j++) for (let i = 0; i < bw; i++) {
      const dx = x0 + i - cx, dy = y0 + j - cy, q = j * bw + i;
      if (dx * dx + dy * dy > (R + 2) * (R + 2)) continue;
      const a = f(Math.hypot(dx, dy)), cs = Math.cos(a), sn = Math.sin(a);
      const ax = cx + cs * dx + sn * dy, ay = cy + cs * dy - sn * dx, bxx = cx + cs * dx - sn * dy, byy = cy + sn * dx + cs * dy;
      ok[q] = inF(x0 + i, y0 + j) && inF(ax, ay) && inF(bxx, byy) ? 1 : 0;
      if (ok[q]) { A[q] = bsample(co, w, h, ax, ay); B[q] = bsample(co, w, h, bxx, byy); }
    }
    let a = 0, b = 0, c0 = 0, n = 0, all = 0;
    for (let j = 1; j < bw - 1; j++) for (let i = 1; i < bw - 1; i++) {
      const dx = x0 + i - cx, dy = y0 + j - cy;
      if (dx * dx + dy * dy >= R * R) continue;
      all++;
      const q = j * bw + i, X = x0 + i, Y = y0 + j;
      if (!(ok[q] && ok[q + 1] && ok[q - 1] && ok[q + bw] && ok[q - bw]) || X < 1 || Y < 1 || X >= w - 1 || Y >= h - 1) continue;
      const gi = Y * w + X;
      a += Math.hypot(A[q + 1] - A[q - 1], A[q + bw] - A[q - bw]); b += Math.hypot(B[q + 1] - B[q - 1], B[q + bw] - B[q - bw]);
      c0 += Math.hypot(g[gi + 1] - g[gi - 1], g[gi + w] - g[gi - w]); n++;
    }
    if (!all || n < 0.5 * all || c0 < CS.gate * n) return Infinity;
    return (Math.min(a, b) - c0) / (c0 + CS.tau * n);
  };
  const CS = { tau: 0.03, gate: 0.01, exp: [6, 20], lin: [1.5, 5], radii: [.15, .25, .35, .45], grid: 16, px: 32, blur: 1.5 };
  E.CS = CS;

  // 中心探索用の準備: 半径ごとに「その半径がおよそ CS.px 画素になる縮小画像」を用意する（計算量を半径によらず一定に）
  E.centerPrep = function (gray) {
    const m = Math.min(gray.w, gray.h), levels = new Map();
    for (const rn of CS.radii) {
      const sc = Math.min(1, CS.px / (rn * m)), W = Math.max(16, Math.round(gray.w * sc)), H = Math.max(16, Math.round(gray.h * sc));
      const key = W + 'x' + H;
      if (!levels.has(key)) levels.set(key, E.prepare(W === gray.w && H === gray.h ? gray : { w: W, h: H, data: resizeGray(gray.data, gray.w, gray.h, W, H) }, { blur: CS.blur }));
      levels.set(rn, levels.get(key));
    }
    return { levels };
  };
  E.findCenters = function (cp, { K = 4, region } = {}) {
    const G = CS.grid, n = region ? 11 : G, sp = region ? .3 : .92;
    const X = region ? linspace(clamp(region.xn - .15, .02, .98), clamp(region.xn + .15, .02, .98), n) : linspace(.04, .96, n);
    const Y = region ? linspace(clamp(region.yn - .15, .02, .98), clamp(region.yn + .15, .02, .98), n) : linspace(.04, .96, n);
    const score = (x, y) => {
      let v = Infinity, br = .3;
      for (const r of CS.radii) {
        const prep = cp.levels.get(r);
        for (const s0 of CS.exp) { const d = E.centerScore(prep, x, y, r, s0, 'exp'); if (d < v) { v = d; br = r; } }
        for (const s0 of CS.lin) { const d = E.centerScore(prep, x, y, r, s0, 'lin'); if (d < v) { v = d; br = r; } }
      }
      return [v, x, y, br];
    };
    const scored = [];
    for (const x of X) for (const y of Y) scored.push(score(x, y));
    scored.sort((a, b) => a[0] - b[0]);
    const picks = [], step = sp / (n - 1);
    for (const p of scored) {
      if (!isFinite(p[0]) || p[0] >= 0) break;
      if (picks.every(q => Math.hypot(q[1] - p[1], q[2] - p[2]) > .12)) picks.push(p);
      if (picks.length >= K) break;
    }
    return picks.map(p => {
      let b = p;
      for (const dx of [-step / 2, 0, step / 2]) for (const dy of [-step / 2, 0, step / 2]) {
        if (!dx && !dy) continue;
        const t = score(clamp(p[1] + dx, 0, 1), clamp(p[2] + dy, 0, 1)); if (t[0] < b[0]) b = t;
      }
      return { xn: b[1], yn: b[2], rn: b[3], score: b[0] };
    }).sort((a, b) => a.score - b.score);
  };

  // パターン探索（Hooke–Jeeves の簡易版）。vars: 初期値配列, steps/mins: 刻み, f: 配列→値
  function patternSearch(x, fx, steps, mins, f, maxEval = 160) {
    let n = 0; steps = steps.slice();
    while (n < maxEval && steps.some((s, i) => s > mins[i])) {
      let improved = false;
      for (let i = 0; i < x.length; i++) {
        if (steps[i] <= mins[i]) continue;
        for (const d of [1, -1]) {
          const t = x.slice(); t[i] += d * steps[i]; const v = f(t); n++;
          if (v < fx) { x = t; fx = v; improved = true; break; }
        }
      }
      if (!improved) steps = steps.map(s => s / 2);
    }
    return [x, fx];
  }
  E.patternSearch = patternSearch;

  E.fitParametric = function (prep, cand, model, sign) {
    const { w, h } = prep, Ag = model === 'exp' ? geomspace(0.5, 200, 18) : geomspace(0.2, 40, 18), Rg = linspace(0.06, 0.9, 12);
    const ks = model === 'quad' ? [...new Set([1, w / h, h / w])] : [1];
    const ev = (A, xn, yn, rn, k) => E.objectiveC1(prep, { model, A: sign * A, xn, yn, rn, k });
    let best = [Infinity];
    for (const k of ks) for (const A of Ag) for (const rn of Rg) { const v = ev(A, cand.xn, cand.yn, rn, k); if (v < best[0]) best = [v, A, cand.xn, cand.yn, rn, k]; }
    let [v, A, xn, yn, rn, k] = best;
    for (const x of linspace(xn - .03, xn + .03, 7)) for (const y of linspace(yn - .03, yn + .03, 7)) {
      const t = ev(A, clamp(x, 0, 1), clamp(y, 0, 1), rn, k); if (t < v) { v = t; best = [t, A, clamp(x, 0, 1), clamp(y, 0, 1), rn, k]; }
    }
    [v, A, xn, yn, rn, k] = best;
    const [xs, fv] = patternSearch([Math.log(A), rn, xn, yn], v, [0.2, 0.04, 0.01, 0.01], [0.01, 0.002, 0.0008, 0.0008],
      t => t[1] < 0.03 || t[1] > 1.2 ? Infinity : ev(Math.exp(t[0]), clamp(t[2], 0, 1), clamp(t[3], 0, 1), t[1], k));
    return { model, A: sign * Math.exp(xs[0]), rn: xs[1], xn: clamp(xs[2], 0, 1), yn: clamp(xs[3], 0, 1), k, c1: fv };
  };

  // ===================== free-form profile =====================
  // 輪ごとの角度ずれ: 隣り合う輪の円周方向の微分信号を相互相関し、ずれ δ_i = a(ρ_i) − a(ρ_{i+1}) を求める。
  E.ringShifts = function (prep, xn, yn, rMaxN, { nTheta = 512, step = 1.5 } = {}) {
    const { w, h, co } = prep, cx = xn * (w - 1), cy = yn * (h - 1), Rmax = rMaxN * prep.m;
    const nR = Math.max(4, Math.floor(Rmax / step)), rho = new Float64Array(nR), shift = new Float64Array(nR), weight = new Float64Array(nR);
    const S = nTheta >> 3, cosT = new Float64Array(nTheta), sinT = new Float64Array(nTheta);
    for (let j = 0; j < nTheta; j++) { cosT[j] = Math.cos(2 * Math.PI * j / nTheta); sinT[j] = Math.sin(2 * Math.PI * j / nTheta); }
    const ring = r => {
      const v = new Float64Array(nTheta), ok = new Uint8Array(nTheta);
      for (let j = 0; j < nTheta; j++) { const x = cx + r * cosT[j], y = cy + r * sinT[j]; ok[j] = x >= 0 && y >= 0 && x <= w - 1 && y <= h - 1 ? 1 : 0; v[j] = bsample(co, w, h, x, y); }
      const d = new Float64Array(nTheta);
      let mean = 0, cnt = 0;
      for (let j = 0; j < nTheta; j++) { const a = (j + 1) % nTheta, b = (j + nTheta - 1) % nTheta; if (ok[j] && ok[a] && ok[b]) { d[j] = v[a] - v[b]; mean += d[j]; cnt++; } else ok[j] = 0; }
      mean /= Math.max(1, cnt);
      let nn = 0; for (let j = 0; j < nTheta; j++) { if (ok[j]) { d[j] -= mean; nn += d[j] * d[j]; } else d[j] = 0; }
      return { d, ok, energy: nn, cnt };
    };
    let prev = ring(step * 0.5 + 1);
    for (let i = 0; i < nR; i++) {
      const r = step * (i + 1) + 1, cur = ring(r);
      rho[i] = r - step / 2;
      const C = new Float64Array(2 * S + 1);
      let best = -Infinity, bi = S;
      for (let s = -S; s <= S; s++) {
        let c = 0;
        for (let j = 0; j < nTheta; j++) c += prev.d[j] * cur.d[(j + s + nTheta) % nTheta];
        C[s + S] = c; if (c > best) { best = c; bi = s + S; }
      }
      let sub = 0;
      if (bi > 0 && bi < 2 * S) { const l = C[bi - 1], m = C[bi], rr = C[bi + 1], den = l - 2 * m + rr; if (den < 0) sub = 0.5 * (l - rr) / den; }
      shift[i] = (bi - S + sub) * 2 * Math.PI / nTheta;
      const norm = Math.sqrt(prev.energy * cur.energy) + 1e-12, frac = Math.min(prev.cnt, cur.cnt) / nTheta;
      weight[i] = Math.max(0, best / norm) * frac;
      prev = cur;
    }
    return { rho, shift, weight };
  };
  // 外側（ずれ0）から内側へ積算して a(ρ) を得る。重みの低い輪は前後の重み付き平均で置き換える。
  E.integrateShifts = function ({ shift, weight }) {
    const n = shift.length, sm = new Float64Array(n), a = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, ws = 0;
      for (let j = Math.max(0, i - 2); j <= Math.min(n - 1, i + 2); j++) { const wj = weight[j] * weight[j]; s += wj * shift[j]; ws += wj; }
      sm[i] = ws > 1e-9 ? s / ws : 0;
    }
    let acc = 0;
    for (let i = n - 1; i >= 0; i--) { acc += sm[i]; a[i] = acc; }
    return a;
  };

  // 自由カーブの当てはめ。init はパラメトリック推定の結果（NParams）。
  E.fitFree = function (prep, init) {
    const sign = Math.sign(init.A) || 1, k = init.k || 1;
    const rn = init.model === 'exp' ? Math.min(1.2, init.rn * 1.1) : init.rn;
    const R = rn * prep.m;
    const ev = (knots, xn, yn, r = rn) => E.objectiveC1(prep, { model: 'free', A: knots[0], knots, xn, yn, rn: r, k });
    const toInc = kn => Array.from({ length: NK }, (_, i) => Math.abs(kn[i]) - Math.abs(kn[i + 1]));
    // 候補1: パラメトリック結果をそのまま節点化
    const pPix = E.toPixel({ ...init, rn: init.rn }, prep.w, prep.h);
    const k1 = new Float64Array(NK + 1);
    for (let i = 0; i < NK; i++) k1[i] = E.angleAt(pPix, R * i / NK);
    // 候補2: 輪の相関から（k=1 の時のみ）
    let start = k1, fs = ev(k1, init.xn, init.yn);
    if (k === 1) {
      const rs = E.ringShifts(prep, init.xn, init.yn, Math.min(rn * 1.15, 1.2), {}), a = E.integrateShifts(rs);
      const k2 = new Float64Array(NK + 1);
      for (let i = 0; i < NK; i++) {
        const r = R * i / NK; let j = 0; while (j < rs.rho.length - 1 && rs.rho[j + 1] < r) j++;
        const t = rs.rho.length > 1 ? clamp((r - rs.rho[j]) / (rs.rho[Math.min(j + 1, rs.rho.length - 1)] - rs.rho[j] || 1), 0, 1) : 0;
        k2[i] = sign * Math.max(0, sign * (a[j] + (a[Math.min(j + 1, a.length - 1)] - a[j]) * t));
      }
      for (let i = NK - 1; i >= 0; i--) if (Math.abs(k2[i]) < Math.abs(k2[i + 1])) k2[i] = k2[i + 1]; // 単調化（内側ほど大きい）
      const f2 = ev(k2, init.xn, init.yn);
      if (f2 < fs) { start = k2; fs = f2; }
    }
    // 増分（非負）の座標降下
    let inc = toInc(start), xn = init.xn, yn = init.yn, r = rn;
    const build = (ic) => E.makeFree(r * prep.m, ic, sign);
    for (let sweep = 0; sweep < 2; sweep++) {
      for (let i = 0; i < NK; i++) {
        const base = inc[i], tries = base > 1e-6 ? [0, base * 0.5, base * 0.8, base * 1.25, base * 2] : [0.02, 0.08, 0.2];
        for (const t of tries) { const ic = inc.slice(); ic[i] = t; const v = ev(build(ic), xn, yn, r); if (v < fs) { fs = v; inc = ic; } }
      }
      for (const sc of [0.9, 1.1]) { const ic = inc.map(v => v * sc); const v = ev(build(ic), xn, yn, r); if (v < fs) { fs = v; inc = ic; } }
      for (const rs of [0.92, 1.08]) { const v = ev(build(inc), xn, yn, r * rs); if (v < fs) { fs = v; r *= rs; } }
      for (const [dx, dy] of [[.006, 0], [-.006, 0], [0, .006], [0, -.006]]) { const v = ev(build(inc), clamp(xn + dx, 0, 1), clamp(yn + dy, 0, 1), r); if (v < fs) { fs = v; xn = clamp(xn + dx, 0, 1); yn = clamp(yn + dy, 0, 1); } }
    }
    const knots = build(inc);
    return { model: 'free', A: knots[0], knots, xn, yn, rn: r, k, c1: fs };
  };

  // ===================== metrics =====================
  E.psnr = function (a, b, mask) {
    const c = a.c, n = a.w * a.h;
    let se = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      if (mask && !mask[i]) continue;
      for (let ch = 0; ch < c; ch++) {
        const u = Math.min(255, Math.max(0, a.data[i * c + ch])), v = Math.min(255, Math.max(0, b.data[i * c + ch]));
        se += (u - v) * (u - v); cnt++;
      }
    }
    const mse = cnt ? se / cnt : 0;
    return mse === 0 ? 99 : 10 * Math.log10(255 * 255 / mse);
  };

  if (typeof module === 'object' && module.exports) module.exports = E;
  else globalThis.SwirlEngine = E;
})();
