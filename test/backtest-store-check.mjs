// Backtest store checks against DynamoDB Local (start it with compose first).
// Uses throwaway tables, so it never touches the dashboard's data.
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createStore, isLocalEndpoint, BACKTEST_LOCAL_ONLY } = require('../lib/store.js');
const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const run = crypto.randomBytes(3).toString('hex');
const tables = {
  cache: `bt-test-${run}-cache`, snapshots: `bt-test-${run}-snapshots`, users: `bt-test-${run}-users`,
  periods: `bt-test-${run}-periods`, backtests: `bt-test-${run}-backtests`
};
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const CATALOG_VERSION = crypto.createHash('sha256').update(JSON.stringify(JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8')))).digest('hex').slice(0, 12);
const result = (market, from, to, extra = {}) => ({
  schema: 1, catalogVersion: CATALOG_VERSION, config: { market, universe: ['A', 'B', 'C'], from, to }, verdict: { level: 'ok', reasons: [] },
  disclaimer: 'Past results do not predict future results.', nonPointInTime: ['x'], notes: ['survivors'],
  coverage: { perSymbol: [], window: { firstDate: from, lastDate: to } }, seed: 1, fingerprint: 'f', trialCount: 1,
  sample: { decisionDates: 20, symbols: 3, trades: 12 },
  signal: { summary: { averageIC: 0.05 } },
  strategy: { segments: { all: { totalReturn: 0.12, annualReturn: 0.06, maxDrawdown: -0.2, sharpe: 0.5, trades: 12 } }, equityCurves: { strategy: [{ date: from, equity: 1 }] } },
  ...extra
});
// ---- the Local_Endpoint rule
ok(['http://localhost:8000', 'http://127.0.0.1:8000', 'http://[::1]:8000', 'https://127.0.0.1:9297'].every(isLocalEndpoint), 'localhost, 127.0.0.1 and ::1 are Local_Endpoints');
ok(['', undefined, null, 'https://dynamodb.us-east-1.amazonaws.com', 'http://localhost.evil.com', 'http://127.0.0.1.evil.com', 'http://example.com/localhost', 'not a url'].every((e) => !isLocalEndpoint(e)), 'no endpoint, AWS and look-alike hosts are not Local_Endpoints');
ok(BACKTEST_LOCAL_ONLY === 'Backtest storage is available only against DynamoDB Local', 'the refusal message is the exact required text');
// ---- guard: every read and write is refused against a non-local endpoint (no network call is made)
for (const bad of ['https://dynamodb.us-east-1.amazonaws.com', null]) {
  const guarded = createStore({ endpoint: bad, tables, logger: { log() {}, error() {} } });
  for (const [name, fn] of [['put', (b) => b.put(result('US', '2020-01-01', '2020-12-31'))], ['get', (b) => b.get('x')], ['list', (b) => b.list()], ['delete', (b) => b.delete('x')]]) {
    let msg = null;
    try { await fn(guarded.backtests); } catch (e) { msg = e.message; }
    ok(msg === BACKTEST_LOCAL_ONLY, `backtests.${name} refuses endpoint ${bad ?? '(none)'} with the exact error`);
  }
}
const store = createStore({ endpoint, tables, logger: { log() {}, error() {} } });
try {
  await store.ensureTables();
  const tableNames = Object.values(tables);
  ok(tableNames.length === 5, 'ensureTables created the throwaway tables including the Backtests_Table');
  // other tables hold data that must stay unchanged
  await store.periods.put('AAA', 'FY2024', { kind: 'annual', periodEnd: '2024-12-31', raw: { TotalRevenue: 1 } });
  await store.saveSnapshot({ symbol: 'AAA', day: '2025-01-02', name: 'A', sector: 's', region: 'us', health: 3.1, scores: {} });
  await store.users.put({ userId: 'u1', displayName: 'U' });
  const before = JSON.stringify([await store.periods.list('AAA'), await store.listSnapshots('AAA'), await store.users.list()]);
  // ---- summary + full result round trip
  const r1 = result('US', '2020-01-01', '2022-12-31');
  const saved = await store.backtests.put(r1);
  ok(/^[0-9a-f-]{36}$/.test(saved.runId) && typeof saved.createdAt === 'string', 'put gives the run a new runId and createdAt');
  ok(saved.trialCount === 1 && saved.verdict.level === 'ok', 'put returns the Trial_Count and the Verdict');
  const full = await store.backtests.get(saved.runId);
  try { assert.deepStrictEqual(full, saved); ok(true, 'get returns a result equal to the saved result'); } catch { ok(false, 'get returns a result equal to the saved result'); }
  ok(full.strategy.equityCurves.strategy.length === 1 && full.disclaimer === r1.disclaimer, 'the full result keeps its curves and disclaimer');
  const raw = await store._rawItems(`backtest:result:${saved.runId}`);
  ok(raw.length === 1 && raw[0].sk === 'v' && Buffer.from(raw[0].z)[0] === 0x1f && Buffer.from(raw[0].z)[1] === 0x8b, 'the full result is one gzipped item in the Cache_Table under backtest:result:<runId>');
  const tenYears = 10 * 365 * 86400;
  ok(Math.abs(raw[0].ttl - (Math.floor(Date.now() / 1000) + tenYears)) < 3600, 'the result time-to-live is 10 years');
  const summaries = await store.backtests.list();
  const s = summaries.find((x) => x.runId === saved.runId);
  ok(s && s.market === 'US' && s.universeSize === 3 && s.dateRange.from === '2020-01-01' && s.dateRange.to === '2022-12-31' && s.verdict.level === 'ok' && s.trialCount === 1, 'the summary item holds runId, createdAt, market, Universe size, date range, Verdict and Trial_Count');
  ok(s.headline && s.headline.totalReturn === 0.12 && s.headline.maxDrawdown === -0.2 && s.headline.averageIC === 0.05, 'the summary holds the headline figures');
  ok(!('strategy' in s) && !('coverage' in s), 'the summary does not carry the full result');
  ok(s.catalogVersion === CATALOG_VERSION && /^[0-9a-f]{12}$/.test(s.catalogVersion || ''), `the saved summary has catalogVersion ${CATALOG_VERSION} (got ${s.catalogVersion})`);
  // ---- a big result is chunked and still round-trips
  const bigRun = await store.backtests.put(result('TH', '2019-01-01', '2019-06-30', { blob: crypto.randomBytes(750_000).toString('base64') }));
  const bigBack = await store.backtests.get(bigRun.runId);
  ok(bigBack && bigBack.blob.length === bigRun.blob.length && bigBack.blob === bigRun.blob, 'an incompressible ~1 MB result round-trips (chunked)');
  // ---- never overwrites; newest first
  const r2 = await store.backtests.put(result('US', '2020-01-01', '2022-12-31'));
  ok(r2.runId !== saved.runId && (await store.backtests.get(saved.runId)).runId === saved.runId, 'a second run gets a new runId and leaves the first alone');
  const ids = (await store.backtests.list()).map((x) => x.runId);
  ok(ids[0] === r2.runId && ids.indexOf(r2.runId) < ids.indexOf(bigRun.runId) && ids.indexOf(bigRun.runId) < ids.indexOf(saved.runId), 'list returns runs newest first');
  // ---- Trial_Count: same market, overlapping date range, including this run
  ok(saved.trialCount === 1 && bigRun.trialCount === 1 && r2.trialCount === 2, 'Trial_Count counts same-market overlapping runs, including this one');
  const noOverlap = await store.backtests.put(result('US', '2024-01-01', '2024-06-30'));
  ok(noOverlap.trialCount === 1, 'a run with no overlapping range does not raise the Trial_Count');
  const wide = await store.backtests.put(result('US', '2021-06-01', '2023-12-31'));
  ok(wide.trialCount === 3, 'a third overlapping US run has Trial_Count 3');
  ok(wide.notes.some((n) => /You have tested 3 configurations on this data; the best one is likely to look better than it will perform/.test(n)), 'with Trial_Count above 1 the result states the repeated-testing warning');
  ok(saved.notes.every((n) => !/You have tested/.test(n)), 'with Trial_Count 1 the result carries no repeated-testing warning');
  const th = await store.backtests.put(result('TH', '2019-02-01', '2019-03-31'));
  ok(th.trialCount === 2, 'another market is counted on its own');
  // ---- delete removes the summary and the result value
  ok((await store.backtests.delete(bigRun.runId)) === true, 'delete reports the run was removed');
  ok((await store.backtests.get(bigRun.runId)) === null, 'a deleted run reads as null');
  ok((await store._rawItems(`backtest:result:${bigRun.runId}`)).length === 0, 'delete removes the result value and all its chunks');
  ok(!(await store.backtests.list()).some((x) => x.runId === bigRun.runId), 'a deleted run is gone from the list');
  ok((await store.backtests.delete(bigRun.runId)) === false && (await store.backtests.get('nope')) === null, 'unknown runId: delete is false, get is null');
  // ---- other tables unchanged
  const after = JSON.stringify([await store.periods.list('AAA'), await store.listSnapshots('AAA'), await store.users.list()]);
  ok(before === after, 'the Periods, snapshots and Users tables are unchanged');
  ok((await store.periods.symbols()).join() === 'AAA', 'periods.symbols lists the saved symbols (read only)');
} finally {
  await store._dropTables();
}
console.log(fail ? `\n${fail} FAILED` : '\nall passed');
process.exit(fail ? 1 : 0);
