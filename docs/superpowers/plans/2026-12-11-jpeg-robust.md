# JPEG などで欠けた画像への強さ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** JPEG で保存された渦の画像でも、高精度復元が量子化ノイズを持ち上げて崩れないようにし、いつもの表示のブロック・色にじみを減らす。

**Architecture:** `src/engine.js` に JPEG の節を足す — 品質から高精度復元の設定を決める `E.jpegProfile`／`E.reconOpts(situation, profile)`、入力のノイズ除去 `E.jpegDenoise`（輝度の MAP 復号＋色を輝度で整える）。ノイズ除去は Worker の新しい op で画像ごとに 1 回。UI は JPEG の情報行と、ノイズ除去のオン・オフを持つ。旧「量子化の制約（実験的）」は外す。

**Tech Stack:** 既存どおり（素の JS・WebGL2・Worker・node:test・Playwright・Python/Pillow/jpeglib（テストの正解用のみ））。

**Spec:** `docs/superpowers/specs/2026-12-11-jpeg-robust-design.md`

## Global Constraints
- 単一 HTML、外部 fetch なし、eval なし、ライブラリなし、画像は端末外へ送らない。
- PNG（JPEG でない入力）と q≥90 では、高精度復元の値は今と同じ（±0.05 dB 以内）。
- 調整は astronaut・coffee の行だけ、確認は chelsea・camera の行で。
- 実測で効果が無いものは入れない。入れなかった理由と数値は台帳に残す。
- 既存テスト（単体 74・GPU 8・UI 10）を後退させない。

## Review Focus
- EXIF で回転された JPEG: ノイズ除去のブロック格子は保存時の向きにある。向きを戻して処理し、表示の向きに戻す。（Task 3 に `rotated jpeg denoise uses the stored grid`）
- アプリが縮小した写真: 量子化表はあるがノイズは縮小で弱まっている。JPEG 向けの設定もノイズ除去も使わない。（Task 2 に `scaled photo keeps default settings`、Task 3 に `denoise refuses scaled or mismatched size`）
- グレースケール・4:4:4・8 の倍数でない大きさ: 例外を出さず、端の不完全なブロックは触らない。（Task 3 に `gray and odd sizes`）
- 自前モードで JPEG をかけた場合: アプリが作った JPEG の表を使う。（Task 4 に `self mode jpeg shows profile`）
- 画像を切り替えた直後: 前の画像のノイズ除去結果を使わない。（Task 4 に `denoise result is not reused across images`）

---

### Task 1: 品質の階段のフィクスチャとベンチ

**Files:** Create `bench/make_jpeg_ladder.py`, `bench/jpeg_ladder.mjs`; Modify `bench/io.mjs`; Test `test/bench-io.test.mjs`

**Interfaces:**
- Produces: `bench/fixtures/jq/ladder.json` = `[{ id, stem, base, q, file, pre, orig, model, A, xn, yn, rn, k, sampling }]`（10 渦 × q∈{95,85,75,60,50,40,30,20}、4:2:0。加えて q75 の 4:4:4 を 2 渦、グレースケールを 1 渦）。`io.mjs` に `ladderRows()`。
- `node bench/jpeg_ladder.mjs [--sweep] [--out name]`: 正解パラメータで 単純(y)・単純(除去後)・高精度(既定)・高精度(JPEG 設定) を記録、品質×調整/確認で集計。

- [ ] **Step 1: テスト** — `ladder fixtures are JPEGs of the pre-JPEG swirl`: 3 行で `pre`（渦の直後の PNG）と JPEG の PSNR が品質の順に単調（q95 > q50 > q20）、`E.parseJpeg` の quality が指定値 ±5。
- [ ] **Step 2: 失敗を確認** — `node --test test/bench-io.test.mjs`
- [ ] **Step 3: 実装・生成** — `python3 bench/make_jpeg_ladder.py`
- [ ] **Step 4: 成功を確認・Commit**

### Task 2: 品質に応じた高精度復元の設定

**Files:** Modify `src/engine.js`; Test `test/jpeg.test.mjs`

**Interfaces:**
- Produces: `E.jpegProfile(info, { scaled, w, h }) → { usable: boolean, reason: string, quality: number, sampling: string } | null`（info が null なら null）; `E.reconOpts(situation, profile?) → { lambda?, huber?, iters? }`; 表 `E.RECON_BY_JPEG = [{ maxQ, lambda, huber }]`（品質の上限ごと。値は Step 3 の掃引で決める）。

- [ ] **Step 1: テスト**
  - `low quality jpeg strengthens regularization`: q50 の profile で `reconOpts('notrace', p).lambda > 1`。
  - `high quality and png keep defaults`: q95 の profile と profile なしで `reconOpts('notrace', …)` が今と同じ（λ・δ 未指定）。
  - `scaled photo keeps default settings`: scaled の profile は usable=false、reconOpts は既定。
  - `jpeg settings beat defaults at truth on low quality`: 階段の q40 の 2 行（astronaut・coffee）で、正解パラメータの高精度復元が既定より +0.2 dB 以上。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 掃引で表を決める** — `node bench/jpeg_ladder.mjs --sweep`（λ∈{0.5,1,2,3,4,6}×δ∈{8,16}）。調整用の中央値が最良の値を品質帯ごとに選び、確認用でも既定より下がらないことを確かめる。痕跡ありの λ=0.5 との組み合わせも品質ごとに見る。
- [ ] **Step 4: 実装 → 成功を確認・Commit**

### Task 3: 入力の JPEG ノイズ除去（表示用）

**Files:** Modify `src/engine.js`, `src/worker.js`; Test `test/jpeg.test.mjs`

**Interfaces:**
- Produces: `E.jpegDenoise(img, info, opts?) → Img | null`（使えない時 null）。中身: `E.lumaCoefsFromPixels(Y, w, h, q)`（量子化番号を復号済みの輝度から読み直す）、輝度の MAP 復号（中心への重み 1/(Q²/12+σ0²)、区間制約、Huber-TV、FISTA）、色は復元した輝度を手がかりに guided filter（半径 1、eps 25）。既定 `E.JPEG_DN = { lam: 0.03, delta: 8, iters: 60, r: 1, eps: 25, maxPix: 4e6 }`。Worker の op `'jpegDenoise'`。

- [ ] **Step 1: テスト**
  - `recovered luma coefficients match the file`: 階段の q50・q90 の 1 行で、`lumaCoefsFromPixels` の番号が jpeglib で読んだ番号（テスト用に Python で書き出した JSON）と 99% 以上一致。
  - `denoise improves the pre-JPEG match`: q50 の 3 行で、`pre` との PSNR が +0.3 dB 以上。q95 で下がらない（−0.02 以内）。
  - `luma stays inside the quantization cells`: 除去後の輝度の DCT 係数が、読み直した区間（±σ のゆとり）に収まる割合 ≥ 99%。
  - `rotated jpeg denoise uses the stored grid`: q50 の 1 行を EXIF 向き 6（90°）で保存したもの（Python で作る）で、表示向きのまま処理した場合より `pre` との PSNR が高い。
  - `denoise refuses scaled or mismatched size`: scaled・大きさ不一致・JPEG でない入力で null。
  - `gray and odd sizes`: グレースケール JPEG と 8 の倍数でない大きさで例外なし、端の不完全なブロックの画素は入力のまま。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装**
- [ ] **Step 4: 成功を確認**
- [ ] **Step 5: ゲート** — `node bench/jpeg_ladder.mjs` で 単純(除去後) − 単純(y) の中央値を品質ごとに。どの品質でも −0.02 dB を下回らない品質帯だけで使う（`E.JPEG_DN.maxQuality`）。高精度復元の入力に使う案と、推定を除去後で行う案も同じ表で記録し、効果が無ければ入れない（台帳）。
- [ ] **Step 6: Commit**

### Task 4: 画面

**Files:** Modify `src/ui.js`, `src/index.template.html`; Test `test/e2e-ui.mjs`

**Interfaces:** Consumes Task 2・3。高精度復元は `E.reconOpts(imgSituation, profile)`。単純逆変換の元画像は、ノイズ除去が使えてオンなら除去後（画像ごとに 1 回、Worker で計算してキャッシュ）。旧チェックボックス（量子化の制約）を外し、`#jpegInfo`（JPEG の品質・色の間引き・使う設定）と `#jpegDn`（ノイズ除去のオン・オフ）を出す。

- [ ] **Step 1: テスト（e2e に追加）**
  - `jpeg profile shown`: 渦のかかった q40 の JPEG を読み込む → `#jpegInfo` に「品質」と「高精度復元」。
  - `self mode jpeg shows profile`: 自前モードで JPEG 50 を選ぶ → `#jpegInfo` が出る。JPEG なしに戻すと消える。
  - `denoise toggle changes the view`: `#jpegDn` を切り替えると単純逆変換の表示（canvas の画素）が変わる。
  - `denoise result is not reused across images`: JPEG を読んで除去後、別の PNG を読む → `#jpegInfo` が消え、表示は入力そのもの。
  - 既存 10 件が通る（exif rotated jpeg は新しい表示に合わせて確認内容を更新）。
- [ ] **Step 2: 失敗を確認 → Step 3: 実装 → Step 4: 成功・スクショ（1280/720 ダーク/360）→ Step 5: Commit**

### Task 5: 最終ベンチ・レビュー・公開

- [ ] 全テスト（`npm test`・`e2e-gpu`・`e2e-ui`）
- [ ] `node bench/jpeg_ladder.mjs --out final` → `bench/RESULTS.md` に品質別の表（今の版との差、調整/確認）
- [ ] 全体レビュー（別担当）→ 修正（失敗するテストを先に）→ 全テスト
- [ ] 公開（`publish_files`、slug `14675a21-555c-4918-a7f1-dd13191da47c`）
