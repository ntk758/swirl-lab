# 復元度向上（精密推定）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 自動推定の精度を上げて復元度を上げる：全状況でなめらかさ詰め、縮小されていない画像は補間の痕跡で仕上げ、上位3候補から選び直し、高精度復元の設定を計測で決める。

**Architecture:** `src/engine.js` に痕跡スコア（trace）・なめらかさ判定値（smooth）を追加し、`E.estimate` の後段に「候補3つ → なめらかさ詰め → 痕跡の仕上げ → 選び直し」を足す。重い計算は Worker（runTask の新しい種類）、なめらかさ詰めの復元は注入した `recon` 関数（UI では GPU、node では CPU）。状況別ベンチは `bench/make_fixtures.py --situations` と `bench/run.mjs --set situations`。

**Tech Stack:** 既存どおり（素の JS・WebGL2・Worker・node:test・Playwright・Python/scikit-image/scipy/Pillow）。

**Spec:** `docs/superpowers/specs/2026-12-10-precision-estimation-design.md`

## Global Constraints
- 単一 HTML、外部 fetch なし、eval 不使用、Worker は blob URL、画像は端末外へ送らない、ライブラリなし。
- 照合・評価の範囲は R ではなく `E.extent(p)` まで（|a(ρ)|·ρ ≥ 0.5 px の画素）。
- 痕跡が有意でない（z < z_thr、初期値 6）なら「痕跡あり」と表示しない。重ねがけは同じ設定 n=2〜4 のみ。
- 精度優先・上限時間なし。各段の終わりで「今の最良」を確定し、`shouldStop()` で打ち切れる。
- 調整は astronaut・coffee の行だけ、報告は chelsea・camera の行で。目標はその状況の全行で測る。
- 既存テスト（単体46・GPU 8・UI 6）を後退させない。

## Review Focus
- 設定の違う重ねがけ（quad の後に lin）：最後の1回分に痕跡が合っても、全体のカーブを「精密」と表示しない。（Task 3 に `mixed stacking is not labeled trace`）
- 渦のない写真に「自動で戻す」：痕跡の z が閾値を超えない。（Task 2 に `no trace on unswirled photo`）
- 「ここで止める」を押す：途中の最良がすぐ返り、画面が固まらない。（Task 9 に `stop returns best so far`）
- アプリが縮小した大きな写真：痕跡は消えているので痕跡段を飛ばし、60 秒以内に終わる。（Task 5 に `scaled input skips trace`、Task 9 の既存 large photo）
- 小さな画像・グレースケール：新しい段で例外を出さない。（Task 5 に `tiny and gray images run`）

---

## File Structure
- Modify `src/engine.js`：節を追加 — trace（HK, tracePrep, traceScore, traceZ, tracePolish, traceKernel, traceMultiplicity）、smooth（smoothJ, smoothRefine）、estimate 後段。
- Modify `src/worker.js`：変更なし（runTask 経由）。`src/ui.js`・`src/index.template.html`：進捗・停止・状況表示、GPU の recon 注入。
- Modify `bench/make_fixtures.py`（`--situations`）、`bench/run.mjs`（`--set situations`、状況別集計）、`bench/finalize.mjs`（状況別 RESULTS）。
- Create `test/trace.test.mjs`、`test/smooth.test.mjs`、`test/pipeline.test.mjs`、`bench/spike_g2b.mjs`（G2b 試作・使い捨てでなく合否記録用）。

共通型：既存の `Img`・`Params`・`NParams`。新規：
- `TraceCtx = { w, h, e: Float32Array, scale: number }`（元解像度の輝度の高周波量。scale = 推定に使う画像に対する倍率）
- `TraceResult = { np: NParams, F: number, z: number, kernel: 'bilinear'|'bicubic'|'bspline', n: number } | null`

---

### Task 1: 状況別フィクスチャと採点

**Files:** Modify `bench/make_fixtures.py`, `bench/run.mjs`, `bench/io.mjs`; Test `test/bench-io.test.mjs`

**Interfaces:**
- Produces: `bench/fixtures/situations.json` = `[{ id, base, model, truthModel, A, xn, yn, rn, k, situation: 'png'|'q90'|'q75'|'q50'|'rs075'|'rs050j85'|'bicubic'|'bspline'|'stack2png'|'stack2q90', traceExpected: boolean, n: 1|2, file, orig }]`（縮小行の orig は同じ倍率で縮小した元画像）。`io.mjs` に `situationRows()`。`run.mjs --set situations` で状況別表（正解比 −0.5/−3/−6 dB、単純と高精度の中央値、痕跡判定率2段、秒）。

- [ ] **Step 1: テスト** — `test/bench-io.test.mjs` に追加：`situation fixtures match engine forward model`：`png`・`bicubic`（kernel bicubic）・`rs075`（orig も縮小済み、PSNR は 30 dB 超で可）の各1件で、正解パラメータで元画像にかけた結果とフィクスチャの円内 PSNR > 45 dB（rs075 は > 30）。`stack2png` は quad を A/2 で2回かけたものと一致。
- [ ] **Step 2: 失敗を確認** — `node --test test/bench-io.test.mjs` → situationRows 未定義で FAIL
- [ ] **Step 3: 実装** — 中核48渦（4写真×exp/quad/lin×強さ[exp:10,25 / 他:360°,720°]×向き±、中心・半径は既存の割り当て規則）を8状況で描画＋重ねがけ32件（quad、PNG/q90）。双3次は Keys a=−0.5 を Python で実装、Bスプラインは `map_coordinates(order=3)`。縮小は Pillow LANCZOS。
- [ ] **Step 4: 生成と成功確認** — `python3 bench/make_fixtures.py --situations` → 416件、`node --test test/bench-io.test.mjs` PASS
- [ ] **Step 5: 現行版の基準値** — `node bench/run.mjs --engine new --set situations --subset 96 --out base-situations`（現行 a3a5d57 の推定。バックグラウンド可）
- [ ] **Step 6: Commit** — `git commit -am "bench: situation fixtures and scoring"`

### Task 2: 痕跡スコアと有意性

**Files:** Modify `src/engine.js`; Test `test/trace.test.mjs`

**Interfaces:**
- Produces: `E.HK(kernel, f) → number`；`E.tracePrep(img: Img) → TraceCtx`；`E.traceScore(ctx, np, kernel='bilinear') → number`（相関）；`E.traceZ(ctx, np, kernel) → { F, z }`（帰無＝中心を ±1.5〜3 px ずらした24点）；`E.traceKernel(ctx, np) → kernel`；`E.TRACE = { zThr: 6, useNorm: false }`。

- [ ] **Step 1: テスト**
  - `HK endpoints`：3方式で HK(k,0)=1（±1e-9）、HK(k,0.5)=0（±1e-9）、双線形 HK(0.25)=0.5。
  - `trace peaks at truth`：`astronaut_quad_360_n`（PNG）で traceScore(truth) > traceScore(中心+1px) かつ > traceScore(強さ×1.02)。
  - `extent is used for exp`：`chelsea_exp_10_p` で強さ×{0.86,0.93,1,1.07} の最大が ×1。
  - `trace is significant on png and absent when resized`：`astronaut_quad_360_n` で traceZ(truth).z ≥ 6。同じ行の rs075 版（正解換算）で z < 6。
  - `no trace on unswirled photo`（Review Focus）：coffee.png に任意の θ（quad A=3, 中心(0.4,0.5), rn .3）で z < 6。
  - `kernel identified`：bicubic 状況の1件で traceKernel = 'bicubic'、png の1件で 'bilinear'。
- [ ] **Step 2: 失敗を確認** — `node --test test/trace.test.mjs`
- [ ] **Step 3: 実装** — e(p)=(4L−上下左右)²、pred = HK(frac tx)²·HK(frac ty)²（tx,ty は `mapPoint(+1)`）、対象画素は |a|·ρ ≥ 0.5 かつ ρ ≤ extent。帰無の24点は半径 1.5,2.25,3 px × 8方向。z = (F − median)/(1.4826·MAD)。e_n（9×9 平均で割る）も実装し、tune 行の z 中央値が高い方を `useNorm` の既定に（ledger に数値）。
- [ ] **Step 4: 成功確認** — `node --test test/trace.test.mjs` PASS
- [ ] **Step 5: z_thr の決定** — `bench/run.mjs --set situations --trace-only`（正解パラメータで z を記録）で tune 行の traceExpected と非 expected を最もよく分ける値を `E.TRACE.zThr` に。
- [ ] **Step 6: Commit**

### Task 3: 針の仕上げと重ねがけ

**Files:** Modify `src/engine.js`; Test `test/trace.test.mjs`

**Interfaces:**
- Consumes: Task 2。
- Produces: `E.tracePolish(ctx, np, kernel) → { np, F, z }`（範囲 強さ±3%・半径±3%・中心±0.75px、刻み 1%/1%/0.25px→0.25%/0.25%/0.0625px、上限150回、z は終点のみ）；`E.traceRefine(ctx, np, jOf?: (np)=>Promise<number>) → Promise<TraceResult>`（n=1..4 の開始点 np/n で polish、z ≥ zThr の n のうち n 倍カーブの J 最小を採用。jOf 無しなら F 最大。採用条件：jOf があれば J(n倍) ≤ 1.02·J(np)）。

- [ ] **Step 1: テスト**
  - `polish converges from offset`：`coffee_lin_360_n`（PNG）で正解から 中心+0.5px・強さ×1.015 ずらして開始 → 中心誤差 < 0.15 px、|強さ比−1| < 0.004、z ≥ zThr。
  - `stacking detected`：`stack2png` の1件、粗い開始点＝正解の全体カーブ（quad A）で traceRefine → n=2、返る np の強さが A の ±1%。
  - `single application n=1`：png の1件で n=1。
  - `mixed stacking is not labeled trace`（Review Focus）：astronaut に quad(A=3,R=.42) の後 lin(A=2.5,R=.2) を同中心でかけた画像、開始点＝自由カーブの当てはめ結果、jOf に smoothJ を渡す → null（または J 条件で不採用）。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装** — 既存 `patternSearch` を F の符号反転で再利用。
- [ ] **Step 4: 成功確認** — `node --test test/trace.test.mjs` PASS
- [ ] **Step 5: Commit**

### Task 4: なめらかさ判定値となめらかさ詰め（効果の確認つき）

**Files:** Modify `src/engine.js`; Test `test/smooth.test.mjs`

**Interfaces:**
- Produces: `E.smoothJ(y: Img, p: Params, x: Img, reg) → number`（V 上の hTV(x)/hTV(y∘src)）；`E.smoothRefine(y, np, { recon, iters=20, maxEvals=40, shouldStop }) → Promise<NParams & { J }>`（`recon(y, p, opts) → Promise<{x, reg}>`、既定は CPU の `E.reconstruct` を包んだもの。作業解像度は呼び出し側で ≤768 px）；`E.SMOOTH = { enabled: true, iters: 20 }`。

- [ ] **Step 1: テスト**
  - `J lower at truth than at 0.9 and 1.1 strength`：rs075 の quad 1件で J(正解) < J(強さ×0.9) かつ < J(×1.1)。
  - `smoothRefine reduces strength error on resized`：rs075 の3件（tune）、開始点＝正解の強さ×0.9・半径×1.05 → 終点の |強さ比−1| の平均が開始点より小さく、かつ C1 の refineParams の終点より小さい。
- [ ] **Step 2: 失敗を確認**
- [ ] **Step 3: 実装** — 15点格子→パターン探索（設計 6.2 の刻み）。hTV は既存 Huber δ を使用。
- [ ] **Step 4: 成功確認**
- [ ] **Step 5: 効果の確認（ゲート）** — tune 行の situations から縮小あり・なし各12行、現行の最終推定から smoothRefine した場合の単純逆変換 PSNR 中央値を比較。両方で上がらなければ `E.SMOOTH.enabled=false` にして ledger に数値と Ruling。反復数 {10,20} の精度と時間もここで決める。
- [ ] **Step 6: Commit**

### Task 5: 推定パイプラインへの組み込み

**Files:** Modify `src/engine.js`; Test `test/pipeline.test.mjs`

**Interfaces:**
- Consumes: Task 2–4。
- Produces: `E.estimate(img, { autoCenter, hint, scaled, recon, shouldStop }, makeRunner, onProgress)` の戻り値に `situation: 'trace'|'smooth'`、`trace: TraceResult|null` を追加。onProgress の段に `'smooth'`・`'trace'`。runTask の新しい種類 `{ kind: 'trace', np, kernel? }`（Worker 側で元解像度の TraceCtx を保持：makeRunner の grays に `full` の輝度を渡す）。候補は中心が 0.03 以上離れた上位3つ。選び直しは設計 6.1。`scaled: true` のときは痕跡段を飛ばす。

- [ ] **Step 1: テスト**
  - `png strong swirl reaches truth`：`astronaut_quad_720_p`（PNG）→ situation 'trace'、中心誤差 < 0.5 px、|強さ比−1| < 0.01、単純逆変換 PSNR ≥ 正解の −0.5 dB。
  - `resized uses smooth`：rs075 の1件 → situation 'smooth'、trace null。
  - `scaled input skips trace`（Review Focus）：png の1件を `scaled: true` で → trace 段の onProgress が呼ばれない。
  - `stop returns best so far`：`shouldStop` が 'smooth' 開始後に true を返す → 例外なく cands[0] が返る。
  - `tiny and gray images run`（Review Focus）：40×30 のグレースケール（c=1）と 40×30 RGB で例外なし。
  - 既存の `test/rank.test.mjs` が通る。
- [ ] **Step 2: 失敗を確認** — `node --test test/pipeline.test.mjs`
- [ ] **Step 3: 実装** — 推定は従来の段の後に、候補ごと smoothRefine（作業解像度 ≤768）→ traceRefine（元解像度、影響範囲の切り抜き）。中心の取りこぼし対策の候補数（Task 7）は定数 `E.CAND = { texture: 4, fit: 2 }` で。
- [ ] **Step 4: 成功確認** — `npm test`（全体）PASS
- [ ] **Step 5: Commit**

### Task 6: 高精度復元の設定と補間方式

**Files:** Modify `src/engine.js`, `bench/run.mjs`; Test `test/recon.test.mjs`

**Interfaces:**
- Produces: `E.RECON` の λ・δ・iters を掃引結果に更新。`E.reconstruct` に `kernel` を UI から渡す（痕跡で 'bicubic' と判定、'bspline' は 'bicubic' で近似）。

- [ ] **Step 1: テスト** — `bicubic fixture prefers bicubic recon`：bicubic 状況の1件、正解パラメータで kernel 'bicubic' の復元 PSNR ≥ 'bilinear' の復元。
- [ ] **Step 2: 失敗確認 → 実装（必要なら）→ 成功確認**
- [ ] **Step 3: 掃引** — `node bench/run.mjs --set situations --sweep-recon --bases astronaut,coffee`（λ{0.5,1,2}×δ{2,4,8}×iters{60,120}、正解パラメータ、縮小あり/なし別の中央値）。決定値を `E.RECON` に、ledger に表。
- [ ] **Step 4: Commit**

### Task 7: 中心候補の数

**Files:** Modify `src/engine.js`

- [ ] **Step 1: 計測** — tune 行で `E.CAND` を {4+2, 6+3, 8+4} にして、真の中心（0.03 以内）が候補に入る割合と推定時間。取りこぼしが減る最小の組を採用（ledger）。
- [ ] **Step 2: `npm test` PASS → Commit**

### Task 8: G2b 本格版の試作（合否つき）

**Files:** Create `bench/spike_g2b.mjs`; 合格時のみ Modify `src/engine.js` と Task 5 の流れ

- [ ] **Step 1: 試作1（画素ごとの補正量モデルの輪走査）** — 時間の目安 60 分。粗い推定（現行の最終推定）から出発。
- [ ] **Step 2: 合否判定** — 設計 6.3 の基準（tune の PNG・q90 中強度で「中心 0.5 px 以内かつ強さ 2% 以内」60% 以上、縮小ありの誤検出 5% 以下、1候補 60 秒以内）。`node bench/spike_g2b.mjs` の出力を ledger に。
- [ ] **Step 3: 不合格なら試作2（局所スペクトル法）** — 同じ基準・時間の目安 60 分。
- [ ] **Step 4: どちらも不合格なら組み込まない**（Ruling と数値を ledger に）。合格なら traceRefine の前段として組み込み、`test/pipeline.test.mjs` に `g2b from coarse` を追加して PASS → Commit。

### Task 9: 画面

**Files:** Modify `src/ui.js`, `src/index.template.html`; Test `test/e2e-ui.mjs`

**Interfaces:**
- Consumes: Task 5 の `situation`・`trace`。UI は `recon` に GPU（`gpu.reconstruct` の iters 指定版）を渡し、無ければ undefined（CPU）。

- [ ] **Step 1: テスト**（e2e に追加）
  - `situation shown`：サンプル（自分でかける・JPEG なし）で自動推定 → `#situation` に「補間の痕跡と一致」。JPEG 50 を選ぶと「痕跡は見つかりませんでした」または「一致」のどちらか（例外なし）。
  - `stop returns best so far`（Review Focus）：自動推定開始 1 秒後に `#stopBtn` → 5 秒以内に `#estModel` が出る。
  - 既存6件 PASS（large photo 60 秒以内を含む）。
- [ ] **Step 2: 失敗を確認** — `node build.mjs && node test/e2e-ui.mjs`
- [ ] **Step 3: 実装** — 設計 6.7 の文言どおり。`#stopBtn` は自動推定中だけ表示。
- [ ] **Step 4: 成功確認・スクショ確認（1280/720 ダーク/360）**
- [ ] **Step 5: Commit**

### Task 10: 最終ベンチ・レビュー・公開

- [ ] **Step 1: 全テスト** — `npm test && node build.mjs && node test/e2e-gpu.mjs && node test/e2e-ui.mjs`
- [ ] **Step 2: 状況別ベンチ** — `bench/run.mjs --set situations --subset 128 --hq --out final2`（バックグラウンド、再開可能に）→ `bench/finalize.mjs --set situations` で RESULTS.md に状況別表（現行版との比較、目標の達成/未達）。
- [ ] **Step 3: 公開** — `publish_files`（slug `14675a21-555c-4918-a7f1-dd13191da47c`、list_files → get_artifact で base_version）。
- [ ] **Step 4: Commit**
