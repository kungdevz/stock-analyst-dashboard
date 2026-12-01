// Fetch live /full data, run src/metrics.js, print every catalog metric and sanity-check it.
import fs from 'node:fs';
import { buildStockData } from '../src/metrics.js';
import { installFetchCookie } from './lib/session.mjs';
// Every /api/stock route needs a signed-in session
await installFetchCookie(process.env.BASE_URL || 'http://localhost:3000');

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const syms = process.argv.slice(2).length ? process.argv.slice(2) : ['KBANK.BK', 'TSLA', 'AAPL', 'PTT.BK', 'CPALL.BK', 'MSFT'];
const quiet = process.env.QUIET === '1';
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

for (const sym of syms) {
  const r = await fetch(`${process.env.BASE_URL || 'http://localhost:3000'}/api/stock/${sym}/full`);
  if (!r.ok) { console.log('FAIL fetch', sym, r.status); fail++; continue; }
  const d = buildStockData(await r.json(), catalog);
  // info-only metrics (inHealthScore: false) are shown but not counted
  const total = catalog.categories.reduce((a, c) => a + c.metrics.filter((m) => m.inHealthScore !== false).length, 0);
  console.log(`\n===== ${d.symbol} ${d.name} | ${d.price.current} ${d.currency} | Health ${d.overallHealth.score} ${d.overallHealth.grade} ${d.overallHealth.rating} | coverage ${d.coverage.available}/${d.coverage.total} | warnings ${JSON.stringify(d.warnings)}`);
  ok(d.coverage.total === total, `${sym} all ${total} catalog metrics present`);
  ok(d.overallHealth.score != null, `${sym} has health score`);
  for (const c of d.categories) {
    console.log(`  -- ${c.category}: ${c.categoryScore} (${c.available}/${c.total})`);
    for (const m of c.metrics) {
      if (!quiet) console.log(`     ${m.name.padEnd(36)} ${String(m.display).padEnd(30)} ${String(m.score ?? '-').padEnd(4)} ${m.rating.padEnd(5)} ${m.period}`);
      ok(!/NaN|undefined|Infinity/.test(m.display + m.period), `${sym} ${m.key} bad text: ${m.display} | ${m.period}`);
      ok(m.score == null || (m.score >= 0 && m.score <= 5), `${sym} ${m.key} score out of range ${m.score}`);
      ok((m.value == null) === (m.display === 'N/A'), `${sym} ${m.key} value/display mismatch`);
      ok(m.method === 'info' ? m.score == null : (m.method === null || m.method === 'fixed'), `${sym} ${m.key} without peers the method is fixed or info (${m.method})`);
    }
  }
}
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
