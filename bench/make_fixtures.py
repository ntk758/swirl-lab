"""正解付きの渦巻き画像を作る。規約: 出力画素は中心まわりに +a(rho) 回した位置の元画素を参照する。"""
import json, math, os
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
