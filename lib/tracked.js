// Tracked_List: every watch-listed symbol plus the members of each one's Peer_Group.
//
// Used by lib/capture.js (what to capture) and `npm run capture -- --list` (print only).
// The peer group comes from the shared Peer_Group_Selector, so it matches the sector route.
'use strict';

const DEFAULT_MIN_PEERS = 5;
const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,15}$/;

// Returns a de-duplicated array of symbols: watchlisted symbols first (in first-seen order),
// then their peers. A symbol whose peer group cannot be resolved stays in the list on its own.
// With `withSources: true` it resolves to { symbols, sources } instead, where sources is a
// Map<symbol, label>: "watchlist (N users)" or "peer of SYM". Labels never carry identity data.
async function buildTrackedList({ store, selectPeerGroup, sectorPeers, buildFull, minPeers = DEFAULT_MIN_PEERS, logger = console, withSources = false }) {
  const flat = [];
  const userCounts = new Map();
  const users = await store.users.list();
  for (const u of users) {
    const mine = new Set();
    for (const raw of Array.isArray(u.watchlist) ? u.watchlist : []) {
      const sym = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
      if (SYMBOL_RE.test(sym)) { flat.push(sym); mine.add(sym); }
    }
    for (const s of mine) userCounts.set(s, (userCounts.get(s) || 0) + 1);
  }
  const watched = [...new Set(flat)];
  const seen = new Set(watched);
  const list = [...watched];
  const sources = new Map();
  for (const s of watched) {
    const n = userCounts.get(s) || 0;
    sources.set(s, `watchlist (${n} ${n === 1 ? 'user' : 'users'})`);
  }

  for (const symbol of watched) {
    try {
      const full = await buildFull(symbol);
      const sym = full.symbol || symbol;
      const ap = full.summary?.assetProfile || {};
      const sectorName = ap.sector;
      const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
      if (!sectorName || !region) continue;
      const { list: peers } = await selectPeerGroup({ sym, region, sectorName, industry: ap.industry || '', sectorPeers, minPeers, logger });
      for (const p of peers || []) {
        if (p?.symbol && !seen.has(p.symbol)) { seen.add(p.symbol); list.push(p.symbol); sources.set(p.symbol, `peer of ${symbol}`); }
      }
    } catch (e) {
      logger.error(`tracked list: peer lookup failed for ${symbol}: ${e.message}`);
    }
  }
  return withSources ? { symbols: list, sources } : list;
}

module.exports = { buildTrackedList };
