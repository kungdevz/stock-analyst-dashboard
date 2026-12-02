// Preload for test servers (node --require): makes lib/capture.js#runCapture fast and offline.
// Every run is cut to at most 3 symbols, each taking ~600 ms and failing without a network call, so
// the real lib/capture-job.js (status records, progress, run history) is exercised without Yahoo.
'use strict';
const Module = require('node:module');
const path = require('node:path');

const target = path.join(__dirname, '..', '..', 'lib', 'capture.js');
const origLoad = Module._load;
let patched = false;
Module._load = function (request, parent, isMain) {
  const exp = origLoad.apply(this, arguments);
  if (!patched) {
    let file = null;
    try { file = Module._resolveFilename(request, parent, isMain); } catch { /* not resolvable */ }
    if (file === target && exp && typeof exp.runCapture === 'function') {
      patched = true;
      const real = exp.runCapture;
      exp.runCapture = (args = {}) => {
        const symbols = (args.symbols && args.symbols.length ? args.symbols : ['STUBA', 'STUBB', 'STUBC']).slice(0, 3);
        return real({
          ...args,
          symbols,
          peersOf: async () => [],
          buildFull: async () => { await new Promise((r) => setTimeout(r, 600)); throw new Error('stub capture failure'); }
        });
      };
    }
  }
  return exp;
};
