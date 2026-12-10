/* Worker: SwirlEngine（同じ Blob の先頭に連結される）で推定タスクと CPU 復元を回す */
(function () {
  'use strict';
  const E = globalThis.SwirlEngine;
  let preps = null;
  self.onmessage = e => {
    const { id, op } = e.data;
    try {
      if (op === 'setup') { preps = E.makePreps(e.data.grays); self.postMessage({ id, result: true }); }
      else if (op === 'task') self.postMessage({ id, result: E.runTask(preps, e.data.task) });
      else if (op === 'recon') {
        let last = 0;
        const r = E.reconstruct(e.data.y, e.data.p, { ...e.data.opts, onProgress: f => { if (f - last >= 0.02 || f === 1) { last = f; self.postMessage({ id, progress: f }); } } });
        self.postMessage({ id, result: r }, [r.x.data.buffer, r.coverage.buffer]);
      } else if (op === 'jpegDenoise') {
        const r = E.jpegDenoise(e.data.img, e.data.info, e.data.opts || {});
        self.postMessage({ id, result: r }, r ? [r.data.buffer] : []);
      } else throw new Error('unknown op ' + op);
    } catch (err) { self.postMessage({ id, error: String((err && err.message) || err) }); }
  };
})();
