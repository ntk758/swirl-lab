"""正解付きの渦巻き画像を作る。規約: 出力画素は中心まわりに +a(rho) 回した位置の元画素を参照する。"""
import json, math, os, sys
import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates
from skimage import data
from skimage.transform import swirl

OUT = os.path.join(os.path.dirname(__file__), 'fixtures')
os.makedirs(OUT, exist_ok=True)

BASES = {'astronaut': data.astronaut(), 'coffee': data.coffee(), 'chelsea': data.chelsea(),
         'camera': np.stack([data.camera()] * 3, -1)}
CENTERS = [(0.5, 0.5), (0.35, 0.6), (0.12, 0.5)]
RADII = [0.25, 0.35, 0.45]
STRENGTH = {'exp': [4, 10, 25], 'quad': [120, 360, 720], 'lin': [120, 360, 720], 'free': [120, 360, 720]}


def warp_profile(img, cx, cy, prof):
    h, w = img.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    dx, dy = xx - cx, yy - cy
    rho = np.hypot(dx, dy)
    a = prof(rho)
    c, s = np.cos(a), np.sin(a)
    sx, sy = cx + c * dx - s * dy, cy + s * dx + c * dy
    out = np.empty_like(img, dtype=np.float64)
    for ch in range(img.shape[2]):
        out[..., ch] = map_coordinates(img[..., ch].astype(np.float64), [sy, sx], order=1, mode='nearest')
    return out


def quad(A, R): return lambda r: np.where(r < R, A * (1 - r / R) ** 2, 0.0)
def lin(A, R): return lambda r: np.where(r < R, A * (1 - r / R), 0.0)


def main_original():
  rows = []
  for base, img in BASES.items():
      h, w = img.shape[:2]
      Image.fromarray(img.astype(np.uint8)).save(os.path.join(OUT, f'{base}.png'))
      i = 0
      for model in ['exp', 'quad', 'lin', 'free']:
          for st in STRENGTH[model]:
              for sign in [1, -1]:
                  xn, yn = CENTERS[i % 3]
                  rn = RADII[(i // 3) % 3]
                  i += 1
                  cx, cy, R = xn * (w - 1), yn * (h - 1), rn * min(w, h)
                  if model == 'exp':
                      A = sign * st
                      out = swirl(img.astype(np.float64), center=(cx, cy), strength=A, radius=R, order=1, mode='edge', preserve_range=True)
                  else:
                      A = sign * math.radians(st)
                      if model == 'quad': out = warp_profile(img, cx, cy, quad(A, R))
                      elif model == 'lin': out = warp_profile(img, cx, cy, lin(A, R))
                      else: out = warp_profile(warp_profile(img, cx, cy, quad(A / 2, R)), cx, cy, quad(A / 2, R))
                  u8 = np.clip(np.round(out), 0, 255).astype(np.uint8)
                  stem = f'{base}_{model}_{st}_{"p" if sign > 0 else "n"}'
                  for q in [None, 90, 75]:
                      if q is None:
                          f = stem + '.png'; Image.fromarray(u8).save(os.path.join(OUT, f))
                      else:
                          f = f'{stem}_q{q}.jpg'; Image.fromarray(u8).save(os.path.join(OUT, f), quality=q, subsampling=2)
                      rows.append(dict(id=f.rsplit('.', 1)[0], base=base, model=model, truthModel='quad' if model == 'free' else model,
                                       A=A, rn=rn, xn=xn, yn=yn, k=1, jpeg=q, file=f, orig=f'{base}.png'))
  json.dump(rows, open(os.path.join(OUT, 'manifest.json'), 'w'), indent=0)
  print(len(rows))


# ---------------- 状況別（--situations） ----------------
LN2_5 = math.log(2) / 5
def expf(A, R): return lambda r: A * np.exp(-r / (LN2_5 * R))


def keys_w(t):
    a = -0.5
    t1, u, u1 = t + 1, 1 - t, 2 - t
    return [((a * t1 - 5 * a) * t1 + 8 * a) * t1 - 4 * a, ((a + 2) * t - (a + 3)) * t * t + 1,
            ((a + 2) * u - (a + 3)) * u * u + 1, ((a * u1 - 5 * a) * u1 + 8 * a) * u1 - 4 * a]


def sample_bicubic(ch, sx, sy):
    h, w = ch.shape
    x1, y1 = np.floor(sx).astype(np.int64), np.floor(sy).astype(np.int64)
    wx, wy = keys_w(sx - x1), keys_w(sy - y1)
    out = np.zeros(sx.shape)
    for j in range(4):
        yy = np.clip(y1 - 1 + j, 0, h - 1)
        for i in range(4):
            xx = np.clip(x1 - 1 + i, 0, w - 1)
            out += wy[j] * wx[i] * ch[yy, xx]
    return out


def warp_k(img, cx, cy, prof, kernel):
    h, w = img.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float64)
    dx, dy = xx - cx, yy - cy
    a = prof(np.hypot(dx, dy))
    c, s = np.cos(a), np.sin(a)
    sx, sy = cx + c * dx - s * dy, cy + s * dx + c * dy
    out = np.empty(img.shape, dtype=np.float64)
    for ch in range(img.shape[2]):
        src = img[..., ch].astype(np.float64)
        if kernel == 'bilinear':
            # エンジンと同じく座標を画像内へ clamp してから双線形
            out[..., ch] = map_coordinates(src, [np.clip(sy, 0, h - 1), np.clip(sx, 0, w - 1)], order=1, mode='nearest')
        elif kernel == 'bicubic': out[..., ch] = sample_bicubic(src, sx, sy)
        else: out[..., ch] = map_coordinates(src, [sy, sx], order=3, mode='nearest')
    return out


def u8(a): return np.clip(np.round(a), 0, 255).astype(np.uint8)


def resize(img_u8, s):
    h, w = img_u8.shape[:2]
    W, H = round(w * s), round(h * s)
    return np.asarray(Image.fromarray(img_u8).resize((W, H), Image.LANCZOS))


SITUATIONS = ['png', 'q90', 'q75', 'q50', 'rs075', 'rs050j85', 'bicubic', 'bspline']
TRACE_SITS = {'png', 'q90', 'q75', 'bicubic', 'bspline'}
CORE_STRENGTH = {'exp': [10, 25], 'quad': [360, 720], 'lin': [360, 720]}


def main_situations():
    rows = []
    for base, img in BASES.items():
        h, w = img.shape[:2]
        for s in (0.75, 0.5):
            tag = 'rs075' if s == 0.75 else 'rs050'
            Image.fromarray(resize(img.astype(np.uint8), s)).save(os.path.join(OUT, f'{base}_{tag}.png'))
        # 既存の割り当て規則（モデル順に i を数える）をそのまま使う
        i = 0
        assign = {}
        for model in ['exp', 'quad', 'lin', 'free']:
            for st in STRENGTH[model]:
                for sign in [1, -1]:
                    assign[(model, st, sign)] = (CENTERS[i % 3], RADII[(i // 3) % 3]); i += 1
        def emit(stem, model, A, xn, yn, rn, sit, arr, n=1, scale=1.0, fmt='png', q=None):
            f = f's_{stem}_{sit}.' + ('jpg' if fmt == 'jpg' else 'png')
            if fmt == 'jpg': Image.fromarray(arr).save(os.path.join(OUT, f), quality=q, subsampling=2)
            else: Image.fromarray(arr).save(os.path.join(OUT, f))
            H2, W2 = arr.shape[:2]
            if scale != 1.0:  # PIL の resize は画素中心を (x+0.5)·s−0.5 に写す
                xn = ((xn * (w - 1) + 0.5) * scale - 0.5) / (W2 - 1); yn = ((yn * (h - 1) + 0.5) * scale - 0.5) / (H2 - 1)
                rn = rn * min(w, h) * scale / min(W2, H2)
            orig = f'{base}.png' if scale == 1.0 else f'{base}_{"rs075" if scale == 0.75 else "rs050"}.png'
            rows.append(dict(id=f.rsplit('.', 1)[0], stem=stem, base=base, model=model, truthModel=model, A=A, xn=xn, yn=yn, rn=rn, k=1,
                             situation=sit, traceExpected=sit in TRACE_SITS, n=n, jpeg=q, file=f, orig=orig))
        for model in ['exp', 'quad', 'lin']:
            for st in CORE_STRENGTH[model]:
                for sign in [1, -1]:
                    (xn, yn), rn = assign[(model, st, sign)]
                    cx, cy, R = xn * (w - 1), yn * (h - 1), rn * min(w, h)
                    A = sign * st if model == 'exp' else sign * math.radians(st)
                    prof = expf(A, R) if model == 'exp' else (quad(A, R) if model == 'quad' else lin(A, R))
                    stem = f'{base}_{model}_{st}_{"p" if sign > 0 else "n"}'
                    bl = u8(warp_k(img, cx, cy, prof, 'bilinear'))
                    emit(stem, model, A, xn, yn, rn, 'png', bl)
                    for q in (90, 75, 50): emit(stem, model, A, xn, yn, rn, f'q{q}', bl, fmt='jpg', q=q)
                    emit(stem, model, A, xn, yn, rn, 'rs075', resize(bl, 0.75), scale=0.75)
                    emit(stem, model, A, xn, yn, rn, 'rs050j85', resize(bl, 0.5), scale=0.5, fmt='jpg', q=85)
                    emit(stem, model, A, xn, yn, rn, 'bicubic', u8(warp_k(img, cx, cy, prof, 'bicubic')))
                    emit(stem, model, A, xn, yn, rn, 'bspline', u8(warp_k(img, cx, cy, prof, 'bspline')))
        # 重ねがけ: GIMP 式（quad）を同じ設定で2回（A/2 ずつ）
        for st in (360, 720):
            for sign in (1, -1):
                (xn, yn), rn = assign[('quad', st, sign)]
                cx, cy, R = xn * (w - 1), yn * (h - 1), rn * min(w, h)
                A = sign * math.radians(st)
                once = u8(warp_k(img, cx, cy, quad(A / 2, R), 'bilinear'))
                twice = u8(warp_k(once, cx, cy, quad(A / 2, R), 'bilinear'))
                stem = f'{base}_quad_{st}_{"p" if sign > 0 else "n"}'
                emit(stem, 'quad', A, xn, yn, rn, 'stack2png', twice, n=2)
                emit(stem, 'quad', A, xn, yn, rn, 'stack2q90', twice, n=2, fmt='jpg', q=90)
    json.dump(rows, open(os.path.join(OUT, 'situations.json'), 'w'), indent=0)
    print(len(rows))


if __name__ == '__main__':
    if '--situations' in sys.argv: main_situations()
    else: main_original()
