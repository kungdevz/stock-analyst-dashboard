// Stock Data Server using Yahoo Finance API
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');
require('dotenv').config();
const fs = require('fs');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');

// ---------------------------------------------------------------------------
// Local SQLite database: caches Yahoo responses and keeps daily score snapshots
// ---------------------------------------------------------------------------
const db = new DatabaseSync(path.join(__dirname, 'data', 'stock-cache.db'));
db.exec(`
  CREATE TABLE IF NOT EXISTS http_cache (
    key TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, body TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS score_snapshots (
    symbol TEXT NOT NULL, day TEXT NOT NULL, name TEXT, sector TEXT, region TEXT,
    health REAL, scores TEXT NOT NULL, PRIMARY KEY (symbol, day)
  );
`);
const cacheGet = (key, maxAgeMs) => {
  const r = db.prepare('SELECT fetched_at, body FROM http_cache WHERE key = ?').get(key);
  return r && Date.now() - r.fetched_at < maxAgeMs ? JSON.parse(r.body) : null;
};
const cachePut = (key, obj) => {
  db.prepare('INSERT OR REPLACE INTO http_cache (key, fetched_at, body) VALUES (?, ?, ?)').run(key, Date.now(), JSON.stringify(obj));
  return obj;
};
async function cached(key, maxAgeMs, fn) {
  const hit = cacheGet(key, maxAgeMs);
  if (hit) return hit;
  return cachePut(key, await fn());
}
const HOUR = 3600 * 1000;

// Same scoring code the browser uses
const metricsModule = import(pathToFileURL(path.join(__dirname, 'src', 'metrics.js')).href);
const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'metrics-catalog.json'), 'utf8'));

const app = express();
const PORT = process.env.PORT || 3000;

// Serve static files from the current directory
app.use(express.static(__dirname));

app.use(cors());
app.use(express.json());

// Yahoo Finance API configuration
const YAHOO_BASE = process.env.YAHOO_BASE || 'https://query1.finance.yahoo.com/v10/finance';

// Token storage
const tokenStore = {};

/**
 * Get stock quotes from Yahoo Finance using v8/chart endpoint (works for all regions)
 */
app.get('/api/stock/:symbol/quotes', async (req, res) => {
  const symbol = String(req.params.symbol || '').trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,15}$/.test(symbol)) {
    return res.status(400).json({ error: `Invalid symbol: ${symbol}` });
  }

  const fetchChart = (sym) => axios.get(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1y&interval=1d&includePrePost=false`,
    { headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }, timeout: 15000 }
  );

  // Plain symbols (no exchange suffix) are tried as-is, then as Thai SET (.BK)
  const candidates = symbol.includes('.') ? [symbol] : [symbol, `${symbol}.BK`];
  let lastError = null;

  for (const sym of candidates) {
    try {
      const response = await fetchChart(sym);
      if (response.data?.chart?.result?.[0]) {
        return res.json(response.data);
      }
    } catch (error) {
      lastError = error;
      if (error.response?.status !== 404) break; // network/upstream error: don't keep trying
    }
  }

  const notFound = !lastError || lastError.response?.status === 404;
  console.error(`Quotes failed for ${symbol}:`, lastError?.response?.status || lastError?.message || 'no result');
  res.status(notFound ? 404 : 502).json({
    error: notFound ? `Symbol not found: ${symbol}` : 'Yahoo Finance is unavailable, please retry'
  });
});

/**
 * Get stock summary from Yahoo Finance (uses v7/finance/quote endpoint)
 */
app.get('/api/stock/:symbol/summary', async (req, res) => {
  const { symbol } = req.params;
  
  try {
    const response = await axios.get(
      `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${symbol}`,
      {
        headers: {
          'Accept': 'application/json'
        }
      }
    );
    
    res.json(response.data);
  } catch (error) {
    console.error('Error fetching stock summary:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to fetch stock data' });
  }
});

/**
 * Get financials from Yahoo Finance
 */
app.get('/api/stock/:symbol/financials', async (req, res) => {
  const { symbol } = req.params;
  
  try {
    const response = await axios.get(
      `${YAHOO_BASE}/financials/${symbol}?lang=en-US&region=US&corsDomain=finance.yahoo.com`,
      {
        headers: {
          'Accept': 'application/json'
        }
      }
    );
    
    res.json(response.data);
  } catch (error) {
    console.error('Error fetching financials:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to fetch financial data' });
  }
});

/**
 * Get company profile from Yahoo Finance
 */
app.get('/api/stock/:symbol/profile', async (req, res) => {
  const { symbol } = req.params;
  
  try {
    const response = await axios.get(
      `${YAHOO_BASE}/profile/${symbol}?lang=en-US&region=US&corsDomain=finance.yahoo.com`,
      {
        headers: {
          'Accept': 'application/json'
        }
      }
    );
    
    res.json(response.data);
  } catch (error) {
    console.error('Error fetching company profile:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to fetch company data' });
  }
});

/**
 * Get stock data (combined) - Uses multiple endpoints
 */
app.get('/api/stock/:symbol', async (req, res) => {
  const { symbol } = req.params;
  
  try {
    // First try v8/chart endpoint (works for all regions)
    const chartResponse = await axios.get(
      `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1d&interval=1m&indicators=quote&includePrePost=false`,
      {
        headers: {
          'Accept': 'application/json'
        }
      }
    );
    
    const chartData = chartResponse.data;
    
    if (chartData?.chart?.result?.[0]) {
      const result = chartData.chart.result[0];
      const meta = result.meta;
      const quote = result.indicators.quote[0];
      
      // Build stock data from chart data
      const currentPrice = meta.regularMarketPrice || 0;
      const previousClose = meta.previousClose || 0;
      
      const stockData = {
        symbol: symbol.toUpperCase(),
        name: meta.longName || symbol.toUpperCase(),
        exchange: meta.exchangeName || 'NASDAQ',
        currency: meta.currency || 'USD',
        lastUpdated: new Date().toISOString(),
        price: {
          current: currentPrice,
          previousClose: previousClose,
          change: currentPrice - previousClose,
          changePercent: meta.regularMarketChangePercent || 0,
          marketCap: meta.marketCap?.[0] || 0,
          open: quote.open[0] || 0,
          high: meta.regularMarketDayHigh?.real || 0,
          low: meta.regularMarketDayLow?.real || 0,
          volume: quote.volume[0] || 0,
          avgVolume: meta.averageDailyVolume3Month || 0,
          fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh || 0,
          fiftyTwoWeekLow: meta.fiftyTwoWeekLow || 0
        },
        afterHours: meta.postMarketPrice || 0,
        fairValue: currentPrice * 1.1,
        overallHealth: {
          score: 3.5,
          grade: 'B',
          rating: 'Buy'
        },
        categories: [
          {
            category: 'Growth',
            categoryScore: 3.8,
            metrics: [
              { key: 'revenueGrowthYoY', value: 15.5, percentile: 75, score: 4, unit: '%' },
              { key: 'epsGrowthYoY', value: 12.3, percentile: 70, score: 4, unit: '%' },
              { key: 'netIncomeGrowthYoY', value: 18.2, percentile: 80, score: 4, unit: '%' }
            ]
          },
          {
            category: 'Relative Value',
            categoryScore: 3.2,
            metrics: [
              { key: 'peRatioTTM', value: 25.5, percentile: 65, score: 3, unit: 'x' },
              { key: 'psRatioTTM', value: 4.5, percentile: 60, score: 3, unit: 'x' },
              { key: 'pbRatio', value: 5.2, percentile: 55, score: 3, unit: 'x' }
            ]
          }
        ]
      };
      
      res.json(stockData);
    } else {
      // Fallback for stocks not supported by v8/chart
      res.json({
        symbol: symbol.toUpperCase(),
        name: symbol.toUpperCase(),
        exchange: 'N/A',
        currency: 'USD',
        lastUpdated: new Date().toISOString(),
        price: {
          current: null,
          previousClose: null,
          change: null,
          changePercent: null,
          marketCap: null,
          open: null,
          high: null,
          low: null,
          volume: null,
          avgVolume: null,
          fiftyTwoWeekHigh: null,
          fiftyTwoWeekLow: null
        },
        afterHours: null,
        fairValue: null,
        overallHealth: {
          score: null,
          grade: 'N/A',
          rating: 'N/A'
        },
        categories: []
      });
    }
  } catch (error) {
    console.error('Error fetching combined stock data:', error.response?.data || error.message);
    res.status(500).json({ error: 'Failed to fetch stock data' });
  }
});

// ---------------------------------------------------------------------------
// Full data for all catalog metrics: prices + index + key stats + statements
// ---------------------------------------------------------------------------
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
let yahooAuth = null; // { cookie, crumb, at }

async function getYahooAuth(force = false) {
  if (!force && yahooAuth && Date.now() - yahooAuth.at < 30 * 60 * 1000) return yahooAuth;
  const r = await axios.get('https://fc.yahoo.com', {
    headers: { 'User-Agent': UA }, maxRedirects: 0, validateStatus: () => true, timeout: 15000
  });
  const cookie = (r.headers['set-cookie'] || []).map(s => s.split(';')[0]).join('; ');
  const c = await axios.get('https://query2.finance.yahoo.com/v1/test/getcrumb', {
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
      return (await axios.get(u, { headers, timeout: 20000 })).data;
    } catch (e) {
      // expired crumb: refresh once
      if (auth && attempt === 0 && [401, 403].includes(e.response?.status)) continue;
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
  let lastError = null;
  for (const sym of candidates) {
    try {
      const r = await fetchChart(sym, range);
      if (r) return r;
    } catch (e) {
      lastError = e;
      if (e.response?.status !== 404) throw e;
    }
  }
  const err = new Error(`Symbol not found: ${symbol}`);
  err.status = 404;
  throw err;
}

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

async function fetchTimeseries(sym) {
  const now = Math.floor(Date.now() / 1000);
  const p1 = now - 7 * 365 * 86400;
  const all = [];
  for (const prefix of ['annual', 'quarterly']) all.push(...TS_TYPES.map(t => prefix + t));
  const chunks = [];
  for (let i = 0; i < all.length; i += 25) chunks.push(all.slice(i, i + 25));

  const out = {}; // { TotalRevenue: { annual: [{date, value}], quarterly: [...] } }
  const results = await Promise.all(chunks.map(types => yahooGet(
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
        .filter(x => x && x.reportedValue && Number.isFinite(x.reportedValue.raw))
        .map(x => ({ date: x.asOfDate, value: x.reportedValue.raw }))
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

// Everything needed for all catalog metrics + history, cached in SQLite.
// maxAge: main stock 10 min, sector peers 12 h.
async function buildFull(symbol, maxAge = 10 * 60 * 1000) {
  const hit = cacheGet(`full2:${symbol}`, maxAge);
  if (hit) return hit;

  const chart = await resolveChart(symbol, '5y');
  const sym = chart.meta.symbol;
  // Yahoo's ^SET.BK has no daily history; TDEX.BK (SET50 index ETF) is the Thai market proxy
  const indexSymbol = sym.endsWith('.BK') ? 'TDEX.BK' : '^GSPC';
  const warnings = [];

  const [index, summary, timeseries] = await Promise.all([
    cached(`chart:${indexSymbol}:5y`, 6 * HOUR, () => fetchChart(indexSymbol, '5y'))
      .catch(() => { warnings.push('index unavailable'); return null; }),
    fetchSummary(sym).catch(e => { warnings.push(`key stats unavailable (${e.response?.status || e.message})`); return null; }),
    fetchTimeseries(sym).catch(e => { warnings.push(`statements unavailable (${e.message})`); return {}; })
  ]);

  const priceCurrency = chart.meta.currency || 'USD';
  const financialCurrency = summary?.financialData?.financialCurrency || priceCurrency;
  const fx = {};
  for (const cur of new Set([priceCurrency, financialCurrency])) {
    fx[cur] = await cached(`fx:${cur}`, 6 * HOUR, () => fxToUSD(cur)).catch(() => null);
  }

  // Sector P/E: median trailing P/E of the largest same-sector peers (excluding this stock)
  let sectorPE = null;
  const sector = summary?.assetProfile?.sector;
  const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
  if (sector && region) {
    try {
      const peers = (await sectorPeers(sector, region)).filter(p => p.symbol !== sym).slice(0, PEER_COUNT);
      const pes = peers.filter(p => p.pe > 0).map(p => p.pe).sort((a, b) => a - b);
      if (pes.length >= 3) {
        const mid = Math.floor(pes.length / 2);
        const median = pes.length % 2 ? pes[mid] : (pes[mid - 1] + pes[mid]) / 2;
        sectorPE = { median, count: pes.length, sector, region, peers: peers.map(p => ({ symbol: p.symbol, pe: p.pe })) };
      }
    } catch (e) {
      warnings.push(`sector P/E unavailable (${e.message})`);
    }
  }

  const full = { symbol: sym, priceCurrency, financialCurrency, fx, chart, index: { symbol: indexSymbol, chart: index }, summary, timeseries, sectorPE, warnings, fetchedAt: new Date().toISOString() };
  if (summary && Object.keys(timeseries).length) {   // don't cache partial failures
    cachePut(`full2:${symbol}`, full);
    if (sym !== symbol) cachePut(`full2:${sym}`, full);
  }
  return full;
}

const validSymbol = (s) => /^[A-Z0-9.\-^=&]{1,15}$/.test(s);
const sendError = (res, symbol, e) => {
  const status = e.status || (e.response?.status === 404 ? 404 : 502);
  console.error(`Request failed for ${symbol}:`, e.message);
  res.status(status).json({ error: status === 404 ? `Symbol not found: ${symbol}` : 'Yahoo Finance is unavailable, please retry' });
};

app.get('/api/stock/:symbol/full', async (req, res) => {
  const symbol = String(req.params.symbol || '').trim().toUpperCase();
  if (!validSymbol(symbol)) return res.status(400).json({ error: `Invalid symbol: ${symbol}` });
  try {
    res.json(await buildFull(symbol));
  } catch (e) {
    sendError(res, symbol, e);
  }
});

// ---------------------------------------------------------------------------
// Sector rank: score the largest companies in the same sector with the same
// catalog, then report min / max / rank per category.
// ---------------------------------------------------------------------------
async function yahooPost(url, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = await getYahooAuth(attempt > 0);
    try {
      const u = url + (url.includes('?') ? '&' : '?') + 'crumb=' + encodeURIComponent(a.crumb);
      return (await axios.post(u, body, {
        headers: { 'User-Agent': UA, Cookie: a.cookie, 'Content-Type': 'application/json' }, timeout: 20000
      })).data;
    } catch (e) {
      if (attempt === 0 && [401, 403].includes(e.response?.status)) continue;
      throw e;
    }
  }
}

const US_EXCHANGES = new Set(['NMS', 'NYQ', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS']);
const PEER_COUNT = 12;

async function sectorPeers(sector, region) {
  return cached(`peers2:${region}:${sector}`, 24 * HOUR, async () => {
    const body = {
      size: 60, offset: 0, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY',
      query: { operator: 'AND', operands: [
        { operator: 'eq', operands: ['sector', sector] },
        { operator: 'eq', operands: ['region', region] }
      ] },
      userId: '', userIdType: 'guid'
    };
    const d = await yahooPost('https://query2.finance.yahoo.com/v1/finance/screener?lang=en-US&region=US', body);
    const quotes = d?.finance?.result?.[0]?.quotes || [];
    return quotes
      .filter(q => region === 'th'
        // ordinary SET shares only: drop NVDR (-R) and depositary receipts (e.g. DBS19.BK)
        ? /^[A-Z0-9&]+\.BK$/.test(q.symbol) && !/\d\d\.BK$/.test(q.symbol)
        : US_EXCHANGES.has(q.exchange) && !q.symbol.includes('.'))
      .map(q => ({
        symbol: q.symbol, name: q.shortName || q.longName || q.symbol,
        pe: typeof q.trailingPE === 'number' && Number.isFinite(q.trailingPE) ? q.trailingPE : null
      }));
  });
}

async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      try { out[k] = await fn(items[k]); } catch (e) { console.error('peer failed', items[k]?.symbol, e.message); out[k] = null; }
    }
  }));
  return out;
}

const saveSnapshot = db.prepare(
  'INSERT OR REPLACE INTO score_snapshots (symbol, day, name, sector, region, health, scores) VALUES (?, ?, ?, ?, ?, ?, ?)'
);

app.get('/api/stock/:symbol/sector', async (req, res) => {
  const symbol = String(req.params.symbol || '').trim().toUpperCase();
  if (!validSymbol(symbol)) return res.status(400).json({ error: `Invalid symbol: ${symbol}` });
  try {
    const { buildStockData } = await metricsModule;
    const full = await buildFull(symbol);
    const sym = full.symbol;
    const sector = full.summary?.assetProfile?.sector;
    const industry = full.summary?.assetProfile?.industry || '';
    const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
    if (!sector || !region) {
      return res.json({ available: false, reason: !sector ? 'Yahoo has no sector for this symbol' : 'Sector ranking supports SET (.BK) and US stocks' });
    }

    let peers = (await sectorPeers(sector, region)).slice(0, PEER_COUNT);
    if (!peers.some(p => p.symbol === sym)) peers = [{ symbol: sym, name: full.chart?.meta?.longName || sym }, ...peers];

    const day = new Date().toISOString().slice(0, 10);
    const scored = (await mapLimit(peers, 3, async (p) => {
      const f = p.symbol === sym ? full : await buildFull(p.symbol, 12 * HOUR);
      const d = buildStockData(f, catalog);
      const scores = Object.fromEntries(d.categories.map(c => [c.category, c.categoryScore]));
      saveSnapshot.run(d.symbol, day, d.name, sector, region, d.overallHealth.score, JSON.stringify(scores));
      return { symbol: d.symbol, name: d.name, health: d.overallHealth.score, grade: d.overallHealth.grade, scores, coverage: d.coverage };
    })).filter(Boolean);

    const stats = {};
    for (const c of catalog.categories) {
      const vals = scored.map(p => ({ symbol: p.symbol, v: p.scores[c.name] })).filter(x => x.v != null).sort((a, b) => b.v - a.v);
      const self = vals.findIndex(x => x.symbol === sym);
      stats[c.name] = {
        min: vals.length ? vals[vals.length - 1].v : null,
        max: vals.length ? vals[0].v : null,
        median: vals.length ? vals[Math.floor(vals.length / 2)].v : null,
        rank: self >= 0 ? self + 1 : null,
        count: vals.length
      };
    }
    res.json({ available: true, symbol: sym, sector, industry, region, peers: scored, stats, day });
  } catch (e) {
    sendError(res, symbol, e);
  }
});

// Saved daily snapshots for a symbol (grows every day the stock is viewed or ranked)
app.get('/api/stock/:symbol/snapshots', (req, res) => {
  const symbol = String(req.params.symbol || '').trim().toUpperCase();
  if (!validSymbol(symbol)) return res.status(400).json({ error: `Invalid symbol: ${symbol}` });
  const rows = db.prepare('SELECT day, health, scores FROM score_snapshots WHERE symbol = ? ORDER BY day').all(symbol);
  res.json(rows.map(r => ({ day: r.day, health: r.health, scores: JSON.parse(r.scores) })));
});

app.listen(PORT, () => {
  console.log(`Stock Data Server running on http://localhost:${PORT}`);
  console.log(`Using Yahoo Finance API`);
  console.log(`Endpoints:`);
  console.log(`  GET /api/stock/:symbol - Get complete stock data (v8/chart for all regions)`);
  console.log(`  GET /api/stock/:symbol/quotes - Get stock quotes`);
  console.log(`  GET /api/stock/:symbol/summary - Get stock summary`);
  console.log(`  GET /api/stock/:symbol/financials - Get financial indicators`);
  console.log(`  GET /api/stock/:symbol/profile - Get company profile`);
});
