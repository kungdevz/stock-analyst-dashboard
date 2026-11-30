// Audit: which catalog metrics can we calculate ourselves from raw data
// (daily prices + income statement + balance sheet + cash flow), without Yahoo's
// precomputed statistics or analyst estimates? Compares "self" vs live dashboard values.
// Writes docs/metric-self-calc-audit.md
import fs from 'node:fs';
import { computeMetrics, pointsFor, scoreAgainst } from '../src/metrics.js';
import { installFetchCookie } from './lib/session.mjs';
// Every /api/stock route needs a signed-in session
await installFetchCookie(process.env.BASE_URL || 'http://localhost:3000');

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const SYMS = process.argv.slice(2).length ? process.argv.slice(2) : ['KBANK.BK', 'PTT.BK', 'CPALL.BK', 'TSLA', 'AAPL', 'MSFT'];

// Raw data each metric needs and the minimum history (P = trading days of prices, FY = fiscal years, Q = quarters)
const NEED = {
  priceChange1Day: ['Prices', '2 days'], priceChange5Day: ['Prices', '6 days'], priceChange1Month: ['Prices', '22 days'],
  priceChange3Month: ['Prices', '64 days'], priceChangeYTD: ['Prices', 'since 31 Dec'], priceChange1Year: ['Prices', '1 year'],
  relativeStrength1Year: ['Prices + index prices', '1 year'], movingAverage50Day: ['Prices', '50 days'],
  movingAverage200Day: ['Prices', '200 days'], rsi14Day: ['Prices', '15 days'], macdLine: ['Prices', '35 days'],
  volumeChange: ['Prices + volume', '31 days'],
  grossMargin: ['Income stmt', '1 FY'], operatingMargin: ['Income stmt', '1 FY'], netProfitMargin: ['Income stmt', '1 FY'],
  ebitdaMargin: ['Income stmt', '1 FY'], returnOnEquity: ['Income stmt + balance sheet', '1 FY'],
  returnOnAssets: ['Income stmt + balance sheet', '1 FY'], returnOnInvestedCapital: ['Income stmt + balance sheet', '1 FY'],
  operatingROIC: ['Income stmt + balance sheet', '1 FY'], epsBasic: ['Income stmt (+ FX)', '1 FY'], epsDiluted: ['Income stmt (+ FX)', '1 FY'],
  epsGrowthYoY: ['Income stmt', '2 FY'], netIncomeGrowthYoY: ['Income stmt', '2 FY'], revenueGrowthYoY: ['Income stmt', '2 FY'],
  ebitdaGrowthYoY: ['Income stmt', '2 FY'], profitMarginTrend: ['Income stmt', '6 FY (5-year trend)'],
  roeTrend: ['Income stmt + balance sheet', '6 FY (5-year trend)'], debtToEquity: ['Balance sheet', '1 FY'],
  currentRatio: ['Balance sheet', '1 Q'], quickRatio: ['Balance sheet', '1 Q'], interestCoverage: ['Income stmt', '1 FY'],
  dividendPayoutRatio: ['Cash flow + income stmt', '1 FY'], freeCashFlowMargin: ['Cash flow + income stmt', '1 FY'],
  operatingCashFlowMargin: ['Cash flow + income stmt', '1 FY'], qualityOfEarnings: ['Cash flow + income stmt', '1 FY'],
  operatingCashFlow: ['Cash flow (+ FX)', '1 FY'], investingCashFlow: ['Cash flow (+ FX)', '1 FY'], financingCashFlow: ['Cash flow (+ FX)', '1 FY'],
  freeCashFlow: ['Cash flow (+ FX)', '1 FY'], fcfMargin: ['Cash flow + income stmt', '1 FY'], ocfGrowthYoY: ['Cash flow', '2 FY'],
  fcfGrowthYoY: ['Cash flow', '2 FY'], capex: ['Cash flow (+ FX)', '1 FY'], capexRevenueRatio: ['Cash flow + income stmt', '1 FY'],
  capexOcfRatio: ['Cash flow', '1 FY'], debtRepayment: ['Cash flow (+ FX)', '1 FY'], dividendsPaid: ['Cash flow (+ FX)', '1 FY'],
  stockIssuanceRepurchase: ['Cash flow (+ FX)', '1 FY'], netChangeInCash: ['Cash flow (+ FX)', '1 FY'],
  ocfCoverage: ['Cash flow + balance sheet', '1 FY'], fcfCoverage: ['Cash flow + balance sheet', '1 FY'],
  cashConversionCycle: ['Balance sheet + income stmt', '1 FY'], daysSalesOutstanding: ['Balance sheet + income stmt', '1 FY'],
  daysInventoryOutstanding: ['Balance sheet + income stmt', '1 FY'], daysPayableOutstanding: ['Balance sheet + income stmt', '1 FY'],
  revenueGrowthQoQ: ['Income stmt', '2 Q'], epsGrowthQoQ: ['Income stmt', '2 Q'], netIncomeGrowthQoQ: ['Income stmt', '2 Q'],
  ebitdaGrowthQoQ: ['Income stmt', '2 Q'], operatingIncomeGrowthYoY: ['Income stmt', '2 FY'], grossProfitGrowthYoY: ['Income stmt', '2 FY'],
  freeCashFlowGrowthYoY: ['Cash flow', '2 FY'], freeCashFlowGrowthQoQ: ['Cash flow', '2 Q'], totalAssetsGrowthYoY: ['Balance sheet', '2 FY'],
  bookValueGrowthYoY: ['Balance sheet', '2 FY'], dividendGrowthYoY: ['Cash flow', '2 FY'],
  averageRevenueGrowth3Year: ['Income stmt', '4 FY'], averageEpsGrowth3Year: ['Income stmt', '4 FY'], averageNetIncomeGrowth3Year: ['Income stmt', '4 FY'],
  revenueCAGR5Year: ['Income stmt', '6 FY'], epsCAGR5Year: ['Income stmt', '6 FY'], operatingIncomeCAGR5Year: ['Income stmt', '6 FY'],
  assetGrowthRate: ['Balance sheet', '2 Q'], workingCapitalGrowth: ['Balance sheet', '2 FY'], shareholderEquityGrowth: ['Balance sheet', '2 FY'],
  peRatioTTM: ['Price + income stmt', '4 Q for true TTM'], peRatioForward: ['Analyst EPS estimates', '—'], peRatioNTM: ['Analyst EPS estimates', '—'],
  psRatioTTM: ['Price + shares + income stmt', '4 Q for true TTM'], pbRatio: ['Price + shares + balance sheet', '1 Q'],
  pcRatio: ['Price + shares + cash flow', '1 FY'], evToEbitda: ['Price + shares + debt + cash + income stmt', '1 FY'],
  evToRevenue: ['Price + shares + debt + cash + income stmt', '1 FY'], evToFcf: ['Price + shares + debt + cash + cash flow', '1 FY'],
  evToInvestedCapital: ['Price + shares + debt + cash + balance sheet', '1 FY'], pegRatio: ['Analyst EPS growth estimate', '—'],
  pegRatio5Year: ['Analyst 5-year growth estimate', '—'], priceToTangibleBook: ['Price + shares + balance sheet', '1 Q'],
  priceToOperatingCashFlow: ['Price + shares + cash flow', '4 Q for true TTM'], priceToFreeCashFlow: ['Price + shares + cash flow', '1 FY'],
  evMultiple: ['Price + shares + debt + cash + income stmt', '1 FY'], dividendYield: ['Price + shares + cash flow', '1 FY'],
  fcfYield: ['Price + shares + cash flow', '1 FY'], fcfYieldEnterprise: ['Price + shares + debt + cash + cash flow', '1 FY'],
  roeBasedPe: ['Price + income stmt + balance sheet', '1 FY'], roicBasedPe: ['Price + income stmt + balance sheet', '1 FY'],
  grahamNumber: ['Price + income stmt + balance sheet', '1 FY'], relativePeVsSector: ['Price + income stmt of every sector peer', '1 FY each']
};
const ANALYST = new Set(['peRatioForward', 'peRatioNTM', 'pegRatio', 'pegRatio5Year']);
const PEERS = new Set(['relativePeVsSector']);

const rows = {}; // key -> { def, cat, per: {sym: {live, self, lv, sv}} }
for (const cat of catalog.categories) for (const def of cat.metrics) rows[`${cat.id}:${def.key}`] = { def, cat: cat.name, per: {} };

for (const sym of SYMS) {
  const r = await fetch(`${process.env.BASE_URL || 'http://localhost:3000'}/api/stock/${sym}/full`);
  if (!r.ok) { console.log('skip', sym, r.status); continue; }
  const full = await r.json();
  const live = computeMetrics(full);
  // raw prices + the same statements as live, but no Yahoo key statistics / analyst data
  const self = computeMetrics(full, { asOf: Math.floor(Date.now() / 1000), noPublishLag: true });
  for (const row of Object.values(rows)) {
    const k = row.def.key;
    const sc = (x) => (x?.value == null ? null : scoreAgainst(x.scoreValue !== undefined ? x.scoreValue : x.value, pointsFor(row.def)));
    row.per[sym] = { lv: live[k]?.value ?? null, sv: self[k]?.value ?? null, ld: live[k]?.display, sd: self[k]?.display, ls: sc(live[k]), ss: sc(self[k]) };
  }
}

const close = (a, b) => a != null && b != null && (Math.abs(a - b) <= 0.02 * Math.max(Math.abs(a), Math.abs(b)) || Math.abs(a - b) < 1e-9);
const status = (row) => {
  const k = row.def.key;
  const ps = Object.values(row.per);
  const anySelf = ps.some((p) => p.sv != null), anyLive = ps.some((p) => p.lv != null);
  if (ANALYST.has(k)) return 'C';                                    // needs analyst forecasts
  if (PEERS.has(k)) return 'P';                                      // needs peer data
  if (!anySelf && !anyLive) return 'N';
  if (!anySelf) return 'Y';                                          // only Yahoo precomputed works today
  const both = ps.filter((p) => p.sv != null && p.lv != null);
  return both.every((p) => close(p.sv, p.lv)) ? 'A' : 'B';
};
const LABEL = {
  A: 'Self-calculated, matches live',
  B: 'Self-calculable, differs from live (live uses Yahoo TTM/precomputed value)',
  Y: 'Only from Yahoo statistics today',
  C: 'Needs analyst estimates (cannot self-calculate)',
  P: 'Self-calculable from peer statements (needs peer data)',
  N: 'No data for these stocks'
};

const list = Object.values(rows).map((row) => ({ ...row, st: status(row) }));
const counts = {};
for (const r of list) counts[r.st] = (counts[r.st] || 0) + 1;
const cov = (field) => Object.fromEntries(SYMS.map((s) => [s, list.filter((r) => r.per[s]?.[field] != null).length]));

const fmt = (d) => (d == null || d === 'N/A' ? '–' : d.replace(/\|/g, '/'));
let md = `# Metric self-calculation audit\n\nGenerated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from live Yahoo data for ${SYMS.join(', ')}.\n\n` +
  `**Self** = calculated by this project from raw data only: daily prices, income statement, balance sheet, cash flow (plus FX for USD thresholds). ` +
  `No Yahoo key statistics, no analyst estimates. **Live** = what the dashboard shows now (may use Yahoo's precomputed TTM values).\n\n` +
  `## Summary (${list.length} catalog rows)\n\n| Status | Rows |\n|---|---|\n` +
  Object.entries(LABEL).filter(([k]) => counts[k]).map(([k, v]) => `| ${v} | ${counts[k]} |`).join('\n') +
  `\n\nMetrics with a value, per stock:\n\n| Stock | Live | Self (raw data only) |\n|---|---|---|\n` +
  SYMS.map((s) => `| ${s} | ${cov('lv')[s]} | ${cov('sv')[s]} |`).join('\n') + '\n';

for (const cat of catalog.categories) {
  md += `\n## ${cat.name}\n\n| Metric | Status | Raw data needed | Min. history | ${SYMS.map((s) => `${s} live / self`).join(' | ')} |\n|---|---|---|---|${SYMS.map(() => '---').join('|')}|\n`;
  for (const r of list.filter((x) => x.cat === cat.name)) {
    const [need, hist] = NEED[r.def.key] || ['?', '?'];
    md += `| ${r.def.name} | ${r.st} | ${need} | ${hist} | ${SYMS.map((s) => { const p = r.per[s]; return p ? `${fmt(p.ld)} / ${fmt(p.sd)}` : '–'; }).join(' | ')} |\n`;
  }
}
md += `\nStatus codes: ${Object.entries(LABEL).map(([k, v]) => `**${k}** ${v}`).join(' · ')}\n`;
fs.mkdirSync(new URL('../docs/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../docs/metric-self-calc-audit.md', import.meta.url), md);

console.log('summary', counts);
console.log('coverage live', cov('lv'));
console.log('coverage self', cov('sv'));
for (const st of ['B', 'Y', 'C', 'P', 'N']) {
  const xs = list.filter((r) => r.st === st);
  if (!xs.length) continue;
  console.log(`\n${st} ${LABEL[st]}:`);
  for (const r of xs) console.log(`  ${r.def.key.padEnd(26)} ${SYMS.map((s) => `${s}:${fmt(r.per[s]?.ld)}|${fmt(r.per[s]?.sd)}`).join('  ')}`);
}
