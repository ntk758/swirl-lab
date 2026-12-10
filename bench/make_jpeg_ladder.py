# JPEG の品質の階段: 渦の直後（JPEG 前）の PNG を、品質 95〜20 の JPEG（4:2:0）にする。
# 加えて q75 の 4:4:4 を 2 渦、グレースケール JPEG を 1 渦、EXIF 向き 6（90°）の q50 を 1 渦。
# テストの正解用に、2 枚の輝度の量子化番号を jpeglib（pip、MPL-2.0）で JSON に書き出す。
import json, os, io
import numpy as np
from PIL import Image
OUT = os.path.join(os.path.dirname(__file__), 'fixtures')
JQ = os.path.join(OUT, 'jq')
os.makedirs(JQ, exist_ok=True)
sits = {r['id']: r for r in json.load(open(os.path.join(OUT, 'situations.json')))}
STEMS = ['astronaut_exp_10_p', 'astronaut_quad_360_p', 'astronaut_lin_360_n', 'coffee_exp_25_n', 'coffee_quad_720_p',
         'coffee_lin_360_p', 'chelsea_quad_720_n', 'chelsea_exp_10_n', 'camera_exp_25_p', 'camera_lin_360_p']
QS = [95, 85, 75, 60, 50, 40, 30, 20]
rows = []
def add(stem, q, fname, sampling, extra=None):
    s = sits[f's_{stem}_png']
    r = dict(id=fname.rsplit('.', 1)[0], stem=stem, base=s['base'], q=q, file='jq/' + fname, pre=s['file'], orig=s['orig'],
             model=s['model'], truthModel=s['truthModel'], A=s['A'], xn=s['xn'], yn=s['yn'], rn=s['rn'], k=s['k'], sampling=sampling)
    if extra: r.update(extra)
    rows.append(r)
for stem in STEMS:
    im = Image.open(os.path.join(OUT, f's_{stem}_png.png')).convert('RGB')
    for q in QS:
        f = f's_{stem}_q{q}.jpg'; im.save(os.path.join(JQ, f), quality=q, subsampling=2); add(stem, q, f, '4:2:0')
for stem in ['astronaut_quad_360_p', 'coffee_lin_360_p']:
    im = Image.open(os.path.join(OUT, f's_{stem}_png.png')).convert('RGB')
    f = f's_{stem}_q75_444.jpg'; im.save(os.path.join(JQ, f), quality=75, subsampling=0); add(stem, 75, f, '4:4:4')
im = Image.open(os.path.join(OUT, 's_camera_exp_25_p_png.png')).convert('L')
f = 's_camera_exp_25_p_q50_gray.jpg'; im.save(os.path.join(JQ, f), quality=50); add('camera_exp_25_p', 50, f, 'gray')
# EXIF 向き 6: 表示 = 保存画像を時計回りに 90° 回したもの。保存画像 = 表示（渦の直後）を反時計回りに 90°。
im = Image.open(os.path.join(OUT, 's_coffee_quad_720_p_png.png')).convert('RGB')
exif = Image.Exif(); exif[0x0112] = 6
f = 's_coffee_quad_720_p_q50_rot6.jpg'; im.rotate(90, expand=True).save(os.path.join(JQ, f), quality=50, subsampling=2, exif=exif.tobytes())
add('coffee_quad_720_p', 50, f, '4:2:0', dict(orientation=6))
json.dump(rows, open(os.path.join(JQ, 'ladder.json'), 'w'), indent=0)
try:
    import jpeglib
    co = {}
    for f in ['s_astronaut_exp_10_p_q50.jpg', 's_astronaut_exp_10_p_q85.jpg']:
        d = jpeglib.read_dct(os.path.join(JQ, f))
        co[f] = dict(by=int(d.Y.shape[0]), bx=int(d.Y.shape[1]), q=np.array(d.qt[0]).astype(int).reshape(-1).tolist(), data=d.Y.astype(int).reshape(-1).tolist())
    json.dump(co, open(os.path.join(JQ, 'luma_coefs.json'), 'w'))
except ImportError:
    print('jpeglib not installed: luma_coefs.json not written (pip install jpeglib)')
print(len(rows))
