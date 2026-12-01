// Capture CLI (LOCAL: DynamoDB Local).
//   npm run capture -- --list   prints the Tracked_List and captures nothing
//   npm run capture             runs the Capture_Job against DynamoDB Local
//   --budget-seconds=N          optional time budget (default 240)
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('dotenv').config();
process.env.DYNAMODB_ENDPOINT = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';

const { createStore } = require('../lib/store');
const { createApi } = require('../lib/api');
const { selectPeerGroup } = require('../lib/peer-group');
const { buildTrackedList } = require('../lib/tracked');
const { runCapture } = require('../lib/capture');

const args = process.argv.slice(2);

async function main() {
  const listOnly = args.includes('--list');
  const store = createStore();
  // --list only reads: no ensureTables(), no writes to any table.
  if (!listOnly) await store.ensureTables();
  const logger = { ...console, log: () => {}, info: () => {} };
  const api = createApi({ store, logger });
  const buildFull = async (symbol) => {
    const r = await api.full(symbol);
    if (r.status !== 200) throw new Error(r.body?.error || `status ${r.status}`);
    return r.body;
  };
  const list = await buildTrackedList({ store, selectPeerGroup, sectorPeers: api.sectorPeers, buildFull, logger });
  if (listOnly) {
    for (const symbol of list) console.log(symbol);
    console.error(`${list.length} symbol(s) in the Tracked_List`);
    return;
  }
  const b = args.find((a) => a.startsWith('--budget-seconds='));
  const timeBudgetMs = b ? Number(b.split('=')[1]) * 1000 : undefined;
  // Peer_Group of a symbol (same selector as the sector route), for peer-band period scoring.
  const peersOf = async (symbol, full) => {
    const sym = full?.symbol || symbol;
    const ap = full?.summary?.assetProfile || {};
    const region = sym.endsWith('.BK') ? 'th' : (sym.includes('.') ? null : 'us');
    if (!ap.sector || !region) return [];
    const { list: peers } = await selectPeerGroup({ sym, region, sectorName: ap.sector, industry: ap.industry || '', sectorPeers: api.sectorPeers, minPeers: 5, logger });
    return (peers || []).map((p) => p.symbol);
  };
  const r = await runCapture({ store, buildFull, symbols: list, peersOf, timeBudgetMs, logger });
  console.log(`capture: ${r.done} done, ${r.failed} failed, ${r.written} period(s) written, resume point ${r.resumePointRemains ? 'saved' : 'none'}`);
  if (r.failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`capture failed: ${e.message}`);
  process.exitCode = 1;
});

