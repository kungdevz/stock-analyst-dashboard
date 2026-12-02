// Tracked_List checks (offline, no network, no database).
import { createRequire } from 'node:module';
import fc from 'fast-check';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { buildTrackedList } = require('../lib/tracked.js');

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const quiet = { error() {}, log() {}, warn() {} };

// Feature: quarterly-history, Property 10: The Tracked_List contains every watchlisted symbol and every member of its Peer_Group
// **Validates: Requirements 8.1**
{
  const sym = fc.stringMatching(/^[A-Z]{1,5}$/);
  const prop = fc.asyncProperty(
    fc.array(fc.array(sym, { maxLength: 6 }), { maxLength: 5 }),   // one watchlist per user
    fc.dictionary(sym, fc.array(sym, { maxLength: 8 }), { maxKeys: 15 }), // peer group per symbol
    async (watchlists, peerMap) => {
      const store = { users: { list: async () => watchlists.map((watchlist) => ({ watchlist })) } };
      const buildFull = async (symbol) => ({ symbol, summary: { assetProfile: { sector: 'Tech', industry: 'Software' } } });
      const selectPeerGroup = async ({ sym: s }) => ({ type: 'industry', name: 'Software', list: (peerMap[s] || []).map((symbol) => ({ symbol })) });
      const list = await buildTrackedList({ store, selectPeerGroup, sectorPeers: async () => [], buildFull, logger: quiet });
      const set = new Set(list);
      const watched = watchlists.flat();
      return watched.every((s) => set.has(s))
        && watched.every((s) => (peerMap[s] || []).every((p) => set.has(p)))
        && set.size === list.length; // no duplicates
    });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 10 failed: ${e.message}`); }
  console.log('Property 10 done');
}

// Feature: admin-console, Property 9: Tracked_List responses carry no identity data
// withSources contract: buildTrackedList({ ..., withSources: true }) resolves to { symbols: string[], sources: Map<symbol, label> }.
// **Validates: Requirements 7.2, 7.4, 13.2, 15.4**
{
  const mkDeps = (users, peerMap) => ({
    store: { users: { list: async () => users } },
    buildFull: async (symbol) => ({ symbol, summary: { assetProfile: { sector: 'Tech', industry: 'Software' } } }),
    selectPeerGroup: async ({ sym }) => ({ type: 'industry', name: 'Software', list: (peerMap[sym] || []).map((symbol) => ({ symbol })) }),
    sectorPeers: async () => [],
    logger: quiet
  });
  try {
    // Example: AAPL on 3 users' lists, MSFT on 1, NVDA only a peer of AAPL (first in order), AMD peer of both AAPL and MSFT.
    const users = [
      { email: 'alice@example.com', displayName: 'Alice Anderson', watchlist: ['AAPL', 'MSFT'] },
      { email: 'bob@example.com', displayName: 'Bob Brown', watchlist: ['AAPL'] },
      { email: 'carol@example.com', displayName: 'Carol Clark', watchlist: ['AAPL', 'AAPL'] }
    ];
    const peerMap = { AAPL: ['NVDA', 'AMD'], MSFT: ['AMD', 'ORCL'] };
    const deps = mkDeps(users, peerMap);

    const plain = await buildTrackedList(deps);
    ok(Array.isArray(plain) && plain.join() === 'AAPL,MSFT,NVDA,AMD,ORCL', 'plain buildTrackedList still returns the symbol array');

    const res = await buildTrackedList({ ...deps, withSources: true });
    ok(res && Array.isArray(res.symbols) && res.symbols.join() === plain.join(), 'withSources returns the same symbols in the same order');
    const src = res?.sources;
    ok(src instanceof Map, 'withSources returns a Map of sources');
    ok(src?.get('AAPL') === 'watchlist (3 users)', `AAPL labelled "watchlist (3 users)" (got ${src?.get('AAPL')})`);
    ok(src?.get('MSFT') === 'watchlist (1 users)' || src?.get('MSFT') === 'watchlist (1 user)', `MSFT labelled with 1 user (got ${src?.get('MSFT')})`);
    ok(src?.get('NVDA') === 'peer of AAPL', `NVDA labelled "peer of AAPL" (got ${src?.get('NVDA')})`);
    ok(src?.get('AMD') === 'peer of AAPL', `AMD attributed to first watched symbol (got ${src?.get('AMD')})`);
    ok(src?.get('ORCL') === 'peer of MSFT', `ORCL labelled "peer of MSFT" (got ${src?.get('ORCL')})`);

    const blob = JSON.stringify([...(res?.symbols || []), ...(src ? [...src.entries()] : [])]);
    ok(!blob.includes('@'), 'no "@" in symbols or labels');
    for (const u of users) ok(!blob.includes(u.email) && !blob.includes(u.displayName), `no identity data (${u.email}) in the response`);

    // Property: for random watchlists/emails/names, labels never leak identity data and the count equals distinct users.
    const sym = fc.stringMatching(/^[A-Z]{1,5}$/);
    const prop = fc.asyncProperty(
      fc.array(fc.record({
        email: fc.emailAddress(), displayName: fc.stringMatching(/^[A-Za-z]{6,12}$/), watchlist: fc.array(sym, { maxLength: 6 })
      }), { maxLength: 5 }),
      fc.dictionary(sym, fc.array(sym, { maxLength: 8 }), { maxKeys: 15 }),
      async (us, pm) => {
        const r = await buildTrackedList({ ...mkDeps(us, pm), withSources: true });
        if (r.symbols.length !== r.sources.size) return false;
        for (const [s, label] of r.sources) {
          if (!r.symbols.includes(s) || s.includes('@') || label.includes('@')) return false;
          if (us.some((u) => label.includes(u.email) || label.includes(u.displayName))) return false;
          if (!/^(watchlist \(\d+ users?\)|peer of [A-Z]+)$/.test(label)) return false;
          const m = /^watchlist \((\d+) users?\)$/.exec(label);
          if (m && Number(m[1]) !== us.filter((u) => u.watchlist.includes(s)).length) return false;
        }
        return true;
      });
    await fc.assert(prop, { numRuns: 150 });
  } catch (e) { ok(false, `withSources checks threw: ${e.message}`); }
  console.log('withSources checks done');
}

// Example test for `npm run capture -- --list` (task 5.4): prints the list, writes nothing to the Periods_Table.
// Needs DynamoDB Local; uses throwaway tables so the real local tables are untouched.
// **Validates: Requirements 8.3, 8.5**
{
  const { createStore } = require('../lib/store.js');
  const { DynamoDBClient, ScanCommand } = require('@aws-sdk/client-dynamodb');
  const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
  const run = crypto.randomBytes(3).toString('hex');
  const tables = {
    cache: `tracked-test-${run}-cache`, snapshots: `tracked-test-${run}-snapshots`,
    sessions: `tracked-test-${run}-sessions`, users: `tracked-test-${run}-users`, periods: `tracked-test-${run}-periods`
  };
  const store = createStore({ endpoint, tables, logger: quiet });
  const raw = new DynamoDBClient({ endpoint, region: 'local', credentials: { accessKeyId: 'x', secretAccessKey: 'x' } });
  const count = async (t) => (await raw.send(new ScanCommand({ TableName: t, Select: 'COUNT' }))).Count;
  const runList = () => {
    const r = spawnSync(process.execPath, ['scripts/capture.mjs', '--list'], {
      encoding: 'utf8', timeout: 90000,
      env: {
        ...process.env, DYNAMODB_ENDPOINT: endpoint,
        CACHE_TABLE: tables.cache, SNAPSHOT_TABLE: tables.snapshots, SESSIONS_TABLE: tables.sessions,
        USERS_TABLE: tables.users, PERIODS_TABLE: tables.periods
      }
    });
    return { status: r.status, symbols: r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) };
  };
  try {
    await store.ensureTables();
    await store.users.put({ userId: 'u1', watchlist: ['AAPL'] });
    const before = await count(tables.periods);
    const first = runList();
    ok(first.status === 0, '--list exits 0');
    ok(first.symbols.includes('AAPL'), '--list prints the watchlisted symbol');
    ok(!first.symbols.includes('MSFT'), 'MSFT is not listed before it is watchlisted');

    await store.users.put({ userId: 'u1', watchlist: ['AAPL', 'MSFT'] });
    const second = runList();
    ok(second.symbols.includes('MSFT'), 'a symbol added to a watchlist appears in the next list');
    ok(second.symbols.includes('AAPL'), 'earlier symbol is still listed');

    ok(before === 0 && (await count(tables.periods)) === 0, '--list writes nothing to the Periods_Table');
  } catch (e) {
    ok(false, `--list example test failed: ${e.message}`);
  } finally {
    await store._dropTables();
  }
  console.log('--list example done');
}
if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('tracked-check: all passed');
