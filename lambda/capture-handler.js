// AWS Lambda entry point for the weekly Capture_Job (EventBridge schedule).
// Same code as `npm run capture`: lib/tracked.js builds the list, lib/capture.js saves the periods.
// Nothing is deployed by this feature; tests inject a store and a fixture fetchImpl.
const { createStore } = require('../lib/store');
const { createApi } = require('../lib/api');
const { selectPeerGroup } = require('../lib/peer-group');
const { buildTrackedList } = require('../lib/tracked');
const { runCapture } = require('../lib/capture');

// Time kept back so the status write and the resume point still fit before Lambda stops the run
const SAFETY_MARGIN_MS = 30 * 1000;
const FALLBACK_BUDGET_MS = 4 * 60 * 1000;

function budgetFrom(context) {
  const left = typeof context?.getRemainingTimeInMillis === 'function' ? context.getRemainingTimeInMillis() : null;
  return left == null ? FALLBACK_BUDGET_MS : Math.max(0, left - SAFETY_MARGIN_MS);
}

function createCaptureHandler({ store = createStore(), fetchImpl, logger = console, now = Date.now } = {}) {
  const api = createApi({ store, logger, fetchImpl });
  let ready;
  const init = () => (ready ||= (store.local ? store.ensureTables() : Promise.resolve()).catch((e) => { ready = undefined; throw e; }));
  const buildFull = async (symbol) => {
    const r = await api.full(symbol);
    if (r.status !== 200) throw new Error(r.body?.error || `status ${r.status}`);
    return r.body;
  };
  // Peer_Group of a symbol (same selector as the sector route), for peer-band period scoring
  const peersOf = async (symbol, full) => {
    const sym = full?.symbol || symbol;
    const ap = full?.summary?.assetProfile || {};
    const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
    if (!ap.sector || !region) return [];
    const { list } = await selectPeerGroup({ sym, region, sectorName: ap.sector, industry: ap.industry || '', sectorPeers: api.sectorPeers, minPeers: 5, logger });
    return (list || []).map((p) => p.symbol);
  };
  return async (event, context) => {
    try {
      await init();
      const symbols = await buildTrackedList({ store, selectPeerGroup, sectorPeers: api.sectorPeers, buildFull, logger });
      const r = await runCapture({ store, buildFull, symbols, peersOf, timeBudgetMs: budgetFrom(context), now, logger });
      // Counts only: no symbols' data, emails, cookies or crumbs in the output
      logger.log(`capture: ${r.done} done, ${r.failed} failed, ${r.written} period(s) written, resume point ${r.resumePointRemains ? 'saved' : 'none'}`);
      return { done: r.done, failed: r.failed, written: r.written, resumePointRemains: r.resumePointRemains };
    } catch (e) {
      logger.error('Capture failed:', e?.message);
      throw e; // let Lambda record the failed invocation
    }
  };
}

exports.createCaptureHandler = createCaptureHandler;
exports.budgetFrom = budgetFrom;
// Created once per container, reused across warm invocations
exports.handler = createCaptureHandler();
