// Check the point-in-time history and that it never uses future data.
import fs from 'node:fs';
import { buildHistory, buildStockData, computeMetrics } from '../src/metrics.js';
import { installFetchCookie } from './lib/session.mjs';
import { compareNewestPeriod } from './lib/live-equality.mjs';
// Every /api/stock route needs a signed-in session
await installFetchCookie(process.env.BASE_URL || 'http://localhost:3000');

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const syms = process.argv.slice(2).length ? process.argv.slice(2) : ['KBANK.BK', 'TSLA'];
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

for (const sym of syms) {
  const r = await fetch(`${process.env.BASE_URL || 'http://localhost:3000'}/api/stock/${sym}/full`);
  const full = await r.json();
  ok(r.ok, `${sym} fetch ${r.status}`);
  const t0 = Date.now();
  const h = buildHistory(full, catalog);
  console.log(`\n${sym}: ${h.length} points in ${Date.now() - t0} ms, bars=${full.chart.timestamp.length}`);
  for (const p of h.filter((_, i) => i % 6 === 0 || i === h.length - 1)) {
    console.log(' ', p.date, p.live ? '(live)' : '      ', Object.entries(p.scores).map(([k, v]) => `${k.split(' ')[0]}=${v ?? '-'}`).join(' '));
  }
  ok(h.length >= 30, `${sym} has >=30 history points`);
  for (const p of h) for (const v of Object.values(p.scores)) ok(v == null || (v >= 0 && v <= 5), `${sym} ${p.date} score range ${v}`);

  // live point equals the dashboard's category scores
  const d = buildStockData(full, catalog);
  const live = h[h.length - 1].scores;
  for (const c of d.categories) ok(Math.abs((live[c.category] ?? -1) - (c.categoryScore ?? -1)) < 0.051, `${sym} live ${c.category} ${live[c.category]} vs ${c.categoryScore}`);

  // capture path: the newest Period scored by the Capture_Job equals the live scores on the same data
  // (Yahoo analyst estimates left out of both sides)
  const eq = compareNewestPeriod(full, catalog);
  for (const m of eq.mismatches) ok(false, `${sym} newest period ${eq.period} ${m.category}: live ${m.live} vs capture ${m.captured}`);
  console.log(`  capture path, newest period ${eq.period}: ${eq.compared} categories compared, ${eq.mismatches.length} differ`);

  // no look-ahead: an as-of date a year ago must not see the latest fiscal year
  const lastFY = (full.timeseries.TotalRevenue?.annual || []).at(-1)?.date;
  const yearAgo = Math.floor(Date.now() / 1000) - 365 * 86400;
  const old = computeMetrics(full, { asOf: yearAgo });
  ok(!String(old.revenueGrowthYoY.period).includes(`FY${lastFY?.slice(0, 4)}`) || new Date(lastFY) < new Date((yearAgo - 75 * 86400) * 1000),
    `${sym} as-of a year ago used FY${lastFY?.slice(0, 4)}: ${old.revenueGrowthYoY.period}`);
  console.log(`  as-of ${new Date(yearAgo * 1000).toISOString().slice(0, 10)}: revenue growth basis "${old.revenueGrowthYoY.period}", P/E ${old.peRatioTTM.display}`);
}
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
