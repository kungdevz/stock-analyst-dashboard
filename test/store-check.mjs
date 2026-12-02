// Tests for lib/store.js against DynamoDB Local (start it with compose first).
// Uses its own throwaway tables so it never touches the dashboard's data.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createStore } = require('../lib/store.js');
const { DynamoDBClient, DescribeTableCommand, DescribeTimeToLiveCommand, DeleteTableCommand } = require('@aws-sdk/client-dynamodb');

const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const run = crypto.randomBytes(3).toString('hex');
const tables = { cache: `store-test-${run}-cache`, snapshots: `store-test-${run}-snapshots`, periods: `store-test-${run}-periods` };
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };

const store = createStore({ endpoint, tables });
try {
  await store.ensureTables();
  ok(true, `created test tables ${tables.cache}, ${tables.snapshots}`);

  // put / get
  await store.put('k:small', { a: 1, s: 'สวัสดี', n: [1, 2, 3] });
  const got = await store.get('k:small', 60_000);
  ok(got && got.a === 1 && got.s === 'สวัสดี' && got.n.length === 3, 'put/get round trip (incl. Thai text)');
  ok((await store.get('k:missing', 60_000)) === null, 'missing key -> null');

  // freshness: an item older than maxAge is treated as missing
  await new Promise((r) => setTimeout(r, 30));
  ok((await store.get('k:small', 10)) === null, 'stale item (older than maxAge) -> null');
  ok((await store.get('k:small', 60_000)) !== null, 'same item still fresh for a longer maxAge');

  // TTL attribute set in epoch seconds, in the future
  const raw = await store._rawItems('k:small');
  ok(raw.length === 1 && raw[0].sk === 'v' && raw[0].ttl > Date.now() / 1000, `single item with sk=v and future ttl (${raw[0]?.ttl})`);

  // realistic /full-sized value (~300 KB JSON, compresses well) -> one item
  const fullLike = { chart: Array.from({ length: 2500 }, (_, i) => ({ t: 1600000000 + i * 86400, c: 100 + Math.sin(i) * 5, v: 1e6 + i })), note: 'x'.repeat(50_000) };
  await store.put('k:fulllike', fullLike);
  const fl = await store.get('k:fulllike', 60_000);
  ok(fl && fl.chart.length === 2500 && fl.chart[2499].v === fullLike.chart[2499].v, `~${Math.round(JSON.stringify(fullLike).length / 1024)} KB value round trip`);
  ok((await store._rawItems('k:fulllike')).length === 1, '  stored as one compressed item');

  // ~1 MB of random data does not compress -> must be split into chunks
  const big = { blob: crypto.randomBytes(750_000).toString('base64') };
  await store.put('k:big', big);
  const items = await store._rawItems('k:big');
  const gb = await store.get('k:big', 60_000);
  ok(gb && gb.blob === big.blob, `~${Math.round(JSON.stringify(big).length / 1024)} KB incompressible value round trip`);
  ok(items.some((i) => i.sk === 'meta') && items.filter((i) => i.sk.startsWith('chunk#')).length >= 3, `  stored as meta + ${items.filter((i) => i.sk.startsWith('chunk#')).length} chunks`);
  ok(items.every((i) => !i.z || i.z.length <= 350 * 1024), '  every chunk is <= 350 KB');

  // overwrite the chunked key with a small value: old chunks must be removed
  await store.put('k:big', { small: true });
  const after = await store._rawItems('k:big');
  ok(after.length === 1 && after[0].sk === 'v' && (await store.get('k:big', 60_000)).small === true, 'overwrite chunked -> single item, old chunks removed');

  // cached(): calls fn once, then serves from the store
  let calls = 0;
  const fn = async () => { calls++; return { v: calls }; };
  const c1 = await store.cached('k:cached', 60_000, fn);
  const c2 = await store.cached('k:cached', 60_000, fn);
  ok(c1.v === 1 && c2.v === 1 && calls === 1, 'cached() calls the fetcher once');

  // snapshots: saved per day, listed in date order, re-save same day overwrites
  const snap = (day, health) => ({ symbol: 'TEST.BK', day, name: 'Test', sector: 'Energy', region: 'th', health, scores: { 'Cash Flow': 3.1, Growth: null } });
  await store.saveSnapshot(snap('2026-11-30', 3.2));
  await store.saveSnapshot(snap('2026-11-28', 3.0));
  await store.saveSnapshot(snap('2026-11-29', 3.1));
  await store.saveSnapshot(snap('2026-11-29', 3.5));
  const list = await store.listSnapshots('TEST.BK');
  ok(list.map((x) => x.day).join(',') === '2026-11-28,2026-11-29,2026-11-30', `snapshots in date order (${list.map((x) => x.day).join(',')})`);
  ok(list[1].health === 3.5 && list[1].scores['Cash Flow'] === 3.1 && list[1].scores.Growth === null, 'same-day snapshot overwritten; null scores kept');
  ok((await store.listSnapshots('NONE')).length === 0, 'no snapshots -> empty list');
  // api.snapshots: a Snapshot saved under the old "Profitability" name comes back under the current Catalog name
  {
    const { createApi } = require('../lib/api.js');
    const quiet = { log() {}, error() {}, info() {}, warn() {} };
    const api = createApi({ store, logger: quiet });
    const P = 'Profitability & Balance Sheet';
    const mk = (day, scores) => ({ symbol: 'OLD.BK', day, name: 'Old', sector: 'Energy', region: 'th', health: 3, scores });
    await store.saveSnapshot(mk('2026-01-01', { Profitability: 2.5, Growth: 3 }));
    await store.saveSnapshot(mk('2026-01-02', { Profitability: 1, [P]: 4 }));
    const r = await api.snapshots('OLD.BK');
    const [a, b] = r.body;
    ok(r.status === 200 && a.scores[P] === 2.5 && !('Profitability' in a.scores) && a.scores.Growth === 3, 'api.snapshots: old "Profitability" key returned as "Profitability & Balance Sheet"');
    ok(b.scores[P] === 4 && !('Profitability' in b.scores), 'api.snapshots: existing new key wins over the old key');
  }
  // periods table: keys symbol/period, TTL on ttl
  const raw0 = new DynamoDBClient({ region: 'ap-southeast-7', endpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
  const keysOf = async (name) => (await raw0.send(new DescribeTableCommand({ TableName: name }))).Table.KeySchema.map((k) => `${k.AttributeName}:${k.KeyType}`).join(',');
  ok((await keysOf(tables.periods).catch((e) => e.name)) === 'symbol:HASH,period:RANGE', 'periods table has keys symbol (HASH) + period (RANGE)');
  const ttlDesc = await raw0.send(new DescribeTimeToLiveCommand({ TableName: tables.periods })).catch(() => null);
  ok(ttlDesc?.TimeToLiveDescription?.AttributeName === 'ttl' && ['ENABLED', 'ENABLING'].includes(ttlDesc.TimeToLiveDescription.TimeToLiveStatus), 'periods table has TTL enabled on ttl');
  // periods put/get/list round trip; list ascending by period key
  const rec = (period, extra = {}) => ({ kind: period.startsWith('FY') ? 'annual' : 'quarterly', fiscalLabel: period, periodEndDate: '2025-09-28', statements: { TotalRevenue: 100, NetIncome: null }, metrics: { grossMargin: { value: 42.5 } }, scores: { grossMargin: { score: 4, method: 'fixed' } }, capturedAt: '2026-11-30T00:00:00Z', revisedAt: null, ttl: 2000000000, ...extra });
  await store.periods.put('TEST.BK', '2025-Q3', rec('2025-Q3', { fiscalLabel: 'FY2025 Q4' }));
  await store.periods.put('TEST.BK', 'FY2025', rec('FY2025'));
  await store.periods.put('TEST.BK', '2024-Q4', rec('2024-Q4'));
  await store.periods.put('OTHER.BK', 'FY2025', rec('FY2025'));
  const pg = await store.periods.get('TEST.BK', '2025-Q3');
  ok(pg && pg.symbol === 'TEST.BK' && pg.period === '2025-Q3' && pg.fiscalLabel === 'FY2025 Q4' && pg.statements.TotalRevenue === 100 && pg.statements.NetIncome === null && pg.scores.grossMargin.method === 'fixed' && pg.revisedAt === null, 'periods.get round trip (nulls kept)');
  ok((await store.periods.get('TEST.BK', 'FY1999')) == null, 'periods.get missing -> null');
  const pl = await store.periods.list('TEST.BK');
  ok(pl.map((x) => x.period).join(',') === '2024-Q4,2025-Q3,FY2025', `periods.list ascending, only that symbol (${pl.map((x) => x.period).join(',')})`);
  await store.periods.put('TEST.BK', 'FY2025', rec('FY2025', { revisedAt: '2026-12-01T00:00:00Z' }));
  const pl2 = await store.periods.list('TEST.BK');
  ok(pl2.length === 3 && pl2.find((x) => x.period === 'FY2025').revisedAt === '2026-12-01T00:00:00Z', 'periods.put overwrites the same symbol+period');
  ok((await store.periods.list('NONE')).length === 0, 'periods.list unknown symbol -> empty');
  // snapshots table unchanged: still symbol + day, no TTL needed
  ok((await keysOf(tables.snapshots)) === 'symbol:HASH,day:RANGE', 'snapshots table unchanged (symbol + day)');
} catch (e) {
  ok(false, `unexpected error: ${e.stack || e.message}`);
} finally {
  await store._dropTables().catch(() => {});
  await new DynamoDBClient({ region: 'ap-southeast-7', endpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } }).send(new DeleteTableCommand({ TableName: tables.periods })).catch(() => {});
}

// clear error when DynamoDB Local is not running
const down = createStore({ endpoint: 'http://localhost:8999', tables, timeoutMs: 1500 });
try {
  await down.ping();
  ok(false, 'ping to a closed port should fail');
} catch (e) {
  ok(/DynamoDB Local is not running/.test(e.message), `clear message when down: "${e.message.split('\n')[0]}"`);
}

console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);

