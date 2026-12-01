# 渦巻き復元ラボ 改良 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 既存の単一HTML「渦巻き復元ラボ」を、複数の渦の式・多角的推定・逆問題による欠損回復（JPEG制約・信頼度マップ付き）を備えた版に作り替え、精度を計測で示す。

**Architecture:** DOMに依存しない `src/engine.js`（変形モデル・推定・CPU復元・JPEG処理）を中核に、WebGL2 の `src/gpu.js` が同じ復元アルゴリズムを高速に回し、`src/worker.js` が推定とCPU復元をWorkerで回す。`build.mjs` が全てを単一HTML `dist/index.html` にインラインする。精度は Python で作った正解付きデータで node ベンチマークにより計測する。

**Tech Stack:** 素のJS（ES2020, ライブラリなし）、WebGL2、Web Worker（blob URL）、node 22（node:test）、Playwright + Chrome（SwiftShader WebGL2）、Python 3（scikit-image 0.26 / scipy / Pillow）でフィクスチャ生成。

**Spec:** `docs/superpowers/specs/2026-12-01-swirl-lab-restoration-design.md`

## Global Constraints
- 単一HTML、外部fetchなし、eval/new Function 不使用（CSP）。Worker は engine の <script> の textContent から作る blob URL。
- 画像は端末外へ送らない。外部ライブラリなし（フォントは Google Fonts のみ）。
- 画像長辺上限 4096px（超えたら縮小して通知、JPEG制約オフ）。GPU反復範囲の上限 4,194,304 画素（超えたら縮小して通知）。
- 角度の符号規約：出力画素 p は中心まわりに +a(ρ) 回した位置の元画素を参照（全モデル共通）。縦スケール k は dy に掛けてから回転し、戻すときに割る。
- scikit-image：a = A·exp(−ρ/r), r = ln2·R/5（R外も適用）。GIMP：a = A·(1−ρ/R)²（ρ<R）。直線：a = A·(1−ρ/R)（ρ<R）。自由：K=14区間・15節点、|a|非増加・同符号・a(R)=0。
- 推測で埋めた画素は必ず信頼度マップで区別できること。模様複製・AI生成はしない。
- 既存UIの操作（タップ/ドラッグで中心、手動スライダーのリアルタイム逆変換、押している間は元画像、狭い画面で縦積み、答えを見ずに合わせる練習）を維持。
- 目標（実測を報告、未達ならそのまま報告）：JPEGなしで高精度復元が単純逆変換より中央値 +1.5dB、JPEG q75 で +0.5dB。

## Review Focus
- 渦の中心が画像の端近く（端から10%）にある画像：推定が候補から外さず見つけ、見えない部分は信頼度マップに出る。（Task 3, Task 6 にテスト）
- iPhone の縦向き写真（EXIF orientation=6 のJPEG）：表示は正しい向き、JPEG制約は理由付きでオフ、復元は通常どおり動く。（Task 7, Task 9 にテスト）
- 渦をかけていない画像で「自動で戻す」：無理な結果を出さず「渦が見つかりません」と表示。（Task 5 にテスト）
- 12MP級の大きな写真：縮小の通知が出て、固まらず処理が終わる。（Task 9 にテスト）
- 復元中に WebGL コンテキストが失われる／WebGL2が無い：CPU に切り替えて同じ結果を出し、どちらで動いたか表示。（Task 8 にテスト）

---

## File Structure
- `src/engine.js` — 純関数群。`globalThis.SwirlEngine` に公開し、node では `module.exports`。
  中で節に分ける：models / sampling / warp / pyramid / estimate / cues / recon / jpeg / metrics。
- `src/gpu.js` — `createGpu()`：WebGL2 の warp と復元。engine と同じ数式をGLSLで。
- `src/worker.js` — Worker のメッセージ処理（engine を前提に連結される）。
- `src/ui.js` — DOM・状態・描画・Workerプール・GPU/CPU切替。
- `src/index.template.html` — マークアップとCSS（既存を拡張）。`<!--ENGINE-->` `<!--GPU-->` `<!--WORKER-->` `<!--UI-->` の差し込み口。
- `build.mjs` — 差し込んで `dist/index.html` を出力。
- `test/*.test.mjs` — node:test 単体テスト。`test/e2e.mjs` — Playwright。
- `bench/make_fixtures.py`、`bench/fixtures/`（git管理外）、`bench/legacy.js`（現行版エンジンの抜き出し）、`bench/run.mjs`、`bench/RESULTS.md`。

共通型（engine 内、JSDoc で記述）：
- `Img = { w:number, h:number, c:1|3, data:Float32Array }`（値0〜255、画素優先インターリーブ）
- `Gray = { w, h, data:Float32Array }`（0〜1）
- `Params = { model:'exp'|'quad'|'lin'|'free', A:number /*rad, 符号付き*/, R:number /*px*/, cx:number, cy:number, k:number, knots?:Float64Array /*15*/ }`
  推定時は正規化版 `NParams`（cx,cy は (w−1),(h−1) で割った値、R は min(w,h) で割った値）。変換は `toPixel(np, w, h)` / `toNorm(p, w, h)`。

---

### Task 1: 足場と変形モデル・標本化・warp

**Files:**
- Create: `package.json`（`"type":"module"`, scripts: `test`=`node --test test/`, `build`=`node build.mjs`, `bench`=`node bench/run.mjs`）、`.gitignore`（`bench/fixtures/ dist/ node_modules/`）、`src/engine.js`
- Test: `test/models.test.mjs`

**Interfaces:**
- Produces: `angleAt(p, rho) → number`、`profile(p) → (rho)=>number`、`mapPoint(p, x, y, sign) → [sx, sy]`、
  `warp(src:Img, p:Params, sign:1|-1, kernel:'bilinear'|'bicubic', out?:Img) → {img:Img, valid:Uint8Array}`（valid=参照元が画像内なら1。画像外は端の値でclamp）、
  `freeKnotsFrom(p) → Float64Array`（任意モデルを自由カーブ節点へ変換）、`makeFree(R, increments:number[], sign) → knots`、
  `toPixel / toNorm`、`psnr(a:Img, b:Img, mask?:Uint8Array) → number`、`newImg(w,h,c)`。

- [ ] **Step 1: 失敗するテストを書く** — `test/models.test.mjs`
  - `exp model decays to ~1/1000 at R`：`angleAt({model:'exp',A:10,R:100,...}, 100)/10` が 0.00074±0.00002。
  - `quad model`：A=2, R=100 で ρ=50 → 0.5、ρ=100 → 0、ρ=150 → 0。
  - `lin model`：A=2, R=100 で ρ=50 → 1.0、ρ≥100 → 0。
  - `free knots monotone`：`makeFree(100,[0.3,0.1,0,...],+1)` の全節点で |a| が非増加、knots[14]=0、内挿値が節点間で単調。
  - `freeKnotsFrom matches parametric`：quad/lin を節点化して ρ=0..R の50点で最大誤差 < 0.02·|A|。
  - `mapPoint inverse`：各モデル・k∈{1,1.5}・sign±1 で `mapPoint(p, ...mapPoint(p,x,y,+1), -1)` が元点に 1e-9 以内。
  - `warp roundtrip`：64×48 の滑らかな合成画像（sin パターン、c=3 と c=1 両方）に exp A=8, R=20 を warp(+1)→warp(−1)、渦範囲内PSNR > 30dB。
  - `warp valid mask`：中心を (2, 24)、R=30 にしたとき valid に 0 が含まれ、中心から R 超の画素は全て 1。
  - `tiny image`：8×8 画像で例外なし。
- [ ] **Step 2: 実行して失敗を確認** — `npm test` → `SwirlEngine` 未定義で FAIL
- [ ] **Step 3: 実装** — `src/engine.js`。自由カーブ内挿は単調3次エルミート（Fritsch–Carlson）。bicubic は Keys a=−0.5。warp は出力画素ごとに `mapPoint(p,x,y,sign)` で参照元を出して標本化。
- [ ] **Step 4: 実行して成功を確認** — `npm test` → 全 PASS
- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat(engine): swirl models, sampling, warp"`

### Task 2: 正解データとベンチマーク基盤（現行版との比較つき）

**Files:**
- Create: `bench/make_fixtures.py`、`bench/legacy.js`、`bench/run.mjs`、`bench/io.mjs`（PNG読込：node に sharp がある `/opt/npm-tools/node_modules/sharp`）
- Test: `test/bench-io.test.mjs`

**Interfaces:**
- Consumes: Task 1 の `warp`, `psnr`, `toPixel`。
- Produces: `bench/fixtures/manifest.json` = `[{id, base, model, A, Rn, xn, yn, k, jpeg:null|90|75, file, orig}]`、
  `loadImg(path) → Promise<Img>`、`runBench({engine:'new'|'legacy', subset?}) → rows`、`bench/RESULTS.md` 追記。

- [ ] **Step 1: フィクスチャ生成スクリプト** — 写真4枚（astronaut, coffee, chelsea, camera）× モデル{exp(skimage.transform.swirl, order=1, mode='edge'), quad, lin, free=quadを同中心で2回(各A/2)} × 強さ3段（exp: s=4,10,25 / quad・lin: 120°,360°,720°）× 方向± × JPEG{なし,90,75}（Pillow, subsampling 4:2:0）。中心は (0.5,0.5) と (0.35,0.6) と端寄り (0.12,0.5) を順番に割り当て、R は 0.25〜0.45 の決め打ち列。quad/lin は scipy `map_coordinates(order=1, mode='nearest')` で「+a 回した位置を参照」の規約どおりに実装。
- [ ] **Step 2: 生成** — `python3 bench/make_fixtures.py` → `bench/fixtures/manifest.json` の件数が 4×4×3×2×3 = 288
- [ ] **Step 3: 失敗するテスト** — `test/bench-io.test.mjs`：`exp fixture inverts with true params`：JPEGなし exp の1件を読み、正解パラメータで `warp(−1)`、渦範囲内PSNR > 28dB（これが通れば規約・中心座標・R換算がPythonと一致している証拠）。quad・lin も同様に1件ずつ。
- [ ] **Step 4: 実行して失敗→`bench/io.mjs` 実装→成功** — `npm test`
- [ ] **Step 5: `bench/legacy.js`** — 元アーティファクトの `ENGINE START`〜`END` と `findCenters/coarse/refine` 呼び出し手順（`autoRestore` の流れ）を DOM なしで移植し `legacyEstimate(gray140, gray280) → {s, xn, yn, rn}` を公開。
- [ ] **Step 6: `bench/run.mjs`** — 行ごとに：正解での単純逆変換PSNR（上限の目安）、legacy推定での単純逆変換PSNR、new推定（Task 5 以降で有効）、高精度復元（Task 6 以降）。集計：モデル別・JPEG別に「正解比 −0.5dB 以内の割合」と中央値。`--subset N` で間引き。
- [ ] **Step 7: 実行** — `node bench/run.mjs --engine legacy --subset 48` → `bench/RESULTS.md` に legacy の表が出る（GIMP/直線/逆回りがほぼ0%であることを確認・記録）
- [ ] **Step 8: Commit** — `git commit -am "bench: fixtures, legacy baseline"`（fixtures は除外）

### Task 3: 推定①：ピラミッド・中心候補・パラメトリック当てはめ

**Files:**
- Modify: `src/engine.js`（pyramid / estimate 節）
- Test: `test/estimate.test.mjs`

**Interfaces:**
- Consumes: Task 1 の `profile`, `toPixel`。
- Produces: `grayPyramid(img:Img, sides:number[]) → Gray[]`（面積平均で縮小）、`prepare(gray) → Prep`（B-spline 係数・勾配積分画像など）、
  `centerScore(prep, xn, yn, rn, s0, shape:'exp'|'lin') → number`、`findCenters(prep, {K=4, region?:{xn,yn}}) → Array<{xn,yn,rn}>`、
  `objectiveC1(prep, np:NParams) → number`（無変換比）、`fitParametric(prep, cand, model:'exp'|'quad'|'lin', sign:1|-1) → NParams & {c1}`。

- [ ] **Step 1: 失敗するテスト**
  - `fits exp/quad/lin on clean fixtures`：各モデルのJPEGなし・中心(0.5,0.5)・中程度の強さの1件で、正しいモデル・正しい符号の `fitParametric` の結果：中心誤差 < 0.02、|A| 相対誤差 < 15%、Rn 誤差 < 0.06。
  - `reverse direction`：符号が負のフィクスチャで sign=−1 の c1 が sign=+1 の c1 より小さい。
  - `gimp ellipse`：320×200 の合成写真に quad・k=1.6（=w/h）をかけたもので、`fitParametric(…,'quad',…)` が k=1.6 を選ぶ（k候補は {1, w/h, h/w} を試す。quad 以外は k=1 固定）。
  - `edge center found`（Review Focus）：中心 (0.12,0.5) のフィクスチャで `findCenters` の上位4つのどれかが真の中心から 0.05 以内。
- [ ] **Step 2: 失敗を確認** — `node --test test/estimate.test.mjs`
- [ ] **Step 3: 実装** — 既存 `makeCenterScore`/`makeEval` を一般化。端寄りの中心を捨てないよう、評価円が画像外にはみ出す部分は鏡映標本化で扱い、はみ出し率 > 50% の時のみ Infinity。中心スコアは `−|a−b|/(a+b)` を形状2種×s0{6,20}で最小。符号判定は c1 で行う。
- [ ] **Step 4: 成功を確認** — `node --test test/estimate.test.mjs`
- [ ] **Step 5: Commit** — `git commit -am "feat(engine): centers and parametric fits for all models, both directions"`

### Task 4: 推定②：自由カーブ（輪の相関＋単調制約つき詰め）

**Files:**
- Modify: `src/engine.js`
- Test: `test/free.test.mjs`

**Interfaces:**
- Consumes: Task 3 の `prepare`, `objectiveC1`。
- Produces: `ringShifts(prep, xn, yn, rMaxN, {nTheta=512, nRings}) → {rho:Float64Array, shift:Float64Array, weight:Float64Array}`、
  `fitFree(prep, init:NParams) → NParams /*model:'free'*/ & {c1}`。

- [ ] **Step 1: 失敗するテスト**
  - `ring shifts integrate to the true curve`：合成テクスチャ（ランダムな放射状＋斑点、seed固定）に quad A=4rad をかけ、`ringShifts` の外側からの積算が真の a(ρ) と ρ∈[0.2R,0.9R] で平均絶対誤差 < 0.25rad。
  - `double application recovered`：フィクスチャの free（quad×2）で `fitFree` 後の c1 が quad 単発当てはめの c1 以下、かつ節点が単調・同符号・末尾0。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装** — 極座標展開は B-spline 標本化、輪ごとの勾配で正規化した円周相互相関（直接計算、探索幅は ±nTheta/8）、放物線補間でサブ画素。初期カーブ＝重み付き平滑化した積算を単調化（累積最大の射影）。詰めは増分（非負）を座標降下、各節点で倍率 {0.5,0.8,1.25,2} と 0 を試す、2周、中心も ±0.01 で。
- [ ] **Step 4: 成功を確認**
- [ ] **Step 5: Commit** — `git commit -am "feat(engine): free-form profile estimation"`

### Task 5: 推定③：多角的評価 C2/C3・順位付け・最終詰め・全体の流れ

**Files:**
- Modify: `src/engine.js`、`bench/run.mjs`
- Test: `test/rank.test.mjs`

**Interfaces:**
- Consumes: Task 3, 4。
- Produces: `cues(prep, np) → {c1, c2, c3}`（各無変換比）、`WEIGHTS = {c1:1, c2:w2, c3:w3, freeMargin}`（ベンチで決めた値を定数で）、
  `rank(prep, list:NParams[]) → Array<{p:NParams, score:number, cues}>`、`refineParams(prep, np) → NParams`、
  `estimate(img:Img, {autoCenter:boolean, hint?:{xn,yn}}, runner?, onProgress?) → Promise<{cands:Array<{p:Params, score, cues}>, noSwirl:boolean}>`
  （`runner(tasks:Task[]) → Promise<result[]>`。既定は逐次。Task = `{kind:'fit', model, sign, cand}` / `{kind:'free', init}`）、`runTask(prep, task)`。

- [ ] **Step 1: 失敗するテスト**
  - `no swirl detected`（Review Focus）：渦なしの astronaut で `estimate` が `noSwirl:true`（最良 c1 > 0.98）。
  - `rank picks correct model`：JPEGなしの exp・quad・lin 各1件で上位1位のモデルが正解（free は正解扱いにしない）。
  - `estimate end-to-end`：中心(0.35,0.6)の quad 1件で推定パラメータでの単純逆変換PSNRが正解パラメータ比 −1dB 以内。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装** — C2：戻した画像（長辺320）で構造テンソル方向 ψ と極角 θ から `sin2(ψ−θ)` を勾配²重みで同心円帯（8帯、Rの1.2倍まで）平均、絶対値和。C3：戻した画像で `ringShifts` の重み付き絶対値和。順位：`score = c1 + w2·c2 + w3·c3`、free は最良パラメトリックより `freeMargin` 以上良い時だけ上位に。
- [ ] **Step 4: 成功を確認**
- [ ] **Step 5: 重みの決定** — `bench/run.mjs --engine new --subset 96 --sweep` で w2,w3 ∈ {0,0.25,0.5,1}、freeMargin ∈ {0.005,0.01,0.02} を格子探索（評価：正解比 −0.5dB 以内の割合）。選んだ値を `WEIGHTS` に書き、全288件で new と legacy の表を `bench/RESULTS.md` に出す。過学習を避けるため、探索は astronaut/coffee の行だけで行い、chelsea/camera の行で報告。
- [ ] **Step 6: Commit** — `git commit -am "feat(engine): multi-cue ranking, refinement, estimate pipeline; bench results"`

### Task 6: CPU 高精度復元（逆問題・被覆率・穴埋め）

**Files:**
- Modify: `src/engine.js`（recon 節）、`bench/run.mjs`
- Test: `test/recon.test.mjs`

**Interfaces:**
- Consumes: Task 1 の `warp`。
- Produces: `reconRegion(p, w, h) → {x0,y0,x1,y1}`（|a(ρ)|·ρ > 0.05 の外接矩形＋8px、画像内に切る）、
  `opA(x:Img, p, kernel, reg) → Img`、`opB(r:Img, p, kernel, reg) → Img`、`coverage(p, w, h, kernel, reg) → Float32Array`、
  `pushPullFill(img:Img, weight:Float32Array) → Img`、
  `reconstruct(y:Img, p, {kernel='bilinear', iters=60, lambda=0.02, huber=2, jpeg?:{info, offset}, onProgress?}) → {x:Img, coverage:Float32Array, reg}`。

- [ ] **Step 1: 失敗するテスト**
  - `outside region unchanged`：region 外の画素が入力と完全一致。
  - `coverage marks lost pixels`（Review Focus）：中心(0.12,0.5)の lin フィクスチャで、正解パラメータでの `coverage < 0.1` の画素が存在し、それらは全て中心から R 以内。
  - `beats simple inverse`：JPEGなしの exp/quad/lin 各1件で、正解パラメータの `reconstruct` の渦範囲内PSNR − 単純逆変換PSNR ≥ 1.0dB（目標1.5dBはベンチで中央値として確認）。
  - `no ringing blowup`：結果の値域が [−8, 263] 内（クリップ前）。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装** — 更新式は設計書 6.3：`x ← x − τ·opB(m⊙(opA(x)−y)) − τλ·∇HuberTV(x)`、τ=0.9、Nesterov、データ残差が増えたら運動量リセット。初期値＝`warp(y,−1)`、ただし被覆率<0.1 の画素は `pushPullFill`。HuberTV は各チャネル独立、δ=`huber`（0〜255スケール）。
- [ ] **Step 4: 成功を確認**
- [ ] **Step 5: ベンチ** — `bench/run.mjs` に高精度復元列（正解パラメータ・推定パラメータの両方）を追加し、JPEGなし中央値の改善量を記録。λ・iters を {0.005,0.01,0.02,0.05}×{40,60,100} で astronaut/coffee 行のみ掃引し決定値を既定に。
- [ ] **Step 6: Commit** — `git commit -am "feat(engine): CPU reconstruction with coverage and hole fill"`

### Task 7: JPEG 制約

**Files:**
- Modify: `src/engine.js`（jpeg 節）、`bench/run.mjs`
- Test: `test/jpeg.test.mjs`

**Interfaces:**
- Consumes: Task 6 の `reconstruct`（`opts.jpeg` を有効化）。
- Produces: `parseJpeg(bytes:Uint8Array) → null | {width, height, qLuma:Int32Array(64,自然順), qChroma, sampling:'4:4:4'|'4:2:2'|'4:2:0'|'other', orientation:number, quality:number}`、
  `gridOffset(y:Img) → {ox, oy, conf}`、`dct8x8(src:Float64Array, dst)` / `idct8x8`、
  `jpegProject(z:Img, yRef:Img, info, off, reg) → Img`、`jpegUsable(info, img, scaled:boolean) → {ok:boolean, reason?:string}`。

- [ ] **Step 1: 失敗するテスト**
  - `parses Pillow q75 tables`：`bench/fixtures` の q75 ファイルの qLuma[0]=8, qLuma[1]=6（IJG標準表を品質75で縮尺した値。テスト内でIJG式から期待値を計算して全64要素比較）、sampling='4:2:0'、quality≈75±2。
  - `orientation`（Review Focus）：テスト内で q90 JPEG に orientation=6 の EXIF APP1 を挿入したバイト列 → `orientation:6`、`jpegUsable(...).ok === false` かつ reason に「向き」を含む。
  - `dct roundtrip`：乱数ブロックで idct(dct(x)) の誤差 < 1e-9。
  - `grid offset`：q75 画像を左上から (3,5) px 切り取った画像で `gridOffset` → {3,5}（conf>0.5）。切り取っていない画像で {0,0}。
  - `helps on q75`：q75 の exp/quad 各1件、正解パラメータで `reconstruct(jpeg 有効)` の渦範囲内PSNR が `reconstruct(jpeg 無効)` 以上、かつ単純逆変換 +0.5dB 以上。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装** — マーカー走査（SOI, APP1 Exif の 0x0112, DQT 8/16bit, SOF0/1/2 のサンプリング係数）。量子化区間射影は輝度のみ（YCbCr は JFIF 式）、区間は入力 y の係数 k=round(DCT(y)/q) から。射影は反復20回目から10回ごと。quality は IJG 逆算（qLuma と標準表の比の中央値）。
- [ ] **Step 4: 成功を確認**
- [ ] **Step 5: ベンチ** — JPEG 行に JPEG制約あり列を追加、q90/q75 の中央値改善を記録。
- [ ] **Step 6: Commit** — `git commit -am "feat(engine): JPEG quantization constraint"`

### Task 8: GPU（WebGL2）実装と CPU との一致

**Files:**
- Create: `src/gpu.js`、`test/e2e-gpu.mjs`、`test/harness.html`（engine と gpu を読み込むだけのページ。build.mjs が `dist/harness.html` に組み立て）
- Modify: `build.mjs`（Task 9 で本体も組むが、ここではハーネス生成部分を作る）

**Interfaces:**
- Consumes: engine の `profile`（節点を uniform 配列で渡す）、`reconRegion`、`pushPullFill`、`jpegProject` と同じ数式。
- Produces: `createGpu() → null | Gpu`、`Gpu = { warp(src:Img, p, sign, kernel) → Img, reconstruct(y, p, opts) → Promise<{x, coverage, reg}>, lost:boolean, dispose() }`。
  `opts` は engine `reconstruct` と同じ。コンテキスト喪失時は reject（`err.code='CONTEXT_LOST'`）。

- [ ] **Step 1: 失敗する E2E** — `test/e2e-gpu.mjs`（Playwright、`--use-angle=swiftshader --enable-unsafe-swiftshader`）
  - `gpu warp matches cpu`：同じ入力で `gpu.warp` と `SwirlEngine.warp` の最大差 < 0.5（0〜255）。
  - `gpu recon matches cpu`：exp・quad・free の各小画像（200×160）で PSNR(gpu結果, cpu結果) > 45dB、かつ両者の正解比PSNR差 < 0.1dB。JPEG制約ありも1件。
  - `context loss falls back`（Review Focus）：復元中に `WEBGL_lose_context.loseContext()` → `reconstruct` が `CONTEXT_LOST` で reject。
  - `no webgl2`：`HTMLCanvasElement.prototype.getContext` を webgl2 で null を返すよう差し替え → `createGpu()` が null。
- [ ] **Step 2: 失敗を確認** — `node build.mjs && node test/e2e-gpu.mjs`
- [ ] **Step 3: 実装** — RGBA32F テクスチャ（`EXT_color_buffer_float` 必須、無ければ null）。パス：warp（gather、bilinear/bicubic）、残差 m⊙(Ax−y)、B（逆向き warp）、HuberTV 勾配、更新＋Nesterov、DCT 行→列→射影→IDCT 列→行。残差ノルムは 10 反復ごとに 1/16 縮小テクスチャを readPixels して合計（リスタート判定）。範囲上限 4,194,304 画素を超える入力は呼び出し側（UI）で縮小済みとする。
- [ ] **Step 4: 成功を確認**
- [ ] **Step 5: Commit** — `git commit -am "feat(gpu): WebGL2 warp and reconstruction with CPU parity"`

### Task 9: Worker・UI・ビルド・公開

**Files:**
- Create: `src/worker.js`、`src/ui.js`、`src/index.template.html`、`build.mjs`（本体）、`test/e2e-ui.mjs`
- Reference: 既存アーティファクト（slug `14675a21-555c-4918-a7f1-dd13191da47c`）のマークアップ・CSS・サンプル画像生成を土台にする

**Interfaces:**
- Consumes: engine 全体、`createGpu`。
- Produces: `dist/index.html`。Worker プロトコル：`{id, op:'estimateTask', prepKey, gray, task}` → `{id, result}`、`{id, op:'reconstruct', y, p, opts}` → 進捗 `{id, progress}` と `{id, result}`（Transferable）。

UI 要件（設計書 6.4 をそのまま実装）：式選択、符号付き強さ（exp は strength・範囲 −200〜200、他は度・−1440〜1440）、半径、中心、縦スケール k（0.5〜2）、自分でかけるモードの「JPEGで保存したことにする（なし/90/75/50、`canvas.toBlob`→バイトを `parseJpeg`）」、「高精度復元」ボタンと進捗・実行エンジン表示（GPU/CPU）、表示切替（単純な逆変換／高精度復元／信頼度マップ＝被覆率<0.5を斜線）、候補サムネイルに式名、回転カーブ a(ρ) のSVG（自分でかけるモードは正解カーブを破線で重ねる）、PSNR・平均誤差（単純／高精度の両方）、JPEG検出表示と使えない理由、結果を `<img src=blob:>` で長押し保存可能に、「渦が見つかりません」表示。

- [ ] **Step 1: 失敗する E2E** — `test/e2e-ui.mjs`
  - `sample loads and self-swirl roundtrip`：起動→サンプル表示→手動の戻す強さを正解値に→PSNR表示が 28dB 以上。
  - `auto restore quad`：自分でかけるモードで GIMP式・360°・中心(40%,55%)→「自動で戻す」→候補1位の式名が GIMP、推定中心が正解±3%。
  - `hq restore`：「高精度復元」→ 実行エンジン表示が GPU、PSNR（高精度）＞ PSNR（単純）。
  - `large photo`（Review Focus）：6000×4000 のPNGをファイル入力→「縮小して処理」の通知、60秒以内に自動推定完了。
  - `exif rotated jpeg`（Review Focus）：Task 7 のテストと同じ orientation=6 JPEG を入力→表示の縦横が入れ替わる、JPEG表示に「向き」の理由。
  - `narrow layout`：幅 360px でスクショ、横スクロールなし（`document.documentElement.scrollWidth <= 360`）。
- [ ] **Step 2: 失敗を確認** — `node build.mjs && node test/e2e-ui.mjs`
- [ ] **Step 3: 実装** — build.mjs は template の差し込み口に各 src をそのまま埋め、engine の `<script id="engine-src">` は実行用。Worker は `new Blob([engineScript.textContent, workerScript.textContent])`。大画像は `createImageBitmap(file,{imageOrientation:'from-image'})` で読み、長辺4096へ縮小。WorkerプールN=min(hardwareConcurrency,4)。GPU→失敗/喪失時に CPU Worker へ。
- [ ] **Step 4: 成功を確認** — E2E 全 PASS、`npm test` も全 PASS
- [ ] **Step 5: スクショ目視** — 幅 1280/720/360、ライト/ダークで撮って Read で確認（重なり・はみ出しなし）
- [ ] **Step 6: Commit** — `git commit -am "feat(ui): worker pool, GPU/CPU restore, new controls"`

### Task 10: 最終検証と公開

**Files:**
- Modify: `bench/RESULTS.md`

- [ ] **Step 1: 全テスト** — `npm test && node build.mjs && node test/e2e-gpu.mjs && node test/e2e-ui.mjs` → 全 PASS
- [ ] **Step 2: 全件ベンチ** — `node bench/run.mjs --engine new` と `--engine legacy` → RESULTS.md に最終表（モデル別・JPEG別：正解比 −0.5dB 以内の割合、中央値PSNR、高精度復元の改善量、目標の達成/未達）
- [ ] **Step 3: 公開** — `mcp__claude-artifacts__publish_files` で slug `14675a21-555c-4918-a7f1-dd13191da47c`、base_version は `get_artifact` で取得した最新、files=[{as:'index.html', path:'/home/claude/swirl-lab/dist/index.html'}]
- [ ] **Step 4: Commit** — `git commit -am "chore: final bench results"`
