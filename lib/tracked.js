// Tracked_List: every watch-listed symbol plus the members of each one's Peer_Group.
//
// Used by lib/capture.js (what to capture) and `npm run capture -- --list` (print only).
// The peer group comes from the shared Peer_Group_Selector, so it matches the sector route.
'use strict';

const DEFAULT_MIN_PEERS = 5;
const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,15}$/;

async function readWatchlists(store) {
  const users = await store.users.list();
  const out = [];
  for (const u of users) {
    for (const raw of Array.isArray(u.watchlist) ? u.watchlist : []) {
      const sym = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
      if (SYMBOL_RE.test(sym)) out.push(sym);
    }
  }
  return out;
}

// Returns a de-duplicated array of symbols: watchlisted symbols first (in first-seen order),
// then their peers. A symbol whose peer group cannot be resolved stays in the list on its own.
async function buildTrackedList({ store, selectPeerGroup, sectorPeers, buildFull, minPeers = DEFAULT_MIN_PEERS, logger = console }) {
  const watched = [...new Set(await readWatchlists(store))];
  const seen = new Set(watched);
  const list = [...watched];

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
        if (p?.symbol && !seen.has(p.symbol)) { seen.add(p.symbol); list.push(p.symbol); }
      }
    } catch (e) {
      logger.error(`tracked list: peer lookup failed for ${symbol}: ${e.message}`);
    }
  }
  return list;
}

module.exports = { buildTrackedList };
