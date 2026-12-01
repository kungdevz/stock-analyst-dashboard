// Fetch live /full data, run src/metrics.js, print every catalog metric and sanity-check it.
import fs from 'node:fs';
import fc from 'fast-check';
import { buildStockData, computeMetrics, ttm, relativePeVsSector, scoreAgainst, peerBand } from '../src/metrics.js';
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

// ---- TTM helper (offline checks; run before any live fetch)
const qDate = (i) => new Date(Date.UTC(2018, 2 + 3 * i, 0)).toISOString().slice(0, 10); // quarter-ends, i quarters after 2017-12-31
const fyOf = (v) => [{ date: '2023-12-31', value: v }];
{
  // Example: 4 consecutive quarters sum and label the covered range
  const ts = { Rev: { quarterly: [1, 2, 3, 4].map((v, i) => ({ date: qDate(i), value: v })), annual: fyOf(99) } };
  const r = ttm(ts, 'Rev');
  ok(r.value === 10 && r.label === `TTM ${qDate(0)}..${qDate(3)}` && !r.fellBackToFY, 'ttm sums 4 consecutive quarters');
  // Example: fewer than 4 quarters falls back to FY with the "FY, not TTM" label
  const few = ttm({ Rev: { quarterly: [{ date: qDate(0), value: 1 }], annual: fyOf(99) } }, 'Rev');
  ok(few.value === 99 && few.label === 'FY, not TTM' && few.fellBackToFY === true, 'ttm labels FY fallback "FY, not TTM"');
  // Example: a skipped quarter (non-consecutive) falls back to FY
  const gap = [0, 1, 3, 4].map((i) => ({ date: qDate(i), value: 5 }));
  const g = ttm({ Rev: { quarterly: gap, annual: fyOf(42) } }, 'Rev');
  ok(g.value === 42 && g.label === 'FY, not TTM', 'ttm falls back to FY when quarters are not consecutive');
  // No data at all
  ok(ttm({}, 'Rev').value === null, 'ttm returns null value without data');
}
// Feature: quarterly-history, Property 1: TTM is the sum of 4 consecutive quarters, with fallback labelled
// Validates: Requirements 1.1, 1.2, 1.4
{
  const vals = fc.array(fc.integer({ min: -1e6, max: 1e6 }), { minLength: 4, maxLength: 12 });
  const prop = fc.property(vals, fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 2 }), fc.boolean(), fc.integer({ min: -1e6, max: 1e6 }),
    (vs, start, gapAt, consecutive, fy) => {
      // consecutive: indexes start..start+n-1; otherwise skip one quarter before the last-4 window entry gapAt+1
      const n = vs.length;
      const idx = vs.map((_, i) => start + i);
      if (!consecutive) for (let i = n - 3 + gapAt; i < n; i++) idx[i] += 1; // gap inside the last 4 quarters
      const quarterly = vs.map((v, i) => ({ date: qDate(idx[i]), value: v }));
      const r = ttm({ Rev: { quarterly, annual: fyOf(fy) } }, 'Rev');
      if (consecutive) {
        const last4 = vs.slice(-4);
        return r.value === last4.reduce((a, b) => a + b, 0) && r.label === `TTM ${quarterly[n - 4].date}..${quarterly[n - 1].date}` && r.fellBackToFY === false;
      }
      return r.value === fy && r.label === 'FY, not TTM' && r.fellBackToFY === true;
    });
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 1 failed: ${e.message}`); }
}

// ---- Value_Source (offline, synthetic data through computeMetrics)
const SOURCES = ['self', 'yahoo-fallback', 'yahoo-estimate'];
const rw = (v) => ({ raw: v });
const nowS = Math.floor(Date.now() / 1000);
const dayChart = (n, base) => ({
  meta: { currency: 'USD', regularMarketPrice: base, regularMarketVolume: 1e6 },
  timestamp: Array.from({ length: n }, (_, i) => nowS - (n - i) * 86400),
  indicators: { quote: [{ close: Array.from({ length: n }, (_, i) => base * (1 + 0.1 * Math.sin(i / 9))), volume: Array.from({ length: n }, () => 1e6) }] }
});
// Synthetic /full payload. `o` toggles which inputs exist so own and Yahoo values can be present or absent.
function synth(o = {}) {
  const base = o.price ?? 50;
  const qs = [0, 1, 2, 3, 4].map((i) => qDate(24 + i)); // 5 consecutive quarter-ends
  const mk = (name, f) => ({ [name]: { quarterly: qs.map((d, i) => ({ date: d, value: f(i) })), annual: [{ date: qs[4], value: f(0) * 4 }] } });
  const ts = o.noStatements ? {} : {
    ...mk('TotalRevenue', (i) => 1000 + i), ...mk('NetIncome', (i) => 100 + i), ...mk('DilutedEPS', (i) => 1 + i / 100),
    ...mk('EBITDA', (i) => 200 + i), ...mk('OperatingCashFlow', (i) => 150 + i), ...mk('CashDividendsPaid', () => -10),
    ...mk('StockholdersEquity', () => 2000), ...mk('TotalDebt', () => 500), ...mk('OrdinarySharesNumber', () => 100)
  };
  const yahoo = o.noYahoo ? {} : {
    summaryDetail: { trailingPE: rw(21), priceToSalesTrailing12Months: rw(3), forwardPE: rw(18), marketCap: rw(5000), dividendRate: rw(1), payoutRatio: rw(0.3) },
    defaultKeyStatistics: { priceToBook: rw(2.2), enterpriseToEbitda: rw(9), enterpriseToRevenue: rw(2), enterpriseValue: rw(5500), pegRatio: rw(1.5), forwardPE: rw(18), nextFiscalYearEnd: rw(nowS + 200 * 86400) },
    financialData: { operatingCashflow: rw(700) },
    earningsTrend: { trend: [{ period: '0y', earningsEstimate: { avg: rw(4) }, growth: rw(0.1) }, { period: '+1y', earningsEstimate: { avg: rw(5) }, growth: rw(0.12) }] }
  };
  return { chart: dayChart(o.days ?? 260, base), summary: { price: {}, ...yahoo }, timeseries: ts, fx: { USD: 1 }, priceCurrency: 'USD', financialCurrency: 'USD' };
}
{
  const FLIPPED = ['peRatioTTM', 'psRatioTTM', 'pbRatio', 'evToEbitda', 'evToRevenue', 'priceToOperatingCashFlow', 'dividendPayoutRatio'];
  const ANALYST = ['peRatioForward', 'peRatioNTM', 'pegRatio', 'pegRatio5Year'];
  // Example: own and Yahoo value both exist -> source self and yahooValue carried alongside
  const R = computeMetrics(synth());
  for (const k of FLIPPED) {
    ok(R[k]?.value != null && R[k].source === 'self', `${k} has own value with source self`);
    ok(typeof R[k]?.yahooValue === 'number' && R[k].yahooDisplay != null, `${k} carries yahooValue when own and Yahoo values exist`);
  }
  // Example: no statements -> Yahoo value is used and labelled yahoo-fallback
  const F2 = computeMetrics(synth({ noStatements: true }));
  for (const k of FLIPPED) if (F2[k]?.value != null) ok(F2[k].source === 'yahoo-fallback', `${k} without own value is yahoo-fallback`);
  // Example: analyst metrics are always yahoo-estimate, with or without a value
  for (const [label, d] of [['full', synth()], ['no-yahoo', synth({ noYahoo: true })]]) {
    const A = computeMetrics(d);
    for (const k of ANALYST) ok(A[k]?.source === 'yahoo-estimate', `${k} is yahoo-estimate (${label})`);
  }
  ok(ANALYST.some((k) => R[k].value != null), 'at least one analyst metric has a value in the synthetic data');
}
// Feature: quarterly-history, Property 2: Every metric with a value carries a Value_Source
// Validates: Requirements 2.4
{
  const flags = fc.record({
    noStatements: fc.boolean(), noYahoo: fc.boolean(),
    days: fc.constantFrom(10, 40, 120, 260), price: fc.integer({ min: 1, max: 500 })
  });
  const prop = fc.property(flags, (o) => {
    const R = computeMetrics(synth(o));
    return Object.entries(R).every(([, m]) => m.value == null || SOURCES.includes(m.source));
  });
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 2 failed: ${e.message}`); }
}
// Feature: quarterly-history, Property 3: Relative P/E is the stock's P/E divided by the median of peers' valid TTM-based P/E, computed only from peers with positive TTM earnings
// Validates: Requirements 4.1, 4.2, 4.3, 4.4
{
  const peer = fc.record({
    price: fc.integer({ min: 1, max: 1000 }),
    ttmEps: fc.oneof(fc.integer({ min: -50, max: 0 }), fc.integer({ min: 1, max: 100 }))
  });
  const prop = fc.property(fc.integer({ min: 1, max: 200 }), fc.array(peer, { maxLength: 15 }), (stockPe, ps) => {
    const peers = ps.map((p, i) => ({ symbol: `P${i}`, ...p }));
    const r = relativePeVsSector(stockPe, peers);
    const pes = peers.filter((p) => p.ttmEps > 0).map((p) => p.price / p.ttmEps).sort((a, b) => a - b);
    if (r.source !== 'self') return false;
    if (pes.length < 3) return r.value === null && typeof r.period === 'string' && r.period.includes('Fewer than 3');
    const m = pes.length % 2 ? pes[(pes.length - 1) / 2] : (pes[pes.length / 2 - 1] + pes[pes.length / 2]) / 2;
    return Math.abs(r.value - stockPe / m) < 1e-9 * Math.max(1, stockPe / m) && r.count === pes.length;
  });
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 3 failed: ${e.message}`); }
}
// ---- Honest spans (offline, synthetic annual statements through computeMetrics)
const SPAN5 = ['revenueCAGR5Year', 'epsCAGR5Year', 'operatingIncomeCAGR5Year', 'profitMarginTrend', 'roeTrend'];
const SPAN3 = ['averageRevenueGrowth3Year', 'averageEpsGrowth3Year', 'averageNetIncomeGrowth3Year'];
// n fiscal years ending FY2025; v(i) gives a positive value for year index i (0 = oldest)
function spanData(n, v = (i) => 100 + 10 * i) {
  const yr = (i) => 2025 - (n - 1) + i;
  const mk = (name, f) => ({ [name]: { annual: Array.from({ length: n }, (_, i) => ({ date: `${yr(i)}-12-31`, value: f(i) })), quarterly: [] } });
  const ts = { ...mk('TotalRevenue', (i) => v(i) * 10), ...mk('NetIncome', (i) => v(i)), ...mk('DilutedEPS', (i) => v(i) / 10),
    ...mk('OperatingIncome', (i) => v(i) * 2), ...mk('StockholdersEquity', (i) => v(i) * 5), ...mk('TotalAssets', (i) => v(i) * 20) };
  return { chart: dayChart(260, 50), summary: { price: {} }, timeseries: ts, fx: { USD: 1 }, priceCurrency: 'USD', financialCurrency: 'USD' };
}
const spanText = (yrs, cap) => (yrs < cap ? `${yrs} years` : `${cap}-year`);
const spanOk = (R, key, cap, n) => {
  const yrs = Math.min(cap, n - 1);
  const m = R[key];
  return m && m.value != null && m.period.includes(spanText(yrs, cap)) && m.period.includes(`FY${2025 - yrs}–FY2025`)
    && m.nameSuffix === (yrs < cap ? `${yrs} years` : `${cap}-Year`);
};
{
  // Boundary examples: 5 vs 6 fiscal years (5-year cap), 3 vs 4 (3-year cap)
  const R5 = computeMetrics(spanData(5), { noPublishLag: true });
  const R6 = computeMetrics(spanData(6), { noPublishLag: true });
  for (const k of SPAN5) {
    ok(R5[k].value != null && R5[k].period.includes('4 years: FY2021–FY2025'), `${k} with 5 fiscal years says 4 years`);
    ok(R6[k].value != null && R6[k].period.includes('5-year: FY2020–FY2025'), `${k} with 6 fiscal years says 5-year`);
  }
  const R3 = computeMetrics(spanData(3), { noPublishLag: true });
  const R4 = computeMetrics(spanData(4), { noPublishLag: true });
  for (const k of SPAN3) {
    ok(R3[k].value != null && R3[k].period.includes('2 years: FY2023–FY2025'), `${k} with 3 fiscal years says 2 years`);
    ok(R4[k].value != null && R4[k].period.includes('3-year: FY2022–FY2025'), `${k} with 4 fiscal years says 3-year`);
  }
  const R7 = computeMetrics(spanData(7), { noPublishLag: true });
  ok(SPAN5.every((k) => R7[k].period.includes('5-year: FY2020–FY2025')) && SPAN3.every((k) => R7[k].period.includes('3-year: FY2022–FY2025')), '7 fiscal years stay capped');
}
// Feature: quarterly-history, Property 4: Multi-year span never exceeds its cap and the label states the real span
// Validates: Requirements 5.1, 5.2, 5.3, 5.4
{
  const prop = fc.property(fc.integer({ min: 2, max: 10 }), fc.array(fc.integer({ min: 50, max: 500 }), { minLength: 10, maxLength: 10 }), (n, base) => {
    const R = computeMetrics(spanData(n, (i) => base[i] + 20 * i), { noPublishLag: true });
    return SPAN5.every((k) => spanOk(R, k, 5, n)) && SPAN3.every((k) => spanOk(R, k, 3, n));
  });
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 4 failed: ${e.message}`); }
}
// ---- Merged-period metrics (offline): saved Period_Records + Yahoo timeseries through api.full, then metrics
// Validates: Requirements 1.1, 5.3
{
  const { default: apiMod } = await import('../lib/api.js');
  const SYM = 'MRG';
  // Yahoo returns 4 fiscal years (FY2022..FY2025) and only the last 2 quarters of 4 consecutive ones
  const yahoo = spanData(4);
  yahoo.symbol = SYM;
  yahoo.timeseries.TotalRevenue.quarterly = [26, 27].map((i) => ({ date: qDate(i), value: 1000 * (i - 23) }));
  // Saved periods: FY2020 and FY2021 (older than Yahoo's annuals), plus the 2 earlier quarters
  const rec = (kind, periodEnd, raw) => ({ period: periodEnd, kind, periodEnd, raw });
  const saved = [
    rec('annual', '2020-12-31', { TotalRevenue: 700, NetIncome: 70, DilutedEPS: 7, OperatingIncome: 140, StockholdersEquity: 350, TotalAssets: 1400 }),
    rec('annual', '2021-12-31', { TotalRevenue: 800, NetIncome: 80, DilutedEPS: 8, OperatingIncome: 160, StockholdersEquity: 400, TotalAssets: 1600 }),
    ...[24, 25].map((i) => rec('quarterly', qDate(i), { TotalRevenue: 1000 * (i - 23) }))
  ];
  const run = async (periods) => {
    const store = {
      get: async (k) => (k === `full2:${SYM}` ? yahoo : null),
      put: async (k, o) => o,
      cached: async (k, a, fn) => fn(),
      periods: { list: async () => periods }
    };
    const silent = { error() {}, warn() {}, info() {}, log() {} };
    const r = await apiMod.createApi({ store, logger: silent }).full(SYM);
    return r.body;
  };
  const merged = await run(saved);
  const plain = await run([]);

  // TTM: 4 consecutive quarters only exist after merging (qDate 24..27 -> 1000+2000+3000+4000)
  const t = ttm(merged.timeseries, 'TotalRevenue');
  ok(t.value === 10000 && !t.fellBackToFY && t.label === `TTM ${qDate(24)}..${qDate(27)}`, `merged saved + Yahoo quarters give TTM (got ${t.value} ${t.label})`);
  const tPlain = ttm(plain.timeseries, 'TotalRevenue');
  ok(tPlain.label === 'FY, not TTM' && tPlain.fellBackToFY === true, 'without saved periods the TTM falls back to FY');

  // Span: 4 Yahoo + 2 saved = 6 fiscal years -> 5-year label FY2020..FY2025
  ok(merged.timeseries.TotalRevenue.annual.length === 6, 'merged timeseries has 6 fiscal years');
  const R = computeMetrics(merged, { noPublishLag: true });
  for (const k of SPAN5) ok(R[k]?.value != null && R[k].period.includes('5-year: FY2020–FY2025'), `${k} merged 6 fiscal years says 5-year`);
  for (const k of SPAN3) ok(R[k]?.value != null && R[k].period.includes('3-year: FY2022–FY2025'), `${k} merged stays 3-year`);
  // Without saved periods the same Yahoo data gives the shorter 3-year span
  const Rp = computeMetrics(plain, { noPublishLag: true });
  for (const k of SPAN5) ok(Rp[k]?.value != null && Rp[k].period.includes('3 years: FY2022–FY2025'), `${k} without saved periods says 3 years`);
  // Yahoo's value wins for a date both have
  const dup = await run([rec('annual', '2025-12-31', { TotalRevenue: 1 })]);
  ok(dup.timeseries.TotalRevenue.annual.find((r) => r.date === '2025-12-31').value === yahoo.timeseries.TotalRevenue.annual.at(-1).value, 'Yahoo value wins over a saved value for the same date');
}
// ---- Size-free ratio rows (Requirement 15): catalog flags and fixture checks (offline)
{
  const cat = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
  const rows = cat.categories.flatMap((c) => c.metrics);
  const RATIO_KEYS = ['stockIssuanceRepurchase', 'netChangeInCash', 'debtRepayment', 'dividendsPaid'];
  const INFO_KEYS = ['priceChange1Day', 'priceChange5Day', 'rsi14Day', 'volumeChange', 'epsBasic', 'epsDiluted',
    'operatingCashFlow', 'investingCashFlow', 'financingCashFlow', 'freeCashFlow', 'capex'];
  const LABELS = { stockIssuanceRepurchase: [5, 2, 0, -1, -3], netChangeInCash: [-10, -3, 0, 3, 10], debtRepayment: [0, 5, 10, 20, 30], dividendsPaid: [120, 100, 80, 60, 40] };
  for (const k of RATIO_KEYS) {
    const r = rows.filter((m) => m.key === k);
    ok(r.length > 0 && r.every((m) => m.inHealthScore === true && !('infoNote' in m)), `catalog ${k} is scored with no infoNote`);
    ok(r.every((m) => JSON.stringify(['Poor', 'Weak', 'Fair', 'Good', 'Great'].map((l) => Number(m.ratingLabels?.[l]))) === JSON.stringify(LABELS[k])), `catalog ${k} has the Fixed_Rule thresholds`);
  }
  const infoRows = rows.filter((m) => m.inHealthScore === false);
  const scoredRows = rows.filter((m) => m.inHealthScore !== false);
  ok(infoRows.length === INFO_KEYS.length && INFO_KEYS.every((k) => infoRows.some((m) => m.key === k)), 'the other 11 rows stay info-only');
  ok(infoRows.every((m) => !RATIO_KEYS.includes(m.key)), 'no ratio row is info-only');
  ok(scoredRows.length + infoRows.length === rows.length && scoredRows.length > 0, `catalog totals: ${scoredRows.length} scored, ${infoRows.length} info-only`);

  // Fixture: 5 consecutive quarters; TTM = last 4. `edit` changes the fixture for not-scorable cases.
  const qs = [0, 1, 2, 3, 4].map((i) => qDate(24 + i));
  const addTs = (d, name, f) => { d.timeseries[name] = { quarterly: qs.map((x, i) => ({ date: x, value: f(i) })), annual: [{ date: qs[4], value: f(0) * 4 }] }; };
  const build = (edit) => {
    const d = synth();
    addTs(d, 'FreeCashFlow', () => 100); addTs(d, 'RepaymentOfDebt', () => -50); addTs(d, 'ChangesInCash', () => 50);
    addTs(d, 'IssuanceOfCapitalStock', () => 0); addTs(d, 'RepurchaseOfCapitalStock', () => -25);
    if (edit) edit(d);
    return computeMetrics(d, { noPublishLag: true });
  };
  const sum4 = (f) => [1, 2, 3, 4].reduce((a, i) => a + f(i), 0);
  const rev = sum4((i) => 1000 + i), ocf = sum4((i) => 150 + i);
  const expect = {
    stockIssuanceRepurchase: { amount: -100, ratio: (-100 / 5000) * 100, base: 'market cap' },
    netChangeInCash: { amount: 200, ratio: (200 / rev) * 100, base: 'revenue' },
    debtRepayment: { amount: 200, ratio: (200 / ocf) * 100, base: 'operating cash flow' },
    dividendsPaid: { amount: 40, ratio: (40 / 400) * 100, base: 'free cash flow' }
  };
  const R = build();
  for (const k of RATIO_KEYS) {
    const e = expect[k], m = R[k];
    ok(m && Math.abs(m.value - e.amount) < 1e-9, `${k} value is the dollar amount (${m?.value})`);
    ok(m && m.scoreValue != null && Math.abs(m.scoreValue - e.ratio) < 1e-9, `${k} scoreValue is the ratio (${m?.scoreValue})`);
    ok(m && m.display.endsWith(` (${e.ratio.toFixed(1)}% of ${e.base})`) && m.display.length > ` (${e.ratio.toFixed(1)}% of ${e.base})`.length,
      `${k} display is "<amount> (<ratio>% of <base>)": ${m?.display}`);
    ok(m && /TTM/.test(m.period), `${k} period label names the TTM window (${m?.period})`);
  }
  // Not-scorable cases: dollar amount stays, scoreValue null, reason in the period label
  const noScore = (label, key, edit, reason) => {
    const m = build(edit)[key];
    ok(m && m.scoreValue == null, `${label}: ${key} scoreValue is null (${m?.scoreValue})`);
    ok(m && m.period === reason, `${label}: ${key} period label is "${reason}" (${m?.period})`);
    ok(m && m.value != null && !/% of/.test(m.display), `${label}: ${key} keeps the dollar amount without a ratio`);
  };
  noScore('OCF <= 0', 'debtRepayment', (d) => addTs(d, 'OperatingCashFlow', () => -150), 'Operating cash flow not positive');
  noScore('OCF = 0', 'debtRepayment', (d) => addTs(d, 'OperatingCashFlow', () => 0), 'Operating cash flow not positive');
  noScore('no dividend', 'dividendsPaid', (d) => { d.summary.summaryDetail.dividendRate = rw(0); }, 'No dividend paid, or free cash flow not positive');
  noScore('FCF <= 0', 'dividendsPaid', (d) => addTs(d, 'FreeCashFlow', () => -100), 'No dividend paid, or free cash flow not positive');
  noScore('no market cap', 'stockIssuanceRepurchase', (d) => { delete d.summary.summaryDetail.marketCap; delete d.timeseries.OrdinarySharesNumber; }, 'Market cap not available');
  noScore('revenue <= 0', 'netChangeInCash', (d) => addTs(d, 'TotalRevenue', () => -1000), 'Revenue not positive');
}
// Feature: quarterly-history, Property 15: Size-free ratio rows are scored on numerator ÷ base × 100, unscored when the base is not positive, and rated in the stated direction
// Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8
{
  const catalog15 = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
  const KEYS15 = ['stockIssuanceRepurchase', 'netChangeInCash', 'debtRepayment', 'dividendsPaid'];
  const BETTER_HIGHER = { stockIssuanceRepurchase: false, netChangeInCash: true, debtRepayment: true, dividendsPaid: false };
  const qs15 = [0, 1, 2, 3, 4].map((i) => qDate(24 + i));
  const setTs = (d, name, vals) => { d.timeseries[name] = { quarterly: qs15.map((x, i) => ({ date: x, value: vals[i] })), annual: [{ date: qs15[4], value: vals[0] * 4 }] }; };
  const last4 = (a) => a.slice(1).reduce((x, y) => x + y, 0); // TTM of 5 consecutive quarters = latest 4
  const q5 = (lo, hi) => fc.array(fc.integer({ min: lo, max: hi }), { minLength: 5, maxLength: 5 });
  const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

  // (a) value is the dollar amount; scoreValue is numerator / base * 100 or null with the reason
  const dataArb = fc.record({
    rev: q5(-500, 3000), ocf: q5(-500, 3000), fcf: q5(-500, 3000),
    repay: q5(-800, 0), div: q5(-800, 0), iss: q5(0, 500), rep: q5(-800, 0), cash: q5(-800, 800),
    mcap: fc.option(fc.integer({ min: 1, max: 100000 }), { nil: undefined }), pays: fc.boolean()
  });
  const propValues = fc.property(dataArb, (g) => {
    const d = synth();
    setTs(d, 'TotalRevenue', g.rev); setTs(d, 'OperatingCashFlow', g.ocf); setTs(d, 'FreeCashFlow', g.fcf);
    setTs(d, 'RepaymentOfDebt', g.repay); setTs(d, 'CashDividendsPaid', g.div);
    setTs(d, 'IssuanceOfCapitalStock', g.iss); setTs(d, 'RepurchaseOfCapitalStock', g.rep); setTs(d, 'ChangesInCash', g.cash);
    d.summary.summaryDetail.dividendRate = rw(g.pays ? 1 : 0);
    if (g.mcap === undefined) { delete d.summary.summaryDetail.marketCap; delete d.timeseries.OrdinarySharesNumber; }
    else d.summary.summaryDetail.marketCap = rw(g.mcap);
    const R = computeMetrics(d, { noPublishLag: true });
    const net = last4(g.iss) + last4(g.rep), rev = last4(g.rev), ocf = last4(g.ocf), fcf = last4(g.fcf);
    const spec = {
      stockIssuanceRepurchase: { amount: net, num: net, base: g.mcap, name: 'market cap', usable: g.mcap > 0, reason: 'Market cap not available' },
      netChangeInCash: { amount: last4(g.cash), num: last4(g.cash), base: rev, name: 'revenue', usable: rev > 0, reason: 'Revenue not positive' },
      debtRepayment: { amount: Math.abs(last4(g.repay)), num: Math.abs(last4(g.repay)), base: ocf, name: 'operating cash flow', usable: ocf > 0, reason: 'Operating cash flow not positive' },
      dividendsPaid: { amount: Math.abs(last4(g.div)), num: Math.abs(last4(g.div)), base: fcf, name: 'free cash flow', usable: g.pays && fcf > 0, reason: 'No dividend paid, or free cash flow not positive' }
    };
    return KEYS15.every((k) => {
      const e = spec[k], m = R[k];
      if (!m || !close(m.value, e.amount)) return false;
      if (!e.usable) return m.scoreValue == null && m.period === e.reason && !/% of/.test(m.display);
      const ratio = (e.num / e.base) * 100;
      return m.scoreValue != null && close(m.scoreValue, ratio) && m.display.endsWith(` (${ratio.toFixed(1)}% of ${e.name})`);
    });
  });
  try { fc.assert(propValues, { numRuns: 200 }); } catch (e) { ok(false, `Property 15 (values and ratios) failed: ${e.message}`); }

  // (b) the better ratio in the stated direction never gets a lower fixed-rule score (no peers, so the Fixed_Rule applies)
  const scoreFor = (key, q) => {
    const d = synth();
    setTs(d, 'FreeCashFlow', [100, 100, 100, 100, 100]); setTs(d, 'OperatingCashFlow', [100, 100, 100, 100, 100]);
    setTs(d, 'TotalRevenue', [1000, 1000, 1000, 1000, 1000]);
    const v = (x) => [x, x, x, x, x];
    if (key === 'stockIssuanceRepurchase') { setTs(d, 'IssuanceOfCapitalStock', v(0)); setTs(d, 'RepurchaseOfCapitalStock', v(q)); }
    if (key === 'netChangeInCash') setTs(d, 'ChangesInCash', v(q));
    if (key === 'debtRepayment') setTs(d, 'RepaymentOfDebt', v(-q));
    if (key === 'dividendsPaid') { setTs(d, 'CashDividendsPaid', v(-q)); d.summary.summaryDetail.dividendRate = rw(1); }
    const sd = buildStockData(d, catalog15);
    const m = sd.categories.flatMap((c) => c.metrics).find((x) => x.key === key);
    const ratio = computeMetrics(d, { noPublishLag: true })[key].scoreValue;
    return { score: m.score, ratio, method: m.method };
  };
  const propOrder = fc.property(fc.constantFrom(...KEYS15), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 400 }), (key, a, b) => {
    const A = scoreFor(key, key === 'netChangeInCash' ? a - 200 : a), B = scoreFor(key, key === 'netChangeInCash' ? b - 200 : b);
    if (A.score == null || B.score == null || A.method !== 'fixed' || B.method !== 'fixed') return false;
    const aBetter = BETTER_HIGHER[key] ? A.ratio > B.ratio : A.ratio < B.ratio;
    const bBetter = BETTER_HIGHER[key] ? B.ratio > A.ratio : B.ratio < A.ratio;
    return aBetter ? A.score >= B.score : bBetter ? B.score >= A.score : close(A.score, B.score);
  });
  try { fc.assert(propOrder, { numRuns: 200 }); } catch (e) { ok(false, `Property 15 (direction) failed: ${e.message}`); }
}
// Feature: quarterly-history, Requirement 16: per-metric Score_Mode (offline: catalog and synthetic data)
// Validates: Requirements 16.1, 16.3, 16.4, 16.6, 16.7, 16.9, 16.11, 16.12, 16.13, 16.14, 16.15, 16.16
{
  const cat16 = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
  const rows = cat16.categories.flatMap((c) => c.metrics);
  const MODES = ['peer', 'fixed', 'hybrid', 'info'];
  const FIXED = ['movingAverage50Day', 'movingAverage200Day', 'macdLine', 'profitMarginTrend', 'roeTrend', 'qualityOfEarnings', 'grahamNumber'];
  const HYBRID = ['returnOnEquity', 'returnOnInvestedCapital', 'operatingROIC', 'debtToEquity', 'currentRatio', 'quickRatio', 'interestCoverage',
    'dividendPayoutRatio', 'revenueGrowthYoY', 'epsGrowthYoY', 'netIncomeGrowthYoY', 'ebitdaGrowthYoY', 'ocfGrowthYoY', 'fcfGrowthYoY', 'dividendsPaid',
    'ocfCoverage', 'fcfCoverage', 'revenueGrowthQoQ', 'epsGrowthQoQ', 'netIncomeGrowthQoQ', 'ebitdaGrowthQoQ', 'operatingIncomeGrowthYoY',
    'grossProfitGrowthYoY', 'freeCashFlowGrowthYoY', 'freeCashFlowGrowthQoQ', 'bookValueGrowthYoY', 'dividendGrowthYoY', 'averageRevenueGrowth3Year',
    'averageEpsGrowth3Year', 'averageNetIncomeGrowth3Year', 'revenueCAGR5Year', 'epsCAGR5Year', 'operatingIncomeCAGR5Year', 'shareholderEquityGrowth', 'dividendYield'];
  const INFO = ['priceChange1Day', 'priceChange5Day', 'rsi14Day', 'volumeChange', 'epsBasic', 'epsDiluted', 'operatingCashFlow', 'investingCashFlow',
    'financingCashFlow', 'freeCashFlow', 'capex'];
  const PEER = ['priceChange1Month', 'priceChange3Month', 'priceChangeYTD', 'priceChange1Year', 'relativeStrength1Year', 'grossMargin', 'operatingMargin',
    'netProfitMargin', 'ebitdaMargin', 'returnOnAssets', 'freeCashFlowMargin', 'operatingCashFlowMargin', 'fcfMargin', 'capexRevenueRatio', 'capexOcfRatio',
    'debtRepayment', 'stockIssuanceRepurchase', 'netChangeInCash', 'cashConversionCycle', 'daysSalesOutstanding', 'daysInventoryOutstanding',
    'daysPayableOutstanding', 'totalAssetsGrowthYoY', 'assetGrowthRate', 'workingCapitalGrowth', 'peRatioTTM', 'peRatioForward', 'peRatioNTM', 'psRatioTTM',
    'pbRatio', 'pcRatio', 'evToEbitda', 'evToRevenue', 'evToFcf', 'evToInvestedCapital', 'pegRatio', 'pegRatio5Year', 'priceToTangibleBook',
    'priceToOperatingCashFlow', 'priceToFreeCashFlow', 'evMultiple', 'fcfYield', 'fcfYieldEnterprise', 'roeBasedPe', 'roicBasedPe', 'relativePeVsSector'];
  // 16.1: every row has a valid mode
  ok(rows.every((m) => MODES.includes(m.scoreMode)), `16.1 every row has a scoreMode (${rows.filter((m) => !MODES.includes(m.scoreMode)).map((m) => m.key).join(',')})`);
  // 16.7: duplicated keys share one mode
  const byKey = {};
  for (const m of rows) (byKey[m.key] ||= new Set()).add(m.scoreMode);
  const dup = Object.entries(byKey).filter(([k]) => rows.filter((m) => m.key === k).length > 1);
  ok(dup.length > 0 && dup.every(([, s]) => s.size === 1), `16.7 duplicated keys share a mode (${dup.filter(([, s]) => s.size > 1).map(([k]) => k).join(',')})`);
  // 16.11 to 16.15: assignments match the lists
  for (const [mode, keys] of [['fixed', FIXED], ['hybrid', HYBRID], ['info', INFO], ['peer', PEER]]) {
    ok(keys.every((k) => rows.some((m) => m.key === k) && rows.filter((m) => m.key === k).every((m) => m.scoreMode === mode)), `16.11-15 ${mode} list matches (${keys.filter((k) => !rows.filter((m) => m.key === k).length || rows.filter((m) => m.key === k).some((m) => m.scoreMode !== mode)).join(',')})`);
    ok(rows.filter((m) => m.scoreMode === mode).every((m) => keys.includes(m.key)), `16.11-15 no extra ${mode} rows (${rows.filter((m) => m.scoreMode === mode && !keys.includes(m.key)).map((m) => m.key).join(',')})`);
  }
  // 16.16: totals
  const nInfo = rows.filter((m) => m.inHealthScore === false).length;
  ok(rows.length === 104 && rows.length - nInfo === 93 && nInfo === 11, `16.16 catalog has ${rows.length} rows, ${rows.length - nInfo} scored, ${nInfo} info-only`);

  // 16.9: methods on synthetic data, with and without injected peers
  const d16 = synth();
  const sv = (R, k) => (R[k].scoreValue !== undefined ? R[k].scoreValue : R[k].value);
  const R16 = computeMetrics(d16);
  const flat = (sd) => sd.categories.flatMap((c) => c.metrics);
  const base = flat(buildStockData(d16, cat16));
  ok(base.every((m) => ['peer', 'fixed', 'hybrid', 'info', null].includes(m.method) && (m.score == null || ['peer', 'fixed', 'hybrid'].includes(m.method))), 'no-peers: every scored metric resolves to peer, fixed or hybrid');
  ok(base.every((m) => m.method !== 'peer'), 'no-peers: no metric uses method peer');
  const mkPeers = (fn) => ({ values: Object.fromEntries(Object.keys(R16).filter((k) => Number.isFinite(sv(R16, k))).map((k) => [k, fn(sv(R16, k))])) });
  const lowPeers = mkPeers((v) => [1, 2, 3, 4, 5, 6].map((i) => v - 1e6 * i));
  const highPeers = mkPeers((v) => [1, 2, 3, 4, 5, 6].map((i) => v + 1e6 * i));
  for (const [label, peers] of [['low', lowPeers], ['high', highPeers]]) {
    const withP = flat(buildStockData(d16, cat16, { peers }));
    ok(withP.every((m) => m.score == null || ['peer', 'fixed', 'hybrid'].includes(m.method)), `${label} peers: every scored metric resolves to peer, fixed or hybrid`);
    ok(withP.every((m, i) => rows.filter((r) => r.key === m.key).every((r) => r.scoreMode !== 'fixed') || m.method !== 'peer'), `${label} peers: no fixed-mode metric uses method peer`);
    const fixedRows = withP.filter((m) => FIXED.includes(m.key));
    ok(fixedRows.every((m, i) => m.score === base.find((b) => b.key === m.key).score && m.method === base.find((b) => b.key === m.key).method), `${label} peers: fixed-mode scores unchanged by injected peers`);
    ok(fixedRows.some((m) => m.score != null), `${label} peers: at least one fixed-mode metric is scored in the synthetic data`);
    const hyb = withP.filter((m) => HYBRID.includes(m.key) && m.method === 'hybrid');
    ok(hyb.length > 0, `${label} peers: at least one hybrid metric has >= 5 peers (${hyb.length})`);
    ok(hyb.every((m) => m.peer && m.peer.fixedScore !== undefined && m.score === (m.peer.fixedScore != null ? Math.min(m.peer.score, m.peer.fixedScore) : m.peer.score)), `${label} peers: hybrid score is min(peer, fixed)`);
    ok(hyb.every((m) => { const b = base.find((x) => x.key === m.key); return b.score == null ? true : m.peer.fixedScore === b.score; }), `${label} peers: hybrid fixed part equals the no-peer fixed score`);
  }
  // fewer than 5 peers: hybrid and peer metrics fall back to fixed
  const fewPeers = { values: Object.fromEntries(Object.entries(lowPeers.values).map(([k, v]) => [k, v.slice(0, 4)])) };
  ok(flat(buildStockData(d16, cat16, { peers: fewPeers })).every((m) => m.method !== 'peer' && m.method !== 'hybrid'), 'fewer than 5 peers: method falls back to fixed');

  // Feature: quarterly-history, Property 16: Score_Mode selects the scoring rule, with hybrid taking the worse of peer and fixed
  // Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.6
  {
    const R = computeMetrics(synth());
    const baseRow = rows.find((r) => Number.isFinite(sv(R, r.key)) && r.inHealthScore !== false && r.scoreMode !== 'fixed' && r.scoreMode !== 'info');
    const pKey = baseRow?.key;
    const value = sv(R, pKey);
    ok(Number.isFinite(value) && baseRow, 'Property 16 setup: a peer-scoreable metric has a finite value in the synthetic data');
    const r1 = (x) => Math.round(x * 10) / 10;
    // thresholds as five ascending steps placed around the metric value, optionally reversed (lower is better)
    const arbPoints = fc.tuple(
      fc.array(fc.double({ min: 0.5, max: 50, noNaN: true }), { minLength: 4, maxLength: 4 }),
      fc.double({ min: -100, max: 100, noNaN: true }),
      fc.boolean()
    ).map(([steps, offset, reversed]) => {
      let acc = value + offset; const pts = [acc];
      for (const s of steps) { acc += s; pts.push(acc); }
      return reversed ? pts.reverse() : pts;
    });
    const arbPeers = fc.array(fc.double({ min: -1000, max: 1000, noNaN: true }), { minLength: 0, maxLength: 12 });
    const arbMode = fc.constantFrom('fixed', 'hybrid', 'peer', undefined);
    const propMode = fc.property(arbMode, arbPoints, arbPeers, (mode, pts, peers) => {
      const L = Object.fromEntries(['Poor', 'Weak', 'Fair', 'Good', 'Great'].map((k, i) => [k, String(pts[i])]));
      const def = { ...baseRow, ratingLabels: L };
      if (mode === undefined) delete def.scoreMode; else def.scoreMode = mode;
      delete def.inHealthScore;
      const cat = { categories: [{ id: 'x', name: 'X', description: '', metrics: [def] }] };
      const run = (pv) => buildStockData(synth(), cat, pv ? { peers: { values: { [pKey]: pv } } } : {}).categories[0].metrics[0];
      const fixedScore = r1(scoreAgainst(value, pts));
      const m = run(peers);
      const higherBetter = pts[4] >= pts[0];
      const band = peers.length >= 5 ? peerBand(value, peers, higherBetter) : null;
      if (mode === 'fixed') {
        const other = run(peers.map((p) => p + 7)); // different peers must not change anything
        return m.score === fixedScore && m.method === 'fixed' && other.score === m.score && other.method === 'fixed';
      }
      if (mode === 'hybrid' && band) return m.method === 'hybrid' && m.score === Math.min(band.score, fixedScore);
      if (!band) return m.method === 'fixed' && m.score === fixedScore;
      return m.method === 'peer' && m.score === band.score;
    });
    try { fc.assert(propMode, { numRuns: 200 }); } catch (e) { ok(false, `Property 16 failed: ${e.message}`); }
  }
}
import { installFetchCookie } from './lib/session.mjs';
// Every /api/stock route needs a signed-in session
await installFetchCookie(process.env.BASE_URL || 'http://localhost:3000');

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const syms = process.argv.slice(2).length ? process.argv.slice(2) : ['KBANK.BK', 'TSLA', 'AAPL', 'PTT.BK', 'CPALL.BK', 'MSFT'];
const quiet = process.env.QUIET === '1';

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
