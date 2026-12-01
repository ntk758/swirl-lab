/* SwirlGPU — WebGL2 で渦の前進演算と復元の反復を回す。式・順序は engine.js（CPU）と同じ。
   A の転置は「集める」形の表（E.adjointTable）で計算するので、浮動小数の加算ブレンドが無い端末（iPhone の Safari）でも動く。 */
(function () {
  'use strict';
  const E = globalThis.SwirlEngine;
  const VS = `#version 300 es
void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp isampler2D;
uniform ivec2 uImg; uniform ivec2 uOff; uniform ivec4 uReg; uniform int uModel; uniform float uA, uR, uK, uLn; uniform vec2 uC;
uniform float uKn[15]; uniform float uTg[15];
float prof(float rho) {
  if (uModel == 0) return uA * exp(-rho / uLn);
  if (rho >= uR) return 0.0;
  float t = 1.0 - rho / uR;
  if (uModel == 1) return uA * t * t;
  if (uModel == 2) return uA * t;
  float u = rho / uR * 14.0; int i = min(13, int(floor(u))); float s = u - float(i), s2 = s * s, s3 = s2 * s;
  return (2.0 * s3 - 3.0 * s2 + 1.0) * uKn[i] + (s3 - 2.0 * s2 + s) * uTg[i] + (-2.0 * s3 + 3.0 * s2) * uKn[i + 1] + (s3 - s2) * uTg[i + 1];
}
vec2 mapPt(vec2 P, float sgn) {
  float dx = P.x - uC.x, dy = (P.y - uC.y) * uK, a = sgn * prof(length(vec2(dx, dy))), c = cos(a), s = sin(a);
  return vec2(uC.x + c * dx - s * dy, uC.y + (s * dx + c * dy) / uK);
}
bool inReg(ivec2 I) { return I.x >= uReg.x && I.y >= uReg.y && I.x < uReg.z && I.y < uReg.w; }
vec4 at(sampler2D t, ivec2 I) { return texelFetch(t, I - uOff, 0); }
vec4 bilin(sampler2D t, vec2 S) {
  float cx = clamp(S.x, 0.0, float(uImg.x - 1)), cy = clamp(S.y, 0.0, float(uImg.y - 1));
  int x0 = min(uImg.x - 2, int(floor(cx))), y0 = min(uImg.y - 2, int(floor(cy)));
  float fx = cx - float(x0), fy = cy - float(y0);
  vec4 a = at(t, ivec2(x0, y0)) + (at(t, ivec2(x0 + 1, y0)) - at(t, ivec2(x0, y0))) * fx;
  vec4 b = at(t, ivec2(x0, y0 + 1)) + (at(t, ivec2(x0 + 1, y0 + 1)) - at(t, ivec2(x0, y0 + 1))) * fx;
  return a + (b - a) * fy;
}
vec4 keysW(float t) {
  float a = -0.5, t1 = t + 1.0, u = 1.0 - t, u1 = 2.0 - t;
  return vec4(((a * t1 - 5.0 * a) * t1 + 8.0 * a) * t1 - 4.0 * a, ((a + 2.0) * t - (a + 3.0)) * t * t + 1.0, ((a + 2.0) * u - (a + 3.0)) * u * u + 1.0, ((a * u1 - 5.0 * a) * u1 + 8.0 * a) * u1 - 4.0 * a);
}
vec4 bicub(sampler2D t, vec2 S) {
  int x1 = int(floor(S.x)), y1 = int(floor(S.y)); vec4 wx = keysW(S.x - float(x1)), wy = keysW(S.y - float(y1)), v = vec4(0.0);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) v += wy[j] * wx[i] * at(t, ivec2(clamp(x1 - 1 + i, 0, uImg.x - 1), clamp(y1 - 1 + j, 0, uImg.y - 1)));
  return v;
}
`;
  // 前進演算 A z と残差 r = m·(A z − y)。uSign=−1 なら単純な逆変換（プレビュー用）
  const FS_AR = HEAD + `
uniform sampler2D uZ, uY; uniform int uKernel; uniform float uSign;
layout(location = 0) out vec4 oAz; layout(location = 1) out vec4 oR;
void main() {
  ivec2 I = ivec2(gl_FragCoord.xy) + uOff;
  if (!inReg(I)) { oAz = at(uZ, I); oR = vec4(0.0); return; }
  vec2 S = mapPt(vec2(I), uSign);
  vec4 v = uKernel == 1 ? bicub(uZ, S) : bilin(uZ, S);
  float ok = (S.x >= -1e-6 && S.y >= -1e-6 && S.x <= float(uImg.x - 1) + 1e-6 && S.y <= float(uImg.y - 1) + 1e-6) ? 1.0 : 0.0;
  oAz = v; oR = ok * (v - at(uY, I));
}`;
  // 転置 B r（表から集める。足す順序は CPU の散布と同じ）
  const FS_B = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp isampler2D;
uniform isampler2D uSt; uniform sampler2D uEn, uRr; uniform int uWbW;
out vec4 o;
void main() {
  ivec2 L = ivec2(gl_FragCoord.xy); ivec2 se = texelFetch(uSt, L, 0).xy; vec4 acc = vec4(0.0);
  for (int e = se.x; e < se.y; e++) { vec2 en = texelFetch(uEn, ivec2(e & 4095, e >> 12), 0).xy; int pi = int(en.x + 0.5); acc += en.y * texelFetch(uRr, ivec2(pi % uWbW, pi / uWbW), 0); }
  o = acc;
}`;
  // 更新: x' = clamp(z − τ(g + λ·∇HuberTV(z)), 0, 255)、z' = x' + β(x' − x)
  const FS_U = HEAD + `
uniform sampler2D uZ, uX, uG; uniform float uTau, uLam, uDelta, uBeta;
layout(location = 0) out vec4 oX; layout(location = 1) out vec4 oZ;
void grads(ivec2 J, out vec4 px, out vec4 py) {
  vec4 v = at(uZ, J);
  vec4 dx = J.x + 1 < uImg.x ? at(uZ, J + ivec2(1, 0)) - v : vec4(0.0);
  vec4 dy = J.y + 1 < uImg.y ? at(uZ, J + ivec2(0, 1)) - v : vec4(0.0);
  vec4 n = max(vec4(uDelta), sqrt(dx * dx + dy * dy)); px = dx / n; py = dy / n;
}
void main() {
  ivec2 I = ivec2(gl_FragCoord.xy) + uOff; vec4 xo = at(uX, I);
  if (!inReg(I)) { oX = xo; oZ = xo; return; }
  vec4 pxc, pyc, pxl = vec4(0.0), pyl, pxu, pyu = vec4(0.0);
  grads(I, pxc, pyc);
  if (I.x - 1 >= 0) grads(I - ivec2(1, 0), pxl, pyl);
  if (I.y - 1 >= 0) grads(I - ivec2(0, 1), pxu, pyu);
  vec4 tv = -(pxc - pxl + pyc - pyu);
  vec4 xn = clamp(at(uZ, I) - uTau * (at(uG, I) + uLam * tv), 0.0, 255.0);
  oX = xn; oZ = xn + uBeta * (xn - xo);
}`;

  const MAX_REGION = 4194304, MAX_ENTRIES = 4096 * 4096;
  const modelId = { exp: 0, quad: 1, lin: 2, free: 3 };

  function createGpu() {
    let canvas, gl;
    try { canvas = document.createElement('canvas'); gl = canvas.getContext('webgl2', { antialias: false, depth: false, preserveDrawingBuffer: false }); } catch (e) { return null; }
    if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
    const api = { lost: false, kind: 'gpu' };
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); api.lost = true; });
    api.loseExt = gl.getExtension('WEBGL_lose_context');
    const compile = (fs) => {
      const pr = gl.createProgram();
      for (const [t, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = gl.createShader(t); gl.shaderSource(sh, src); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(sh));
        gl.attachShader(pr, sh);
      }
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(pr));
      const loc = {}; const n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(pr, i), name = u.name.replace(/\[0\]$/, ''); loc[name] = gl.getUniformLocation(pr, u.name); }
      return { pr, loc };
    };
    let P;
    try { P = { ar: compile(FS_AR), b: compile(FS_B), u: compile(FS_U) }; } catch (e) { console.warn(e); return null; }
    // RGBA32F が描画先にできるか確認
    const probe = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, probe); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 4, 4);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, probe, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.deleteTexture(probe);
    if (!ok) return null;
    const vao = gl.createVertexArray();

    const tex = (W, H, fmt, data) => {
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      const [ifmt, f, ty] = fmt === 'rg32i' ? [gl.RG32I, gl.RG_INTEGER, gl.INT] : fmt === 'rg32f' ? [gl.RG32F, gl.RG, gl.FLOAT] : [gl.RGBA32F, gl.RGBA, gl.FLOAT];
      gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, W, H);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, f, ty, data);
      return t;
    };
    const toRGBA = (img, wb) => {
      const W = wb.x1 - wb.x0, H = wb.y1 - wb.y0, out = new Float32Array(W * H * 4), { w, c, data } = img;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((y + wb.y0) * w + x + wb.x0) * c, o = (y * W + x) * 4; for (let k = 0; k < 3; k++) out[o + k] = data[i + (c === 3 ? k : 0)]; }
      return out;
    };
    const fromRGBA = (buf, base, wb) => {
      const W = wb.x1 - wb.x0, H = wb.y1 - wb.y0, out = E.cloneImg(base), { w, c } = base;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = ((y + wb.y0) * w + x + wb.x0) * c, o = (y * W + x) * 4; for (let k = 0; k < c; k++) out.data[i + k] = buf[o + k]; }
      return out;
    };
    const setCommon = (loc, p, img, wb, reg) => {
      gl.uniform2i(loc.uImg, img.w, img.h); gl.uniform2i(loc.uOff, wb.x0, wb.y0); gl.uniform4i(loc.uReg, reg.x0, reg.y0, reg.x1, reg.y1);
      gl.uniform1i(loc.uModel, modelId[p.model]); gl.uniform1f(loc.uA, p.A); gl.uniform1f(loc.uR, p.R); gl.uniform1f(loc.uK, p.k || 1);
      gl.uniform1f(loc.uLn, Math.LN2 / 5 * p.R); gl.uniform2f(loc.uC, p.cx, p.cy);
      const kn = p.model === 'free' ? p.knots : new Float64Array(15);
      gl.uniform1fv(loc.uKn, Float32Array.from(kn)); gl.uniform1fv(loc.uTg, Float32Array.from(p.model === 'free' ? E.freeTangents(p.knots) : kn));
    };
    const bindTex = (loc, name, unit, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(loc[name], unit); };
    const target = (W, H, a, b) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, b || null, 0);
      gl.drawBuffers(b ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1] : [gl.COLOR_ATTACHMENT0]);
      gl.viewport(0, 0, W, H);
    };
    const draw = () => { gl.bindVertexArray(vao); gl.drawArrays(gl.TRIANGLES, 0, 3); };
    const readRGBA = (t, W, H) => { target(W, H, t); gl.readBuffer(gl.COLOR_ATTACHMENT0); const buf = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, buf); return buf; };
    const lostErr = () => Object.assign(new Error('WebGL context lost'), { code: 'CONTEXT_LOST' });
    const workBox = (reg, w, h) => ({ x0: Math.max(0, reg.x0 - 1), y0: Math.max(0, reg.y0 - 1), x1: Math.min(w, reg.x1 + 1), y1: Math.min(h, reg.y1 + 1) });

    // 渦をかける(+1)/単純に戻す(−1)。影響範囲だけ GPU で計算し、外は入力のまま。
    api.warp = function (src, p, sign, kernel = 'bilinear') {
      if (api.lost || gl.isContextLost()) throw lostErr();
      const reg = E.reconRegion(p, src.w, src.h), wb = workBox(reg, src.w, src.h), W = wb.x1 - wb.x0, H = wb.y1 - wb.y0;
      if (W * H > MAX_REGION || src.w < 2 || src.h < 2) return null;
      const tIn = tex(W, H, 'rgba', toRGBA(src, wb)), tA = tex(W, H, 'rgba'), tR = tex(W, H, 'rgba');
      gl.useProgram(P.ar.pr); setCommon(P.ar.loc, p, src, wb, reg);
      bindTex(P.ar.loc, 'uZ', 0, tIn); bindTex(P.ar.loc, 'uY', 1, tIn); gl.uniform1i(P.ar.loc.uKernel, kernel === 'bicubic' ? 1 : 0); gl.uniform1f(P.ar.loc.uSign, sign);
      target(W, H, tA, tR); draw();
      const out = fromRGBA(readRGBA(tA, W, H), src, wb);
      for (const t of [tIn, tA, tR]) gl.deleteTexture(t);
      return out;
    };

    api.reconstruct = async function (y, p, opts = {}) {
      const { kernel = 'bilinear', iters = E.RECON.iters, lambda = E.RECON.lambda, huber = E.RECON.huber, jpeg, onProgress } = opts;
      if (api.lost || gl.isContextLost()) throw lostErr();
      const init = E.reconInit(y, p, opts), { reg } = init, wb = workBox(reg, y.w, y.h), W = wb.x1 - wb.x0, H = wb.y1 - wb.y0;
      if (W * H > MAX_REGION || y.w < 2 || y.h < 2) throw Object.assign(new Error('region too large for GPU'), { code: 'TOO_LARGE' });
      const tbl = E.adjointTable(p, y.w, y.h, kernel, reg, wb);
      if (tbl.idx.length > MAX_ENTRIES) throw Object.assign(new Error('table too large for GPU'), { code: 'TOO_LARGE' });
      // 表を GPU へ: 開始/終了 (RG32I) と (p, 重み) (RG32F, 幅4096)
      const se = new Int32Array(W * H * 2); for (let q = 0; q < W * H; q++) { se[2 * q] = tbl.start[q]; se[2 * q + 1] = tbl.start[q + 1]; }
      const nE = Math.max(1, tbl.idx.length), EH = Math.ceil(nE / 4096), en = new Float32Array(4096 * EH * 2);
      for (let e = 0; e < tbl.idx.length; e++) { en[2 * e] = tbl.idx[e]; en[2 * e + 1] = tbl.wt[e]; }
      const tSt = tex(W, H, 'rg32i', se), tEn = tex(4096, EH, 'rg32f', en);
      const x0 = toRGBA(init.x, wb);
      let tX = tex(W, H, 'rgba', x0), tX2 = tex(W, H, 'rgba'), tZ = tex(W, H, 'rgba', x0), tZ2 = tex(W, H, 'rgba');
      const tAz = tex(W, H, 'rgba'), tR = tex(W, H, 'rgba'), tG = tex(W, H, 'rgba');
      let tY = tex(W, H, 'rgba', toRGBA(y, wb));
      const all = () => [tSt, tEn, tX, tX2, tZ, tZ2, tAz, tR, tG, tY];
      const betas = E.fistaBetas(iters);
      const passAR = () => { gl.useProgram(P.ar.pr); setCommon(P.ar.loc, p, y, wb, reg); bindTex(P.ar.loc, 'uZ', 0, tZ); bindTex(P.ar.loc, 'uY', 1, tY); gl.uniform1i(P.ar.loc.uKernel, kernel === 'bicubic' ? 1 : 0); gl.uniform1f(P.ar.loc.uSign, 1); target(W, H, tAz, tR); draw(); };
      try {
        for (let it = 0; it < iters; it++) {
          passAR();
          if (jpeg && it >= E.RECON.jStart && (it - E.RECON.jStart) % E.RECON.jEvery === 0) {
            // JPEG の量子化区間への射影は CPU で（4回程度なので読み戻しの負担は小さい）
            const xNow = fromRGBA(readRGBA(tX, W, H), y, wb), Az = fromRGBA(readRGBA(tAz, W, H), xNow, wb);
            const yEff = E.jpegProject(Az, y, jpeg.info, jpeg.offset, reg);
            gl.deleteTexture(tY); tY = tex(W, H, 'rgba', toRGBA(yEff, wb));
            passAR();
          }
          gl.useProgram(P.b.pr); bindTex(P.b.loc, 'uRr', 0, tR); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, tSt); gl.uniform1i(P.b.loc.uSt, 1);
          bindTex(P.b.loc, 'uEn', 2, tEn); gl.uniform1i(P.b.loc.uWbW, W); target(W, H, tG); draw();
          gl.useProgram(P.u.pr); setCommon(P.u.loc, p, y, wb, reg); bindTex(P.u.loc, 'uZ', 0, tZ); bindTex(P.u.loc, 'uX', 1, tX); bindTex(P.u.loc, 'uG', 2, tG);
          gl.uniform1f(P.u.loc.uTau, init.tau); gl.uniform1f(P.u.loc.uLam, lambda); gl.uniform1f(P.u.loc.uDelta, huber); gl.uniform1f(P.u.loc.uBeta, betas[it]);
          target(W, H, tX2, tZ2); draw();
          [tX, tX2] = [tX2, tX]; [tZ, tZ2] = [tZ2, tZ];
          if (onProgress) onProgress((it + 1) / iters);
          if (it % 4 === 3) { gl.finish(); await new Promise(r => setTimeout(r, 0)); }
          if (api.lost || gl.isContextLost()) throw lostErr();
        }
        const x = fromRGBA(readRGBA(tX, W, H), y, wb);
        if (api.lost || gl.isContextLost()) throw lostErr();
        return { x, coverage: init.cov, reg };
      } finally { if (!gl.isContextLost()) for (const t of all()) gl.deleteTexture(t); }
    };
    api.dispose = () => { if (api.loseExt) api.loseExt.loseContext(); };
    return api;
  }
  globalThis.createGpu = createGpu;
})();
