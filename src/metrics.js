// Computes every metric in data/metrics-catalog.json from live Yahoo Finance data
// returned by GET /api/stock/:symbol/full, and scores each one 0-5 against the
// catalog's own Poor..Great thresholds. Pure functions, no DOM.

const RATINGS = ['Poor', 'Weak', 'Fair', 'Good', 'Great'];

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const raw = (o, k) => num(o?.[k]?.raw);
const pct = (a, b) => (a != null && b != null && b !== 0 ? ((a - b) / Math.abs(b)) * 100 : null);
const div = (a, b) => (a != null && b != null && b !== 0 ? a / b : null);
const avg = (arr) => {
  const v = arr.filter((x) => x != null && Number.isFinite(x));
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
};
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const abs = (x) => (x == null ? null : Math.abs(x));

// ---------------------------------------------------------------- scoring

export function ratingFromScore(s) {
  if (s == null) return 'N/A';
  if (s >= 4.5) return 'Great';
  if (s >= 3.5) return 'Good';
  if (s >= 2.5) return 'Fair';
  if (s >= 1.5) return 'Weak';
  return 'Poor';
}

// Piecewise-linear: value at the Poor threshold scores 1, Weak 2, Fair 3, Good 4, Great 5.
// Beyond Great = 5; beyond Poor fades to 0. Works for ascending or descending thresholds.
export function scoreAgainst(value, points) {
  if (value == null || !points || points.length !== 5 || points.some((p) => !Number.isFinite(p))) return null;
  let v = value;
  let t = points.slice();
  if (t[4] < t[0]) { v = -v; t = t.map((x) => -x); }
  if (t[4] === t[0]) return v >= t[0] ? 5 : 0;
  if (v >= t[4]) return 5;
  if (v <= t[0]) {
    const gap = (t[1] - t[0]) || (t[4] - t[0]) / 4;
    return Math.max(0, 1 - (t[0] - v) / gap);
  }
  for (let i = 0; i < 4; i++) {
    if (v >= t[i] && v <= t[i + 1]) {
      if (t[i + 1] === t[i]) return i + 2;
      return i + 1 + (v - t[i]) / (t[i + 1] - t[i]);
    }
  }
  return null;
}

// Catalog entries whose thresholds are words get numeric equivalents (documented in the UI tooltip)
const SPECIAL_POINTS = {
  movingAverage50Day: [-5, -1, 1, 5, 10],   // % price above SMA: below / near / near / above / well-above
  movingAverage200Day: [-5, -1, 1, 5, 10],
  rsi14Day: [35, 45, 55, 65, 75],            // midpoints of the catalog's RSI bands
  macdLine: [-2, -0.5, 0, 0.5, 2],           // MACD as % of price: negative .. strong-positive
  profitMarginTrend: [-3, -0.5, 0, 1, 3],    // change in percentage points: declining .. strongly-improving
  roeTrend: [-3, -0.5, 0, 1, 3]
};

export function pointsFor(def) {
  if (SPECIAL_POINTS[def.key]) return SPECIAL_POINTS[def.key];
  const L = def.ratingLabels || {};
  const p = RATINGS.map((k) => parseFloat(L[k]));
  return p.every(Number.isFinite) ? p : null;
}

// ---------------------------------------------------------------- formatting

export function fmtMoney(v, cur = '') {
  if (v == null) return 'N/A';
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  let s;
  if (a >= 1e12) s = `${(a / 1e12).toFixed(2)}T`;
  else if (a >= 1e9) s = `${(a / 1e9).toFixed(2)}B`;
  else if (a >= 1e6) s = `${(a / 1e6).toFixed(2)}M`;
  else if (a >= 1e3) s = `${(a / 1e3).toFixed(1)}K`;
  else s = a.toFixed(2);
  return `${sign}${s}${cur ? ' ' + cur : ''}`;
}

const F = {
  pct: (v) => `${v.toFixed(1)}%`,
  chg: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`,
  pp: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)} pp`,
  x: (v) => `${v.toFixed(2)}x`,
  ratio: (v) => v.toFixed(2),
  days: (v) => `${v.toFixed(0)} days`,
  num: (v) => v.toFixed(1),
  money: (cur) => (v) => fmtMoney(v, cur),
  price: (cur) => (v) => `${v.toFixed(2)} ${cur}`
};

// ---------------------------------------------------------------- price math

function priceSeries(chart) {
  if (!chart?.timestamp) return [];
  const q = chart.indicators?.quote?.[0] || {};
  const out = [];
  chart.timestamp.forEach((t, i) => {
    const c = q.close?.[i];
    if (c != null && Number.isFinite(c)) out.push({ t, c, v: q.volume?.[i] ?? null });
  });
  return out;
}
const closeBack = (s, n) => (s.length > n ? s[s.length - 1 - n].c : null);
const closeAtOrBefore = (s, t) => {
  for (let i = s.length - 1; i >= 0; i--) if (s[i].t <= t) return s[i].c;
  return null;
};
const sma = (s, n) => (s.length >= n ? avg(s.slice(-n).map((x) => x.c)) : null);
function ema(values, n) {
  const k = 2 / (n + 1);
  let e = null;
  return values.map((v) => (e = e == null ? v : v * k + e * (1 - k)));
}
function rsi(closes, n = 14) {
  if (closes.length <= n) return null;
  let g = 0, l = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) g += d; else l -= d;
  }
  g /= n; l /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
  }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}

// ---------------------------------------------------------------- TTM

// True when each ISO date is the next fiscal quarter after the previous one (about 3 months apart).
export function isConsecutive(dates) {
  if (!Array.isArray(dates) || dates.length < 2) return Array.isArray(dates) && dates.length === 1;
  for (let i = 1; i < dates.length; i++) {
    const days = (Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86400000;
    if (!(days >= 75 && days <= 110)) return false;
  }
  return true;
}

const spanWord = (yrs, cap) => (yrs < cap ? `${yrs} years` : `${cap}-year`);
export function spanLabel(yrs, kind /* 'CAGR' | 'average' | 'trend' */, fyFirst, fyLast, cap = 5) {
  const w = spanWord(yrs, cap);
  return kind === 'trend' ? `${w}: ${fyFirst}–${fyLast}` : `${kind}, ${w}: ${fyFirst}–${fyLast}`;
}
const nameSuffix = (yrs, cap) => (yrs < cap ? `${yrs} years` : `${cap}-Year`);
// Catalog names like "Revenue CAGR (5-Year)" swap the bracket; names without one get it appended.
const withNameSuffix = (name, sfx) => (/\(\d+-Year\)/.test(name) ? name.replace(/\(\d+-Year\)/, `(${sfx})`) : `${name} (${sfx})`);

// Flow item: sum of the last 4 consecutive quarters; otherwise the latest fiscal year ("FY, not TTM").
export function ttm(ts, name) {
  const qs = (ts?.[name]?.quarterly || []).filter((x) => num(x.value) != null).slice(-4);
  if (qs.length === 4 && isConsecutive(qs.map((x) => x.date))) {
    return { value: qs.reduce((a, x) => a + x.value, 0), label: `TTM ${qs[0].date}..${qs[3].date}`, fellBackToFY: false };
  }
  const fyRow = (ts?.[name]?.annual || []).filter((x) => num(x.value) != null).at(-1);
  return fyRow
    ? { value: fyRow.value, label: 'FY, not TTM', fellBackToFY: true }
    : { value: null, label: '', fellBackToFY: false };
}

// ---------------------------------------------------------------- metrics

// Point-in-time views of the data (used for the Health Checks history chart)
function truncateChart(chart, asOf) {
  if (!chart?.timestamp) return chart;
  const q = chart.indicators?.quote?.[0] || {};
  const keep = [];
  chart.timestamp.forEach((t, i) => { if (t <= asOf) keep.push(i); });
  return {
    meta: chart.meta,
    timestamp: keep.map((i) => chart.timestamp[i]),
    indicators: { quote: [{ close: keep.map((i) => q.close?.[i]), volume: keep.map((i) => q.volume?.[i]) }] }
  };
}
// Statements only count once they would have been published:
// annual reports ~75 days after fiscal year end, quarterlies ~50 days after quarter end.
function truncateTimeseries(ts, asOf) {
  const day = (lagDays) => new Date((asOf - lagDays * 86400) * 1000).toISOString().slice(0, 10);
  const aCut = day(75), qCut = day(50);
  const out = {};
  for (const [k, v] of Object.entries(ts || {})) {
    const annual = (v.annual || []).filter((x) => x.date <= aCut);
    const quarterly = (v.quarterly || []).filter((x) => x.date <= qCut);
    if (annual.length || quarterly.length) out[k] = { annual, quarterly };
  }
  return out;
}

// opts.asOf (unix seconds): compute as of that date from prices + published statements only.
// Live Yahoo key statistics (P/E, margins TTM, analyst data) are not used in that mode.
export function computeMetrics(full, opts = {}) {
  const asOf = opts.asOf ?? null;
  const live = asOf == null;
  const R = {};
  // source: 'self' (own calculation), 'yahoo-fallback' (no own value) or 'yahoo-estimate' (analyst data)
  const put = (key, value, fmt, period, { scoreValue, reason, source = 'self', yahooValue, nameSuffix: nsfx } = {}) => {
    const v = num(value);
    if (v == null) {
      R[key] = { value: null, display: 'N/A', source, period: reason || 'Not reported by Yahoo for this company', ...(nsfx ? { nameSuffix: nsfx } : {}) };
    } else {
      const yv = num(yahooValue);
      R[key] = {
        value: v, display: fmt(v), source, period,
        ...(nsfx ? { nameSuffix: nsfx } : {}),
        ...(yv != null ? { yahooValue: yv, yahooDisplay: fmt(yv) } : {}),
        ...(scoreValue !== undefined ? { scoreValue: num(scoreValue) } : {})
      };
    }
  };
  // Own calculation first; Yahoo's figure is shown beside it, or used (labelled) when there is no own value.
  const putOwn = (key, own, yahoo, fmt, period, opts = {}) => {
    if (num(own) != null) put(key, own, fmt, period, { ...opts, source: 'self', yahooValue: yahoo });
    else if (num(yahoo) != null) put(key, yahoo, fmt, 'Yahoo value', { ...opts, source: 'yahoo-fallback' });
    else put(key, null, fmt, period, opts);
  };
  const est = { source: 'yahoo-estimate' };

  const meta = full.chart?.meta || {};
  const S = live ? (full.summary || {}) : {};
  const fd = S.financialData || {};
  const sd = S.summaryDetail || {};
  const ks = S.defaultKeyStatistics || {};
  const priceCur = full.priceCurrency || meta.currency || 'USD';
  const finCur = full.financialCurrency || priceCur;
  const fxFin = num(full.fx?.[finCur]);
  const fxPrice = num(full.fx?.[priceCur]);
  const usd = (v) => (v != null && fxFin != null ? v * fxFin : null); // statement money -> USD for catalog $ thresholds
  const toFin = (v) => (v == null ? null : priceCur === finCur ? v : fxPrice && fxFin ? (v * fxPrice) / fxFin : null);

  // ---- price momentum
  const s = priceSeries(live ? full.chart : truncateChart(full.chart, asOf));
  const idx = priceSeries(live ? full.index?.chart : truncateChart(full.index?.chart, asOf));
  const last = s.length ? s[s.length - 1] : null;
  const price = live ? (num(meta.regularMarketPrice) ?? last?.c ?? null) : (last?.c ?? null);
  const lastT = last?.t ?? asOf ?? Math.floor(Date.now() / 1000);
  const YEAR = 365 * 86400;

  const prevClose = raw(S.price, 'regularMarketPreviousClose') ?? closeBack(s, 1);
  put('priceChange1Day', pct(price, prevClose), F.chg, 'Last session');
  put('priceChange5Day', pct(price, closeBack(s, 5)), F.chg, '5 trading days');
  put('priceChange1Month', pct(price, closeBack(s, 21)), F.chg, '21 trading days');
  put('priceChange3Month', pct(price, closeBack(s, 63)), F.chg, '63 trading days');
  const jan1 = Date.UTC(new Date(lastT * 1000).getUTCFullYear(), 0, 1) / 1000;
  put('priceChangeYTD', pct(price, closeAtOrBefore(s, jan1 - 1)), F.chg, 'Since last close of prior year');
  const chg1y = pct(price, closeAtOrBefore(s, lastT - YEAR));
  put('priceChange1Year', chg1y, F.chg, '365 days');
  const idxLast = idx.length ? idx[idx.length - 1] : null;
  const idx1y = idxLast ? pct(idxLast.c, closeAtOrBefore(idx, idxLast.t - YEAR)) : null;
  put('relativeStrength1Year', chg1y != null && idx1y != null ? chg1y - idx1y : null, F.pp,
    `vs ${full.index?.symbol === 'TDEX.BK' ? 'SET50 (TDEX)' : 'S&P 500'} ${idx1y != null ? F.chg(idx1y) : ''}`,
    { reason: 'Market index data unavailable' });

  for (const [key, n] of [['movingAverage50Day', 50], ['movingAverage200Day', 200]]) {
    const m = sma(s, n);
    const gap = pct(price, m);
    R[key] = m == null
      ? { value: null, display: 'N/A', source: 'self', period: `Needs ${n} trading days of history` }
      : { value: m, scoreValue: gap, source: 'self', display: `${m.toFixed(2)} ${priceCur} (${F.chg(gap)})`, period: `Price vs ${n}-day SMA` };
  }

  const closes = s.map((x) => x.c);
  put('rsi14Day', rsi(closes, 14), F.num, '14-day Wilder RSI');
  if (closes.length >= 35) {
    const e12 = ema(closes, 12), e26 = ema(closes, 26);
    const macd = e12.map((v, i) => v - e26[i]);
    const signal = ema(macd, 9);
    const m = macd[macd.length - 1], sg = signal[signal.length - 1];
    R.macdLine = {
      value: m, scoreValue: (m / price) * 100, source: 'self',
      display: `${m.toFixed(2)} (signal ${sg.toFixed(2)})`,
      period: `12/26 EMA; ${m >= sg ? 'above' : 'below'} signal`
    };
  } else put('macdLine', null, F.ratio, '', { reason: 'Not enough price history' });

  const vols = s.map((x) => x.v).filter((v) => v != null && v > 0);
  const lastVol = (live ? num(meta.regularMarketVolume) : null) ?? vols[vols.length - 1];
  put('volumeChange', pct(lastVol, avg(vols.slice(-31, -1))), F.chg, 'Today vs 30-day average');

  // ---- statements (latest fiscal year, aligned by date)
  // opts.noPublishLag: raw-data mode without the publication delay (used by the self-calculation audit)
  const ts = live || opts.noPublishLag ? (full.timeseries || {}) : truncateTimeseries(full.timeseries, asOf);
  const series = (n, p = 'annual') => ts[n]?.[p] || [];
  const datesOf = (names, p) => {
    for (const n of names) if (series(n, p).length) return series(n, p).map((x) => x.date);
    return [];
  };
  const fyDates = datesOf(['TotalRevenue', 'TotalAssets', 'NetIncome'], 'annual');
  const qDates = datesOf(['TotalRevenue', 'TotalAssets', 'NetIncome'], 'quarterly');
  const at = (n, d, p = 'annual') => (d ? series(n, p).find((x) => x.date === d)?.value ?? null : null);
  const fyD = (k = 0) => fyDates[fyDates.length - 1 - k];
  const qD = (k = 0) => qDates[qDates.length - 1 - k];
  const fy = (n, k = 0) => at(n, fyD(k));
  const q = (n, k = 0) => at(n, qD(k), 'quarterly');
  const fyL = (k = 0) => (fyD(k) ? `FY${fyD(k).slice(0, 4)}` : '');
  const qL = (k = 0) => (qD(k) ? `Qtr to ${qD(k).slice(0, 7)}` : '');
  const FY = fyL(0);
  const YOY = `${fyL(0)} vs ${fyL(1)}`;
  const QOQ = qD(1) ? `${qD(0).slice(0, 7)} vs ${qD(1).slice(0, 7)} qtr` : '';

  const rev = (k = 0) => fy('TotalRevenue', k);
  const ni = (k = 0) => fy('NetIncome', k) ?? fy('NetIncomeCommonStockholders', k);
  const niQ = (k = 0) => q('NetIncome', k) ?? q('NetIncomeCommonStockholders', k);
  const ebit = (k = 0) => fy('EBIT', k) ?? fy('OperatingIncome', k) ??
    (fy('PretaxIncome', k) != null && fy('InterestExpense', k) != null ? fy('PretaxIncome', k) + fy('InterestExpense', k) : null);
  const oi = (k = 0) => fy('OperatingIncome', k) ?? ebit(k);
  const equity = (k = 0) => fy('StockholdersEquity', k) ?? fy('CommonStockEquity', k);
  const ocf = (k = 0) => fy('OperatingCashFlow', k);
  const fcf = (k = 0) => fy('FreeCashFlow', k) ??
    (ocf(k) != null && fy('CapitalExpenditure', k) != null ? ocf(k) + fy('CapitalExpenditure', k) : null);
  const fcfQ = (k = 0) => q('FreeCashFlow', k) ??
    (q('OperatingCashFlow', k) != null && q('CapitalExpenditure', k) != null ? q('OperatingCashFlow', k) + q('CapitalExpenditure', k) : null);
  const taxRate = (k = 0) => fy('TaxRateForCalcs', k) ?? div(fy('TaxProvision', k), fy('PretaxIncome', k));
  const nopat = (k = 0) => (oi(k) != null ? oi(k) * (1 - (taxRate(k) ?? 0.21)) : null);
  // balance-sheet items: latest quarter, else latest fiscal year
  const bs = (n) => q(n) ?? fy(n);
  const debt = bs('TotalDebt');
  const equityL = q('StockholdersEquity') ?? q('CommonStockEquity') ?? equity();

  // TTM flow items (last 4 consecutive quarters, else latest fiscal year). Balance-sheet items use q(...) ?? fy(...).
  const T = {
    rev: ttm(ts, 'TotalRevenue'),
    ni: ttm(ts, 'NetIncome').value != null ? ttm(ts, 'NetIncome') : ttm(ts, 'NetIncomeCommonStockholders'),
    eps: ttm(ts, 'DilutedEPS'),
    ebitda: ttm(ts, 'EBITDA'),
    oi: ttm(ts, 'OperatingIncome'),
    ocf: ttm(ts, 'OperatingCashFlow'),
    fcf: ttm(ts, 'FreeCashFlow'),
    divPaid: ttm(ts, 'CashDividendsPaid')
  };
  if (T.fcf.value == null) {
    const cx = ttm(ts, 'CapitalExpenditure');
    if (T.ocf.value != null && cx.value != null) T.fcf = { value: T.ocf.value + cx.value, label: T.ocf.label, fellBackToFY: T.ocf.fellBackToFY };
  }

  // oldest-first values across available fiscal years
  // Span: real number of year-over-year steps = min(cap, fiscal years - 1); 6 fiscal years give a 5-year span.
  const nYears = fyDates.length;
  const overYears = (fn, yrs = nYears - 1) => Array.from({ length: yrs + 1 }, (_, i) => fn(yrs - i));
  const spanOf = (cap, kind) => {
    const yrs = Math.max(0, Math.min(cap, nYears - 1));
    return { yrs, label: yrs >= 1 ? spanLabel(yrs, kind, fyL(yrs), fyL(0), cap) : '', suffix: yrs >= 1 ? nameSuffix(yrs, cap) : null };
  };
  const avgGrowth = (fn, yrs) => {
    const v = overYears(fn, yrs);
    const g = [];
    for (let i = 1; i < v.length; i++) g.push(pct(v[i], v[i - 1]));
    return g.filter((x) => x != null).length ? avg(g) : null;
  };
  const cagr = (fn, yrs0) => {
    const v = overYears(fn, yrs0);
    const a = v[0], b = v[v.length - 1], yrs = v.length - 1;
    return a > 0 && b > 0 && yrs > 0 ? (Math.pow(b / a, 1 / yrs) - 1) * 100 : null;
  };
  const trend = (fn, yrs) => {
    const v = overYears(fn, yrs).filter((x) => x != null);
    return v.length >= 2 ? v[v.length - 1] - v[0] : null;
  };

  const fdPct = (k) => { const v = raw(fd, k); return v ? v * 100 : null; }; // Yahoo uses 0 for "not applicable"

  // ---- profitability
  put('grossMargin', div(fy('GrossProfit'), rev()) != null ? div(fy('GrossProfit'), rev()) * 100 : fdPct('grossMargins'),
    F.pct, fy('GrossProfit') != null ? FY : 'TTM', { reason: 'Not reported (e.g. banks have no cost of goods)' });
  put('operatingMargin', T.oi.value != null && T.rev.value ? (T.oi.value / T.rev.value) * 100 : fdPct('operatingMargins'),
    F.pct, T.oi.value != null ? T.oi.label : 'TTM');
  put('netProfitMargin', T.ni.value != null && T.rev.value ? (T.ni.value / T.rev.value) * 100 : fdPct('profitMargins'),
    F.pct, T.ni.value != null ? T.ni.label : 'TTM');
  put('ebitdaMargin', T.ebitda.value != null && T.rev.value ? (T.ebitda.value / T.rev.value) * 100 : fdPct('ebitdaMargins'),
    F.pct, T.ebitda.value != null ? T.ebitda.label : 'TTM', { reason: 'EBITDA not reported (e.g. banks)' });
  put('returnOnEquity', T.ni.value != null && equityL ? (T.ni.value / equityL) * 100 : fdPct('returnOnEquity'), F.pct, T.ni.value != null ? T.ni.label : 'TTM');
  put('returnOnAssets', T.ni.value != null && bs('TotalAssets') ? (T.ni.value / bs('TotalAssets')) * 100 : fdPct('returnOnAssets'), F.pct, T.ni.value != null ? T.ni.label : 'TTM');
  put('returnOnInvestedCapital', div(nopat(), fy('InvestedCapital')) != null ? div(nopat(), fy('InvestedCapital')) * 100 : null,
    F.pct, `${FY}, NOPAT at ${round1((taxRate() ?? 0.21) * 100)}% tax`);
  put('operatingROIC', div(oi(), fy('InvestedCapital')) != null ? div(oi(), fy('InvestedCapital')) * 100 : null, F.pct, FY);
  const epsNote = FY; // info only: not scored
  put('epsBasic', fy('BasicEPS'), F.price(finCur), epsNote, { scoreValue: usd(fy('BasicEPS')) });
  put('epsDiluted', fy('DilutedEPS'), F.price(finCur), epsNote, { scoreValue: usd(fy('DilutedEPS')) });
  put('epsGrowthYoY', pct(fy('DilutedEPS'), fy('DilutedEPS', 1)), F.chg, YOY);
  put('netIncomeGrowthYoY', pct(ni(), ni(1)), F.chg, YOY);
  put('revenueGrowthYoY', pct(rev(), rev(1)), F.chg, YOY);
  put('ebitdaGrowthYoY', pct(fy('EBITDA'), fy('EBITDA', 1)), F.chg, YOY, { reason: 'EBITDA not reported (e.g. banks)' });
  const S5t = spanOf(5, 'trend');
  put('profitMarginTrend', trend((k) => (ni(k) != null && rev(k) ? (ni(k) / rev(k)) * 100 : null), S5t.yrs), F.pp, `Net margin change, ${S5t.label}`, { nameSuffix: S5t.suffix });
  put('roeTrend', trend((k) => (ni(k) != null && equity(k) ? (ni(k) / equity(k)) * 100 : null), S5t.yrs), F.pp, `ROE change, ${S5t.label}`, { nameSuffix: S5t.suffix });
  put('debtToEquity', div(debt, equityL), F.ratio, 'Latest balance sheet');
  const ca = q('CurrentAssets') ?? fy('CurrentAssets');
  const cl = q('CurrentLiabilities') ?? fy('CurrentLiabilities');
  const inv = q('Inventory') ?? fy('Inventory') ?? 0;
  put('currentRatio', div(ca, cl) ?? raw(fd, 'currentRatio'), F.ratio, 'Latest balance sheet',
    { reason: 'No current assets/liabilities (e.g. banks)' });
  put('quickRatio', (ca != null && cl ? (ca - inv) / cl : null) ?? raw(fd, 'quickRatio'), F.ratio, 'Latest balance sheet',
    { reason: 'No current assets/liabilities (e.g. banks)' });
  put('interestCoverage', div(ebit(), fy('InterestExpense')), F.x, FY, { reason: 'No interest expense reported' });
  const divPaidFY = abs(T.divPaid.value);
  const payoutLive = raw(sd, 'payoutRatio');
  // Live: Yahoo's dividend rate decides; when Yahoo reports no rate (or no summary), the statements decide.
  const liveDivRate = raw(sd, 'dividendRate') ?? raw(sd, 'trailingAnnualDividendRate');
  const paysDividend = live && liveDivRate != null ? liveDivRate > 0 : (divPaidFY ?? 0) > 0;
  const payoutSelf = divPaidFY != null && T.ni.value > 0 ? (divPaidFY / T.ni.value) * 100 : null;
  putOwn('dividendPayoutRatio', paysDividend ? payoutSelf : null, paysDividend && payoutLive != null ? payoutLive * 100 : null, F.pct,
    `${T.divPaid.label || FY}, dividends / net income`, { reason: 'Company pays no dividend' });
  put('operatingCashFlowMargin', div(T.ocf.value, T.rev.value) != null ? div(T.ocf.value, T.rev.value) * 100 : null, F.pct, T.ocf.label || FY);
  put('qualityOfEarnings', div(T.ocf.value, T.ni.value), F.x, `${T.ocf.label || FY}, OCF / net income`);

  const sharesFY = bs('OrdinarySharesNumber');
  const priceFin = toFin(price);
  const mcapFin = toFin(raw(sd, 'marketCap') ?? raw(S.price, 'marketCap')) ??
    (priceFin != null && sharesFY ? priceFin * sharesFY : null);

  // ---- cash flow (money thresholds in the catalog are USD; scored after FX conversion)
  const M = F.money(finCur);
  const fxNote = FY; // dollar amounts are info only: not scored
  put('operatingCashFlow', ocf(), M, fxNote, { scoreValue: usd(ocf()) });
  put('investingCashFlow', fy('InvestingCashFlow'), M, fxNote, { scoreValue: usd(fy('InvestingCashFlow')) });
  put('financingCashFlow', fy('FinancingCashFlow'), M, fxNote, { scoreValue: usd(fy('FinancingCashFlow')) });
  put('freeCashFlow', fcf(), M, fxNote, { scoreValue: usd(fcf()) });
  put('fcfMargin', div(fcf(), rev()) != null ? div(fcf(), rev()) * 100 : null, F.pct, FY);
  put('ocfGrowthYoY', pct(ocf(), ocf(1)), F.chg, YOY);
  const capex = abs(fy('CapitalExpenditure'));
  put('capex', capex, M, fxNote, { scoreValue: usd(capex) });
  put('capexRevenueRatio', div(capex, rev()) != null ? div(capex, rev()) * 100 : null, F.pct, FY);
  put('capexOcfRatio', ocf() > 0 && capex != null ? (capex / ocf()) * 100 : null, F.pct, FY, { reason: 'Operating cash flow not positive' });
  // Size-free ratio rows: value = dollar amount, scoreValue = numerator / base * 100 (null when the base is unusable;
  // the reason then replaces the period label).
  const ratioRow = (key, amount, numerator, base, baseName, baseOk, label, reason) => {
    const ratio = baseOk && numerator != null && base != null ? (numerator / base) * 100 : null;
    put(key, amount, (v) => (ratio != null ? `${M(v)} (${ratio.toFixed(1)}% of ${baseName})` : M(v)),
      ratio != null ? label : reason, { scoreValue: ratio });
  };
  const flow = (name) => ttm(ts, name);
  const repayT = flow('RepaymentOfDebt'), divT = flow('CashDividendsPaid');
  const issT = flow('IssuanceOfCapitalStock'), repT = flow('RepurchaseOfCapitalStock'), cashT = flow('ChangesInCash');
  const repay = abs(repayT.value);
  ratioRow('debtRepayment', repay ?? (fyDates.length ? 0 : null), repay ?? 0, T.ocf.value, 'operating cash flow',
    T.ocf.value > 0, `${T.ocf.label || FY}, repayment / operating cash flow`, 'Operating cash flow not positive');
  const divPaid = abs(divT.value);
  ratioRow('dividendsPaid', divPaid ?? (fyDates.length && !paysDividend ? 0 : null), divPaid, T.fcf.value, 'free cash flow',
    paysDividend && T.fcf.value > 0, `${divT.label || FY}, dividends / free cash flow`, 'No dividend paid, or free cash flow not positive');
  const netStock = issT.value == null && repT.value == null ? (fyDates.length ? 0 : null) : (issT.value ?? 0) + (repT.value ?? 0);
  ratioRow('stockIssuanceRepurchase', netStock, netStock, mcapFin, 'market cap', mcapFin > 0,
    `${issT.label || repT.label || FY}, net issuance / market cap; negative = buyback`, 'Market cap not available');
  ratioRow('netChangeInCash', cashT.value, cashT.value, T.rev.value, 'revenue', T.rev.value > 0,
    `${cashT.label || FY}, change in cash / revenue`, 'Revenue not positive');
  put('ocfCoverage', div(T.ocf.value, debt), F.ratio, `${T.ocf.label || FY}, OCF / total debt`, { reason: 'No debt reported' });
  put('fcfCoverage', div(T.fcf.value, debt), F.ratio, `${T.fcf.label || FY}, FCF / total debt`, { reason: 'No debt reported' });
  const cogs = fy('CostOfRevenue');
  const dso = div(fy('AccountsReceivable'), rev()) != null ? div(fy('AccountsReceivable'), rev()) * 365 : null;
  const dio = div(fy('Inventory'), cogs) != null ? div(fy('Inventory'), cogs) * 365 : null;
  const dpo = div(fy('AccountsPayable'), cogs) != null ? div(fy('AccountsPayable'), cogs) * 365 : null;
  const noCogs = 'Needs cost of revenue (not reported, e.g. banks)';
  put('daysSalesOutstanding', dso, F.days, FY);
  put('daysInventoryOutstanding', dio, F.days, FY, { reason: noCogs });
  put('daysPayableOutstanding', dpo, F.days, FY, { reason: noCogs });
  put('cashConversionCycle', dso != null && dio != null && dpo != null ? dio + dso - dpo : null, F.days, `${FY}, DIO + DSO - DPO`, { reason: noCogs });

  // ---- growth
  put('revenueGrowthQoQ', pct(q('TotalRevenue'), q('TotalRevenue', 1)), F.chg, QOQ);
  put('epsGrowthQoQ', pct(q('DilutedEPS'), q('DilutedEPS', 1)), F.chg, QOQ);
  put('netIncomeGrowthQoQ', pct(niQ(), niQ(1)), F.chg, QOQ);
  put('ebitdaGrowthQoQ', pct(q('EBITDA'), q('EBITDA', 1)), F.chg, QOQ, { reason: 'EBITDA not reported (e.g. banks)' });
  put('operatingIncomeGrowthYoY', pct(oi(), oi(1)), F.chg, YOY);
  put('grossProfitGrowthYoY', pct(fy('GrossProfit'), fy('GrossProfit', 1)), F.chg, YOY, { reason: 'Gross profit not reported (e.g. banks)' });
  put('freeCashFlowGrowthYoY', pct(fcf(), fcf(1)), F.chg, YOY);
  put('freeCashFlowGrowthQoQ', pct(fcfQ(), fcfQ(1)), F.chg, QOQ);
  put('totalAssetsGrowthYoY', pct(fy('TotalAssets'), fy('TotalAssets', 1)), F.chg, YOY);
  put('bookValueGrowthYoY', pct(fy('CommonStockEquity'), fy('CommonStockEquity', 1)), F.chg, YOY);
  const dps = (k) => abs(fy('CashDividendsPaid', k));
  put('dividendGrowthYoY', pct(dps(0), dps(1)), F.chg, `${YOY}, cash dividends paid`, { reason: 'No dividend history' });
  const S3a = spanOf(3, 'average'), S5c = spanOf(5, 'CAGR');
  put('averageRevenueGrowth3Year', avgGrowth(rev, S3a.yrs), F.chg, S3a.label, { nameSuffix: S3a.suffix });
  put('averageEpsGrowth3Year', avgGrowth((k) => fy('DilutedEPS', k), S3a.yrs), F.chg, S3a.label, { nameSuffix: S3a.suffix });
  put('averageNetIncomeGrowth3Year', avgGrowth(ni, S3a.yrs), F.chg, S3a.label, { nameSuffix: S3a.suffix });
  put('revenueCAGR5Year', cagr(rev, S5c.yrs), F.chg, S5c.label, { reason: 'Needs positive start and end values', nameSuffix: S5c.suffix });
  put('epsCAGR5Year', cagr((k) => fy('DilutedEPS', k), S5c.yrs), F.chg, S5c.label, { reason: 'Needs positive start and end EPS', nameSuffix: S5c.suffix });
  put('operatingIncomeCAGR5Year', cagr(oi, S5c.yrs), F.chg, S5c.label, { reason: 'Needs positive start and end operating income', nameSuffix: S5c.suffix });
  put('assetGrowthRate', pct(q('TotalAssets'), q('TotalAssets', 1)), F.chg, QOQ || 'Latest vs prior quarter');
  put('workingCapitalGrowth', pct(fy('WorkingCapital'), fy('WorkingCapital', 1)), F.chg, YOY, { reason: 'Working capital not reported (e.g. banks)' });
  put('shareholderEquityGrowth', pct(equity(), equity(1)), F.chg, YOY);

  // ---- relative value (live multiples from Yahoo; statement-based ones use latest FY)
  const cashFY = bs('CashAndCashEquivalents');
  const ev = toFin(raw(ks, 'enterpriseValue')) ?? (mcapFin != null && debt != null ? mcapFin + debt - (cashFY ?? 0) : null);
  const epsFY = T.eps.value; // TTM diluted EPS (latest fiscal year when fewer than 4 consecutive quarters)
  const peSelf = epsFY > 0 && priceFin != null ? priceFin / epsFY : null;
  const peYahoo = raw(sd, 'trailingPE') ??
    (raw(ks, 'trailingEps') > 0 ? div(price, raw(ks, 'trailingEps')) : null);
  const pe = peSelf ?? peYahoo;
  putOwn('peRatioTTM', peSelf, peYahoo, F.x, T.eps.label || 'TTM', { reason: 'Negative or no earnings' });
  put('peRatioForward', raw(sd, 'forwardPE') ?? raw(ks, 'forwardPE'), F.x, 'Next FY estimate', { reason: 'No analyst estimate', ...est });
  const trend0 = (S.earningsTrend?.trend || []).find((t) => t.period === '0y');
  const trend1 = (S.earningsTrend?.trend || []).find((t) => t.period === '+1y');
  const e0 = raw(trend0?.earningsEstimate, 'avg'), e1 = raw(trend1?.earningsEstimate, 'avg');
  const fyEnd = raw(ks, 'nextFiscalYearEnd');
  const nowS = Date.now() / 1000;
  const fracLeft = fyEnd ? Math.min(1, Math.max(0, (fyEnd - nowS) / YEAR)) : null;
  const epsNTM = e0 != null && e1 != null && fracLeft != null ? fracLeft * e0 + (1 - fracLeft) * e1 : null;
  put('peRatioNTM', epsNTM > 0 ? div(price, epsNTM) : null, F.x, 'Price / blended next-12-month EPS estimate', { reason: 'No analyst estimates', ...est });
  putOwn('psRatioTTM', div(mcapFin, T.rev.value), raw(sd, 'priceToSalesTrailing12Months'), F.x, T.rev.label || FY);
  putOwn('pbRatio', div(mcapFin, equityL), raw(ks, 'priceToBook'), F.x, 'Latest book value');
  const shares = raw(ks, 'sharesOutstanding') ?? sharesFY;
  const ocfPerShare = div(T.ocf.value, shares);
  put('pcRatio', ocfPerShare > 0 ? div(toFin(price), ocfPerShare) : null, F.x, `Price / operating cash flow per share, ${T.ocf.label || FY}`, { reason: 'Operating cash flow not positive' });
  const ocfTTM = raw(fd, 'operatingCashflow');
  putOwn('priceToOperatingCashFlow', T.ocf.value > 0 ? div(mcapFin, T.ocf.value) : null, ocfTTM > 0 ? div(mcapFin, ocfTTM) : null, F.x,
    `Market cap / operating cash flow, ${T.ocf.label || FY}`, { reason: 'Operating cash flow not positive' });
  putOwn('evToEbitda', T.ebitda.value > 0 ? div(ev, T.ebitda.value) : null, raw(ks, 'enterpriseToEbitda'), F.x, T.ebitda.label || 'TTM', { reason: 'EBITDA not reported (e.g. banks)' });
  putOwn('evToRevenue', div(ev, T.rev.value), raw(ks, 'enterpriseToRevenue'), F.x, T.rev.label || 'TTM');
  put('evToFcf', T.fcf.value > 0 ? div(ev, T.fcf.value) : null, F.x, T.fcf.label || FY, { reason: 'Free cash flow not positive' });
  put('evToInvestedCapital', div(ev, fy('InvestedCapital')), F.x, FY);
  const fwdGrowth = raw(trend1, 'growth');
  put('pegRatio', pe != null && fwdGrowth > 0 ? pe / (fwdGrowth * 100) : null, F.ratio, 'P/E / next-year EPS growth estimate', { reason: 'Needs positive P/E and growth estimate', ...est });
  put('pegRatio5Year', raw(ks, 'pegRatio'), F.ratio, 'Yahoo 5-year expected PEG', est);
  const tbv = q('TangibleBookValue') ?? fy('TangibleBookValue');
  put('priceToTangibleBook', tbv > 0 ? div(mcapFin, tbv) : null, F.x, 'Latest balance sheet', { reason: 'Tangible book not positive' });
  put('priceToFreeCashFlow', T.fcf.value > 0 ? div(mcapFin, T.fcf.value) : null, F.x, T.fcf.label || FY, { reason: 'Free cash flow not positive' });
  const ebitda = T.ebitda.value, intExp = ttm(ts, 'InterestExpense').value ?? fy('InterestExpense') ?? 0;
  put('evMultiple', ebitda != null && ebitda - intExp > 0 ? div(ev, ebitda - intExp) : null, F.x, `${T.ebitda.label || FY}, EV / (EBITDA - interest)`, { reason: 'EBITDA not reported (e.g. banks)' });
  const dy = raw(sd, 'dividendYield') ?? raw(sd, 'trailingAnnualDividendYield');
  put('dividendYield', dy != null ? dy * 100 : (mcapFin ? ((divPaidFY ?? 0) / mcapFin) * 100 : null), F.pct,
    dy != null ? 'Forward annual dividend / price' : `${FY} dividends / market cap`);
  put('fcfYield', div(T.fcf.value, mcapFin) != null ? div(T.fcf.value, mcapFin) * 100 : null, F.pct, `${T.fcf.label || FY} FCF / market cap`);
  put('fcfYieldEnterprise', div(T.fcf.value, ev) != null ? div(T.fcf.value, ev) * 100 : null, F.pct, `${T.fcf.label || FY} FCF / enterprise value`);
  const roe = R.returnOnEquity?.value, roic = R.returnOnInvestedCapital?.value;
  put('roeBasedPe', pe != null && roe > 0 ? pe * (15 / roe) : null, F.x, 'P/E x (15% / ROE)', { reason: 'Needs positive P/E and ROE' });
  put('roicBasedPe', pe != null && roic > 0 ? pe * (15 / roic) : null, F.x, 'P/E x (15% / ROIC)', { reason: 'Needs positive P/E and ROIC' });
  const eps = raw(ks, 'trailingEps') ?? epsFY;
  const bvps = raw(ks, 'bookValue') ?? div(equity(), sharesFY);
  const graham = eps > 0 && bvps > 0 ? Math.sqrt(22.5 * eps * bvps) : null;
  // Catalog thresholds 50..150 read as "Graham value as % of price" (100 = fairly valued)
  const grahamPctOfPrice = graham != null && toFin(price) ? (graham / toFin(price)) * 100 : null;
  put('grahamNumber', graham, (v) => `${v.toFixed(2)} ${finCur} (${grahamPctOfPrice != null ? grahamPctOfPrice.toFixed(0) + '% of price' : 'n/a'})`,
    'sqrt(22.5 x EPS x book value per share); scored as % of price',
    { scoreValue: grahamPctOfPrice, reason: 'Needs positive EPS and book value' });
  // Peer P/Es are today's values, so history points (asOf) leave this metric out
  const sp = live && Array.isArray(full.sectorPE?.peers) ? full.sectorPE : null;
  if (!live) {
    put('relativePeVsSector', null, F.x, '', { reason: 'Peer P/E history not available' });
    // Point-in-time sector peer P/Es are not stored: live-only, never scored or counted as missing for a past date
    R.relativePeVsSector.liveOnly = true;
  } else if (!sp) put('relativePeVsSector', null, F.x, '', { reason: 'Sector peers not loaded' });
  else {
    const rp = relativePeVsSector(pe, sp.peers);
    put('relativePeVsSector', rp.value, F.x, rp.period, { reason: rp.period });
    R.relativePeVsSector.peerPEs = rp.peerPEs;
    R.relativePeVsSector.median = rp.median;
    R.relativePeVsSector.peerCount = rp.count;
  }

  return R;
}

// ---------------------------------------------------------------- relative P/E vs sector

export const MIN_PE_PEERS = 3;

// Stock's P/E divided by the median P/E of the peers. Each peer's P/E is price / TTM EPS;
// peers with zero or negative TTM EPS are excluded. Pure: no value (reason in `period`) when
// the stock has no P/E or fewer than 3 valid peers remain.
// peers: [{ symbol, price, ttmEps }] -> { value, source: 'self', period, peerPEs: [{ symbol, pe }], median, count }
export function relativePeVsSector(stockPe, peers) {
  const peerPEs = (peers || []).map((p) => {
    const price = num(p?.price), eps = num(p?.ttmEps);
    return { symbol: p?.symbol, pe: eps != null && eps > 0 && price != null && price > 0 ? price / eps : null };
  });
  const pes = peerPEs.filter((p) => p.pe != null).map((p) => p.pe).sort((a, b) => a - b);
  const out = { value: null, source: 'self', peerPEs, median: null, count: pes.length };
  if (pes.length < MIN_PE_PEERS) return { ...out, period: `Fewer than ${MIN_PE_PEERS} sector peers with positive TTM earnings (${pes.length})` };
  const mid = Math.floor(pes.length / 2);
  const median = pes.length % 2 ? pes[mid] : (pes[mid - 1] + pes[mid]) / 2;
  out.median = median;
  const pe = num(stockPe);
  if (pe == null || pe <= 0) return { ...out, period: 'Negative or no earnings' };
  return { ...out, value: pe / median, period: `P/E ${pe.toFixed(1)} vs median ${median.toFixed(1)} of ${pes.length} peers (price / TTM EPS)` };
}

// ---------------------------------------------------------------- whole dashboard model

export function gradeFromScore(s) {
  if (s == null) return { grade: 'N/A', rating: 'N/A' };
  const grade = s >= 4.5 ? 'A' : s >= 4.0 ? 'A-' : s >= 3.5 ? 'B+' : s >= 3.0 ? 'B' : s >= 2.5 ? 'C+' : s >= 2.0 ? 'C' : s >= 1.5 ? 'D' : 'F';
  const rating = s >= 4.0 ? 'Strong Buy' : s >= 3.5 ? 'Buy' : s >= 2.5 ? 'Hold' : s >= 1.5 ? 'Sell' : 'Strong Sell';
  return { grade, rating };
}

// ---------------------------------------------------------------- peer scoring
// A metric is scored against peers when at least MIN_PEERS of them have a value for it.
// The company's place among the peers sets one of five equal bands:
//   better than 0–20% of peers = 1 Poor, 20–40% = 2 Weak, 40–60% = 3 Fair, 60–80% = 4 Good, 80–100% = 5 Great.
// Ties count as half better. Direction (higher or lower is better) comes from the catalog thresholds.
export const MIN_PEERS = 5;
export const PEER_ONLY_REASON = 'fewer than 5 peers';

export const inHealthScore = (def) => def.inHealthScore !== false;

export function higherIsBetter(def) {
  if (def.direction === 'higher') return true;
  if (def.direction === 'lower') return false;
  const p = pointsFor(def);
  return p ? p[4] >= p[0] : true;
}

// Band shape (middle is best): bands are [low, high] pairs, narrowest first, for scores 5, 4, 3 and 2.
// A value inside a pair (ends included) scores that pair's grade; outside the last pair it scores 1.
export function scoreBand(value, bands) {
  if (value == null || !Number.isFinite(value) || !Array.isArray(bands)) return null;
  for (let i = 0; i < bands.length; i++) {
    if (value >= bands[i][0] && value <= bands[i][1]) return 5 - i;
  }
  return 1;
}

// The Fixed_Rule score of one metric: the band shape or the five thresholds. Unrounded.
function fixedScoreOf(def, sv) {
  return def.scoreShape === 'band' ? scoreBand(sv, def.bands) : scoreAgainst(sv, pointsFor(def));
}

export function peerBand(value, peerValues, higherBetter = true) {
  const vals = (peerValues || []).filter(Number.isFinite);
  if (value == null || !Number.isFinite(value) || vals.length < MIN_PEERS) return null;
  let better = 0;
  for (const p of vals) {
    if (p === value) better += 0.5;
    else if (higherBetter ? value > p : value < p) better += 1;
  }
  const share = better / vals.length;
  return { score: Math.min(5, Math.floor(share * 5) + 1), better, of: vals.length, share };
}

// The value each metric is scored on (scoreValue where a metric scores a derived number)
export function metricScoreValues(full) {
  const results = computeMetrics(full);
  const out = {};
  for (const [k, r] of Object.entries(results)) {
    if (r.value == null) continue;
    const sv = r.scoreValue !== undefined ? r.scoreValue : r.value;
    if (Number.isFinite(sv)) out[k] = sv;
  }
  return out;
}

// Resolves one metric's score by its Score_Mode. r: the computeMetrics result for def.key.
// peerValues: { metricKey: [peer score values] } or null. Returns { score, method, peer, mode }.
// Used by buildStockData (live) and by the Capture_Job's period scoring, so both score the same way.
export function resolveScore(def, r, peerValues) {
  const sv = r.scoreValue !== undefined ? r.scoreValue : r.value;
  let score = null, method = null, peer = null, reason = null;
  const mode = def.scoreMode || 'peer';
  if (mode === 'info' || !inHealthScore(def) || r.liveOnly) {
    method = 'info';
  } else if (r.value != null) {
    const fixedScore = def.peerOnly ? null : round1(fixedScoreOf(def, sv));
    if (mode === 'fixed') {
      score = fixedScore; method = fixedScore == null ? null : 'fixed';
    } else {
      peer = peerValues ? peerBand(sv, peerValues[def.key], higherIsBetter(def)) : null;
      if (peer) {
        if (mode === 'hybrid') {
          score = fixedScore != null ? Math.min(peer.score, fixedScore) : peer.score;
          peer.fixedScore = fixedScore;
          peer.binding = fixedScore != null && fixedScore < peer.score ? 'fixed' : 'peer';
          method = 'hybrid';
        } else { score = peer.score; method = 'peer'; }
      } else if (def.peerOnly) { reason = PEER_ONLY_REASON; }
      else { score = fixedScore; method = fixedScore == null ? null : 'fixed'; }
    }
  }
  return { score, method, peer, mode, ...(reason ? { reason } : {}) };
}

// opts.peers = { values: { metricKey: [peer score values] }, group: { type, name, count } }
// Without peers (or with too few for a metric) the catalog thresholds are used: method 'fixed'.
export function buildStockData(full, catalog, opts = {}) {
  const results = computeMetrics(full);
  const peerValues = opts.peers?.values || null;
  const categories = catalog.categories.map((cat) => {
    const metrics = cat.metrics.map((def) => {
      const r = results[def.key] || { value: null, display: 'N/A', period: 'Not calculated' };
      const { score, method, peer, mode, reason } = resolveScore(def, r, peerValues);
      return {
        key: def.key, name: r.nameSuffix ? withNameSuffix(def.name, r.nameSuffix) : def.name, tooltip: def.tooltip || '', unit: def.unit,
        value: r.value, display: r.display, period: r.period, score,
        source: r.source || 'self',
        scoreMode: (mode === 'info' || !inHealthScore(def)) ? 'info' : mode,
        ...(r.peerPEs ? { peerPEs: r.peerPEs, median: r.median, peerCount: r.peerCount } : {}),
        ...(r.yahooValue != null ? { yahooValue: r.yahooValue, yahooDisplay: r.yahooDisplay } : {}),
        rating: method === 'info' ? 'Info' : ratingFromScore(score), method, peer,
        ...(def.peerOnly ? { peerOnly: true } : {}), ...(reason ? { reason } : {})
      };
    });
    const scored = metrics.filter((m) => m.score != null);
    return {
      id: cat.id, category: cat.name, color: cat.color, description: cat.description,
      categoryScore: round1(avg(scored.map((m) => m.score))),
      available: scored.length, total: metrics.filter((m) => m.method !== 'info').length, metrics
    };
  });
  const all = categories.flatMap((c) => c.metrics);
  const methods = {
    peer: all.filter((m) => m.method === 'peer').length,
    fixed: all.filter((m) => m.method === 'fixed').length,
    hybrid: all.filter((m) => m.method === 'hybrid').length,
    info: all.filter((m) => m.method === 'info').length
  };

  const overall = round1(avg(categories.map((c) => c.categoryScore)));
  const meta = full.chart?.meta || {};
  const S = full.summary || {};
  const fd = S.financialData || {};
  const sd = S.summaryDetail || {};
  const priceCur = full.priceCurrency || meta.currency || 'USD';
  const current = num(meta.regularMarketPrice);
  const s = priceSeries(full.chart);
  const prev = raw(S.price, 'regularMarketPreviousClose') ?? closeBack(s, 1);

  return {
    symbol: full.symbol || meta.symbol,
    name: meta.longName || meta.shortName || full.symbol,
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    sector: [S.assetProfile?.sector, S.assetProfile?.industry].filter(Boolean).join(' / '),
    currency: priceCur,
    lastUpdated: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : new Date().toISOString(),
    price: {
      current,
      previousClose: prev,
      change: current != null && prev != null ? current - prev : null,
      changePercent: pct(current, prev),
      volume: num(meta.regularMarketVolume),
      marketCap: raw(sd, 'marketCap'),
      high: num(meta.regularMarketDayHigh),
      low: num(meta.regularMarketDayLow),
      fiftyTwoWeekHigh: num(meta.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: num(meta.fiftyTwoWeekLow)
    },
    afterHours: raw(S.price, 'postMarketPrice'),
    fairValue: raw(fd, 'targetMeanPrice'),
    analyst: {
      key: fd.recommendationKey || null,
      count: raw(fd, 'numberOfAnalystOpinions'),
      mean: raw(fd, 'recommendationMean')
    },
    overallHealth: { score: overall, ...gradeFromScore(overall) },
    categories,
    methods,
    peerGroup: peerValues ? (opts.peers.group || null) : null,
    coverage: {
      available: categories.reduce((a, c) => a + c.available, 0),
      total: categories.reduce((a, c) => a + c.total, 0)
    },
    warnings: full.warnings || []
  };
}

// ---------------------------------------------------------------- history (Health Checks chart)

function categoryScores(results, catalog) {
  return catalog.categories.map((cat) => {
    // History always uses the fixed rules: past values of the peers are not available.
    const scores = cat.metrics.filter((def) => inHealthScore(def) && !def.peerOnly).map((def) => {
      const r = results[def.key];
      if (!r || r.value == null) return null;
      // rounded exactly like buildStockData so today's point matches the cards
      return round1(fixedScoreOf(def, r.scoreValue !== undefined ? r.scoreValue : r.value));
    });
    const valid = scores.filter((x) => x != null);
    // a category needs at least a quarter of its metrics to be plotted
    return { category: cat.name, score: valid.length >= Math.ceil(scores.length / 4) ? round1(avg(valid)) : null };
  });
}

// Close price under each history point: the last finite close on or before p.t (null when none).
// Used for the Health Checks close-price overlay; same length as points.
export function closesAt(chart, points) {
  const s = priceSeries(chart);
  let i = 0, last = null;
  const out = new Array(points.length).fill(null);
  const order = points.map((p, k) => k).sort((a, b) => points[a].t - points[b].t);
  for (const k of order) {
    while (i < s.length && s[i].t <= points[k].t) last = s[i++].c;
    out[k] = last;
  }
  return out;
}

// Month-end category scores over the last `months` months, each computed only from
// prices up to that day and statements already published by then; last point = today (live).
export function buildHistory(full, catalog, { months = 48 } = {}) {
  const s = priceSeries(full.chart);
  if (!s.length) return [];
  const firstT = s[0].t, lastT = s[s.length - 1].t;
  const d = new Date(lastT * 1000);
  const points = [];
  for (let m = months; m >= 1; m--) {
    const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - m + 1, 0) / 1000 + 86399; // last second of month
    if (end - firstT < 380 * 86400) continue; // need a year of prices for 1-year / 200-day metrics
    const cats = categoryScores(computeMetrics(full, { asOf: end }), catalog);
    points.push({ t: end, date: new Date(end * 1000).toISOString().slice(0, 10), scores: Object.fromEntries(cats.map((c) => [c.category, c.score])) });
  }
  const now = categoryScores(computeMetrics(full), catalog);
  points.push({ t: lastT, date: new Date(lastT * 1000).toISOString().slice(0, 10), live: true, scores: Object.fromEntries(now.map((c) => [c.category, c.score])) });
  return points;
}

// ---------------------------------------------------------------- event check

const MIN_EVENT_RETURNS = 60;
const EVENT_WINDOW = 252;

// Is the latest move unusual for this stock? Compares the 1-day and 5-day moves with the stock's own
// Normal_Move (sample std dev of daily returns over up to 252 sessions before the last 5).
// Pure: uses only full.chart / full.index.chart, optionally cut at asOf (unix seconds).
export function eventCheck(full, { threshold = 2.5, asOf } = {}) {
  const cut = (c) => (asOf == null ? c : truncateChart(c, asOf));
  const s = priceSeries(cut(full?.chart));
  const idx = priceSeries(cut(full?.index?.chart));
  const n = s.length;
  const out = { change1d: null, change5d: null, normalMove: null, move1d: null, move5d: null, excess5d: null, volumeSpike: null, unusual: false, direction: null, marketWide: false, threshold };
  if (n < 2) return { ...out, reason: 'not enough price history' };
  const r1 = s[n - 1].c / s[n - 2].c - 1;
  const r5 = n >= 6 ? s[n - 1].c / s[n - 6].c - 1 : null;
  out.change1d = r1 * 100;
  out.change5d = r5 == null ? null : r5 * 100;
  if (r5 != null && idx.length >= 6) {
    const m = idx.length;
    out.excess5d = out.change5d - (idx[m - 1].c / idx[m - 6].c - 1) * 100;
  }
  // volume spike: last volume / mean of the previous 30 volumes
  const vols = s.map((x) => x.v);
  const lastV = vols[n - 1];
  const prevV = vols.slice(Math.max(0, n - 31), n - 1).filter((v) => v != null && Number.isFinite(v));
  if (lastV != null && Number.isFinite(lastV) && prevV.length) {
    const mean = prevV.reduce((a, b) => a + b, 0) / prevV.length;
    if (mean > 0) out.volumeSpike = lastV / mean;
  }
  // Normal_Move: daily returns ending at close index <= n-6
  const rets = [];
  for (let j = 1; j <= n - 6; j++) rets.push(s[j].c / s[j - 1].c - 1);
  const win = rets.slice(-EVENT_WINDOW);
  if (win.length < MIN_EVENT_RETURNS) return { ...out, reason: `fewer than ${MIN_EVENT_RETURNS} daily returns` };
  const mean = win.reduce((a, b) => a + b, 0) / win.length;
  const sd = Math.sqrt(win.reduce((a, b) => a + (b - mean) ** 2, 0) / (win.length - 1));
  out.normalMove = sd * 100;
  if (!(sd > 0)) return { ...out, reason: 'no price variation' };
  out.move1d = r1 / sd;
  out.move5d = r5 == null ? null : r5 / (sd * Math.sqrt(5));
  const a1 = Math.abs(out.move1d), a5 = out.move5d == null ? 0 : Math.abs(out.move5d);
  out.unusual = Math.max(a1, a5) >= threshold;
  if (out.unusual) {
    const big = a5 > a1 ? out.move5d : out.move1d;
    out.direction = big < 0 ? 'drop' : 'rise';
  }
  out.marketWide = out.excess5d != null && out.change5d != null && Math.abs(out.excess5d) < Math.abs(out.change5d) / 2;
  return out;
}

export function eventVerdict(check, health) {
  let level, text;
  if (!check?.unusual) { level = 'none'; text = 'No unusual move'; }
  else if (check.direction === 'drop') {
    if (health != null && health >= 3.5) { level = 'opportunity'; text = 'Unusual drop on a healthy company: possible buying opportunity, check the news first'; }
    else if (health != null && health < 2.5) { level = 'caution'; text = 'Unusual drop and weak fundamentals: caution'; }
    else { level = 'check'; text = 'Unusual drop: check the news'; }
  } else { level = 'check'; text = 'Unusual rise: check the news'; }
  const v = { level, text };
  if (check?.marketWide) v.marketNote = 'Mostly a market-wide move, not company news';
  return v;
}
