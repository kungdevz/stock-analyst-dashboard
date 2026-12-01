// Property 14 (task 7.5): scoring the newest period reproduces the live dashboard's category scores (offline).
import fs from 'node:fs';
import fc from 'fast-check';
import { compareNewestPeriod } from './lib/live-equality.mjs';

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

const qDates = ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30'];

function buildFull({ base, growth, margin, drift, amp, debtRatio, eqRatio }) {
  const timestamp = [], close = [], volume = [];
  for (let t = Date.UTC(2023, 0, 2), i = 0; t <= Date.UTC(2025, 9, 15); t += 86400000) { // chart runs past the period end
    const dow = new Date(t).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    timestamp.push(t / 1000);
    close.push(Math.max(1, 50 + i * drift + amp * Math.sin(i / 17)));
    volume.push(1e6 + (i % 13) * 1e4);
    i++;
  }
  const chart = {
    meta: { symbol: 'FIX', currency: 'USD', financialCurrency: 'USD', regularMarketPrice: close.at(-1) },
    timestamp,
    indicators: { quote: [{ open: close, high: close, low: close, close, volume }] }
  };
  const rev = qDates.map((_, i) => Math.round(base * (1 + growth * i)));
  const ni = rev.map((r) => Math.round(r * margin * 100) / 100);
  const eps = ni.map((n) => Math.round((n / 20) * 1000) / 1000);
  const ocf = ni.map((n) => Math.round(n * 1.3 * 100) / 100);
  const fcf = ni.map((n) => Math.round(n * 0.9 * 100) / 100);
  const eq = rev.map((r) => Math.round(r * eqRatio));
  const debt = rev.map((r) => Math.round(r * debtRatio));
  const yearly = (arr) => [0, 1, 2, 3, 4].map((k) => arr[Math.min(k + 1, 6)] * 4);
  const series = (name, q, scaleAnnual = true) => [name, {
    annual: (scaleAnnual ? yearly(q) : yearly(q).map((v) => v / 4)).map((v, i) => ({ date: `${2020 + i}-12-31`, value: v })),
    quarterly: q.map((v, i) => ({ date: qDates[i], value: v }))
  }];
  const timeseries = Object.fromEntries([
    series('TotalRevenue', rev), series('NetIncome', ni), series('DilutedEPS', eps),
    series('OperatingCashFlow', ocf), series('FreeCashFlow', fcf),
    series('StockholdersEquity', eq, false), series('TotalDebt', debt, false)
  ]);
  return { symbol: 'FIX', chart, timeseries, priceCurrency: 'USD', financialCurrency: 'USD' };
}

// Feature: quarterly-history, Property 14: Scoring the newest period reproduces the live dashboard's category scores
// **Validates: Requirements 10.6**
try {
  fc.assert(fc.property(
    fc.record({
      base: fc.integer({ min: 50, max: 5000 }),
      growth: fc.double({ min: -0.03, max: 0.08, noNaN: true }),
      margin: fc.double({ min: 0.02, max: 0.4, noNaN: true }),
      drift: fc.double({ min: -0.01, max: 0.08, noNaN: true }),
      amp: fc.double({ min: 0, max: 10, noNaN: true }),
      debtRatio: fc.double({ min: 0.1, max: 2, noNaN: true }),
      eqRatio: fc.double({ min: 0.5, max: 3, noNaN: true })
    }),
    (p) => {
      const r = compareNewestPeriod(buildFull(p), catalog);
      if (r.period !== '2025-Q3' || r.compared <= 0 || r.mismatches.length) {
        console.log('counterexample', JSON.stringify(p), r.period, JSON.stringify(r.mismatches));
        return false;
      }
      return true;
    }
  ), { numRuns: 100 });
} catch (e) { ok(false, `Property 14: ${e.message}`); }

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
