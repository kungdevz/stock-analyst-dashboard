// Admin system health properties (offline: fake store, fake Cognito, stubbed axios and DynamoDB client send).
// Property 12: checks never exceed the timeout and degrade independently.
// Property 13: a table failure does not blank the table list.
// Property 14: health and system responses carry no secrets.
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

const SECRET = 'SeCrEt-9f3a71c2';
process.env.DYNAMODB_ENDPOINT = `http://user:${SECRET}@localhost:8000`;
process.env.AWS_SECRET_ACCESS_KEY = SECRET;
process.env.AWS_SESSION_TOKEN = SECRET;
process.env.COGNITO_CLIENT_SECRET = SECRET;

const axios = require('axios');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { createAdminRoutes } = require('../lib/admin.js');

// A behaviour is how one fake dependency answers: resolve/reject after a short delay, or never answer.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function act(b) {
  if (b.kind === 'hang') return new Promise(() => {});
  await wait(b.delay);
  if (b.kind === 'fail') throw Object.assign(new Error(`boom ${SECRET}`), { name: b.name });
}
const behaviour = fc.record({
  kind: fc.constantFrom('ok', 'ok', 'fail', 'hang'),
  delay: fc.integer({ min: 0, max: 40 }),
  name: fc.constantFrom('ECONNREFUSED', 'AccessDeniedException', 'ResourceNotFoundException', 'Error')
});

// Per-run behaviours are read by the stubs through this holder.
let cur = null;
axios.get = async () => act(cur.yahoo);
DynamoDBClient.prototype.send = async function send(cmd) {
  const name = cmd.input.TableName;
  await act(cur.tables[name]);
  return { Table: { ItemCount: cur.counts[name] } };
};

const TABLE_NAMES = ['t-a', 't-b', 't-c', 't-d'];
function build(c) {
  cur = c;
  const store = {
    local: true,
    tables: Object.fromEntries(TABLE_NAMES.map((n, i) => [`k${i}`, n])),
    ping: () => act(c.dynamodb),
    get: async () => null
  };
  const auth = { enabled: true, pingCognito: () => act(c.cognito) };
  const logger = { error() {}, warn() {}, info() {}, log() {} };
  return createAdminRoutes({ store, logger, auth, captureJob: {} })['GET /api/admin/system'];
}

const scenario = fc.record({
  dynamodb: behaviour, cognito: behaviour, yahoo: behaviour,
  tables: fc.record(Object.fromEntries(TABLE_NAMES.map((n) => [n, behaviour]))),
  counts: fc.record(Object.fromEntries(TABLE_NAMES.map((n) => [n, fc.integer({ min: 0, max: 1e6 })])))
});

const runProp = async (name, prop, numRuns) => {
  try { await fc.assert(prop, { numRuns }); } catch (e) { ok(false, `${name}: ${String(e.message).split('\n').slice(0, 6).join(' | ')}`); }
};

// Property 12. Validates: Requirements 9.2, 9.4
await runProp('P12 timeout and independence', fc.asyncProperty(scenario, async (c) => {
  const route = build(c);
  const t0 = Date.now();
  let res;
  try { res = await route({}, {}); } catch { return false; }
  if (Date.now() - t0 > 3500) return false;
  if (res.status !== 200) return false;
  const h = res.body.health;
  for (const key of ['dynamodb', 'cognito', 'yahoo']) {
    const r = h[key];
    if (!r || (r.status !== 'ok' && r.status !== 'failed')) return false;
    if (typeof r.ms !== 'number' || r.ms > 3500) return false;
    const expectOk = c[key].kind === 'ok';
    if (r.status !== (expectOk ? 'ok' : 'failed')) return false; // a slow neighbour never changes this result
    if (!expectOk && !(typeof r.error === 'string' && r.error)) return false;
    if (c[key].kind === 'hang' && r.error !== 'timeout') return false;
    if (expectOk && r.ms > 1000) return false; // not held back by a hanging neighbour
  }
  return true;
}), 6);

// A check that is not configured (no auth) is still reported as failed with a reason and does not throw.
{
  const store = { tables: {}, ping: async () => {}, get: async () => null };
  const logger = { error() {} };
  cur = { yahoo: { kind: 'ok', delay: 0 } };
  const res = await createAdminRoutes({ store, logger, auth: { enabled: false }, captureJob: {} })['GET /api/admin/system']({}, {});
  ok(res.status === 200 && res.body.health.cognito.status === 'failed' && res.body.health.cognito.error, 'P12 unconfigured cognito reports failed with a reason');
}

// Property 13. Validates: Requirements 9.6
await runProp('P13 table failure isolation', fc.asyncProperty(
  fc.record(Object.fromEntries(TABLE_NAMES.map((n) => [n, fc.constantFrom('ok', 'fail')]))),
  fc.record(Object.fromEntries(TABLE_NAMES.map((n) => [n, fc.integer({ min: 0, max: 1e6 })]))),
  async (kinds, counts) => {
    const fine = { kind: 'ok', delay: 0 };
    const tables = Object.fromEntries(TABLE_NAMES.map((n) => [n, { kind: kinds[n], delay: 0, name: 'ResourceNotFoundException' }]));
    const res = await build({ dynamodb: fine, cognito: fine, yahoo: fine, tables, counts })({}, {});
    const list = res.body.tables;
    if (list.length !== TABLE_NAMES.length) return false;
    return TABLE_NAMES.every((n) => {
      const e = list.find((x) => x.name === n);
      if (!e) return false;
      return kinds[n] === 'fail'
        ? e.itemCount === null && e.error === 'ResourceNotFoundException'
        : e.itemCount === counts[n] && e.error === null;
    });
  }), 50);

// Property 14. Validates: Requirements 9.7, 9.10
await runProp('P14 no secrets in response', fc.asyncProperty(
  fc.record({
    dynamodb: behaviour, cognito: behaviour, yahoo: behaviour,
    tables: fc.record(Object.fromEntries(TABLE_NAMES.map((n) => [n, fc.record({ kind: fc.constantFrom('ok', 'fail'), delay: fc.constant(0), name: fc.constantFrom('Error', 'AccessDeniedException') })]))),
    counts: fc.record(Object.fromEntries(TABLE_NAMES.map((n) => [n, fc.integer({ min: 0, max: 1000 })])))
  }),
  async (c) => {
    // Hanging dependencies are covered by P12; here keep runs fast.
    for (const k of ['dynamodb', 'cognito', 'yahoo']) if (c[k].kind === 'hang') c[k] = { ...c[k], kind: 'fail' };
    const res = await build(c)({}, {});
    const text = JSON.stringify(res);
    return !text.includes(SECRET) && !/secret|password|token|credential|authorization/i.test(Object.keys(JSON.parse(text).body).join(' '))
      && !/@/.test(text);
  }), 60);

if (fail) { console.log(`${fail} failure(s)`); process.exit(1); }
console.log('health-check: all properties passed');
process.exit(0);
