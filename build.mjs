// src を単一HTMLへ。dist/index.html（本体）と dist/harness.html（GPU/CPU 比較テスト用）を作る。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
const rd = f => readFileSync(new URL(f, import.meta.url), 'utf8');
const esc = s => s.replace(/<\/script/gi, '<\\/script');
mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
const engine = esc(rd('./src/engine.js')), gpu = esc(rd('./src/gpu.js'));
writeFileSync(new URL('./dist/harness.html', import.meta.url), `<!doctype html><meta charset=utf-8><title>harness</title><body>
<script id="engine-src">${engine}</script>
<script>${gpu}</script>
</body>`);
if (existsSync(new URL('./src/index.template.html', import.meta.url))) {
  let html = rd('./src/index.template.html');
  const parts = { ENGINE: engine, GPU: gpu, WORKER: esc(rd('./src/worker.js')), UI: esc(rd('./src/ui.js')) };
  for (const [k, v] of Object.entries(parts)) html = html.replace(`<!--${k}-->`, () => v);
  writeFileSync(new URL('./dist/index.html', import.meta.url), html);
}
console.log('built');
