// Shared Capture_Job setup: used by scripts/capture.mjs (CLI) and the admin routes (lib/admin.js).
//
// createCaptureJob({ store, logger }) returns
//   trackedList({ withSources })  plain array of symbols, or { symbols: [{ symbol, source, lastCapture,
//                                 fiscalYearCount, quarterCount, latestPeriod }], total }
//   run({ source, startedBy, onProgress, timeBudgetMs })  runCapture result; writes the status records
// runCapture (lib/capture.js) writes the Progress_Record and Run_Record. Reads only, except run(): trackedList never writes to any table.
'use strict';

const { createApi } = require('./api');
const { selectPeerGroup } = require('./peer-group');
const { buildTrackedList } = require('./tracked');
const { runCapture } = require('./capture');

const DEFAULT_BUDGET_MS = 240000;

// Saved-period summary of one symbol's Period_Records.
function summarisePeriods(records) {
  let fiscalYearCount = 0;
  let quarterCount = 0;
  let latestPeriod = null;
  let latestEnd = '';
  let lastCapture = null;
  for (const r of records || []) {
    if (r.kind === 'annual') fiscalYearCount++;
    else if (r.kind === 'quarterly') quarterCount++;
    if (typeof r.periodEnd === 'string' && r.periodEnd > latestEnd) { latestEnd = r.periodEnd; latestPeriod = r.period; }
    for (const stamp of [r.capturedAt, r.revisedAt, r.scoredAt]) {
      if (typeof stamp === 'string' && stamp && (lastCapture === null || stamp > lastCapture)) lastCapture = stamp;
    }
  }
  return { fiscalYearCount, quarterCount, latestPeriod, lastCapture };
}

function createCaptureJob({ store, logger = console }) {
  const api = createApi({ store, logger });

  const buildFull = async (symbol) => {
    const r = await api.full(symbol);
    if (r.status !== 200) throw new Error(r.body?.error || `status ${r.status}`);
    return r.body;
  };

  // Peer_Group of a symbol (same selector as the sector route), for peer-band period scoring.
  const peersOf = async (symbol, full) => {
    const sym = full?.symbol || symbol;
    const ap = full?.summary?.assetProfile || {};
    const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
    if (!ap.sector || !region) return [];
    const { list: peers } = await selectPeerGroup({ sym, region, sectorName: ap.sector, industry: ap.industry || '', sectorPeers: api.sectorPeers, minPeers: 5, logger });
    return (peers || []).map((p) => p.symbol);
  };

  const tracked = (withSources) => buildTrackedList({
    store, selectPeerGroup, sectorPeers: api.sectorPeers, buildFull, logger, withSources
  });

  async function trackedList({ withSources = false } = {}) {
    if (!withSources) return tracked(false);
    const { symbols, sources } = await tracked(true);
    const rows = [];
    for (const symbol of symbols) {
      const { lastCapture, fiscalYearCount, quarterCount, latestPeriod } = summarisePeriods(await store.periods.list(symbol));
      rows.push({ symbol, source: sources.get(symbol) || null, lastCapture, fiscalYearCount, quarterCount, latestPeriod });
    }
    return { symbols: rows, total: rows.length };
  }

  async function run({ source = 'cli', startedBy = null, onProgress, timeBudgetMs = DEFAULT_BUDGET_MS } = {}) {
    const symbols = await tracked(false);
    return runCapture({ store, buildFull, symbols, peersOf, timeBudgetMs, logger, source, startedBy, onProgress });
  }

  return { trackedList, run, buildFull, peersOf };
}

module.exports = { createCaptureJob, summarisePeriods };
