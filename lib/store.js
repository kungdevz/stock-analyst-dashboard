// DynamoDB store for the Yahoo cache and the daily score snapshots.
// Same code locally (DynamoDB Local in Podman, DYNAMODB_ENDPOINT set) and in prod (Amazon DynamoDB).
//
// Cache table   pk (S) + sk (S): one item sk='v' holding gzip JSON, or sk='meta' + 'chunk#NNN'
//               items when the compressed value is larger than MAX_ITEM_BYTES. TTL attribute 'ttl'.
// Snapshots     symbol (S) + day (S, YYYY-MM-DD).
'use strict';

const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { trialCountNote } = require('./backtest/limitations.js');
const {
  DynamoDBClient, CreateTableCommand, DescribeTableCommand, DeleteTableCommand,
  UpdateTimeToLiveCommand, ListTablesCommand, waitUntilTableExists
} = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, BatchWriteCommand, DeleteCommand, ScanCommand } = require('@aws-sdk/lib-dynamodb');

const MAX_ITEM_BYTES = 350 * 1024;          // DynamoDB limit is 400 KB per item incl. attribute names
const DEFAULT_TTL_SECONDS = 7 * 86400;      // used by put() when no lifetime is given
const BACKTEST_TTL_SECONDS = 10 * 365 * 86400; // saved backtest results live 10 years
const BACKTEST_LOCAL_ONLY = 'Backtest storage is available only against DynamoDB Local';

// A Local_Endpoint has host localhost, 127.0.0.1 or ::1 (DynamoDB Local or the AWS Emulator on this PC).
function isLocalEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint) return false;
  let host;
  try { host = new URL(endpoint).hostname; } catch { return false; }
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function createStore({
  endpoint = process.env.DYNAMODB_ENDPOINT,
  region = process.env.AWS_REGION || 'ap-southeast-7',
  tables = {
    cache: process.env.CACHE_TABLE || 'stock-dashboard-local-cache',
    snapshots: process.env.SNAPSHOT_TABLE || 'stock-dashboard-local-snapshots',
    sessions: process.env.SESSIONS_TABLE || 'stock-dashboard-local-sessions',
    users: process.env.USERS_TABLE || 'stock-dashboard-local-users',
    periods: process.env.PERIODS_TABLE || 'stock-dashboard-local-periods',
    backtests: process.env.BACKTESTS_TABLE || 'stock-dashboard-local-backtests'
  },
  timeoutMs = 5000,
  logger = console
} = {}) {
  const local = Boolean(endpoint);
  const localEndpoint = isLocalEndpoint(endpoint);
  const client = new DynamoDBClient({
    region,
    ...(local ? { endpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } } : {}),
    maxAttempts: 2,
    requestHandler: { requestTimeout: timeoutMs, connectionTimeout: timeoutMs }
  });
  const doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });

  const notRunning = (e) => {
    const msg = local
      ? `DynamoDB Local is not running at ${endpoint}: start it with "docker-compose up -d dynamodb" (DOCKER_HOST=npipe:////./pipe/docker_engine) or "podman compose up -d dynamodb"`
      : `DynamoDB is unavailable in ${region}`;
    const err = new Error(`${msg}\n(${e.name || 'Error'}: ${e.message})`);
    err.code = 'STORE_UNAVAILABLE';
    return err;
  };

  async function ping() {
    try {
      await client.send(new ListTablesCommand({ Limit: 1 }));
    } catch (e) {
      throw notRunning(e);
    }
  }

  // Create the tables if missing (local only; prod tables come from template.yaml).
  // Only the tables named in 	ables are touched, so tests with throwaway names never touch real ones.
  async function ensureTables() {
    await ping();
    const specs = [
      { TableName: tables.cache, KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }], ttl: true },
      { TableName: tables.snapshots, KeySchema: [{ AttributeName: 'symbol', KeyType: 'HASH' }, { AttributeName: 'day', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'symbol', AttributeType: 'S' }, { AttributeName: 'day', AttributeType: 'S' }] },
      // Sessions: signed-in sessions and pending sign-ins (3-min TTL); GSI byUser for sign-out-all and admin disable
      { TableName: tables.sessions, KeySchema: [{ AttributeName: 'sessionId', KeyType: 'HASH' }],
        AttributeDefinitions: [{ AttributeName: 'sessionId', AttributeType: 'S' }, { AttributeName: 'userId', AttributeType: 'S' }],
        GlobalSecondaryIndexes: [{ IndexName: 'byUser', KeySchema: [{ AttributeName: 'userId', KeyType: 'HASH' }], Projection: { ProjectionType: 'KEYS_ONLY' } }], ttl: true },
      // Users: profile (display name, watchlist), keyed by Cognito sub
      { TableName: tables.users, KeySchema: [{ AttributeName: 'userId', KeyType: 'HASH' }],
        AttributeDefinitions: [{ AttributeName: 'userId', AttributeType: 'S' }] },
      // Periods: one Period_Record per symbol per fiscal year/quarter; TTL on 'ttl' (period end + 10 years)
      { TableName: tables.periods, KeySchema: [{ AttributeName: 'symbol', KeyType: 'HASH' }, { AttributeName: 'period', KeyType: 'RANGE' }],
        AttributeDefinitions: [{ AttributeName: 'symbol', AttributeType: 'S' }, { AttributeName: 'period', AttributeType: 'S' }], ttl: true },
      // Backtests: one summary item per saved backtest run (local only; the full result is in the cache table)
      ...(localEndpoint ? [{ TableName: tables.backtests, KeySchema: [{ AttributeName: 'runId', KeyType: 'HASH' }],
        AttributeDefinitions: [{ AttributeName: 'runId', AttributeType: 'S' }] }] : [])
    ].filter((s) => s.TableName);
    for (const { ttl, ...spec } of specs) {
      try {
        await client.send(new DescribeTableCommand({ TableName: spec.TableName }));
        continue;
      } catch (e) {
        if (e.name !== 'ResourceNotFoundException') throw e;
      }
      await client.send(new CreateTableCommand({ ...spec, BillingMode: 'PAY_PER_REQUEST' }));
      await waitUntilTableExists({ client, maxWaitTime: 30 }, { TableName: spec.TableName });
      if (ttl) {
        await client.send(new UpdateTimeToLiveCommand({ TableName: spec.TableName, TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } }));
      }
      logger.log(`created table ${spec.TableName}`);
    }
  }

  async function itemsFor(key) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await doc.send(new QueryCommand({
        TableName: tables.cache, KeyConditionExpression: 'pk = :pk', ExpressionAttributeValues: { ':pk': key }, ExclusiveStartKey
      }));
      out.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  const unzip = (b) => JSON.parse(zlib.gunzipSync(Buffer.from(b)).toString('utf8'));

  async function get(key, maxAgeMs) {
    // fast path: single item
    const one = await doc.send(new GetCommand({ TableName: tables.cache, Key: { pk: key, sk: 'v' } }));
    let fetchedAt, value;
    if (one.Item) {
      fetchedAt = one.Item.fetchedAt;
      if (Date.now() - fetchedAt >= maxAgeMs) return null;
      value = unzip(one.Item.z);
    } else {
      const items = await itemsFor(key);
      const meta = items.find((i) => i.sk === 'meta');
      if (!meta) return null;
      fetchedAt = meta.fetchedAt;
      if (Date.now() - fetchedAt >= maxAgeMs) return null;
      const chunks = items.filter((i) => i.sk.startsWith('chunk#')).sort((a, b) => a.sk.localeCompare(b.sk));
      if (chunks.length !== meta.chunks) return null;   // incomplete write: treat as a miss
      value = unzip(Buffer.concat(chunks.map((c) => Buffer.from(c.z))));
    }
    return value;
  }

  async function batchWrite(requests) {
    for (let i = 0; i < requests.length; i += 25) {
      let batch = { [tables.cache]: requests.slice(i, i + 25) };
      for (let attempt = 0; attempt < 5 && Object.keys(batch).length; attempt++) {
        const r = await doc.send(new BatchWriteCommand({ RequestItems: batch }));
        batch = r.UnprocessedItems || {};
        if (Object.keys(batch).length) await new Promise((res) => setTimeout(res, 100 * 2 ** attempt));
      }
    }
  }

  async function put(key, obj, ttlSeconds = DEFAULT_TTL_SECONDS) {
    const fetchedAt = Date.now();
    const ttl = Math.floor(fetchedAt / 1000) + Math.ceil(ttlSeconds);
    const z = zlib.gzipSync(Buffer.from(JSON.stringify(obj), 'utf8'));
    const previous = await itemsFor(key);
    let written;
    if (z.length <= MAX_ITEM_BYTES) {
      await doc.send(new PutCommand({ TableName: tables.cache, Item: { pk: key, sk: 'v', fetchedAt, ttl, z } }));
      written = new Set(['v']);
    } else {
      const parts = [];
      for (let o = 0; o < z.length; o += MAX_ITEM_BYTES) parts.push(z.subarray(o, o + MAX_ITEM_BYTES));
      const chunkItems = parts.map((p, i) => ({ PutRequest: { Item: { pk: key, sk: `chunk#${String(i).padStart(3, '0')}`, ttl, z: p } } }));
      // chunks first, meta last: a reader only trusts chunks once meta says how many there are
      await batchWrite(chunkItems);
      await doc.send(new PutCommand({ TableName: tables.cache, Item: { pk: key, sk: 'meta', fetchedAt, ttl, chunks: parts.length } }));
      written = new Set(['meta', ...chunkItems.map((c) => c.PutRequest.Item.sk)]);
    }
    const stale = previous.filter((i) => !written.has(i.sk)).map((i) => ({ DeleteRequest: { Key: { pk: key, sk: i.sk } } }));
    if (stale.length) await batchWrite(stale);
    return obj;
  }

  // Same contract as the old SQLite helper. Store errors never fail the request.
  async function cached(key, maxAgeMs, fn) {
    try {
      const hit = await get(key, maxAgeMs);
      if (hit !== null) return hit;
    } catch (e) {
      logger.error(`cache read failed for ${key}: ${e.message}`);
    }
    const value = await fn();
    try {
      await put(key, value, maxAgeMs / 1000 + 86400);
    } catch (e) {
      logger.error(`cache write failed for ${key}: ${e.message}`);
    }
    return value;
  }

  // method: 'peer' (scored against peers, from 2026-12) ; snapshots saved before that have none = 'old'
  async function saveSnapshot({ symbol, day, name, sector, region: reg, health, scores, method }) {
    await doc.send(new PutCommand({
      TableName: tables.snapshots,
      Item: { symbol, day, name, sector, region: reg, health: health ?? null, scores: scores || {}, method: method || 'old' }
    }));
  }

  async function listSnapshots(symbol) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await doc.send(new QueryCommand({
        TableName: tables.snapshots, KeyConditionExpression: '#s = :s',
        ExpressionAttributeNames: { '#s': 'symbol' }, ExpressionAttributeValues: { ':s': symbol },
        ScanIndexForward: true, ExclusiveStartKey
      }));
      out.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out.map((r) => ({ day: r.day, health: r.health ?? null, scores: r.scores || {}, method: r.method || 'old' }));
  }

  // Sessions table: signed-in sessions and pending sign-ins. Items carry `ttl` (epoch seconds);
  // DynamoDB deletes expired items lazily, so readers must also check `ttl` (auth.js does).
  const sessions = {
    async get(sessionId) {
      return (await doc.send(new GetCommand({ TableName: tables.sessions, Key: { sessionId }, ConsistentRead: true }))).Item || null;
    },
    async put(item) {
      await doc.send(new PutCommand({ TableName: tables.sessions, Item: item }));
      return item;
    },
    async delete(sessionId) {
      await doc.send(new DeleteCommand({ TableName: tables.sessions, Key: { sessionId } }));
    },
    async idsByUser(userId) {
      const ids = [];
      let ExclusiveStartKey;
      do {
        const r = await doc.send(new QueryCommand({
          TableName: tables.sessions, IndexName: 'byUser', KeyConditionExpression: 'userId = :u',
          ExpressionAttributeValues: { ':u': userId }, ExclusiveStartKey
        }));
        ids.push(...(r.Items || []).map((i) => i.sessionId));
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return ids;
    },
    async deleteByUser(userId) {
      const ids = await sessions.idsByUser(userId);
      for (const id of ids) await sessions.delete(id);
      return ids.length;
    }
  };

  // Users table: profile keyed by Cognito `sub`.
  const users = {
    async get(userId) {
      return (await doc.send(new GetCommand({ TableName: tables.users, Key: { userId }, ConsistentRead: true }))).Item || null;
    },
    async put(item) {
      await doc.send(new PutCommand({ TableName: tables.users, Item: item }));
      return item;
    },
    async delete(userId) {
      await doc.send(new DeleteCommand({ TableName: tables.users, Key: { userId } }));
    },
    // All profiles (used by the capture job to read every watchlist)
    async list() {
      const out = [];
      let ExclusiveStartKey;
      do {
        const r = await doc.send(new ScanCommand({ TableName: tables.users, ExclusiveStartKey }));
        out.push(...(r.Items || []));
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return out;
    }
  };

  // Periods table: symbol (pk) + period (sk, e.g. '2025-Q3' or 'FY2025'). Whole-item put (capture.js merges first).
  // Capture resume point / last-run status live in the generic cache (keys capture:resume, capture:last-run).
  const periods = {
    async put(symbol, period, record) {
      await doc.send(new PutCommand({ TableName: tables.periods, Item: { ...record, symbol, period } }));
      return record;
    },
    async get(symbol, period) {
      return (await doc.send(new GetCommand({ TableName: tables.periods, Key: { symbol, period }, ConsistentRead: true }))).Item || null;
    },
    async list(symbol) {
      const out = [];
      let ExclusiveStartKey;
      do {
        const r = await doc.send(new QueryCommand({
          TableName: tables.periods, KeyConditionExpression: '#s = :s',
          ExpressionAttributeNames: { '#s': 'symbol' }, ExpressionAttributeValues: { ':s': symbol },
          ScanIndexForward: true, ConsistentRead: true, ExclusiveStartKey
        }));
        out.push(...(r.Items || []));
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return out;
    },
    // Distinct symbols that have saved Period_Records (read only; the backtest CLI's default Universe)
    async symbols() {
      const set = new Set();
      let ExclusiveStartKey;
      do {
        const r = await doc.send(new ScanCommand({ TableName: tables.periods, ProjectionExpression: '#s', ExpressionAttributeNames: { '#s': 'symbol' }, ExclusiveStartKey }));
        for (const i of r.Items || []) set.add(i.symbol);
        ExclusiveStartKey = r.LastEvaluatedKey;
      } while (ExclusiveStartKey);
      return [...set].sort();
    }
  };

  // Backtests: summary item per run in the Backtests_Table, full gzipped result in the cache table under
  // backtest:result:<runId> (10-year TTL, same single-item/chunk helper as every other cache value).
  // Every call first asserts a Local_Endpoint; nothing here touches the Periods, snapshots or Users tables.
  const resultKey = (runId) => `backtest:result:${runId}`;
  const assertLocal = () => {
    if (!localEndpoint || !tables.backtests) {
      const err = new Error(BACKTEST_LOCAL_ONLY);
      err.code = 'BACKTEST_NOT_LOCAL';
      err.status = 403;
      throw err;
    }
  };
  const rangeOf = (r) => ({ from: r.config?.from ?? r.coverage?.window?.firstDate ?? null, to: r.config?.to ?? r.coverage?.window?.lastDate ?? null });
  const overlaps = (a, b) => (a.from ?? '0000-01-01') <= (b.to ?? '9999-12-31') && (b.from ?? '0000-01-01') <= (a.to ?? '9999-12-31');
  const summaryOf = (r) => {
    const all = r.strategy?.segments?.all;
    const headline = {};
    if (all && !all.empty) for (const k of ['totalReturn', 'annualReturn', 'maxDrawdown', 'sharpe', 'trades']) if (all[k] !== undefined) headline[k] = all[k];
    if (r.signal?.summary) { headline.averageIC = r.signal.summary.averageIC ?? null; headline.topMinusBottom = r.signal.summary.topMinusBottom ?? null; }
    return {
      runId: r.runId, createdAt: r.createdAt, mode: r.mode || 'strategy', market: r.config?.market ?? null,
      universeSize: r.config?.universe?.length ?? 0, dateRange: rangeOf(r), verdict: r.verdict ?? null,
      headline, trialCount: r.trialCount,
      ...(r.catalogVersion !== undefined ? { catalogVersion: r.catalogVersion } : {})
    };
  };
  async function scanSummaries() {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await doc.send(new ScanCommand({ TableName: tables.backtests, ConsistentRead: true, ExclusiveStartKey }));
      out.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
  let lastCreated = 0;
  const backtests = {
    // Saves a result as a new run (never overwrites). Returns the saved full result with runId, createdAt, trialCount.
    async put(result) {
      assertLocal();
      const runId = crypto.randomUUID();
      lastCreated = Math.max(Date.now(), lastCreated + 1); // strictly increasing, so newest-first is stable
      const createdAt = new Date(lastCreated).toISOString();
      const range = rangeOf(result);
      const market = result.config?.market ?? null;
      const prior = (await scanSummaries()).filter((s) => s.market === market && overlaps(s.dateRange || {}, range)).length;
      const trialCount = prior + 1;
      const note = trialCountNote(trialCount);
      const saved = { ...result, runId, createdAt, trialCount, ...(note ? { notes: [...(result.notes || []), note] } : {}) };
      await put(resultKey(runId), saved, BACKTEST_TTL_SECONDS);
      await doc.send(new PutCommand({ TableName: tables.backtests, Item: summaryOf(saved) }));
      return saved;
    },
    async get(runId) {
      assertLocal();
      return get(resultKey(runId), Infinity);
    },
    // Summaries, newest first.
    async list() {
      assertLocal();
      return (await scanSummaries()).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    },
    // Deletes the summary and the result value. Returns false when the run did not exist.
    async delete(runId) {
      assertLocal();
      const had = (await doc.send(new GetCommand({ TableName: tables.backtests, Key: { runId }, ConsistentRead: true }))).Item;
      await doc.send(new DeleteCommand({ TableName: tables.backtests, Key: { runId } }));
      const items = await itemsFor(resultKey(runId));
      if (items.length) await batchWrite(items.map((i) => ({ DeleteRequest: { Key: { pk: i.pk, sk: i.sk } } })));
      return Boolean(had || items.length);
    }
  };

  return {
    ping, ensureTables, get, put, cached, saveSnapshot, listSnapshots, tables, local, sessions, users, periods, backtests,
    backtestsAvailable: Boolean(localEndpoint && tables.backtests),
    // test helpers
    _rawItems: itemsFor,
    async _dropTables() {
      for (const t of [tables.cache, tables.snapshots, tables.sessions, tables.users, tables.periods, tables.backtests].filter(Boolean)) await client.send(new DeleteTableCommand({ TableName: t })).catch(() => {});
    }
  };
}

module.exports = { createStore, MAX_ITEM_BYTES, isLocalEndpoint, BACKTEST_LOCAL_ONLY };
