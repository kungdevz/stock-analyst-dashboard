// Peer_Group_Selector: the single shared choice of a symbol's peer group.
//
// Picks the stock's industry when that industry has at least `minPeers` other companies, else
// its sector. Extracted from lib/api.js's sector route so the API, lib/tracked.js and
// lib/capture.js all choose the peer group with exactly this one function (Requirement 8.4).
//
// Returns { type: 'industry' | 'sector', name, list }. `list` is the raw sectorPeers() result and
// still includes the subject symbol; callers filter that out themselves.
'use strict';

async function selectPeerGroup({ sym, region, sectorName, industry, sectorPeers, minPeers, logger = console }) {
  let group = { type: 'sector', name: sectorName };
  let list = null;
  if (industry) {
    // The profile writes "Banks - Regional"; the screener may name it "Banks—Regional" (em dash)
    for (const name of [...new Set([industry, industry.replace(/ - /g, '—')])]) {
      const ind = await sectorPeers(name, region, 'industry').catch((e) => { logger.error(`industry peers failed: ${e.message}`); return []; });
      if (ind.filter((p) => p.symbol !== sym).length >= minPeers) { list = ind; group = { type: 'industry', name: industry }; break; }
    }
  }
  if (!list) list = await sectorPeers(sectorName, region);
  return { type: group.type, name: group.name, list };
}

module.exports = { selectPeerGroup };
