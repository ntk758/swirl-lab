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

  E.freeTangents = knots => tangents(knots);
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
  // sample の転置: 値 src[o..o+c) を、sample(sx,sy) が読む画素へ同じ重みで足し込む
  function scatter(dst, w, h, c, sx, sy, kernel, src, o) {
    if (kernel === 'bicubic') {
      const x1 = Math.floor(sx), y1 = Math.floor(sy);
      keys(sx - x1, kw); keys(sy - y1, kv);
      for (let j = 0; j < 4; j++) {
        const yy = Math.min(h - 1, Math.max(0, y1 - 1 + j)) * w, wy = kv[j];
        for (let i = 0; i < 4; i++) { const xx = Math.min(w - 1, Math.max(0, x1 - 1 + i)), wt = wy * kw[i], b = (yy + xx) * c; for (let ch = 0; ch < c; ch++) dst[b + ch] += wt * src[o + ch]; }
      }
      return;
    }
    const cx = Math.min(Math.max(sx, 0), w - 1), cy = Math.min(Math.max(sy, 0), h - 1);
    if (w < 2 || h < 2) { const b = (Math.round(cy) * w + Math.round(cx)) * c; for (let ch = 0; ch < c; ch++) dst[b + ch] += src[o + ch]; return; }
    const x0 = Math.min(w - 2, Math.floor(cx)), y0 = Math.min(h - 2, Math.floor(cy)), fx = cx - x0, fy = cy - y0;
    const i00 = (y0 * w + x0) * c, i10 = i00 + c, i01 = i00 + w * c, i11 = i01 + c;
    const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
    for (let ch = 0; ch < c; ch++) { const v = src[o + ch]; dst[i00 + ch] += w00 * v; dst[i10 + ch] += w10 * v; dst[i01 + ch] += w01 * v; dst[i11 + ch] += w11 * v; }
  }
  E.scatter = scatter;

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
    const total = rect(0, 0, w, h) + 1e-12;
    return { w, h, m: Math.min(w, h), g, co, G, rect, total, meanG: total / Math.max(1, (w - 2) * (h - 2)), buf: new Float32Array(w * h), ok: new Uint8Array(w * h), src: new Int32Array(w * h), evals: 0 };
  };

  // 戻した画像を box 内だけ作る（box 外は入力そのまま）。戻り値 {bx0,by0,bw,bh,buf}
  // 戻した画像を box 内だけ作る。参照元が画像外の画素は ok=0（そこは「戻せない」）。
  function unswirlBox(prep, p, x0, y0, x1, y1) {
    const { w, h, co, buf, ok, g } = prep, f = E.profile(p), k = p.k || 1, cx = p.cx, cy = p.cy, bw = x1 - x0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dx = x - cx, dy = (y - cy) * k, a = f(Math.hypot(dx, dy)), cs = Math.cos(a), sn = Math.sin(a);
      const sx = cx + cs * dx + sn * dy, sy = cy + (cs * dy - sn * dx) / k, q = (y - y0) * bw + x - x0;
      const v = sx >= 0 && sy >= 0 && sx <= w - 1 && sy <= h - 1;
      ok[q] = v ? 1 : 0;
      if (v) { prep.src[q] = Math.round(sy) * w + Math.round(sx); buf[q] = bsample(co, w, h, sx, sy); }
      else buf[q] = g[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    }
    return buf;
  }
  E.unswirlGray = function (prep, np) {
    const p = E.toPixel(np, prep.w, prep.h), out = new Float32Array(prep.w * prep.h);
    unswirlBox(prep, p, 0, 0, prep.w, prep.h); out.set(prep.buf.subarray(0, prep.w * prep.h));
    return { w: prep.w, h: prep.h, data: out };
  };
  function boxOf(prep, p, limit) {
    const ext = (limit ? Math.min(E.extent(p), limit) : E.extent(p)) + 2, k = p.k || 1;
    return [Math.max(1, Math.floor(p.cx - ext)), Math.max(1, Math.floor(p.cy - ext / k)), Math.min(prep.w - 1, Math.ceil(p.cx + ext) + 1), Math.min(prep.h - 1, Math.ceil(p.cy + ext / k) + 1)];
  }
  // C1: 戻した画像全体の輪郭量（勾配の大きさの合計）の、無変換に対する比。小さいほど渦が取れている。
  // 輪郭量の勘定は「同じ中身どうし」で比べる。戻せる画素 p（参照元も近傍も画像内）について、
  // 戻した後の勾配の合計 sum と、その画素が元々（渦のかかった画像で）持っていた勾配の合計 orig を比べる。
  // 渦は中身を並べ替えるだけなので、比較する中身を揃えれば、模様を画面外へ追い出す・平坦な所を
  // 引き込むといった並べ替えだけの偽解では値が下がらない。下がるのは「ねじれが取れて輪郭が短くなった」時だけ。
  function c1Parts(prep, np, local) {
    prep.evals++;
    const p = E.toPixel(np, prep.w, prep.h), [x0, y0, x1, y1] = boxOf(prep, p, local ? 1.2 * p.R : 0);
    if (x1 <= x0 || y1 <= y0) return { sum: 0, orig: 0 };
    const ox = x0 - 1, oy = y0 - 1, bw = x1 - x0 + 2, bh = y1 - y0 + 2, { ok, G } = prep;
    const buf = unswirlBox(prep, p, ox, oy, ox + bw, oy + bh), src = prep.src;
    let sum = 0, orig = 0;
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) {
      const q = j * bw + i;
      if (ok[q] && ok[q + 1] && ok[q - 1] && ok[q + bw] && ok[q - bw]) { sum += Math.hypot(buf[q + 1] - buf[q - 1], buf[q + bw] - buf[q - bw]); orig += G[src[q]]; }
    }
    return { sum, orig };
  }
  E.objectiveC1 = function (prep, np) {
    const { sum, orig } = c1Parts(prep, np);
    return (prep.total - orig + sum) / prep.total;
  };
  // 渦の範囲内だけで見た輪郭量の比（渦があるかどうかの判定用）
  E.localC1 = function (prep, np) { const { sum, orig } = c1Parts(prep, np, true); return orig > 0 ? sum / orig : 1; };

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

  // 第2の中心検出: 低解像度で「その点を中心に回し戻すと全体の輪郭量がどれだけ減るか」を直接試す。
  // 輪郭の減り方が弱い緩い渦でも、全体の C1 で見れば拾える。
  E.findCentersByFit = function (prep, { K = 2, n = CF.grid } = {}) {
    const X = linspace(.06, .94, n), Y = linspace(.06, .94, n), scored = [];
    for (const x of X) for (const y of Y) {
      let v = Infinity, br = .3;
      for (const rn of CF.radii) for (const [model, As] of [['exp', CF.exp], ['lin', CF.lin]]) for (const A of As) for (const sg of [1, -1]) {
        const c = E.objectiveC1(prep, { model, A: sg * A, xn: x, yn: y, rn, k: 1 }); if (c < v) { v = c; br = rn; }
      }
      scored.push([v, x, y, br]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    const picks = [];
    for (const p of scored) { if (p[0] >= 1) break; if (picks.every(q => Math.hypot(q[1] - p[1], q[2] - p[2]) > .15)) picks.push(p); if (picks.length >= K) break; }
    return picks.map(p => ({ xn: p[1], yn: p[2], rn: p[3], score: p[0] - 1 }));
  };
  const CF = { grid: 9, radii: [.2, .32, .45], exp: [5, 15], lin: [1.2, 3.5], side: 96 };
  E.CF = CF;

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
      t => t[1] < 0.03 || t[1] > 1.0 ? Infinity : ev(Math.exp(t[0]), clamp(t[2], 0, 1), clamp(t[3], 0, 1), t[1], k));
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
    return descendFree(prep, { model: 'free', A: start[0], knots: start, xn: init.xn, yn: init.yn, rn, k }, fs, 2);
  };
  // 自由カーブの座標降下（増分は非負に保つ＝単調・同符号）
  function descendFree(prep, np, fs, sweeps) {
    const sign = Math.sign(np.knots[0]) || 1, k = np.k || 1;
    const ev = (knots, xn, yn, r) => E.objectiveC1(prep, { model: 'free', A: knots[0], knots, xn, yn, rn: r, k });
    let inc = Array.from({ length: NK }, (_, i) => Math.abs(np.knots[i]) - Math.abs(np.knots[i + 1])), xn = np.xn, yn = np.yn, r = np.rn;
    if (fs == null) fs = ev(np.knots, xn, yn, r);
    const build = ic => E.makeFree(r * prep.m, ic, sign);
    for (let sweep = 0; sweep < sweeps; sweep++) {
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
  }

  // ===================== cues & ranking =====================
  // C2: 渦の残り。エッジ方向 ψ と極角 θ の差 sin2(ψ−θ) の、同心円帯ごとの勾配²重み付き平均の絶対値和。
  function spiralIndex(g, w, h, cx, cy, R) {
    const NB = 8, Rm = 1.2 * R, s = new Float64Array(NB), e = new Float64Array(NB);
    const x0 = Math.max(1, Math.floor(cx - Rm)), x1 = Math.min(w - 1, Math.ceil(cx + Rm)), y0 = Math.max(1, Math.floor(cy - Rm)), y1 = Math.min(h - 1, Math.ceil(cy + Rm));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dx = x - cx, dy = y - cy, rho = Math.hypot(dx, dy); if (rho >= Rm || rho < 1) continue;
      const i = y * w + x, gx = g[i + 1] - g[i - 1], gy = g[i + w] - g[i - w], m2 = gx * gx + gy * gy; if (m2 < 1e-10) continue;
      // sin2(ψ−θ) = 2 sin(ψ−θ) cos(ψ−θ)、(gx,gy) と (dx,dy) から三角関数なしで
      const cp = (gx * dx + gy * dy) / (Math.sqrt(m2) * rho), sp = (gy * dx - gx * dy) / (Math.sqrt(m2) * rho), b = Math.min(NB - 1, Math.floor(rho / Rm * NB));
      s[b] += m2 * 2 * sp * cp; e[b] += m2;
    }
    let tot = 0, et = 0; for (let b = 0; b < NB; b++) { tot += Math.abs(s[b]); et += e[b]; }
    return et > 0 ? tot / et : 0;
  }
  function ringResidual(prep, xn, yn, rn) {
    const rs = E.ringShifts(prep, xn, yn, Math.min(rn * 1.1, 1.2), { step: 2 });
    let a = 0, wsum = 0; for (let i = 0; i < rs.shift.length; i++) { a += rs.weight[i] * Math.abs(rs.shift[i]); wsum += rs.weight[i]; }
    return wsum > 0 ? a / wsum : 0;
  }
  E.cues = function (prep, np) {
    const c1 = E.objectiveC1(prep, np), c1local = E.localC1(prep, np);
    const p = E.toPixel(np, prep.w, prep.h), R = Math.min(E.extent(p), 1.5 * p.R), restored = E.unswirlGray(prep, np);
    const eps2 = 0.02, eps3 = 0.004;
    const c2 = (spiralIndex(restored.data, prep.w, prep.h, p.cx, p.cy, R) + eps2) / (spiralIndex(prep.g, prep.w, prep.h, p.cx, p.cy, R) + eps2);
    const rprep = E.prepare(restored), rn = R / prep.m;
    const c3 = (ringResidual(rprep, np.xn, np.yn, rn) + eps3) / (ringResidual(prep, np.xn, np.yn, rn) + eps3);
    return { c1, c1local, c2, c3 };
  };
  const WEIGHTS = { c2: 0.25, c3: 0.25, freeMargin: 0.003, noSwirl: 0.95, c3veto: 1.0 }; // 掃引（bench/finalize.mjs）での差は誤差の範囲だったため初期値のまま
  E.WEIGHTS = WEIGHTS;
  E.scoreOf = (cues, W = WEIGHTS) => cues.c1 + W.c2 * cues.c2 + W.c3 * cues.c3;
  // 順位付け。自由カーブはパラメトリックの上位互換なので、C1（輪郭量）そのもので freeMargin 以上
  // 良くなった時だけ採用する（補助の手がかりのばらつきで選ばれないように）。
  E.rank = function (list, W = WEIGHTS) {
    const sc = list.map(x => ({ ...x, score: E.scoreOf(x.cues, W) })).sort((a, b) => a.score - b.score);
    const bestPar = sc.find(x => x.p.model !== 'free');
    if (!bestPar) return sc;
    return sc.map(x => x.p.model === 'free' && x.cues.c1 > bestPar.cues.c1 - W.freeMargin ? { ...x, score: x.score + 1 } : x).sort((a, b) => a.score - b.score);
  };
  E.refineParams = function (prep, np, { wide = false } = {}) {
    if (np.model === 'free') return descendFree(prep, np, null, 1);
    const ev = t => t[1] < 0.03 || t[1] > 1.0 ? Infinity : E.objectiveC1(prep, { ...np, A: Math.sign(np.A) * Math.exp(t[0]), rn: t[1], xn: clamp(t[2], 0, 1), yn: clamp(t[3], 0, 1) });
    let x0 = [Math.log(Math.abs(np.A)), np.rn, np.xn, np.yn];
    if (wide) { // 強さと半径は互いに打ち消し合うので、その尾根に沿って広めに探す
      let bv = ev(x0);
      for (const sa of [0.8, 0.9, 1.12, 1.25, 1]) for (const sr of [0.85, 0.92, 1, 1.08, 1.15]) { const t = [x0[0] + Math.log(sa), np.rn * sr, np.xn, np.yn], v = ev(t); if (v < bv) { bv = v; x0 = t; } }
    }
    const [xs, fv] = patternSearch(x0, ev(x0), [0.06, 0.012, 0.004, 0.004], [0.004, 0.001, 0.0004, 0.0004], ev, 120);
    return { ...np, A: Math.sign(np.A) * Math.exp(xs[0]), rn: xs[1], xn: clamp(xs[2], 0, 1), yn: clamp(xs[3], 0, 1), c1: fv };
  };
  // 回転方向の判定（安い試し回しで、輪郭が減る向き）
  E.signOf = function (prep, cand) {
    let bp = Infinity, bn = Infinity;
    for (const [model, As] of [['exp', [5, 15]], ['lin', [1.5, 4]]]) for (const A of As) {
      bp = Math.min(bp, E.objectiveC1(prep, { model, A, xn: cand.xn, yn: cand.yn, rn: cand.rn, k: 1 }));
      bn = Math.min(bn, E.objectiveC1(prep, { model, A: -A, xn: cand.xn, yn: cand.yn, rn: cand.rn, k: 1 }));
    }
    return bp <= bn ? 1 : -1;
  };

  // Worker でも同じ処理ができるよう、推定は「タスク」の列として表す。
  E.runTask = function (preps, task) {
    switch (task.kind) {
      case 'centers': return E.findCenters(preps.centers(), { K: task.K, region: task.region });
      case 'centersFit': return E.findCentersByFit(preps.get('f'), { K: task.K });
      case 'fit': { const prep = preps.get(task.level), sign = task.sign || E.signOf(prep, task.cand); return E.fitParametric(prep, task.cand, task.model, sign); }
      case 'free': return E.fitFree(preps.get(task.level), task.init);
      case 'refine': { const prep = preps.get(task.level), p = E.refineParams(prep, task.np, { wide: task.level === 'hi' }); return { p, cues: task.level === 'hi' ? null : E.cues(prep, p) }; }
      case 'tracePolish': return E.tracePolish(E.tracePrep(task.lum), task.np, task.kernel);
      default: throw new Error('unknown task ' + task.kind);
    }
  };
  E.makePreps = function (grays) {
    const cache = {}; let cp = null;
    return { get: lv => cache[lv] ||= E.prepare(grays[lv], { blur: lv === 'hi' ? E.HI_BLUR : E.EST_BLUR }), centers: () => cp ||= E.centerPrep(grays.c) };
  };
  E.EST_BLUR = 1.0; E.HI_BLUR = 0.7;
  E.ESTIMATE_LEVELS = { c: 256, lo: 192, mid: 320, f: 96, hi: 640 };
  E.localRunner = async function (grays) { const preps = E.makePreps(grays); return async tasks => tasks.map(t => E.runTask(preps, t)); };

  // 中心検出の候補数（輪郭の減り方・全体当てはめ）と、精密段階（痕跡の照合・なめらかさ詰め）にかける候補の数
  E.CAND = { texture: 4, fit: 2, precise: 3 };
  E.resizeImg = function (img, side) {
    const sc = Math.min(1, side / Math.max(img.w, img.h)), W = Math.max(2, Math.round(img.w * sc)), H = Math.max(2, Math.round(img.h * sc)), c = img.c, out = E.newImg(W, H, c);
    if (W === img.w && H === img.h) return img;
    for (let ch = 0; ch < c; ch++) { const g = new Float32Array(img.w * img.h); for (let i = 0; i < g.length; i++) g[i] = img.data[i * c + ch]; const r = resizeGray(g, img.w, img.h, W, H); for (let i = 0; i < W * H; i++) out.data[i * c + ch] = r[i]; }
    return out;
  };
  // opts: autoCenter, hint, scaled（アプリが縮小した画像＝痕跡は消えている）, recon（なめらかさ詰め用の復元。GPU を渡せる）,
  // shouldStop（「ここで止める」。各段の終わりで確認し、その時点の最良を返す）
  E.estimate = async function (img, { autoCenter = true, hint, scaled = false, recon, shouldStop } = {}, makeRunner = E.localRunner, onProgress = () => {}) {
    const L = E.ESTIMATE_LEVELS, [gc, glo, gmid, gf, ghi] = E.grayPyramid(img, [L.c, L.lo, L.mid, L.f, L.hi]);
    const run = await makeRunner({ c: gc, lo: glo, mid: gmid, f: gf, hi: ghi });
    const stop = () => !!(shouldStop && shouldStop());
    // 途中で止めた時: 当てはめ済みの候補をそのまま返す（3観点の根拠 cues はまだ無い）
    const early = list => ({ noSwirl: !list.length || list[0].c1 >= 1, situation: 'notrace', trace: null, cands: list.map(f => ({ p: E.toPixel(f, img.w, img.h), np: f, score: f.c1, cues: null })) });
    onProgress('centers');
    let centers;
    if (autoCenter) {
      // 2つの独立した検出器（局所の輪郭の減り方／低解像度での全体当てはめ）の候補を合わせる
      const [a, b] = await run([{ kind: 'centers', K: E.CAND.texture }, { kind: 'centersFit', K: E.CAND.fit }]);
      centers = a.slice();
      for (const c of b) if (centers.every(q => Math.hypot(q.xn - c.xn, q.yn - c.yn) > 0.05)) centers.push(c);
    } else [centers] = await run([{ kind: 'centers', K: 2, region: hint }]);
    if (!centers.length) centers = [{ xn: hint ? hint.xn : .5, yn: hint ? hint.yn : .5, rn: .3 }];
    onProgress('fit');
    const fits = await run(centers.flatMap(c => ['exp', 'quad', 'lin'].map(model => ({ kind: 'fit', level: 'lo', cand: c, model }))));
    fits.sort((a, b) => a.c1 - b.c1);
    if (stop()) return early(fits);
    onProgress('free');
    const [free] = await run([{ kind: 'free', level: 'lo', init: fits[0] }]);
    if (stop()) return early(fits);
    // 上位候補（中心が近いものは1つに）＋自由カーブを中解像度で詰めて多角的に評価
    const top = [];
    for (const f of fits) { if (top.filter(t => Math.hypot(t.xn - f.xn, t.yn - f.yn) < 0.05).length < 3) top.push(f); if (top.length >= 5) break; }
    onProgress('refine');
    const refined = await run([...top, free].map(np => ({ kind: 'refine', level: 'mid', np })));
    const ranked = E.rank(refined);
    // 最終詰め: 1位の候補だけを高解像度（長辺640px・ぼかし弱め）で詰める。細い線の多い画像で効く
    if (ranked[0] && !stop()) { onProgress('final'); const [fin] = await run([{ kind: 'refine', level: 'hi', np: ranked[0].p }]); ranked[0] = { ...ranked[0], p: fin.p }; }
    const best = ranked[0];
    // 渦だと言える根拠が弱い（輪郭がほとんど減らない）か、独立した手がかりと矛盾する（輪のつながりが悪化）なら「自信なし」
    const noSwirl = !best || best.cues.c1local > WEIGHTS.noSwirl || best.cues.c3 > WEIGHTS.c3veto;
    let cands = ranked.map(r => ({ p: E.toPixel(r.p, img.w, img.h), np: r.p, score: r.score, cues: r.cues })), trace = null, traceSkipped = scaled ? 'scaled' : null;
    // 精密段階（縮小されていない画像だけ）: 中心が 0.03 以上離れた上位候補ごとに、
    // ① そのまま痕跡で仕上げ → ② 有意でなければなめらかさ詰めを足場にしてもう一度。痕跡が有意になった候補だけ値を置き換える。
    if (!scaled && cands.length && !stop()) {
      const picks = [];
      for (const c of cands) { if (picks.every(q => Math.hypot(q.np.xn - c.np.xn, q.np.yn - c.np.yn) >= 0.03)) picks.push(c); if (picks.length >= E.CAND.precise) break; }
      const yw = E.resizeImg(img, E.SMOOTH.side), reconFn = recon || (async (yy, p, o) => E.reconstruct(yy, p, o));
      const jOf = async (np, region) => { const p = E.toPixel(np, yw.w, yw.h), r = await reconFn(yw, p, { iters: E.SMOOTH.iters, lambda: E.SMOOTH.lambda, huber: E.SMOOTH.huber }); return E.smoothJ(r.x, region); };
      const traceAt = async np => {
        const lum = E.lumaCrop(img, np);
        if (lum.cw * lum.ch > TRACE.maxCropPix) { traceSkipped = 'large'; return null; }
        const res = await run([1, 2, 3, 4].map(n => ({ kind: 'tracePolish', lum, np: E.scaleCurve(np, 1 / n) })));
        const hits = res.map((r, i) => ({ n: i + 1, np: E.scaleCurve(r.np, i + 1), F: r.F, z: r.z, kernel: 'bilinear' })).filter(h => h.z >= E.traceThr(h.n));
        if (!hits.length) return null;
        // 重ねがけの判定: n 倍したカーブでの J が最小のもの。J が開始点より 2% を超えて悪くなるものは採らない
        const region = E.smoothRegion([np, ...hits.map(h => h.np)], yw.w, yw.h), j0 = await jOf(np, region);
        let bestHit = null;
        for (const h of hits) { h.J = await jOf(h.np, region); if (h.J <= 1.02 * j0 && (!bestHit || h.J < bestHit.J)) bestHit = h; }
        return bestHit;
      };
      // 安い順に: まず全候補でそのまま痕跡の仕上げ。どれも有意でなければ、上位 E.SMOOTH.cands 個だけなめらかさ詰めを足場にもう一度
      for (const c of picks) {
        if (stop()) break;
        if (E.lumaCropSize(img, c.np) > TRACE.maxCropPix) { traceSkipped = 'large'; continue; }
        onProgress('trace');
        const tr = await traceAt(c.np);
        if (tr) c.trace = tr;
      }
      if (E.SMOOTH.enabled && !picks.some(c => c.trace)) for (const c of picks.slice(0, E.SMOOTH.cands)) {
        if (stop()) break;
        if (E.lumaCropSize(img, c.np) > TRACE.maxCropPix) continue; // 照合できない大きさなら足場も作らない
        onProgress('smooth');
        const sm = await E.smoothRefine(yw, c.np, { recon: reconFn, shouldStop: stop });
        if (stop()) break;
        onProgress('trace');
        const tr = await traceAt(sm);
        if (tr) { c.trace = tr; break; }
      }
      const traced = picks.filter(c => c.trace).sort((a, b) => b.trace.z - a.trace.z);
      if (traced.length) {
        const b = traced[0];
        trace = { z: b.trace.z, F: b.trace.F, kernel: b.trace.kernel, n: b.trace.n };
        cands = [{ ...b, np: b.trace.np, p: E.toPixel(b.trace.np, img.w, img.h), trace }, ...cands.filter(c => c !== b)];
      }
      for (const c of cands) delete c.trace;
      if (trace) cands[0].trace = trace;
    }
    return { noSwirl: trace ? false : noSwirl, situation: trace ? 'trace' : 'notrace', trace, traceSkipped: trace ? null : traceSkipped, cands };
  };

  // ===================== reconstruction (CPU) =====================
  // 渦の影響範囲（|a|·ρ > 0.05px）の外接矩形 + 8px
  E.reconRegion = function (p, w, h) {
    const ext = E.extent(p) + 8, k = p.k || 1;
    return { x0: Math.max(0, Math.floor(p.cx - ext)), y0: Math.max(0, Math.floor(p.cy - ext / k)), x1: Math.min(w, Math.ceil(p.cx + ext) + 1), y1: Math.min(h, Math.ceil(p.cy + ext / k) + 1) };
  };
  E.opA = (x, p, kernel, reg, out) => E.warp(x, p, 1, kernel, out, reg).img;   // 元画像 → 渦のかかった画像
  // 戻し演算子 = A の厳密な転置（散布）。強いねじれの所では逆写像で集める近似は転置から大きくずれ、反復が発散するため。
  E.opB = function (r, p, kernel, reg, out) {
    const { w, h, c, data } = r;
    out = out || E.newImg(w, h, c);
    const od = out.data, f = E.profile(p), k = p.k || 1, pcx = p.cx, pcy = p.cy;
    const x0 = reg ? reg.x0 : 0, y0 = reg ? reg.y0 : 0, x1 = reg ? reg.x1 : w, y1 = reg ? reg.y1 : h;
    if (reg) { od.set(data); for (let y = y0; y < y1; y++) od.fill(0, (y * w + x0) * c, (y * w + x1) * c); } else od.fill(0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dx = x - pcx, dy = (y - pcy) * k, a = f(Math.hypot(dx, dy)), cs = Math.cos(a), sn = Math.sin(a);
      const sx = pcx + cs * dx - sn * dy, sy = pcy + (sn * dx + cs * dy) / k, o = (y * w + x) * c;
      scatter(od, w, h, c, sx, sy, kernel, data, o);
    }
    return out;
  };
  // 前進写像で参照元が画像内に収まる出力画素（=データとして使える画素）
  E.validMask = function (p, w, h, kernel, reg) {
    const { valid } = E.warp(E.newImg(w, h, 1), p, 1, kernel, undefined, reg), m = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = valid[i];
    return m;
  };
  // 被覆率 c = B·m。元画像のその画素が、渦のかかった画像にどれだけ写っているか（0 なら完全に失われている）
  E.coverage = function (p, w, h, kernel = 'bilinear', reg) {
    reg = reg || E.reconRegion(p, w, h);
    const mi = { w, h, c: 1, data: E.validMask(p, w, h, kernel, reg) };
    return E.opB(mi, p, kernel, reg).data;
  };
  // 重み付きのプッシュプル補間。weight=1 の画素はそのまま、0 の画素は周囲からなめらかに埋める。
  E.pushPullFill = function (img, weight) {
    const { w, h, c } = img, levels = [];
    let W = w, H = h, val = new Float32Array(w * h * c), wt = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) { const a = Math.min(1, Math.max(0, weight[i])); wt[i] = a; for (let k = 0; k < c; k++) val[i * c + k] = img.data[i * c + k] * a; }
    levels.push({ W, H, val, wt });
    while (W > 1 || H > 1) {
      const W2 = Math.max(1, Math.ceil(W / 2)), H2 = Math.max(1, Math.ceil(H / 2)), v2 = new Float32Array(W2 * H2 * c), w2 = new Float32Array(W2 * H2);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x, o = (y >> 1) * W2 + (x >> 1); w2[o] += wt[i]; for (let k = 0; k < c; k++) v2[o * c + k] += val[i * c + k]; }
      for (let i = 0; i < W2 * H2; i++) { const s = w2[i]; if (s > 0) { for (let k = 0; k < c; k++) v2[i * c + k] /= s; w2[i] = Math.min(1, s); for (let k = 0; k < c; k++) v2[i * c + k] *= w2[i]; } }
      W = W2; H = H2; val = v2; wt = w2; levels.push({ W, H, val, wt });
    }
    // 上から順に、重みの足りない分を粗い段で補う
    let up = null;
    for (let l = levels.length - 1; l >= 0; l--) {
      const L = levels[l], out = new Float32Array(L.W * L.H * c);
      for (let y = 0; y < L.H; y++) for (let x = 0; x < L.W; x++) {
        const i = y * L.W + x, a = L.wt[i];
        for (let k = 0; k < c; k++) {
          const coarse = up ? up.v[((y >> 1) * up.W + (x >> 1)) * c + k] : 0;
          out[i * c + k] = L.val[i * c + k] + (1 - a) * coarse; // val は a 倍済み
        }
      }
      up = { v: out, W: L.W };
    }
    return { w, h, c, data: up.v };
  };
  // GPU 用: opB（散布）を「集める」形に並べ替えた表。作業枠 wb の各画素 q へ寄与する (p, 重み) の一覧を
  // p の昇順で持つ（CPU の散布と同じ足し算の順序になる）。浮動小数の加算ブレンドが無い端末（iPhone）でも厳密な転置が使える。
  E.adjointTable = function (p, w, h, kernel, reg, wb) {
    const f = E.profile(p), k = p.k || 1, W = wb.x1 - wb.x0, H = wb.y1 - wb.y0, n = W * H;
    // 2回走査（1回目で数え、2回目で詰める）。大きな範囲でも一時配列を作らず型付き配列だけで済ませる
    const start = new Int32Array(n + 1);
    let idx = null, wt = null, fill = null;
    const put = (qx, qy, v, pl) => {
      if (v === 0 || qx < wb.x0 || qy < wb.y0 || qx >= wb.x1 || qy >= wb.y1) return;
      const q = (qy - wb.y0) * W + qx - wb.x0;
      if (!idx) start[q + 1]++; else { const d = fill[q]++; idx[d] = pl; wt[d] = v; }
    };
    const sweep = () => {
      for (let y = reg.y0; y < reg.y1; y++) for (let x = reg.x0; x < reg.x1; x++) {
        const dx = x - p.cx, dy = (y - p.cy) * k, a = f(Math.hypot(dx, dy)), cs = Math.cos(a), sn = Math.sin(a);
        const sx = p.cx + cs * dx - sn * dy, sy = p.cy + (sn * dx + cs * dy) / k, pl = (y - wb.y0) * W + x - wb.x0;
        if (kernel === 'bicubic') {
          const x1 = Math.floor(sx), y1 = Math.floor(sy); keys(sx - x1, kw); keys(sy - y1, kv);
          for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) put(Math.min(w - 1, Math.max(0, x1 - 1 + i)), Math.min(h - 1, Math.max(0, y1 - 1 + j)), kv[j] * kw[i], pl);
        } else {
          const cx = Math.min(Math.max(sx, 0), w - 1), cy = Math.min(Math.max(sy, 0), h - 1), x0 = Math.min(w - 2, Math.floor(cx)), y0 = Math.min(h - 2, Math.floor(cy)), fx = cx - x0, fy = cy - y0;
          put(x0, y0, (1 - fx) * (1 - fy), pl); put(x0 + 1, y0, fx * (1 - fy), pl); put(x0, y0 + 1, (1 - fx) * fy, pl); put(x0 + 1, y0 + 1, fx * fy, pl);
        }
      }
    };
    sweep();
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    idx = new Float32Array(start[n]); wt = new Float32Array(start[n]); fill = start.slice(0, n);
    sweep();
    return { start, idx, wt, taps: kernel === 'bicubic' ? 16 : 4 };
  };
  // 加速の係数列（CPU と GPU で同じものを使う）
  E.fistaBetas = function (n) { const b = []; let t = 1; for (let i = 0; i < n; i++) { const tN = (1 + Math.sqrt(1 + 4 * t * t)) / 2; b.push((t - 1) / tN); t = tN; } return b; };
  // Huber-TV の勾配（各チャネル独立、reg 内だけ）
  function tvGrad(x, delta, reg, out) {
    const { w, c, data } = x, { x0, y0, x1, y1 } = reg, bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const px = new Float32Array(bw * bh * c), py = new Float32Array(bw * bh * c), hh = x.h;
    for (let y = Math.max(0, y0 - 1); y < y1; y++) for (let xx = Math.max(0, x0 - 1); xx < x1; xx++) {
      const i = y * w + xx, q = ((y - y0 + 1) * bw + xx - x0 + 1) * c;
      for (let k = 0; k < c; k++) {
        const v = data[i * c + k], dx = xx + 1 < w ? data[(i + 1) * c + k] - v : 0, dy = y + 1 < hh ? data[(i + w) * c + k] - v : 0;
        const n = Math.max(delta, Math.hypot(dx, dy));
        if (q >= 0) { px[q + k] = dx / n; py[q + k] = dy / n; }
      }
    }
    for (let y = y0; y < y1; y++) for (let xx = x0; xx < x1; xx++) {
      const q = ((y - y0 + 1) * bw + xx - x0 + 1) * c, ql = q - c, qu = q - bw * c, o = (y * w + xx) * c;
      for (let k = 0; k < c; k++) out[o + k] = -(px[q + k] - px[ql + k] + py[q + k] - py[qu + k]);
    }
    return out;
  }
  // 掃引（bench/sweep_recon.mjs、調整用写真16行・正解パラメータ）: 縮小なしは λ=0.5/δ=8/120回 が既定(1/4/60)比 +1.00dB だが
  // 縮小ありでは −0.41dB。λ=2 は逆（縮小あり +0.36、なし −0.5〜−1.0）。痕跡が有意＝縮小されていない画像と分かった時だけ
  // λ=0.5 を使い、それ以外は両方で損しない 1/8/120（なし +0.27、あり +0.04）。双3次で戻すのは、双線形で作った画像で −1.1dB。
  E.RECON = { iters: 120, lambda: 1, huber: 8, jStart: 20, jEvery: 10 };
  E.RECON_BY_SITUATION = { trace: { lambda: 0.5, huber: 8, iters: 120 } };
  // JPEG の品質ごと（品質の階段の掃引、台帳 Task 2）: 高精度復元は渦をかけた時の補間のぼけを戻す計算なので、
  // JPEG の量子化ノイズも持ち上げる。品質が低いほど正則化を強める。q≥90 は既定のまま（痕跡ありの λ0.5 もそのまま）。
  // 実測（既定 λ1 比）: q75 λ2 +0.12〜+0.23、q50 λ3 +0.25〜+0.50、q20 λ4 +0.43〜+0.74 dB。q≤85 で λ0.5 は −0.26〜−0.72。
  E.RECON_BY_JPEG = [{ maxQ: 34, lambda: 4 }, { maxQ: 69, lambda: 3 }, { maxQ: 89, lambda: 2 }];
  E.reconOpts = (situation, jpegProfile) => {
    const j = jpegProfile && jpegProfile.usable ? E.RECON_BY_JPEG.find(t => jpegProfile.quality <= t.maxQ) : null;
    if (j) return { lambda: j.lambda, huber: 8, iters: 120 };
    return { ...(E.RECON_BY_SITUATION[situation] || {}) };
  };
  // 反復の準備（CPU/GPU 共通）: データとして使える画素 m、被覆率 cov、初期値 x（単純な逆変換＋穴埋め）、刻み tau
  E.reconInit = function (y, p, opts = {}) {
    const { kernel = 'bilinear', lambda = E.RECON.lambda, huber = E.RECON.huber } = opts;
    const { w, h, c } = y, reg = E.reconRegion(p, w, h), { x0, y0, x1, y1 } = reg;
    const m = E.validMask(p, w, h, kernel, reg), cov = E.opB({ w, h, c: 1, data: m }, p, kernel, reg).data;
    const x = E.warp(y, p, -1, kernel, undefined, reg).img;
    const wt = new Float32Array(w * h).fill(1);
    let holes = false;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = yy * w + xx, cv = cov[i]; if (cv < 0.5) { wt[i] = cv < 0.1 ? 0 : cv; holes = true; } }
    if (holes) { const f = E.pushPullFill(x, wt); for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = yy * w + xx; if (wt[i] < 1) for (let k = 0; k < c; k++) x.data[i * c + k] = f.data[i * c + k]; } }
    let covMax = 1; for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) covMax = Math.max(covMax, cov[yy * w + xx]);
    return { reg, m, cov, x, tau: 1 / (covMax + 8 * lambda / huber) };
  };
  E.reconstruct = function (y, p, opts = {}) {
    const { kernel = 'bilinear', iters = E.RECON.iters, lambda = E.RECON.lambda, huber = E.RECON.huber, jpeg, onProgress } = opts;
    const { w, h, c } = y, { reg, m, cov, x, tau } = E.reconInit(y, p, opts), { x0, y0, x1, y1 } = reg;
    let z = E.cloneImg(x), yEff = y; const betas = E.fistaBetas(iters);
    const Az = E.newImg(w, h, c), r = E.newImg(w, h, c), g = E.newImg(w, h, c), tv = new Float32Array(w * h * c), xNew = E.cloneImg(x);
    for (let it = 0; it < iters; it++) {
      E.opA(z, p, kernel, reg, Az);
      if (jpeg && it >= E.RECON.jStart && (it - E.RECON.jStart) % E.RECON.jEvery === 0 && E.jpegProject) yEff = E.jpegProject(Az, y, jpeg.info, jpeg.offset, reg);
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = yy * w + xx, mm = m[i]; for (let k = 0; k < c; k++) r.data[i * c + k] = mm * (Az.data[i * c + k] - yEff.data[i * c + k]); }
      E.opB(r, p, kernel, reg, g);
      tvGrad(z, huber, reg, tv);
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const o = (yy * w + xx) * c; for (let k = 0; k < c; k++) xNew.data[o + k] = Math.min(255, Math.max(0, z.data[o + k] - tau * (g.data[o + k] + lambda * tv[o + k]))); }
      const beta = betas[it];
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const o = (yy * w + xx) * c; for (let k = 0; k < c; k++) { const v = xNew.data[o + k]; z.data[o + k] = v + beta * (v - x.data[o + k]); x.data[o + k] = v; } }
      if (onProgress) onProgress((it + 1) / iters);
    }
    return { x, coverage: cov, reg };
  };

  // ===================== smoothness criterion（復元のなめらかさ） =====================
  // J = 固定した矩形 region 内の Σ hTV(x̂)（Huber-TV の画素ごとの値の合計、全チャネル）。x̂ は高精度復元（region 外の画素は
  // 入力のまま）。比べる候補どうしで region を共通にする（なめらかさ詰めでは開始点の範囲を広げた矩形、候補の選び直しでは
  // 全候補の範囲を合わせた矩形）。設計書の「同じ中身どうしの比」は実測で強さを弱い側へ寄せたため採らなかった（台帳 Task 4）。
  // adopt: 'trace' = なめらかさ詰めの結果は、続く痕跡の仕上げで有意になった時だけ採用する（ゲート計測で縮小画像では悪化したため、台帳 Task 4）
  // なめらかさ詰めは単独では採用しない（ゲート不合格、台帳 Task 4）。痕跡の仕上げの足場としてだけ、上位 cands 個の候補に使う。
  // 実測: ベンチで正しく痕跡まで届いた行は、この足場を経由したもの（直接の仕上げでは届かなかった、台帳 Final）。
  E.SMOOTH = { enabled: true, cands: 1, iters: 20, side: 768, maxEvals: 40, lambda: 1, huber: 4 }; // λ・δ はゲート計測時の値に固定
  E.smoothJ = function (x, region) {
    const { w, h, c, data: d } = x, delta = E.SMOOTH.huber;
    let s = 0;
    for (let yy = region.y0; yy < region.y1; yy++) for (let xx = region.x0; xx < region.x1; xx++) {
      const i = yy * w + xx;
      for (let ch = 0; ch < c; ch++) { const v = d[i * c + ch], t = Math.hypot(xx + 1 < w ? d[(i + 1) * c + ch] - v : 0, yy + 1 < h ? d[(i + w) * c + ch] - v : 0); s += t < delta ? t * t / (2 * delta) : t - delta / 2; }
    }
    return s;
  };
  // 比べる範囲: 渦の影響範囲を強さ 15%・半径 10% 広げた場合の矩形（複数の候補なら合併）
  E.smoothRegion = function (nps, w, h) {
    const rs = nps.map(np => E.reconRegion(E.toPixel(E.scaleCurve(np, 1.15, 1.1), w, h), w, h));
    return { x0: Math.min(...rs.map(r => r.x0)), y0: Math.min(...rs.map(r => r.y0)), x1: Math.max(...rs.map(r => r.x1)), y1: Math.max(...rs.map(r => r.y1)) };
  };
  async function asyncPatternSearch(x, fx, steps, mins, f, maxEval, shouldStop) {
    let n = 0; steps = steps.slice();
    while (n < maxEval && steps.some((s, i) => s > mins[i])) {
      if (shouldStop && shouldStop()) break;
      let improved = false;
      for (let i = 0; i < x.length && n < maxEval; i++) {
        if (steps[i] <= mins[i]) continue;
        for (const d of [1, -1]) { if (shouldStop && shouldStop()) return [x, fx]; const t = x.slice(); t[i] += d * steps[i]; const v = await f(t); n++; if (v < fx) { x = t; fx = v; improved = true; break; } }
      }
      if (!improved) steps = steps.map(s => s / 2);
    }
    return [x, fx];
  }
  // なめらかさ詰め: 強さ×{0.9..1.1}×半径×{0.94,1,1.06} の 15 点から始め、(log強さ, log半径, 中心x, 中心y) のパターン探索
  // （刻み 2%・1.5%・0.5px → 0.5%・0.4%・0.25px、上限 maxEvals 回）。recon(y,p,{iters}) → {x, reg} は差し替え可能（GPU）。
  E.smoothRefine = async function (y, np, { recon, iters = E.SMOOTH.iters, maxEvals = E.SMOOTH.maxEvals, shouldStop } = {}) {
    recon = recon || (async (yy, p, o) => E.reconstruct(yy, p, o));
    const ux = 1 / (y.w - 1), uy = 1 / (y.h - 1), cache = new Map(), region = E.smoothRegion([np], y.w, y.h);
    const at = t => E.scaleCurve(np, Math.exp(t[0]), Math.exp(t[1]), t[2] * ux, t[3] * uy);
    const J = async t => {
      const key = t.map(v => v.toFixed(5)).join(',');
      if (cache.has(key)) return cache.get(key);
      if (shouldStop && shouldStop()) return Infinity; // 止める指示は復元1回ごとに確かめる
      const q = at(t); if (q.rn < 0.02 || q.rn > 1.5) return Infinity;
      const p = E.toPixel(q, y.w, y.h), r = await recon(y, p, { iters, lambda: E.SMOOTH.lambda, huber: E.SMOOTH.huber }), v = E.smoothJ(r.x, region);
      cache.set(key, v); return v;
    };
    let best = [0, 0, 0, 0], bv = await J(best);
    for (const sa of [0.9, 0.95, 1, 1.05, 1.1]) for (const sr of [0.94, 1, 1.06]) {
      if (shouldStop && shouldStop()) break;
      const t = [Math.log(sa), Math.log(sr), 0, 0], v = await J(t); if (v < bv) { bv = v; best = t; }
    }
    const [xs, fv] = await asyncPatternSearch(best, bv, [Math.log(1.02), Math.log(1.015), 0.5, 0.5], [0.005, 0.004, 0.25, 0.25], J, maxEvals, shouldStop);
    return { ...at(xs), J: fv };
  };

  // ===================== interpolation trace（加工時の補間の痕跡） =====================
  // 渦をかけた時、出力画素 p は元画像の (tx,ty)=mapPoint(θ,p,+1) を補間して作られる。補間は端数 f に応じて
  // 最も細かい模様（ナイキスト成分）を H_K(f) 倍に弱めるので、p の高周波量 e(p) は H_K(fx)²·H_K(fy)² に比例して揺れる。
  // 画素ごとには弱い手がかりだが、渦の範囲全体の相関を取ると、θ が正解の時だけ有意に正になる。
  // useNorm/pred/zThr は調整用写真（astronaut・coffee、208 行）の正解パラメータでの z で決めた（台帳 Task 2 参照）。
  // zThr は探索で最大化した後の z に対する閾値: 縮小画像・渦のない写真に n=1..4 の仕上げをかけた最大の z が 6.5 以上になったのは 66 件中 1 件。
  // 最終レビュー後に 1枚あたりの誤検出を抑えるため引き上げた: n=1 は 7.6（帰無 66 試行の最大 7.52 より上）、
  // 重ねがけ（n≥2）は仮説が増えて誤検出しやすく事前にも稀なので 10（ベンチで単発の双3次画像が n=2・z=8.0 と誤判定された）。
  // maxCropPix: 照合範囲がこれより広い画像（縮小されない大きな写真の大きな渦）は時間とメモリのため照合しない。
  const TRACE = { zThr: 7.6, zThrStack: 10, useNorm: true, pred: 'band', lut: 1024, minPix: 2000, maxCropPix: 1.5e6 };
  E.traceThr = n => n > 1 ? TRACE.zThrStack : TRACE.zThr;
  E.TRACE = TRACE;
  function beta3(x) { x = Math.abs(x); if (x < 1) return 2 / 3 - x * x + x * x * x / 2; if (x < 2) { const t = 2 - x; return t * t * t / 6; } return 0; }
  // ナイキスト成分の保持率 Σ_k w_k(f)(−1)^k（Bスプラインは補間型に換算するため Σ_k β3(k)(−1)^k = 1/3 で割る）
  E.HK = function (kernel, f) {
    if (kernel === 'bicubic') { const o = [0, 0, 0, 0]; keys(f, o); return -o[0] + o[1] - o[2] + o[3]; }
    if (kernel === 'bspline') { let s = 0; for (let k = -1; k <= 2; k++) s += beta3(f - k) * (k & 1 ? -1 : 1); return s * 3; }
    return 1 - 2 * f;
  };
  const hk2 = {};
  function hk2Lut(kernel) {
    if (hk2[kernel]) return hk2[kernel];
    const n = TRACE.lut, t = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) { const v = E.HK(kernel, i / n); t[i] = v * v; }
    return (hk2[kernel] = t);
  }
  // 帯域版の予測: 2次元ラプラシアンの通過帯域（白色の模様を仮定）での、補間による高周波量の残り方 (fx,fy) の表。
  // ナイキストだけを見る H² の積より、ラプラシアンが実際に拾う帯域の重みを正しく反映する。
  const NF2 = 32, band2 = {};
  function bandLut(kernel) {
    if (band2[kernel]) return band2[kernel];
    const NW = 24, t = new Float64Array((NF2 + 1) * (NF2 + 1)), ws = Array.from({ length: NW }, (_, i) => (i + 0.5) / NW * Math.PI), o = [0, 0, 0, 0];
    const resp = (w, f) => {
      let re = 0, im = 0;
      if (kernel === 'bicubic') { keys(f, o); for (let k = -1; k <= 2; k++) { re += o[k + 1] * Math.cos(w * k); im -= o[k + 1] * Math.sin(w * k); } }
      else { re = 1 - f + f * Math.cos(w); im = -f * Math.sin(w); }
      return re * re + im * im;
    };
    const R = ws.map(w => Array.from({ length: NF2 + 1 }, (_, j) => resp(w, j / NF2)));
    for (let a = 0; a < NW; a++) for (let b = 0; b < NW; b++) {
      const L = 4 - 2 * Math.cos(ws[a]) - 2 * Math.cos(ws[b]), W = L * L;
      for (let i = 0; i <= NF2; i++) for (let j = 0; j <= NF2; j++) t[i * (NF2 + 1) + j] += W * R[a][i] * R[b][j];
    }
    return (band2[kernel] = t);
  }
  // 痕跡の照合に使う範囲の輝度（0〜255）を切り出す。大きな画像でも渦の影響範囲（強さ・半径 5% 増し＋4px）だけを持つ。
  E.lumaCropSize = function (img, np) { const r = E.reconRegion(E.toPixel(E.scaleCurve(np, 1.05, 1.05), img.w, img.h), img.w, img.h); return (Math.min(img.w, r.x1 + 4) - Math.max(0, r.x0 - 4)) * (Math.min(img.h, r.y1 + 4) - Math.max(0, r.y0 - 4)); };
  E.lumaCrop = function (img, np) {
    const { w, h, c, data } = img, r = E.reconRegion(E.toPixel(E.scaleCurve(np, 1.05, 1.05), w, h), w, h);
    const x0 = Math.max(0, r.x0 - 4), y0 = Math.max(0, r.y0 - 4), x1 = Math.min(w, r.x1 + 4), y1 = Math.min(h, r.y1 + 4), cw = x1 - x0, ch = y1 - y0, L = new Float32Array(Math.max(0, cw * ch));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * w + x, o = (y - y0) * cw + x - x0; L[o] = c === 1 ? data[i] : 0.299 * data[i * c] + 0.587 * data[i * c + 1] + 0.114 * data[i * c + 2]; }
    return { lum: true, w, h, x0, y0, cw, ch, data: L };
  };
  // 高周波量 e(p) = (4L − 上下左右)² と、9×9 の局所平均で割った e_n。src は画像か lumaCrop の結果。
  E.tracePrep = function (src, scale = 1) {
    let full = src;
    if (!src.lum) { const { w, h, c, data } = src, L = new Float32Array(w * h); for (let i = 0; i < w * h; i++) L[i] = c === 1 ? data[i] : 0.299 * data[i * c] + 0.587 * data[i * c + 1] + 0.114 * data[i * c + 2]; full = { w, h, x0: 0, y0: 0, cw: w, ch: h, data: L }; }
    const { w, h, x0: ox, y0: oy, cw, ch, data: L } = full, n = cw * ch, e = new Float32Array(n), en = new Float32Array(n);
    for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) { const i = y * cw + x, v = 4 * L[i] - L[i - 1] - L[i + 1] - L[i - cw] - L[i + cw]; e[i] = v * v; }
    const I = new Float64Array((cw + 1) * (ch + 1));
    for (let y = 0; y < ch; y++) { let rs = 0; for (let x = 0; x < cw; x++) { rs += e[y * cw + x]; I[(y + 1) * (cw + 1) + x + 1] = I[y * (cw + 1) + x + 1] + rs; } }
    for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
      const a0 = Math.max(0, x - 4), a1 = Math.min(cw, x + 5), b0 = Math.max(0, y - 4), b1 = Math.min(ch, y + 5);
      const m = (I[b1 * (cw + 1) + a1] - I[b0 * (cw + 1) + a1] - I[b1 * (cw + 1) + a0] + I[b0 * (cw + 1) + a0]) / ((a1 - a0) * (b1 - b0));
      en[y * cw + x] = e[y * cw + x] / (m + 1);
    }
    return { w, h, ox, oy, cw, ch, e, en, scale };
  };
  // 痕跡スコア F(θ): 渦の影響範囲（|a|·ρ ≥ 0.5px、extent まで）での e と予測 H²·H² の相関
  E.traceScore = function (ctx, np, kernel = 'bilinear', dmax = Infinity, rmin = 0) {
    const { w, h, ox, oy, cw, ch } = ctx, e = TRACE.useNorm ? ctx.en : ctx.e, band = TRACE.pred === 'band', lut = band ? bandLut(kernel) : hk2Lut(kernel), N = band ? NF2 : TRACE.lut;
    const p = E.toPixel(np, w, h), f = E.profile(p), k = p.k || 1, ext = E.extent(p), cx = p.cx, cy = p.cy;
    const x0 = Math.max(ox + 1, Math.floor(cx - ext)), x1 = Math.min(ox + cw - 1, Math.ceil(cx + ext) + 1), y0 = Math.max(oy + 1, Math.floor(cy - ext / k)), y1 = Math.min(oy + ch - 1, Math.ceil(cy + ext / k) + 1);
    let n = 0, se = 0, sp = 0, see = 0, spp = 0, sep = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const dx = x - cx, dy = (y - cy) * k, rho = Math.hypot(dx, dy);
      if (rho > ext || rho < rmin) continue;
      const a = f(rho);
      const disp = Math.abs(a) * rho;
      if (disp < 0.5 || disp > dmax) continue;
      const cs = Math.cos(a), sn = Math.sin(a), sx = cx + cs * dx - sn * dy, sy = cy + (sn * dx + cs * dy) / k;
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) continue;
      const fx = (sx - Math.floor(sx)) * N, fy = (sy - Math.floor(sy)) * N, ix = Math.min(N - 1, fx | 0), iy = Math.min(N - 1, fy | 0), ux = fx - ix, uy = fy - iy;
      let pr;
      if (band) { const r0 = ix * (N + 1) + iy, r1 = r0 + N + 1; pr = (lut[r0] * (1 - ux) + lut[r1] * ux) * (1 - uy) + (lut[r0 + 1] * (1 - ux) + lut[r1 + 1] * ux) * uy; }
      else pr = (lut[ix] + (lut[ix + 1] - lut[ix]) * ux) * (lut[iy] + (lut[iy + 1] - lut[iy]) * uy);
      const v = e[(y - oy) * cw + x - ox];
      n++; se += v; sp += pr; see += v * v; spp += pr * pr; sep += v * pr;
    }
    if (n < TRACE.minPix) return NaN; // 画素が少なすぎると相関が当てにならない
    const cov = sep / n - (se / n) * (sp / n), ve = see / n - (se / n) ** 2, vp = spp / n - (sp / n) ** 2;
    return ve > 0 && vp > 0 ? cov / Math.sqrt(ve * vp) : 0;
  };
  const median = a => { const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  // 有意性: 中心を ±1.5〜3px ずらした 24 点（針の外＝痕跡と合っていない時）を帰無分布として z を出す
  E.traceZ = function (ctx, np, kernel = 'bilinear') {
    const F = E.traceScore(ctx, np, kernel), nul = [];
    for (const r of [1.5, 2.25, 3]) for (let i = 0; i < 8; i++) {
      const t = i * Math.PI / 4 + (r === 2.25 ? Math.PI / 8 : 0);
      nul.push(E.traceScore(ctx, { ...np, xn: np.xn + r * Math.cos(t) / (ctx.w - 1), yn: np.yn + r * Math.sin(t) / (ctx.h - 1) }, kernel));
    }
    const ok = nul.filter(v => !Number.isNaN(v));
    if (Number.isNaN(F) || ok.length < 12) return { F: 0, z: 0 };
    const md = median(ok), mad = median(ok.map(v => Math.abs(v - md)));
    return { F, z: (F - md) / (1.4826 * mad + 2e-4) };
  };
  // 回転カーブ全体を s 倍（自由カーブは節点ごと）、半径を r 倍、中心を (dx,dy) 画素ずらした NParams
  E.scaleCurve = function (np, s, r = 1, dxn = 0, dyn = 0) {
    const o = { ...np, A: np.A * s, rn: np.rn * r, xn: np.xn + dxn, yn: np.yn + dyn };
    if (np.knots) o.knots = Float64Array.from(np.knots, v => v * s);
    return o;
  };
  // 回転による最大変位 max |a(ρ)|·ρ（px）
  E.maxDisp = function (np, w, h) { const p = E.toPixel(np, w, h), ext = E.extent(p); let m = 0; for (let i = 1; i <= 200; i++) { const r = ext * i / 200; m = Math.max(m, Math.abs(E.angleAt(p, r)) * r); } return m; };
  // 針の仕上げ: 強さ ±3%・半径 ±3%・中心 ±0.75px の範囲で F を最大化（上限 150 回）。z は終点だけで計算する。
  // 針の幅は参照元の位置で 0.25px 程度（強い渦では強さ 0.1% 程度）と細い。照合に使う画素を変位 D 以下に絞った段から
  // 始めて広げ（16 → 64 → 全部）、強さ・半径の刻みは「その段の最大変位で 0.5px」から 1/8 まで細かくする。
  // 実測の捕捉範囲（台帳 Task 3）: 強さは最大変位で 1〜4px 分、中心は 0.25〜0.75px。参照元の変位で見て、
  // それより遠い開始点からは届かない。
  E.tracePolish = function (ctx, np, kernel = 'bilinear', { maxEval = 150, Ds = [16, 64, Infinity] } = {}) {
    const ux = 1 / (ctx.w - 1), uy = 1 / (ctx.h - 1), lim = Math.log(1.03), md = E.maxDisp(np, ctx.w, ctx.h);
    let t = [0, 0, 0, 0];
    const at = v => E.scaleCurve(np, Math.exp(v[0]), Math.exp(v[1]), v[2] * ux, v[3] * uy);
    for (const [si, D] of Ds.entries()) {
      const Dm = Math.max(1, Math.min(D, md)), sa = Math.min(0.01, 0.5 / Dm), st = [sa, sa, 0.25, 0.25];
      const f = v => { if (Math.abs(v[0]) > lim || Math.abs(v[1]) > lim || Math.abs(v[2]) > 0.75 || Math.abs(v[3]) > 0.75) return Infinity; const F = E.traceScore(ctx, at(v), kernel, D); return Number.isNaN(F) ? Infinity : -F; };
      [t] = patternSearch(t, f(t), st, st.map(v => v / 8), f, Math.floor(maxEval / Ds.length) + (si === Ds.length - 1 ? maxEval % Ds.length : 0));
    }
    const out = at(t), { F, z } = E.traceZ(ctx, out, kernel);
    return { np: out, F, z };
  };
  // 痕跡による仕上げと重ねがけの判定。開始点を np/n（n=1..4）にして仕上げ、z ≥ zThr になった n のうち、
  // jOf（n 倍のカーブでの復元のなめらかさ J）が最小のものを採用する。jOf が無ければ z 最大。
  // jOf があるときは J(n·仕上げ) ≤ 1.02·J(np) を満たさない n は捨てる（設定の違う重ねがけで最後の1回分だけ合った場合など）。
  E.traceRefine = async function (ctx, np, jOf, { kernel = 'bilinear', shouldStop } = {}) {
    const hits = [];
    for (let n = 1; n <= 4; n++) {
      if (shouldStop && shouldStop()) break;
      const r = E.tracePolish(ctx, E.scaleCurve(np, 1 / n), kernel);
      if (r.z >= E.traceThr(n)) hits.push({ n, np: E.scaleCurve(r.np, n), F: r.F, z: r.z, kernel });
    }
    if (!hits.length) return null;
    if (!jOf) return hits.sort((a, b) => b.z - a.z)[0];
    const j0 = await jOf(np);
    let best = null;
    for (const h of hits) { h.J = await jOf(h.np); if (h.J <= 1.02 * j0 && (!best || h.J < best.J)) best = h; }
    return best;
  };

  // ===================== JPEG =====================
  const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
  const STD_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
  // JPEG のヘッダーから量子化表・サンプリング・EXIF の向きを読む（画素の復号はしない）
  E.parseJpeg = function (b) {
    if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    const tables = {}, info = { orientation: 1 };
    let i = 2, comps = null;
    const u16 = j => (b[j] << 8) | b[j + 1];
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const mk = b[i + 1];
      if (mk === 0xff) { i++; continue; }
      if (mk === 0xd8 || (mk >= 0xd0 && mk <= 0xd7) || mk === 0x01) { i += 2; continue; }
      if (mk === 0xd9 || mk === 0xda) break;
      const len = u16(i + 2), s = i + 4, e = i + 2 + len;
      if (e > b.length) break;
      if (mk === 0xdb) {
        let j = s;
        while (j < e) {
          const pq = b[j] >> 4, tq = b[j] & 15, q = new Int32Array(64); j++;
          for (let k = 0; k < 64; k++) { q[ZZ[k]] = pq ? u16(j + 2 * k) : b[j + k]; }
          j += pq ? 128 : 64; tables[tq] = q;
        }
      } else if (mk >= 0xc0 && mk <= 0xc2) {
        info.height = u16(s + 1); info.width = u16(s + 3);
        const n = b[s + 5]; comps = [];
        for (let k = 0; k < n; k++) { const o = s + 6 + 3 * k; comps.push({ id: b[o], H: b[o + 1] >> 4, V: b[o + 1] & 15, tq: b[o + 2] }); }
      } else if (mk === 0xe1 && b[s] === 0x45 && b[s + 1] === 0x78 && b[s + 2] === 0x69 && b[s + 3] === 0x66) {
        const t = s + 6, le = b[t] === 0x49;
        const r16 = j => le ? b[j] | (b[j + 1] << 8) : u16(j), r32 = j => le ? (b[j] | (b[j + 1] << 8) | (b[j + 2] << 16)) + b[j + 3] * 16777216 : b[j] * 16777216 + ((b[j + 1] << 16) | (b[j + 2] << 8) | b[j + 3]);
        const ifd = t + r32(t + 4), n = r16(ifd);
        for (let k = 0; k < n; k++) { const en = ifd + 2 + 12 * k; if (en + 12 > e) break; if (r16(en) === 0x0112) info.orientation = r16(en + 8); }
      }
      i = e;
    }
    if (!comps || !tables[comps[0].tq]) return null;
    info.qLuma = tables[comps[0].tq];
    info.qChroma = comps[1] && tables[comps[1].tq] ? tables[comps[1].tq] : null;
    if (comps.length === 1) info.sampling = 'gray';
    else { const y = comps[0], c = comps[1]; info.sampling = y.H === c.H && y.V === c.V ? '4:4:4' : y.H === 2 * c.H && y.V === 2 * c.V ? '4:2:0' : y.H === 2 * c.H && y.V === c.V ? '4:2:2' : 'other'; }
    const S = Array.from(info.qLuma, (q, k) => q * 100 / STD_LUMA[k]).sort((a, b) => a - b)[32];
    info.quality = Math.round(S <= 100 ? (200 - S) / 2 : 5000 / S);
    return info;
  };
  E.jpegUsable = function (info, img, scaled) {
    if (!info) return { ok: false, reason: 'JPEGではないため' };
    if (scaled) return { ok: false, reason: '大きな画像を縮小して処理しているため' };
    if (info.orientation !== 1) return { ok: false, reason: '写真の向き（EXIF）が回転されているため' };
    if (info.width !== img.w || info.height !== img.h) return { ok: false, reason: '画像の大きさがJPEGの記録と一致しないため' };
    return { ok: true };
  };
  // 8×8 DCT（JPEG と同じ正規化）
  const DC = new Float64Array(64);
  for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) DC[u * 8 + x] = (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos((2 * x + 1) * u * Math.PI / 16);
  const tmp64 = new Float64Array(64);
  E.dct8x8 = function (src, dst) {
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += DC[u * 8 + x] * src[y * 8 + x]; tmp64[y * 8 + u] = s; }
    for (let v = 0; v < 8; v++) for (let u = 0; u < 8; u++) { let s = 0; for (let y = 0; y < 8; y++) s += DC[v * 8 + y] * tmp64[y * 8 + u]; dst[v * 8 + u] = s; }
  };
  E.idct8x8 = function (src, dst) {
    for (let v = 0; v < 8; v++) for (let x = 0; x < 8; x++) { let s = 0; for (let u = 0; u < 8; u++) s += DC[u * 8 + x] * src[v * 8 + u]; tmp64[v * 8 + x] = s; }
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { let s = 0; for (let v = 0; v < 8; v++) s += DC[v * 8 + y] * tmp64[v * 8 + x]; dst[y * 8 + x] = s; }
  };
  const lumaAt = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  // 8×8 の格子のずれ（左上を何画素切り取られたか）をブロック境界の段差から推定
  E.gridOffset = function (img) {
    const { w, h, c, data } = img, Y = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) Y[i] = c === 3 ? lumaAt(data, i * 3) : data[i];
    const col = new Float64Array(8), row = new Float64Array(8);
    for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) col[x & 7] += Math.abs(Y[y * w + x] - Y[y * w + x - 1]);
    for (let y = 1; y < h; y++) for (let x = 0; x < w; x++) row[y & 7] += Math.abs(Y[y * w + x] - Y[(y - 1) * w + x]);
    // 確からしさ: 一番大きい位相の段差が他の7位相から標準偏差いくつ分離れているか(z)。z≈2 は無圧縮と区別できない。
    const bestOf = a => { let b = 0; for (let k = 1; k < 8; k++) if (a[k] > a[b]) b = k; const rest = [...a].filter((_, k) => k !== b), m = rest.reduce((s, v) => s + v, 0) / 7, sd = Math.sqrt(rest.reduce((s, v) => s + (v - m) ** 2, 0) / 6); const z = (a[b] - m) / (sd + 1e-9); return { k: b, conf: Math.min(1, Math.max(0, 1 - 2 / z)) }; };
    const bx = bestOf(col), by = bestOf(row);
    // 境界が x ≡ k (mod 8) にある = 左を (8−k) mod 8 画素切り取られている。
    // なお JPEG ファイルそのものなら格子は定義上 (0,0)。これは「一度JPEGだった画像」を見分ける診断用。
    return { ox: (8 - bx.k) & 7, oy: (8 - by.k) & 7, conf: Math.min(bx.conf, by.conf) };
  };
  // z（今の推定に渦をかけた画像）の輝度を、入力 JPEG の量子化区間へ射影したものを返す（色は輝度差を足して保つ）
  E.jpegProject = function (z, yRef, info, off, reg) {
    const { w, h, c } = z, out = E.cloneImg(z), q = info.qLuma, bz = new Float64Array(64), by = new Float64Array(64), Fz = new Float64Array(64), Fy = new Float64Array(64), d = new Float64Array(64);
    if (c !== 3) return out;
    const gx0 = (off.ox ? 8 - off.ox : 0), gy0 = (off.oy ? 8 - off.oy : 0);
    const bxa = Math.max(gx0, gx0 + Math.floor((reg.x0 - gx0) / 8) * 8), bya = Math.max(gy0, gy0 + Math.floor((reg.y0 - gy0) / 8) * 8);
    for (let Y0 = bya; Y0 + 8 <= Math.min(h, reg.y1 + 8); Y0 += 8) for (let X0 = bxa; X0 + 8 <= Math.min(w, reg.x1 + 8); X0 += 8) {
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const o = ((Y0 + j) * w + X0 + i) * 3; bz[j * 8 + i] = lumaAt(z.data, o) - 128; by[j * 8 + i] = lumaAt(yRef.data, o) - 128; }
      E.dct8x8(bz, Fz); E.dct8x8(by, Fy);
      let changed = false;
      for (let k = 0; k < 64; k++) {
        const qk = q[k], n = Math.round(Fy[k] / qk), lo = (n - 0.5) * qk, hi = (n + 0.5) * qk, v = Math.min(hi, Math.max(lo, Fz[k]));
        d[k] = v - Fz[k]; if (d[k] !== 0) changed = true;
      }
      if (!changed) continue;
      E.idct8x8(d, bz);
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const o = ((Y0 + j) * w + X0 + i) * 3, dv = bz[j * 8 + i]; out.data[o] += dv; out.data[o + 1] += dv; out.data[o + 2] += dv; }
    }
    return out;
  };

  // JPEG の品質などのまとめ。usable=false（アプリが縮小した・大きさが合わない）の時は、JPEG 向けの設定を使わない
  // （縮小で JPEG のノイズは弱まり、量子化の格子も合わなくなる）。
  E.jpegProfile = function (info, { scaled = false, w, h } = {}) {
    if (!info || !info.qLuma) return null;
    const o = info.orientation >= 5 && info.orientation <= 8, W = o ? info.height : info.width, H = o ? info.width : info.height;
    const usable = !scaled && (w == null || (W === w && H === h));
    return { usable, reason: scaled ? '大きな画像を縮小して処理しているため' : usable ? '' : '画像の大きさがJPEGの記録と一致しないため', quality: info.quality, sampling: info.sampling, orientation: info.orientation || 1 };
  };
  // ---- 入力の JPEG ノイズ除去（表示用）----
  // 輝度: 量子化番号 n を復号済みの画素から読み直し（DCT して Q で割り丸める。jpeglib の正解と 99% 以上一致）、
  //   min_Y  λ·HuberTV(Y) + Σ_k (6/Q_k²)(F_k(Y) − n_k Q_k)²  s.t.  F_k(Y) ∈ [(n_k−½)Q_k, (n_k+½)Q_k]
  //   を FISTA で解く（データ項と区間制約は係数ごとの近接写像で正確に）。8×8 の完全なブロックだけを動かす。
  // 色: 4:2:0 の色は 2×2 の中の配り方が決まらず、区間に合わせると悪化した（台帳）ので、復元した輝度を手がかりに
  //   guided filter（局所的に 色 = a·輝度 + b）で整える。半径 1 より大きいと模様を壊した。
  // 実測（試作）: 入力の領域で輝度 +0.2〜+0.85 dB、色 +0.17 dB。
  E.JPEG_DN = { lam: 0.03, delta: 8, iters: 60, r: 1, eps: 25, maxPix: 4e6 };
  // EXIF の向き o で、表示の画素 (x, y) が保存画像（幅 Ws・高さ Hs）のどの画素か
  function storedIndex(o, x, y, Ws, Hs) {
    switch (o) {
      case 2: return y * Ws + (Ws - 1 - x);
      case 3: return (Hs - 1 - y) * Ws + (Ws - 1 - x);
      case 4: return (Hs - 1 - y) * Ws + x;
      case 5: return x * Ws + y;
      case 6: return (Hs - 1 - x) * Ws + y;
      case 7: return (Hs - 1 - x) * Ws + (Ws - 1 - y);
      case 8: return x * Ws + (Ws - 1 - y);
      default: return y * Ws + x;
    }
  }
  E.lumaCoefsFromPixels = function (Y, w, h, q) {
    const bx = w >> 3, by = h >> 3, data = new Int32Array(bx * by * 64), b = new Float64Array(64), F = new Float64Array(64);
    for (let j = 0; j < by; j++) for (let i = 0; i < bx; i++) {
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) b[y * 8 + x] = Y[(j * 8 + y) * w + i * 8 + x] - 128;
      E.dct8x8(b, F);
      for (let k = 0; k < 64; k++) data[(j * bx + i) * 64 + k] = Math.round(F[k] / q[k]);
    }
    return { bx, by, data };
  };
  function boxMean(P, w, h, r) {
    const I = new Float64Array((w + 1) * (h + 1)), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { let s = 0; for (let x = 0; x < w; x++) { s += P[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + s; } }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      o[y * w + x] = (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
    return o;
  }
  // guided filter（He ら）: 手がかり I に対して、p を局所的に a·I + b で近似した結果
  E.guidedFilter = function (I, p, w, h, r, eps) {
    const n = w * h, Ip = new Float32Array(n), II = new Float32Array(n);
    for (let i = 0; i < n; i++) { Ip[i] = I[i] * p[i]; II[i] = I[i] * I[i]; }
    const mI = boxMean(I, w, h, r), mp = boxMean(p, w, h, r), mIp = boxMean(Ip, w, h, r), mII = boxMean(II, w, h, r), a = new Float32Array(n), b = new Float32Array(n);
    for (let i = 0; i < n; i++) { a[i] = (mIp[i] - mI[i] * mp[i]) / (mII[i] - mI[i] * mI[i] + eps); b[i] = mp[i] - a[i] * mI[i]; }
    const ma = boxMean(a, w, h, r), mb = boxMean(b, w, h, r), out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = ma[i] * I[i] + mb[i];
    return out;
  };
  function restoreLuma(Y0, w, h, coefs, q, { lam, delta, iters }) {
    const n = w * h, fx = coefs.bx * 8, fy = coefs.by * 8, tau = 1 / (lam * 8 / delta), betas = E.fistaBetas(iters);
    let X = Float32Array.from(Y0); const Z = Float32Array.from(Y0), Xn = new Float32Array(n), px = new Float32Array(n), py = new Float32Array(n);
    const b = new Float64Array(64), F = new Float64Array(64), wq = Float64Array.from(q, Q => 12 / (Q * Q));
    for (let it = 0; it < iters; it++) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, v = Z[i], gx = x + 1 < w ? Z[i + 1] - v : 0, gy = y + 1 < h ? Z[i + w] - v : 0, m = Math.max(delta, Math.hypot(gx, gy)); px[i] = gx / m; py[i] = gy / m; }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; Xn[i] = y < fy && x < fx ? Z[i] + tau * lam * (px[i] - (x > 0 ? px[i - 1] : 0) + py[i] - (y > 0 ? py[i - w] : 0)) : Y0[i]; }
      for (let j = 0; j < coefs.by; j++) for (let i = 0; i < coefs.bx; i++) {
        for (let yy = 0; yy < 8; yy++) for (let xx = 0; xx < 8; xx++) b[yy * 8 + xx] = Xn[(j * 8 + yy) * w + i * 8 + xx] - 128;
        E.dct8x8(b, F);
        const base = (j * coefs.bx + i) * 64;
        for (let k = 0; k < 64; k++) { const Q = q[k], nk = coefs.data[base + k], v0 = (F[k] / tau + wq[k] * nk * Q) / (1 / tau + wq[k]); F[k] = Math.min((nk + 0.5) * Q, Math.max((nk - 0.5) * Q, v0)); }
        E.idct8x8(F, b);
        for (let yy = 0; yy < 8; yy++) for (let xx = 0; xx < 8; xx++) Xn[(j * 8 + yy) * w + i * 8 + xx] = b[yy * 8 + xx] + 128;
      }
      const beta = betas[it];
      for (let i = 0; i < n; i++) { const v = Xn[i]; Z[i] = v + beta * (v - X[i]); X[i] = v; }
    }
    return X;
  }
  // img: 表示の向きの画像（ブラウザが EXIF の向きを当てたもの）。使えない時（JPEG でない・アプリが縮小した・大きさが合わない・
  // 大きすぎる）は null。
  E.jpegDenoise = function (img, info, opts = {}) {
    const P = { ...E.JPEG_DN, ...opts };
    if (!img || !info || !info.qLuma || opts.scaled) return null;
    const o = info.orientation >= 1 && info.orientation <= 8 ? info.orientation : 1, swap = o >= 5, Ws = info.width, Hs = info.height;
    if ((swap ? Hs : Ws) !== img.w || (swap ? Ws : Hs) !== img.h || img.w * img.h > P.maxPix || Ws < 8 || Hs < 8) return null;
    const n = Ws * Hs, c = img.c, d = img.data, idx = new Int32Array(n), Y = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n);
    for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) idx[y * img.w + x] = storedIndex(o, x, y, Ws, Hs);
    for (let i = 0; i < n; i++) {
      const s = idx[i], r = d[i * c], g = c === 1 ? r : d[i * c + 1], bl = c === 1 ? r : d[i * c + 2];
      Y[s] = 0.299 * r + 0.587 * g + 0.114 * bl; Cb[s] = -0.168736 * r - 0.331264 * g + 0.5 * bl + 128; Cr[s] = 0.5 * r - 0.418688 * g - 0.081312 * bl + 128;
    }
    const Yr = restoreLuma(Y, Ws, Hs, E.lumaCoefsFromPixels(Y, Ws, Hs, info.qLuma), info.qLuma, P);
    const gray = c === 1 || info.sampling === 'gray', Cb2 = gray ? Cb : E.guidedFilter(Yr, Cb, Ws, Hs, P.r, P.eps), Cr2 = gray ? Cr : E.guidedFilter(Yr, Cr, Ws, Hs, P.r, P.eps);
    const out = E.newImg(img.w, img.h, c), cl = v => v < 0 ? 0 : v > 255 ? 255 : v;
    for (let i = 0; i < n; i++) {
      const s = idx[i], yv = Yr[s], cb = Cb2[s] - 128, cr = Cr2[s] - 128;
      if (c === 1) { out.data[i] = cl(yv); continue; }
      out.data[i * c] = cl(yv + 1.402 * cr); out.data[i * c + 1] = cl(yv - 0.344136 * cb - 0.714136 * cr); out.data[i * c + 2] = cl(yv + 1.772 * cb);
      for (let k = 3; k < c; k++) out.data[i * c + k] = d[i * c + k];
    }
    return out;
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
