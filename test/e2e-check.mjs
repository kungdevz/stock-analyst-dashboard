// Server check: static files are served, /full returns data, bad symbols return clean errors.
const BASE = 'http://localhost:3000';
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };

for (const p of ['/', '/src/dashboard.js', '/src/metrics.js', '/data/metrics-catalog.json', '/styles.css']) {
  const r = await fetch(BASE + p);
  ok(r.ok, `GET ${p} -> ${r.status}`);
}

for (const sym of ['KBANK.BK', 'KBANK', 'TSLA']) {
  const r = await fetch(`${BASE}/api/stock/${sym}/full`);
  const d = r.ok ? await r.json() : {};
  ok(r.ok && d.chart?.timestamp?.length > 200 && d.summary && Object.keys(d.timeseries || {}).length > 10,
    `/full ${sym} -> ${r.status} symbol=${d.symbol} bars=${d.chart?.timestamp?.length} statements=${Object.keys(d.timeseries || {}).length} index=${d.index?.symbol}:${d.index?.chart?.timestamp?.length} warnings=${JSON.stringify(d.warnings)}`);
}

const bad = await fetch(`${BASE}/api/stock/NOTAREALXX/full`);
ok(bad.status === 404, `unknown symbol -> ${bad.status}`);
const inj = await fetch(`${BASE}/api/stock/${encodeURIComponent('<script>')}/full`);
ok(inj.status === 400, `invalid characters -> ${inj.status}`);

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
