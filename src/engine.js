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
    if (sign < 0) for (let i = 0; i <= NK; i++) k[i] = -k[i];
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
