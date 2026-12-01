// 現行版（2026-12-01 時点の公開版）の推定エンジンを DOM なしで移植したもの。比較用。アルゴリズムは原文のまま。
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
const wx = [0, 0, 0, 0], wy = [0, 0, 0, 0];
function bw4(t, o) { const t2 = t * t, t3 = t2 * t, u = 1 - t; o[0] = u * u * u / 6; o[1] = (3 * t3 - 6 * t2 + 4) / 6; o[2] = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6; o[3] = t3 / 6; }
function mir(i, n) { if (n < 2) return 0; const p = 2 * n - 2; i = ((i % p) + p) % p; return i < n ? i : p - i; }
function sampleAt(c, w, h, sx, sy) {
  const x1 = Math.floor(sx), y1 = Math.floor(sy); bw4(sx - x1, wx); bw4(sy - y1, wy); let v = 0;
  for (let j = 0; j < 4; j++) { const yy = mir(y1 - 1 + j, h) * w; let r = 0; for (let i = 0; i < 4; i++) r += wx[i] * c[yy + mir(x1 - 1 + i, w)]; v += wy[j] * r; }
  return v;
}
function sampleSwirl(c, w, h, x, y, ccx, ccy, s, rr) {
  const dx = x - ccx, dy = y - ccy, rho = Math.hypot(dx, dy), th = s * Math.exp(-rho / rr) + Math.atan2(dy, dx);
  return sampleAt(c, w, h, ccx + rho * Math.cos(th), ccy + rho * Math.sin(th));
}
function makeCenterScore({ g, w, h }) {
  const m = Math.min(w, h), co = prefilter(g, w, h);
  return (xn, yn, rn, s0) => {
    const ccx = xn * (w - 1), ccy = yn * (h - 1), R = rn * m, mr = 0.5 * R, rr = Math.LN2 * R / 5;
    if (Math.min(ccx, ccy, w - 1 - ccx, h - 1 - ccy) < mr + 2) return Infinity;
    const x0 = Math.floor(ccx - mr) - 1, y0 = Math.floor(ccy - mr) - 1, bw = Math.ceil(2 * mr) + 4, bh = bw;
    const A = new Float32Array(bw * bh), B = new Float32Array(bw * bh);
    for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) { A[j * bw + i] = sampleSwirl(co, w, h, x0 + i, y0 + j, ccx, ccy, -s0, rr); B[j * bw + i] = sampleSwirl(co, w, h, x0 + i, y0 + j, ccx, ccy, s0, rr); }
    let a = 0, b = 0;
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) { const dx = x0 + i - ccx, dy = y0 + j - ccy; if (dx * dx + dy * dy >= mr * mr) continue; const k = j * bw + i; a += Math.hypot(A[k + 1] - A[k - 1], A[k + bw] - A[k - bw]); b += Math.hypot(B[k + 1] - B[k - 1], B[k + bw] - B[k - bw]); }
    return (a - b) / (a + b + 1e-9);
  };
}
function makeEval({ g, w, h }) {
  const m = Math.min(w, h), co = prefilter(g, w, h), G = new Float64Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; G[i] = Math.hypot(g[i + 1] - g[i - 1], g[i + w] - g[i - w]); }
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let rs = 0; for (let x = 0; x < w; x++) { rs += G[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + rs; } }
  const rect = (x0, y0, x1, y1) => I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0];
  const total = rect(0, 0, w, h), n = (w - 2) * (h - 2), buf = new Float32Array(w * h), RHO = new Float32Array(w * h), TH = new Float32Array(w * h);
  let key = '';
  return (s, xn, yn, rn) => {
    const ccx = xn * (w - 1), ccy = yn * (h - 1), R = rn * m, rr = Math.LN2 * R / 5, ext = 1.6 * R, k = ccx + ',' + ccy;
    if (k !== key) { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const dx = x - ccx, dy = y - ccy, i = y * w + x; RHO[i] = Math.hypot(dx, dy); TH[i] = Math.atan2(dy, dx); } key = k; }
    const bx0 = Math.max(1, Math.floor(ccx - ext)), by0 = Math.max(1, Math.floor(ccy - ext)), bx1 = Math.min(w - 1, Math.ceil(ccx + ext) + 1), by1 = Math.min(h - 1, Math.ceil(ccy + ext) + 1);
    if (bx1 <= bx0 || by1 <= by0) return total / n;
    const ox0 = bx0 - 1, oy0 = by0 - 1, bw = bx1 - bx0 + 2, bh = by1 - by0 + 2;
    for (let j = 0; j < bh; j++) for (let i = 0; i < bw; i++) { const p = (oy0 + j) * w + ox0 + i, rho = RHO[p], th = -s * Math.exp(-rho / rr) + TH[p]; buf[j * bw + i] = sampleAt(co, w, h, ccx + rho * Math.cos(th), ccy + rho * Math.sin(th)); }
    let sum = 0;
    for (let j = 1; j < bh - 1; j++) for (let i = 1; i < bw - 1; i++) { const q = j * bw + i; sum += Math.hypot(buf[q + 1] - buf[q - 1], buf[q + bw] - buf[q - bw]); }
    return (total - rect(bx0, by0, bx1, by1) + sum) / n;
  };
}
const lin = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * i / (n - 1));
const geo = (a, b, n) => lin(Math.log(a), Math.log(b), n).map(Math.exp);
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
function best(cands, f) { let b = null, bv = Infinity; for (const c of cands) { const v = f(...c); if (v < bv) { bv = v; b = c; } } return b; }
function findCenters(gray, K = 4) {
  const cs = makeCenterScore(gray), pts = [], X = lin(.04, .96, 24), Y = lin(.04, .96, 24);
  for (const x of X) for (const y of Y) pts.push([x, y]);
  const scored = [];
  best(pts, (x, y) => { let v = Infinity, br = .3; for (const r of [.12, .2, .3, .45]) for (const s0 of [6, 20]) { const d = cs(x, y, r, s0); if (d < v) { v = d; br = r; } } scored.push([v, x, y, br]); return v; });
  scored.sort((a, b) => a[0] - b[0]);
  const picks = [];
  for (const p of scored) { if (!isFinite(p[0])) break; if (picks.every(q => Math.hypot(q[1] - p[1], q[2] - p[2]) > .12)) picks.push(p); if (picks.length >= K) break; }
  return picks.map(p => ({ xn: p[1], yn: p[2], rn: p[3] }));
}
function coarse(gray, c) {
  const f = makeEval(gray), cand = [];
  for (const s of geo(1, 200, 20)) for (const r of lin(.06, .8, 13)) cand.push([s, c.xn, c.yn, r]);
  let [s, xn, yn, rn] = best(cand, f);
  const c2 = []; for (const x of lin(xn - .03, xn + .03, 7)) for (const y of lin(yn - .03, yn + .03, 7)) c2.push([s, clamp(x, 0, 1), clamp(y, 0, 1), rn]);
  [, xn, yn] = best(c2, f);
  const c3 = []; for (const sv of geo(Math.max(.5, s / 1.6), Math.min(200, s * 1.6), 9)) for (const r of lin(rn * .75, rn * 1.3, 7)) c3.push([sv, xn, yn, clamp(r, .04, .9)]);
  [s, , , rn] = best(c3, f);
  return { s, xn, yn, rn, score: f(s, xn, yn, rn) / f(0, xn, yn, rn) };
}
function refine(gray, p) {
  const f = makeEval(gray); let { s, xn, yn, rn } = p;
  for (let k = 0; k < 2; k++) {
    const c1 = []; for (const x of lin(xn - .012, xn + .012, 5)) for (const y of lin(yn - .012, yn + .012, 5)) c1.push([s, clamp(x, 0, 1), clamp(y, 0, 1), rn]);
    [, xn, yn] = best(c1, f);
    const c2 = []; for (const sv of lin(s * .85, Math.min(200, s * 1.18), 9)) for (const r of lin(rn * .88, rn * 1.12, 7)) c2.push([sv, xn, yn, clamp(r, .04, .9)]);
    [s, , , rn] = best(c2, f);
  }
  return { s, xn, yn, rn };
}
// 元版の autoRestore と同じ流れ（中心を画像全体から3つ探す→各候補で粗探索→最良を高解像度で詰める）
export function legacyEstimate(lo, hi) {
  let cands = findCenters(lo, 3);
  if (!cands.length) cands = [{ xn: .5, yn: .5, rn: .3 }];
  const fits = cands.map(c => coarse(lo, c)).sort((a, b) => a.score - b.score);
  const p = refine(hi, fits[0]);
  return { model: 'exp', A: p.s, xn: p.xn, yn: p.yn, rn: p.rn, k: 1 };
}
// 元版の grayOf 相当（canvas の高品質縮小の代わりに面積平均）
export function legacyGray(img, L) {
  const sc = L / Math.max(img.w, img.h), w = Math.max(8, Math.round(img.w * sc)), h = Math.max(8, Math.round(img.h * sc));
  const g = new Float32Array(w * h), cnt = new Float32Array(w * h);
  for (let y = 0; y < img.h; y++) { const ty = Math.min(h - 1, Math.floor(y * h / img.h)); for (let x = 0; x < img.w; x++) { const tx = Math.min(w - 1, Math.floor(x * w / img.w)), i = (y * img.w + x) * img.c, t = ty * w + tx; g[t] += img.c === 3 ? (0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]) / 255 : img.data[i] / 255; cnt[t]++; } }
  for (let i = 0; i < w * h; i++) g[i] /= cnt[i];
  return { g, w, h };
}
