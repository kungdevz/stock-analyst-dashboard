// Task 7.4: the newest Period scored by the capture path equals the live dashboard (offline fixture).
// **Validates: Requirements 10.6**
import fs from 'node:fs';
import { compareNewestPeriod } from './lib/live-equality.mjs';

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

// Deterministic price chart: business days from 2023-01-02 to 2025-09-30 (the newest Period end).
const timestamp = [], close = [], volume = [];
for (let t = Date.UTC(2023, 0, 2), i = 0; t <= Date.UTC(2025, 8, 30); t += 86400000) {
  const dow = new Date(t).getUTCDay();
  if (dow === 0 || dow === 6) continue;
  timestamp.push(t / 1000);
  close.push(50 + i * 0.03 + 5 * Math.sin(i / 17));
  volume.push(1e6 + (i % 13) * 1e4);
  i++;
}
const chart = {
  meta: { symbol: 'FIX', currency: 'USD', financialCurrency: 'USD', regularMarketPrice: close.at(-1) },
  timestamp,
  indicators: { quote: [{ open: close, high: close, low: close, close, volume }] }
};
const qDates = ['2024-03-31', '2024-06-30', '2024-09-30', '2024-12-31', '2025-03-31', '2025-06-30', '2025-09-30'];
const series = (name, annual, quarterly) => [name, {
  annual: annual.map((v, i) => ({ date: `${2020 + i}-12-31`, value: v })),
  quarterly: quarterly.map((v, i) => ({ date: qDates[i], value: v }))
}];
const timeseries = Object.fromEntries([
  series('TotalRevenue', [400, 440, 480, 530, 580], [140, 145, 150, 155, 160, 165, 170]),
  series('NetIncome', [40, 46, 50, 58, 64], [15, 16, 17, 18, 19, 20, 21]),
  series('DilutedEPS', [2, 2.2, 2.4, 2.8, 3.1], [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1.0]),
  series('OperatingCashFlow', [60, 66, 70, 78, 85], [20, 21, 22, 23, 24, 25, 26]),
  series('FreeCashFlow', [40, 44, 47, 52, 57], [13, 14, 15, 16, 16, 17, 18]),
  series('StockholdersEquity', [300, 320, 350, 380, 410], [390, 395, 400, 410, 415, 420, 430]),
  series('TotalDebt', [100, 100, 110, 110, 120], [110, 112, 115, 118, 120, 120, 125])
]);
const full = { symbol: 'FIX', chart, timeseries, priceCurrency: 'USD', financialCurrency: 'USD' };

const r = compareNewestPeriod(full, catalog);
ok(r.period === '2025-Q3', `newest period is 2025-Q3, got ${r.period}`);
ok(r.compared > 0, 'at least one category compared');
for (const m of r.mismatches) ok(false, `${m.category}: live ${m.live} vs capture ${m.captured}`);
console.log(`newest period ${r.period}: ${r.compared} categories compared, ${r.mismatches.length} differ`);
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
