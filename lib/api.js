// Framework-free route code shared by server.js (Express) and lambda/handler.js.
//
//   const api = createApi({ store, logger, fetchImpl });
//   await api.full('KBANK')  // -> { status, body }; never throws
//
// Routes: full, sector, events, snapshots, quotes, history.
// fetchImpl (optional) replaces every Yahoo HTTP call so tests can use fixtures. It takes an
// axios-style request config { method, url, headers, data, timeout, responseType, maxRedirects,
// validateStatus } and returns { status, headers, data }. For a non-2xx status it must throw an
// error with err.response.status (axios does this). Default: axios.request.
'use strict';

const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const axios = require('axios');
const { selectPeerGroup } = require('./peer-group');
const { createJobRegistry } = require('./jobs');

// Same scoring code the browser uses, loaded once per process
const metricsModule = import(pathToFileURL(path.join(__dirname, '..', 'src', 'metrics.js')).href);
metricsModule.catch(() => {}); // a failed load is reported by the route that needs it, not as an unhandled rejection
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'metrics-catalog.json'), 'utf8'));

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const HOUR = 3600 * 1000;
const PEER_COUNT = 12;
const US_EXCHANGES = new Set(['NMS', 'NYQ', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS']);

// Yahoo cookie + crumb stay in module memory (reused for 30 minutes on a warm Lambda)
let yahooAuth = null; // { cookie, crumb, at }

const TS_TYPES = [
  // income statement
  'TotalRevenue', 'CostOfRevenue', 'GrossProfit', 'OperatingIncome', 'NetIncome', 'NetIncomeCommonStockholders',
  'EBITDA', 'EBIT', 'InterestExpense', 'BasicEPS', 'DilutedEPS', 'PretaxIncome', 'TaxProvision', 'TaxRateForCalcs',
  // balance sheet
  'TotalAssets', 'StockholdersEquity', 'CommonStockEquity', 'TotalDebt', 'CurrentAssets', 'CurrentLiabilities',
  'Inventory', 'AccountsReceivable', 'AccountsPayable', 'InvestedCapital', 'WorkingCapital', 'TangibleBookValue',
  'OrdinarySharesNumber',
  // cash flow
  'OperatingCashFlow', 'InvestingCashFlow', 'FinancingCashFlow', 'FreeCashFlow', 'CapitalExpenditure',
  'RepaymentOfDebt', 'CashDividendsPaid', 'IssuanceOfCapitalStock', 'RepurchaseOfCapitalStock', 'ChangesInCash',
  'CashAndCashEquivalents'
];

const validSymbol = (s) => /^[A-Z0-9.\-^=&]{1,15}$/.test(s);
const normSymbol = (s) => String(s || '').trim().toUpperCase();
const rawNum = (v) => (typeof v?.raw === 'number' && Number.isFinite(v.raw) ? v.raw : null);

// Short company name for news search: "Kasikornbank Public Company Limited" -> "Kasikornbank"
function newsQueryName(longName) {
  return String(longName || '')
    .replace(/\b(Public Company Limited|Public Co\.?,? Ltd\.?|PCL|Inc\.?|Corporation|Corp\.?|Limited|Ltd\.?|Holdings?|Company)\b/gi, '')
    .replace(/[,.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

async function mapLimit(items, n, fn, logger) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      try { out[k] = await fn(items[k]); } catch (e) { logger.error('peer failed', items[k]?.symbol, e.message); out[k] = null; }
    }
  }));
  return out;
}

function createApi({ store, logger = console, fetchImpl, backtestLoadData, jobs = createJobRegistry() } = {}) {
  if (!store) throw new Error('createApi: store is required');
  const http = fetchImpl || ((cfg) => axios.request(cfg));
  const get = (url, cfg = {}) => http({ method: 'GET', url, ...cfg });

  // Store errors never fail a request: a failed read is a cache miss, a failed write is logged
  const cacheGet = (key, maxAgeMs) => store.get(key, maxAgeMs).catch((e) => { logger.error(`cache read failed for ${key}: ${e.message}`); return null; });
  const cachePut = (key, obj, ttlSeconds) => store.put(key, obj, ttlSeconds).catch((e) => { logger.error(`cache write failed for ${key}: ${e.message}`); return obj; });
  const cached = (key, maxAgeMs, fn) => store.cached(key, maxAgeMs, fn);

  // ---- Yahoo client ----
  async function getYahooAuth(force = false) {
    if (!force && yahooAuth && Date.now() - yahooAuth.at < 30 * 60 * 1000) return yahooAuth;
    const r = await get('https://fc.yahoo.com', {
      headers: { 'User-Agent': UA }, maxRedirects: 0, validateStatus: () => true, timeout: 15000
    });
    const cookie = (r.headers?.['set-cookie'] || []).map((s) => s.split(';')[0]).join('; ');
    const c = await get('https://query2.finance.yahoo.com/v1/test/getcrumb', {
      headers: { 'User-Agent': UA, Cookie: cookie }, timeout: 15000, responseType: 'text'
    });
    yahooAuth = { cookie, crumb: String(c.data).trim(), at: Date.now() };
    return yahooAuth;
  }

  async function yahooGet(url, { auth = false } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = { 'User-Agent': UA, Accept: 'application/json' };
      let u = url;
      if (auth) {
        const a = await getYahooAuth(attempt > 0);
        headers.Cookie = a.cookie;
        u += (u.includes('?') ? '&' : '?') + 'crumb=' + encodeURIComponent(a.crumb);
      }
      try {
        return (await get(u, { headers, timeout: 20000 })).data;
      } catch (e) {
        // expired crumb: refresh once
        if (auth && attempt === 0 && [401, 403].includes(e.response?.status)) continue;
        throw e;
      }
    }
  }

  async function yahooPost(url, body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const a = await getYahooAuth(attempt > 0);
      try {
        const u = url + (url.includes('?') ? '&' : '?') + 'crumb=' + encodeURIComponent(a.crumb);
        return (await http({
          method: 'POST', url: u, data: body, timeout: 20000,
          headers: { 'User-Agent': UA, Cookie: a.cookie, 'Content-Type': 'application/json' }
        })).data;
      } catch (e) {
        if (attempt === 0 && [401, 403].includes(e.response?.status)) continue;
        throw e;
      }
    }
  }

  async function fetchChart(sym, range = '2y') {
    const d = await yahooGet(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=1d&includePrePost=false`
    );
    return d?.chart?.result?.[0] || null;
  }

  // Try symbol as typed, then as Thai SET (.BK) when no suffix
  async function resolveChart(symbol, range) {
    const candidates = symbol.includes('.') || symbol.startsWith('^') ? [symbol] : [symbol, `${symbol}.BK`];
    for (const sym of candidates) {
      try {
        const r = await fetchChart(sym, range);
        if (r) return r;
      } catch (e) {
        if (e.response?.status !== 404) throw e;
      }
    }
    const err = new Error(`Symbol not found: ${symbol}`);
    err.status = 404;
    throw err;
  }

  async function fetchTimeseries(sym) {
    const now = Math.floor(Date.now() / 1000);
    const p1 = now - 7 * 365 * 86400;
    const all = [];
    for (const prefix of ['annual', 'quarterly']) all.push(...TS_TYPES.map((t) => prefix + t));
    const chunks = [];
    for (let i = 0; i < all.length; i += 25) chunks.push(all.slice(i, i + 25));

    const out = {}; // { TotalRevenue: { annual: [{date, value}], quarterly: [...] } }
    const results = await Promise.all(chunks.map((types) => yahooGet(
      `https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(sym)}` +
      `?type=${types.join(',')}&period1=${p1}&period2=${now}`, { auth: true }
    ).catch(() => null)));

    for (const res of results) {
      for (const r of res?.timeseries?.result || []) {
        const full = r.meta?.type?.[0];
        if (!full || !r[full]) continue;
        const period = full.startsWith('annual') ? 'annual' : 'quarterly';
        const name = full.replace(/^(annual|quarterly)/, '');
        const rows = r[full]
          .filter((x) => x && x.reportedValue && Number.isFinite(x.reportedValue.raw))
          .map((x) => ({ date: x.asOfDate, value: x.reportedValue.raw }))
          .sort((a, b) => a.date.localeCompare(b.date));
        if (rows.length) (out[name] = out[name] || {})[period] = rows;
      }
    }
    return out;
  }

  async function fetchSummary(sym) {
    const modules = 'financialData,defaultKeyStatistics,summaryDetail,price,earningsTrend,assetProfile';
    const d = await yahooGet(
      `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}?modules=${modules}`,
      { auth: true }
    );
    return d?.quoteSummary?.result?.[0] || null;
  }

  async function fxToUSD(cur) {
    if (!cur || cur === 'USD') return 1;
    try {
      const r = await fetchChart(`${cur}USD=X`, '5d');
      return r?.meta?.regularMarketPrice || null;
    } catch { return null; }
  }

  // Largest companies by market cap in one sector or industry (field: 'sector' | 'industry')
  async function sectorPeers(sector, region, field = 'sector') {
    return cached(`peers2:${region}:${field === 'sector' ? '' : field + ':'}${sector}`, 24 * HOUR, async () => {
      const body = {
        size: 60, offset: 0, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY',
        query: { operator: 'AND', operands: [
          { operator: 'eq', operands: [field, sector] },
          { operator: 'eq', operands: ['region', region] }
        ] },
        userId: '', userIdType: 'guid'
      };
      const d = await yahooPost('https://query2.finance.yahoo.com/v1/finance/screener?lang=en-US&region=US', body);
      const quotes = d?.finance?.result?.[0]?.quotes || [];
      return quotes
        .filter((q) => region === 'th'
          // ordinary SET shares only: drop NVDR (-R) and depositary receipts (e.g. DBS19.BK)
          ? /^[A-Z0-9&]+\.BK$/.test(q.symbol) && !/\d\d\.BK$/.test(q.symbol)
          : US_EXCHANGES.has(q.exchange) && !q.symbol.includes('.'))
        .map((q) => ({
          symbol: q.symbol, name: q.shortName || q.longName || q.symbol,
          pe: typeof q.trailingPE === 'number' && Number.isFinite(q.trailingPE) ? q.trailingPE : null
        }));
    });
  }

  // Everything needed for all catalog metrics + history, cached in the store.
  // maxAge: main stock 10 min, sector peers 12 h.
  async function buildFull(symbol, maxAge = 10 * 60 * 1000) {
    return withSavedPeriods(await buildFullYahoo(symbol, maxAge));
  }

  // Add saved Period_Records (raw statement values) to Yahoo's timeseries so that periods Yahoo no
  // longer returns still feed TTM and span calculations. Yahoo's value wins for a date both have.
  // The cached object is not changed; with no saved periods the input is returned as is.
  async function withSavedPeriods(full) {
    if (!full || !store.periods?.list) return full;
    let records;
    try { records = await store.periods.list(full.symbol); }
    catch (e) { logger.error(`saved periods unavailable for ${full.symbol}: ${e.message}`); return full; }
    if (!records?.length) return full;
    const timeseries = {};
    for (const [name, v] of Object.entries(full.timeseries || {})) timeseries[name] = { ...v };
    let added = false;
    for (const rec of records) {
      const kind = rec.kind === 'annual' ? 'annual' : rec.kind === 'quarterly' ? 'quarterly' : null;
      if (!kind || !rec.periodEnd) continue;
      for (const [name, value] of Object.entries(rec.raw || {})) {
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        const rows = timeseries[name]?.[kind];
        if (rows?.some((r) => r.date === rec.periodEnd)) continue;
        timeseries[name] = { ...timeseries[name], [kind]: [...(rows || []), { date: rec.periodEnd, value }].sort((a, b) => a.date.localeCompare(b.date)) };
        added = true;
      }
    }
    return added ? { ...full, timeseries } : full;
  }

  async function buildFullYahoo(symbol, maxAge) {
    const hit = await cacheGet(`full2:${symbol}`, maxAge);
    if (hit) return hit;

    const chart = await resolveChart(symbol, '5y');
    const sym = chart.meta.symbol;
    // Yahoo's ^SET.BK has no daily history; TDEX.BK (SET50 index ETF) is the Thai market proxy
    const indexSymbol = sym.endsWith('.BK') ? 'TDEX.BK' : '^GSPC';
    const warnings = [];

    const [index, summary, timeseries] = await Promise.all([
      cached(`chart:${indexSymbol}:5y`, 6 * HOUR, () => fetchChart(indexSymbol, '5y'))
        .catch(() => { warnings.push('index unavailable'); return null; }),
      fetchSummary(sym).catch((e) => { warnings.push(`key stats unavailable (${e.response?.status || e.message})`); return null; }),
      fetchTimeseries(sym).catch((e) => { warnings.push(`statements unavailable (${e.message})`); return {}; })
    ]);

    const priceCurrency = chart.meta.currency || 'USD';
    const financialCurrency = summary?.financialData?.financialCurrency || priceCurrency;
    const fx = {};
    for (const cur of new Set([priceCurrency, financialCurrency])) {
      fx[cur] = await cached(`fx:${cur}`, 6 * HOUR, () => fxToUSD(cur)).catch(() => null);
    }

    const full = { symbol: sym, priceCurrency, financialCurrency, fx, chart, index: { symbol: indexSymbol, chart: index }, summary, timeseries, sectorPE: null, warnings, fetchedAt: new Date().toISOString() };
    if (summary && Object.keys(timeseries).length) {   // don't cache partial failures
      const ttl = 12 * 3600 + 86400;                    // longest use is peers (12 h) + 1 day
      await cachePut(`full2:${symbol}`, full, ttl);
      if (sym !== symbol) await cachePut(`full2:${sym}`, full, ttl);
    }
    return full;
  }

  // ---- events helpers ----
  async function fetchCalendar(sym) {
    return cached(`calendar:${sym}`, 6 * HOUR, async () => {
      const d = await yahooGet(
        `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(sym)}?modules=calendarEvents,earningsHistory`,
        { auth: true }
      );
      const r = d?.quoteSummary?.result?.[0] || {};
      const e = r.calendarEvents?.earnings || {};
      return {
        earningsDates: (e.earningsDate || []).map(rawNum).filter((x) => x != null),
        earningsDateIsEstimate: typeof e.isEarningsDateEstimate === 'boolean' ? e.isEarningsDateEstimate : null,
        epsAverage: rawNum(e.earningsAverage), epsLow: rawNum(e.earningsLow), epsHigh: rawNum(e.earningsHigh),
        revenueAverage: rawNum(e.revenueAverage), revenueLow: rawNum(e.revenueLow), revenueHigh: rawNum(e.revenueHigh),
        exDividendDate: rawNum(r.calendarEvents?.exDividendDate),
        dividendDate: rawNum(r.calendarEvents?.dividendDate),
        earningsHistory: (r.earningsHistory?.history || []).map((h) => ({
          quarterEnd: rawNum(h.quarter), epsActual: rawNum(h.epsActual), epsEstimate: rawNum(h.epsEstimate),
          surprisePercent: rawNum(h.surprisePercent)
        })).filter((h) => h.quarterEnd != null)
      };
    });
  }

  async function fetchCorporateActions(sym) {
    return cached(`actions:${sym}`, 6 * HOUR, async () => {
      const d = await yahooGet(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=10y&interval=1mo&events=div,split`
      );
      const ev = d?.chart?.result?.[0]?.events || {};
      return {
        dividends: Object.values(ev.dividends || {}).filter((x) => Number.isFinite(x.date) && Number.isFinite(x.amount))
          .map((x) => ({ date: x.date, amount: x.amount })).sort((a, b) => b.date - a.date),
        splits: Object.values(ev.splits || {}).filter((x) => Number.isFinite(x.date))
          .map((x) => ({ date: x.date, numerator: x.numerator, denominator: x.denominator, ratio: x.splitRatio }))
          .sort((a, b) => b.date - a.date)
      };
    });
  }

  async function fetchNews(sym, longName) {
    return cached(`news2:${sym}`, 30 * 60 * 1000, async () => {
      const search = async (q) => {
        const d = await yahooGet(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&newsCount=10&quotesCount=0`);
        return d?.news || [];
      };
      let query = sym;
      let items = await search(sym);
      // Yahoo finds no news for SET tickers (e.g. KBANK.BK); search by company name instead:
      // short name first ("Kasikornbank"), then the longer form ("PTT Public Company")
      const longer = String(longName || '').replace(/\s+(Limited|Ltd\.?)$/i, '').trim();
      for (const name of [newsQueryName(longName), longer]) {
        if (items.length) break;
        if (name && name.length >= 3 && name !== query) { query = name; items = await search(name); }
      }
      return {
        query,
        items: items.map((n) => ({
          title: n.title, publisher: n.publisher, link: n.link, time: n.providerPublishTime,
          relatedTickers: n.relatedTickers || []
        }))
      };
    });
  }

  // ---- error mapping: 400 invalid symbol, 404 not found, 502 upstream ----
  const ok = (body) => ({ status: 200, body });
  const invalid = (symbol) => ({ status: 400, body: { error: `Invalid symbol: ${symbol}` } });
  const fail = (symbol, e) => {
    const status = e?.status || (e?.response?.status === 404 ? 404 : 502);
    logger.error(`Request failed for ${symbol}:`, e?.message);
    return { status, body: { error: status === 404 ? `Symbol not found: ${symbol}` : 'Yahoo Finance is unavailable, please retry' } };
  };

  // Wraps a route so it validates the symbol and can never throw
  const route = (fn, { valid = validSymbol } = {}) => async (rawSymbol) => {
    const symbol = normSymbol(rawSymbol);
    if (!valid(symbol)) return invalid(symbol);
    try {
      return await fn(symbol);
    } catch (e) {
      return fail(symbol, e);
    }
  };

  const full = route(async (symbol) => ok(await buildFull(symbol)));

  // Raw Yahoo chart payload (1y daily)
  const quotes = route(async (symbol) => {
    const candidates = symbol.includes('.') ? [symbol] : [symbol, `${symbol}.BK`];
    let lastError = null;
    for (const sym of candidates) {
      try {
        const response = await get(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1y&interval=1d&includePrePost=false`,
          { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }, timeout: 15000 }
        );
        if (response.data?.chart?.result?.[0]) return ok(response.data);
      } catch (error) {
        lastError = error;
        if (error.response?.status !== 404) break; // network/upstream error: don't keep trying
      }
    }
    const notFound = !lastError || lastError.response?.status === 404;
    logger.error(`Quotes failed for ${symbol}:`, lastError?.response?.status || lastError?.message || 'no result');
    return {
      status: notFound ? 404 : 502,
      body: { error: notFound ? `Symbol not found: ${symbol}` : 'Yahoo Finance is unavailable, please retry' }
    };
  }, { valid: (s) => /^[A-Z0-9.\-^=]{1,15}$/.test(s) });

  // Peer scoring: pick the peer group (industry if it has at least MIN_PEERS other companies,
  // else sector), compute every member's metric values, then score each member's metrics by
  // its rank among the other members (src/metrics.js peer bands). Returns the main stock's
  // peer values so the browser can re-score with the same code.
  const sector = route(async (symbol) => {
    const { buildStockData, metricScoreValues, MIN_PEERS, ttm } = await metricsModule;
    const fullData = await buildFull(symbol);
    const sym = fullData.symbol;
    const sectorName = fullData.summary?.assetProfile?.sector;
    const industry = fullData.summary?.assetProfile?.industry || '';
    const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
    if (!sectorName || !region) {
      return ok({ available: false, reason: !sectorName ? 'Yahoo has no sector for this symbol' : 'Peer groups cover SET (.BK) and US stocks only' });
    }

    const { type, name, list } = await selectPeerGroup({ sym, region, sectorName, industry, sectorPeers, minPeers: MIN_PEERS, logger });
    const group = { type, name };
    let peers = list.filter((p) => p.symbol !== sym).slice(0, PEER_COUNT);
    peers = [{ symbol: sym, name: fullData.chart?.meta?.longName || sym }, ...peers];

    // Every member's data and score values (failed downloads drop out)
    const members = (await mapLimit(peers, 3, async (p) => {
      const f = p.symbol === sym ? fullData : await buildFull(p.symbol, 12 * HOUR);
      return { symbol: f.symbol, full: f, values: metricScoreValues(f) };
    }, logger)).filter(Boolean);
    group.count = members.filter((m) => m.symbol !== sym).length;

    // Relative P/E inputs: each peer's current price and TTM diluted EPS (src/metrics.js does the maths)
    const sectorPE = {
      sector: sectorName, region,
      peers: members.filter((m) => m.symbol !== sym).map((m) => ({
        symbol: m.symbol,
        price: m.full.chart?.meta?.regularMarketPrice ?? null,
        // Yahoo has no EPS statement rows for SET stocks: fall back to its trailing EPS (as the stock's own P/E does)
        ttmEps: ttm(m.full.timeseries, 'DilutedEPS').value ?? m.full.summary?.defaultKeyStatistics?.trailingEps?.raw ?? null
      }))
    };
    const self = members.find((m) => m.symbol === sym);
    if (self) {
      self.full = { ...self.full, sectorPE };
      self.values = metricScoreValues(self.full);
    }
    const othersValues = (self) => {
      const out = {};
      for (const m of members) {
        if (m.symbol === self) continue;
        for (const [k, v] of Object.entries(m.values)) (out[k] ||= []).push(v);
      }
      return out;
    };

    const day = new Date().toISOString().slice(0, 10);
    const scored = [];
    for (const m of members) {
      const d = buildStockData(m.full, catalog, { peers: { values: othersValues(m.symbol), group } });
      const scores = Object.fromEntries(d.categories.map((c) => [c.category, c.categoryScore]));
      await store.saveSnapshot({ symbol: d.symbol, day, name: d.name, sector: sectorName, region, health: d.overallHealth.score, scores, method: 'peer' })
        .catch((e) => logger.error(`snapshot save failed for ${d.symbol}: ${e.message}`));
      scored.push({ symbol: d.symbol, name: d.name, health: d.overallHealth.score, grade: d.overallHealth.grade, scores, coverage: d.coverage, methods: d.methods });
    }

    const stats = {};
    for (const c of catalog.categories) {
      const vals = scored.map((p) => ({ symbol: p.symbol, v: p.scores[c.name] })).filter((x) => x.v != null).sort((a, b) => b.v - a.v);
      const self = vals.findIndex((x) => x.symbol === sym);
      stats[c.name] = {
        min: vals.length ? vals[vals.length - 1].v : null,
        max: vals.length ? vals[0].v : null,
        median: vals.length ? vals[Math.floor(vals.length / 2)].v : null,
        rank: self >= 0 ? self + 1 : null,
        count: vals.length
      };
    }
    return ok({ available: true, symbol: sym, sector: sectorName, industry, region, group,
      peerValues: othersValues(sym), sectorPE, peers: scored, stats, day });
  });

  // Category ids whose display name changed: older Snapshots stored scores under the old names.
  const OLD_CATEGORY_NAMES = { profitability: ['Profitability'] };
  const renameOldCategories = (snap) => {
    const scores = snap && snap.scores;
    if (!scores || typeof scores !== 'object') return snap;
    const out = { ...scores };
    for (const c of catalog.categories) {
      for (const old of OLD_CATEGORY_NAMES[c.id] || []) {
        if (old === c.name || !(old in out)) continue;
        if (!(c.name in out)) out[c.name] = out[old]; // an existing new key wins
        delete out[old];
      }
    }
    return { ...snap, scores: out };
  };

  // Saved daily snapshots for a symbol (grows every day the stock is viewed or ranked)
  const snapshots = async (rawSymbol) => {
    const symbol = normSymbol(rawSymbol);
    if (!validSymbol(symbol)) return invalid(symbol);
    try {
      return ok((await store.listSnapshots(symbol)).map(renameOldCategories));
    } catch (e) {
      logger.error(`snapshots failed for ${symbol}: ${e?.message}`);
      return { status: 502, body: { error: 'Snapshot store is unavailable, please retry' } };
    }
  };

  // Company profile, earnings calendar, earnings history, dividends, splits and news.
  // Raw (normalised) data; src/events.js builds the panels.
  const events = route(async (symbol) => {
    const fullData = await buildFull(symbol);   // reuses cached profile + statements
    const sym = fullData.symbol;
    const warnings = [];
    const longName = fullData.chart?.meta?.longName || fullData.summary?.price?.longName || sym;
    const [calendar, actions, news] = await Promise.all([
      fetchCalendar(sym).catch((e) => { warnings.push(`calendar unavailable (${e.response?.status || e.message})`); return null; }),
      fetchCorporateActions(sym).catch((e) => { warnings.push(`dividends unavailable (${e.message})`); return null; }),
      fetchNews(sym, longName).catch((e) => { warnings.push(`news unavailable (${e.message})`); return null; })
    ]);
    const ap = fullData.summary?.assetProfile || {};
    const ts = fullData.timeseries || {};
    const qOf = (n) => (ts[n]?.quarterly || []).map((x) => x.date);
    const aOf = (n) => (ts[n]?.annual || []).map((x) => x.date);
    return ok({
      symbol: sym,
      name: longName,
      priceCurrency: fullData.priceCurrency,
      financialCurrency: fullData.financialCurrency,
      profile: {
        description: ap.longBusinessSummary || null,
        sector: ap.sector || null, industry: ap.industry || null,
        website: ap.website || null,
        employees: Number.isFinite(ap.fullTimeEmployees) ? ap.fullTimeEmployees : null,
        city: ap.city || null, country: ap.country || null
      },
      calendar,
      dividends: actions?.dividends || null,
      splits: actions?.splits || null,
      news,
      quarterEnds: [...new Set([...qOf('TotalRevenue'), ...qOf('NetIncome'), ...qOf('TotalAssets')])].sort(),
      fiscalYearEnds: [...new Set([...aOf('TotalRevenue'), ...aOf('NetIncome'), ...aOf('TotalAssets')])].sort(),
      warnings
    });
  });

  // ---- history: saved Period_Records, category scores per Period, 10-year daily price series ----
  const HISTORY_NOTE = 'Statement history builds up from the first capture: Yahoo returns only 4 fiscal years and 5 quarters. Prices cover 10 years.';
  const round1 = (x) => Math.round(x * 10) / 10;

  // Daily open, high, low, close, volume from a Yahoo chart result; days without a close are dropped
  function toOHLCV(chart) {
    const ts = chart?.timestamp || [];
    const q = chart?.indicators?.quote?.[0] || {};
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const out = [];
    for (let i = 0; i < ts.length; i++) {
      const close = n(q.close?.[i]);
      if (close == null) continue;
      out.push({
        t: ts[i], date: new Date(ts[i] * 1000).toISOString().slice(0, 10),
        open: n(q.open?.[i]), high: n(q.high?.[i]), low: n(q.low?.[i]), close, volume: n(q.volume?.[i])
      });
    }
    return out;
  }

  // Average of a Period's metric scores per category. Duplicated keys are read as
  // scores['<categoryId>:<key>'] ?? scores[key]. Same rounding as buildStockData.
  function periodCategoryScores(scores) {
    const out = {};
    for (const cat of catalog.categories) {
      const vals = [];
      for (const def of cat.metrics) {
        const s = scores?.[`${cat.id}:${def.key}`] ?? scores?.[def.key];
        if (typeof s === 'number' && Number.isFinite(s)) vals.push(s);
      }
      out[cat.name] = vals.length ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    }
    return out;
  }

  const history = route(async (symbol) => {
    // 10 years of daily prices, cached as a series under one key per symbol (no per-day items)
    let prices = null, priceError = null;
    try {
      prices = await cached(`prices10y:${symbol}`, 24 * HOUR, async () => {
        const chart = await resolveChart(symbol, '10y');
        return { symbol: chart.meta?.symbol || symbol, currency: chart.meta?.currency || null, series: toOHLCV(chart) };
      });
    } catch (e) {
      priceError = e;
    }
    if (priceError && priceError.status !== 404 && priceError.response?.status !== 404 && !prices) {
      // Yahoo is unavailable: still serve saved periods when there are any
      logger.error(`history prices failed for ${symbol}: ${priceError.message}`);
    }

    const sym = prices?.symbol || symbol;
    let records = [];
    if (store.periods?.list) {
      try { records = (await store.periods.list(sym)) || []; }
      catch (e) { logger.error(`saved periods unavailable for ${sym}: ${e.message}`); }
    }
    if (!records.length && !prices) {
      if (priceError && priceError.status !== 404 && priceError.response?.status !== 404) throw priceError;
      return { status: 404, body: { error: `Symbol not found: ${symbol}` } };
    }

    const periods = records
      .map((r) => ({
        period: r.period, kind: r.kind, fiscalLabel: r.fiscalLabel, periodEnd: r.periodEnd, price: r.price ?? null,
        raw: r.raw || {}, metrics: r.metrics || {}, scores: r.scores || {}, methods: r.methods || {},
        valueSource: r.valueSource || {}, categoryScores: periodCategoryScores(r.scores),
        capturedAt: r.capturedAt ?? null, revisedAt: r.revisedAt ?? null
      }))
      .sort((a, b) => String(a.periodEnd).localeCompare(String(b.periodEnd)));

    return ok({
      symbol: sym, currency: prices?.currency ?? null, periods,
      priceSeries: prices?.series || [],
      ...(prices ? {} : { warnings: ['price history unavailable'] }),
      note: HISTORY_NOTE
    });
  });

  // ---- Backtest_API (Express only; server.js routes /api/backtest/* here after the sign-in guard) ----
  // One Run at a time per process. All storage goes through store.backtests, which refuses a non-local endpoint.
  const BT_NOT_LOCAL = { status: 403, body: { error: 'Backtest storage is available only against DynamoDB Local' } };
  async function defaultBacktestData({ symbols, staticSymbols }) {
    const metrics = await metricsModule;
    const priceOf = async (symbol) => {
      const r = await full(symbol);
      if (r.status !== 200) throw new Error(`prices for ${symbol}: ${r.body?.error || `status ${r.status}`}`);
      return r.body;
    };
    const inputs = {};
    let indexChart = null;
    for (const symbol of symbols) {
      const f = await priceOf(symbol);
      inputs[symbol] = { base: { symbol, chart: f.chart, priceCurrency: f.priceCurrency, financialCurrency: f.financialCurrency, fx: f.fx, index: f.index }, records: await store.periods.list(symbol) };
      indexChart = indexChart || f.index?.chart || null;
    }
    const charts = {};
    for (const symbol of staticSymbols) charts[symbol] = (await priceOf(symbol)).chart;
    return { metrics, inputs, charts, indexChart };
  }
  // Shared by a Run and the readiness check: defaults the market and Universe, validates, then loads the data.
  // Returns { fail: {status, body} } or { runConfig, signalOnly, data }.
  async function prepareBacktest(body) {
    const { validate, marketOf } = require('./backtest/config.js');
    if (body !== null && body !== undefined && (typeof body !== 'object' || Array.isArray(body))) return { fail: { status: 400, body: { error: 'The Run_Config must be a JSON object' } } };
    const { signalOnly, ...runConfig } = body || {};
    if (!runConfig.market) runConfig.market = 'US';
    if (!runConfig.universe) {
      runConfig.universe = (await store.periods.symbols()).filter((s) => marketOf(s) === String(runConfig.market).toUpperCase());
      if (!runConfig.universe.length) {
        return { fail: { status: 400, body: { error: 'Invalid Run_Config', errors: [{ setting: 'universe', message: `No ${runConfig.market} stock has saved financial statements yet. Type the stocks to test, or star stocks on the dashboard and run npm run capture.` }] } } };
      }
    }
    const checked = validate(runConfig);
    if (!checked.valid) return { fail: { status: 400, body: { error: 'Invalid Run_Config', errors: checked.errors } } };
    await store.ensureTables();
    const universe = checked.config.universe;
    const staticSymbols = Object.keys(checked.config.strategy.staticSleeve).filter((s) => !universe.includes(s));
    try {
      const data = await (backtestLoadData || defaultBacktestData)({ store, symbols: universe, staticSymbols, market: checked.config.market, logger });
      return { runConfig, signalOnly, data };
    } catch (e) {
      logger.error(`backtest data load failed: ${e.message}`);
      return { fail: { status: 502, body: { error: `Backtest data could not be loaded: ${e.message}` } } };
    }
  }
  // Readiness check (Requirement 29): read-only, saves nothing, is not a trial. Shares the one-at-a-time slot.
  async function checkBacktest(body) {
    if (!jobs.start('backtest', {})) return { status: 409, body: { error: 'A backtest is already running' } };
    try {
      const { preflight } = require('./backtest/index.js');
      const p = await prepareBacktest(body);
      if (p.fail) return p.fail;
      const r = preflight(p.runConfig, p.data);
      if (!r.valid) return { status: 400, body: { error: 'Invalid Run_Config', errors: r.errors } };
      return { status: 200, body: { catalogVersion: r.catalogVersion, readiness: r.readiness, coverage: r.coverage, universe: r.universe } };
    } finally { jobs.finish('backtest'); }
  }
  async function startBacktest(body) {
    if (!jobs.start('backtest', {})) return { status: 409, body: { error: 'A backtest is already running' } };
    try {
      const { runBacktest } = require('./backtest/index.js');
      const p = await prepareBacktest(body);
      if (p.fail) return p.fail;
      const { runConfig, signalOnly, data } = p;
      const result = runBacktest(runConfig, data);
      if (result.invalid) return { status: 400, body: { error: 'Invalid Run_Config', errors: result.errors } };
      if (signalOnly === true) { delete result.strategy; result.mode = 'signal'; }
      const saved = await store.backtests.put(result);
      return { status: 200, body: { runId: saved.runId, verdict: saved.verdict } };
    } finally { jobs.finish('backtest'); }
  }
  // Request { method, path, body } -> { status, body }; never throws.
  async function backtest({ method, path: p, body }) {
    try {
      if (!store.backtestsAvailable) return BT_NOT_LOCAL;
      if (/^\/api\/backtest\/check\/?$/.test(p)) return method === 'POST' ? await checkBacktest(body) : { status: 405, body: { error: 'Method not allowed' } };
      const m = /^\/api\/backtest\/runs(?:\/([^/]+))?\/?$/.exec(p);
      if (!m) return { status: 404, body: { error: 'Not found' } };
      const runId = m[1] ? decodeURIComponent(m[1]) : null;
      if (!runId) {
        if (method === 'GET') return { status: 200, body: { runs: await store.backtests.list(), catalogVersion: require('./backtest/index.js').CATALOG_VERSION } };
        if (method === 'POST') return await startBacktest(body);
        return { status: 405, body: { error: 'Method not allowed' } };
      }
      if (method === 'GET') {
        const r = await store.backtests.get(runId);
        if (!r) return { status: 404, body: { error: `Unknown runId: ${runId}` } };
        return { status: 200, body: r }; // the stored result already carries disclaimer, nonPointInTime and verdict
      }
      if (method === 'DELETE') {
        return (await store.backtests.delete(runId)) ? { status: 200, body: { deleted: runId } } : { status: 404, body: { error: `Unknown runId: ${runId}` } };
      }
      return { status: 405, body: { error: 'Method not allowed' } };
    } catch (e) {
      if (e.code === 'BACKTEST_NOT_LOCAL') return BT_NOT_LOCAL;
      logger.error(`backtest route failed: ${e.message}`);
      return { status: 500, body: { error: 'Internal server error' } };
    }
  }
  return { full, sector, events, snapshots, quotes, history, sectorPeers, backtest };
}

module.exports = { createApi, validSymbol, TS_TYPES };
