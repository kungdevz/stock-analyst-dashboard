// Preload for test/capture-check.mjs: runs scripts/capture.mjs against a stub store and stub Yahoo api.
// Used as `node --require test/capture-cli-stubs.cjs scripts/capture.mjs ...`. Offline; touches no database.
//   CAPTURE_STUB_SYMBOLS  comma list put on one user's watchlist
//   CAPTURE_STUB_BAD      comma list of symbols whose full() fails
//   CAPTURE_STUB_FAIL_START=1  createStore() throws
//   CAPTURE_STUB_WRITES   file that receives one line per write (ensureTables, put, periods.put)
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const inject = (rel, exports) => {
  const file = require.resolve(path.join(root, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports, children: [], paths: [] };
};
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
const writeLog = (line) => { if (process.env.CAPTURE_STUB_WRITES) fs.appendFileSync(process.env.CAPTURE_STUB_WRITES, `${line}\n`); };

const fixtureTs = { TotalRevenue: { annual: [{ date: '2025-09-30', value: 120 }], quarterly: [{ date: '2025-09-30', value: 32 }] } };

inject('lib/store.js', {
  createStore() {
    if (process.env.CAPTURE_STUB_FAIL_START === '1') throw new Error('stub store unavailable');
    const blobs = new Map();
    const periods = new Map();
    return {
      ensureTables: async () => { writeLog('ensureTables'); },
      users: { list: async () => [{ watchlist: list(process.env.CAPTURE_STUB_SYMBOLS) }] },
      get: async (key) => (blobs.has(key) ? blobs.get(key) : null),
      put: async (key, value) => { writeLog(`put ${key}`); blobs.set(key, value); },
      periods: {
        get: async (s, p) => periods.get(`${s}|${p}`) || null,
        put: async (s, p, rec) => { writeLog(`periods.put ${s} ${p}`); periods.set(`${s}|${p}`, rec); },
        list: async (s) => [...periods].filter(([k]) => k.startsWith(`${s}|`)).map(([, v]) => v)
      }
    };
  }
});

inject('lib/api.js', {
  createApi() {
    const bad = new Set(list(process.env.CAPTURE_STUB_BAD));
    return {
      sectorPeers: async () => [],
      full: async (symbol) => (bad.has(symbol)
        ? { status: 500, body: { error: `stub failure for ${symbol}` } }
        : { status: 200, body: { symbol, summary: { assetProfile: {} }, timeseries: structuredClone(fixtureTs) } })
    };
  }
});
