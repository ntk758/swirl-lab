# 渦巻き復元ラボ（swirl-lab）

画像にかけられた「渦巻き」加工を、ブラウザだけで推定して元に戻す実験用のアプリです。
1 枚の HTML で動き、画像はどこにも送信されません。

## できること

- **自分で渦巻きをかける**: 画像に渦をかけて、それを戻す流れを試せます（答え合わせ用）。
- **渦巻き済みの画像を戻す**: 渦巻き加工された画像を読み込み、渦の中心・半径・強さを指定するか、自動推定して戻します。
- **自動で戻す**: 渦の形（指数・線形・二次・自由形）と中心・強さを画像から推定します。加工時の補間の痕跡が残っていれば、それも手がかりにします。
- **高精度復元**: 単純な逆変換で失われた細部を、最適化で復元します（WebGL2 があれば GPU、なければ CPU）。
- **JPEG 対応**: JPEG の品質を量子化表から推定し、品質に合わせて高精度復元の設定を変えます。品質 80 以下では、ブロックノイズと色にじみを除いた入力から単純な逆変換を表示できます（切り替え可）。

効果の実測値（品質ごとの中央値など）は [`bench/RESULTS.md`](bench/RESULTS.md)、設計の経緯は [`docs/superpowers/specs/`](docs/superpowers/specs/) にあります。
JPEG 対応の上積みは品質 75 以下で中央値 +0.2〜+0.7 dB 程度と控えめで、品質 80 以上では効果がありません。

## 使い方

```bash
npm install
npm run build      # dist/index.html ができる
```

`dist/index.html` をブラウザで開くだけで使えます（サーバーは不要）。

## テスト

Node.js 22 以上が必要です。

```bash
npm test           # 単体テスト（約 20 分）
npm run test:ui    # 画面のテスト（Playwright）
npm run test:gpu   # GPU 経路のテスト（Playwright、SwiftShader）
```

ブラウザは `CHROME_PATH`、なければ `/usr/bin/google-chrome`、どちらもなければ Playwright 同梱の Chromium（`npx playwright install chromium`）を使います。

一部のテストとベンチは、正解付きの画像（`bench/fixtures/`、リポジトリには含めていません）を使います。Python 3（numpy・scipy・scikit-image・Pillow、JPEG の階段には jpeglib）で作れます。

```bash
python3 bench/make_fixtures.py               # 元画像と渦巻き画像
python3 bench/make_fixtures.py --situations  # 補間・JPEG など状況別の画像
python3 bench/make_jpeg_ladder.py            # JPEG の品質の階段
```

元画像は scikit-image に付属するサンプル画像です。

## 構成

| パス | 内容 |
|---|---|
| `src/engine.js` | 推定・逆変換・高精度復元・JPEG 処理の本体（UI に依存しない） |
| `src/gpu.js` | 高精度復元の WebGL2 実装 |
| `src/worker.js` | 重い処理を動かす Web Worker |
| `src/ui.js`, `src/index.template.html` | 画面 |
| `build.mjs` | 1 枚の `dist/index.html` にまとめる |
| `test/` | 単体テストと画面・GPU のテスト |
| `bench/` | 精度を測るベンチと結果 |
| `docs/superpowers/` | 設計書と実装計画 |

## ライセンス

[MIT](LICENSE)
