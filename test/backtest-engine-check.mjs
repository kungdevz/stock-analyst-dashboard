// Engine orchestrator checks (offline: fixtures only, no network, no database).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dataFor, baseConfig, chartOf, closesFor } from './backtest-fixtures.mjs';
const require = createRequire(import.meta.url);
const { runBacktest, preflight, assertPlainJson } = require('../lib/backtest/index.js');
const { fingerprint } = require('../lib/backtest/fingerprint.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

// Any network call during a run is a failure.
const realFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('network call from the engine'); };

const data = dataFor(8, { staticSyms: ['BND'] });
const cfg = baseConfig(8, { seed: 777, strategy: { staticSleeve: { BND: 0.2 } } });
const a = runBacktest(cfg, data);
const b = runBacktest(JSON.parse(JSON.stringify(cfg)), data);

// ---- determinism and plain JSON (Requirements 17.1, 17.3, 17.4)
ok(!a.invalid && a.strategy && a.signal, 'the run completes with a strategy and a signal section');
try { assert.deepStrictEqual(a, b); } catch { ok(false, 'same config and data give an identical result'); }
ok(a.strategy.segments.all.confidenceInterval && JSON.stringify(a.strategy.segments.all.confidenceInterval) === JSON.stringify(b.strategy.segments.all.confidenceInterval), 'the Confidence_Interval is identical on a rerun');
try { assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), a); } catch { ok(false, 'parse(stringify(result)) equals the result'); }
let plain = true;
try { assertPlainJson(a); } catch { plain = false; }
ok(plain && !/\bNaN\b|\bInfinity\b|:null.*undefined/.test(JSON.stringify(a).replace(/"[^"]*"/g, '')), 'no NaN, Infinity or undefined value in the result');
for (const [bad, label] of [[{ x: undefined }, 'undefined'], [{ x: [1, NaN] }, 'NaN'], [{ x: { y: Infinity } }, 'Infinity'], [{ x: -Infinity }, '-Infinity']]) {
  let threw = false;
  try { assertPlainJson(bad); } catch (e) { threw = /not plain JSON/.test(e.message); }
  ok(threw, `JSON hygiene rejects ${label}`);
}
ok(JSON.stringify(assertPlainJson({ a: [1, null, 'x'], b: { c: true } })) === '{"a":[1,null,"x"],"b":{"c":true}}', 'JSON hygiene passes plain values');

// ---- seed and fingerprint stored (Requirements 10.3, 17.2)
ok(a.seed === 777 && a.config.seed === 777, 'the seed is stored in the result');
ok(/^[0-9a-f]{64}$/.test(a.fingerprint) && a.fingerprint === b.fingerprint && a.fingerprint === fingerprint(data), 'a stable fingerprint is stored');
{
  const changedRecord = dataFor(8, { staticSyms: ['BND'] });
  changedRecord.inputs.S0.records[0] = { ...changedRecord.inputs.S0.records[0], revisedAt: '2024-01-01T00:00:00Z' };
  const shorter = dataFor(8, { staticSyms: ['BND'] });
  const c = shorter.inputs.S1.base.chart;
  shorter.inputs.S1.base.chart = chartOf(closesFor(1).slice(0, 1400), c.timestamp.slice(0, 1400));
  const extra = dataFor(8, { staticSyms: ['BND'] });
  extra.inputs.S2.records = extra.inputs.S2.records.slice(1);
  const f = fingerprint(data);
  ok(fingerprint(changedRecord) !== f && fingerprint(shorter) !== f && fingerprint(extra) !== f, 'the fingerprint changes with revisedAt, a price date range and the Period_Record keys');
}

// ---- result content (Requirements 3, 5, 11.8, 12, 22)
ok(typeof a.disclaimer === 'string' && a.disclaimer.length > 20 && Array.isArray(a.nonPointInTime) && a.nonPointInTime.length >= 8, 'Disclaimer_Text and Non_Point_In_Time_List are attached');
ok(a.coverage.perSymbol.length === 8 && a.coverage.window.firstDate && a.coverage.usableDecisionDates >= 4, 'the Coverage_Report names every symbol and the usable window');
ok(['ok', 'low-confidence'].includes(a.verdict.level) && a.verdict.reasons.every((r) => r.name && 'value' in r && 'limit' in r), 'the Verdict lists failed conditions with value and limit');
ok(a.notes.some((n) => /survivors/.test(n)) && a.notes.some((n) => /Sample size/.test(n)) && a.trialCount === 1, 'survivor and sample-size notes and a Trial_Count are present');
ok(a.signal.summary && 'averageIC' in a.signal.summary && 'topMinusBottom' in a.signal.summary && 'Quality_Sleeve' in a.signal.summary.sleeves, 'the signal summary is attached to the strategy result');
ok(a.strategy.equityCurves.strategy.length > 100 && a.strategy.equityCurves.buyHold && a.strategy.equityCurves.index, 'strategy and both benchmark curves are present');
ok(a.strategy.costs.finalEquity0x >= a.strategy.costs.finalEquity1x && a.strategy.costs.finalEquity1x >= a.strategy.costs.finalEquity2x, 'the cost ladder is ordered');
ok(a.strategy.allocationSeries.every((x) => Math.abs(x.stocks + x.staticSleeve + x.cash - 1) < 1e-9), 'the Allocation_Series sums to 1');

// ---- the gate note appears exactly when the overall Average_IC is at or below zero (Requirement 22.3)
{
  let seenNote = false, seenNoNote = false;
  for (const n of [5, 6, 7, 8, 9, 10, 12]) {
    const r = runBacktest(baseConfig(n), dataFor(n));
    if (r.verdict.level === 'refused' || r.signal.skipped) continue;
    const ic = r.signal.summary.averageIC;
    const note = r.signal.note !== undefined;
    ok(note === (typeof ic === 'number' && ic <= 0), `gate note iff Average_IC <= 0 (n=${n}, IC=${ic})`);
    if (note) seenNote = true; else seenNoNote = true;
  }
  ok(seenNote, 'a fixture with Average_IC <= 0 shows the gate note');
  console.log(`gate note both ways covered: ${seenNote && seenNoNote}`);
}

// ---- refused returns no performance figures (Requirements 11.2, 17.3)
{
  const r = runBacktest(baseConfig(8, { from: '2023-08-01' }), data);
  ok(r.verdict.level === 'refused' && r.verdict.reasons.length > 0, `a run with fewer than 4 usable Decision_Dates is refused (${r.verdict.level})`);
  ok(!('strategy' in r) && !('signal' in r) && !('sample' in r), 'a refused result has no strategy, benchmark or signal figures');
  ok(r.coverage && r.disclaimer && r.nonPointInTime && r.fingerprint && !/totalReturn|maxDrawdown|equityCurve|sharpe/.test(JSON.stringify(r)), 'a refused result keeps coverage, reasons and the disclaimer only');
  ok(r.verdict.reasons.some((x) => x.name === 'usableDecisionDates' && x.limit === 4), 'the refusal names the failed condition with its limit');
  const few = runBacktest(baseConfig(3), dataFor(3));
  ok(few.verdict.level !== 'refused', `a universe below the group count is exempt from the symbol-count refusal (${few.verdict.level})`);
  const bad = runBacktest({ market: 'US', universe: [] }, data);
  ok(bad.invalid === true && bad.errors.some((e) => e.setting === 'universe'), 'an invalid config returns the named setting');
}

// ---- few trades is low-confidence, never refused (Requirement 11.1)
{
  const lump = runBacktest(baseConfig(8, { contribution: { plan: 'lump', startingCapital: 10000 } }), data);
  ok(lump.verdict.level === 'low-confidence' && lump.verdict.reasons.some((r) => r.name === 'completedTrades'), 'a run with few completed trades is low-confidence');
}

// ---- Thai market: index note and proxy symbol
{
  const th = runBacktest({ market: 'TH', universe: ['A.BK', 'B.BK', 'C.BK', 'D.BK', 'E.BK', 'F.BK'], minScoreCoverage: 0.05 }, (() => {
    const d = dataFor(6);
    d.inputs = Object.fromEntries(Object.entries(d.inputs).map(([k, v], i) => [`${'ABCDEF'[i]}.BK`, v]));
    return d;
  })());
  ok(!th.invalid && th.strategy.benchmarks.index.symbol === 'TDEX.BK' && /SET50/.test(th.strategy.benchmarks.index.note), 'TH uses TDEX.BK and states the SET50 proxy');
}

// ---- the engine is pure: no module under lib/backtest imports a network or database module
{
  const dir = new URL('../lib/backtest/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  const allowedRelative = new Set(['../period-scoring.js', '../market', '../../data/metrics-catalog.json']);
  const allowedBare = new Set(['node:crypto']);
  const offenders = [];
  for (const f of files) {
    const text = fs.readFileSync(new URL(f, dir), 'utf8');
    const specs = [...text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]).concat([...text.matchAll(/(?:^|\s)import\s+(?:[^'"]*?from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]), [...text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]));
    for (const s of specs) {
      const inside = s.startsWith('./') && fs.existsSync(path.join(path.dirname(new URL(f, dir).pathname.replace(/^\/(\w:)/, '$1')), s));
      if (!(inside || allowedRelative.has(s) || allowedBare.has(s))) offenders.push(`${f}: ${s}`);
    }
    if (/\bfetch\s*\(|XMLHttpRequest|WebSocket|process\.env|\bfs\./.test(text.replace(/\/\/.*$/gm, ''))) offenders.push(`${f}: network, environment or file access`);
  }
  ok(files.length >= 18 && offenders.length === 0, `no module under lib/backtest imports a network, database or file module (${offenders.join('; ')})`);
  const imported = fs.readFileSync(new URL('../lib/period-scoring.js', import.meta.url), 'utf8');
  ok(!/require\(\s*['"](?!\.)/.test(imported) && !/\.\.\/(store|api)/.test(imported), 'lib/period-scoring.js, which the engine imports, pulls in no I/O module');
}

// ---- refused runs explain themselves in plain words and say what to do
{
  // No saved statements at all (the empty Periods_Table case): every reason has a message and the hint points at npm run capture
  const noStatements = dataFor(8);
  for (const s of Object.keys(noStatements.inputs)) noStatements.inputs[s].records = [];
  // Default score coverage (the fixture's loose 0.05 lets price-only metrics score without statements)
  const { minScoreCoverage, ...defaultCoverage } = baseConfig(8);
  const r = runBacktest(defaultCoverage, noStatements);
  ok(r.verdict.level === 'refused', 'a run with no saved statements is refused');
  ok(r.verdict.reasons.length > 0 && r.verdict.reasons.every((x) => typeof x.message === 'string' && !/usableDecisionDates|medianUsableSymbols/.test(x.message)), 'every refusal reason has a plain-English message');
  ok(/npm run capture/.test(r.verdict.hint || ''), `the hint says to run npm run capture: ${r.verdict.hint}`);
  ok(r.coverage.perSymbol.every((s) => /npm run capture/.test(s.excludedReason || '')), 'each stock says it has no saved statements');
  // Statements exist but the range is too short for the price warm-up
  const short = runBacktest({ ...baseConfig(8), to: '2018-09-01' }, dataFor(8));
  ok(short.verdict.level !== 'refused' || typeof short.verdict.hint === 'string', 'a refused short run still carries a hint');
  // A low-confidence result also gets plain messages
  ok(a.verdict.reasons.every((x) => typeof x.message === 'string'), 'low-confidence reasons have plain-English messages too');
}

// ---- preflight: the readiness check predicts the Verdict without simulating (Requirement 29)
{
  const cases = [
    ['8 stocks', baseConfig(8), dataFor(8)],
    ['3 stocks', baseConfig(3), dataFor(3)],
    ['5 stocks', baseConfig(5), dataFor(5)],
    ['12 stocks', baseConfig(12), dataFor(12)],
    ['short range', { ...baseConfig(8), to: '2018-09-01' }, dataFor(8)],
    ['late start', baseConfig(8, { from: '2023-08-01' }), dataFor(8)],
    ['monthly', baseConfig(8, { strategy: { rebalance: { type: 'periodic', unit: 'months', every: 1 } } }), dataFor(8)],
    ['25 stocks monthly', baseConfig(25, { strategy: { rebalance: { type: 'periodic', unit: 'months', every: 1 } } }), dataFor(25)]
  ];
  const noSt = dataFor(8);
  for (const s of Object.keys(noSt.inputs)) noSt.inputs[s].records = [];
  const { minScoreCoverage: _m, ...defaultCov } = baseConfig(8);
  cases.push(['no statements', defaultCov, noSt]);
  for (const [name, c, dd] of cases) {
    const p = preflight(c, dd);
    const r = runBacktest(c, dd);
    ok(p.valid === true && ['ready', 'thin', 'blocked'].includes(p.readiness.level), `preflight (${name}) returns a readiness level: ${p.readiness?.level}`);
    ok((p.readiness.level === 'blocked') === (r.verdict.level === 'refused'), `preflight (${name}) is blocked exactly when the Run is refused (${p.readiness.level} vs ${r.verdict.level})`);
    if (r.verdict.level === 'ok') ok(p.readiness.level === 'ready', `preflight (${name}) is ready when the Run is ok`);
    ok(p.readiness.reasons.every((x) => x.name !== 'completedTrades' && typeof x.message === 'string'), `preflight (${name}) never names the trade count, and every reason has a message`);
    ok(p.readiness.level === 'ready' || typeof p.readiness.hint === 'string', `preflight (${name}) gives a hint unless ready`);
    ok(JSON.stringify(assertPlainJson(p)) === JSON.stringify(p) && Array.isArray(p.coverage.perSymbol), `preflight (${name}) is plain JSON with per-stock coverage`);
    if (name === 'no statements') ok(/npm run capture/.test(p.readiness.hint), 'preflight with no saved statements points at npm run capture');
    if (name === 'short range' && p.readiness.level === 'blocked') ok(/too short|earlier start/.test(p.readiness.hint), `preflight with a short range gives the warm-up hint: ${p.readiness.hint}`);
  }
  const levels = new Set(cases.map(([, c, dd]) => preflight(c, dd).readiness.level));
  ok(levels.has('ready') && levels.has('thin') && levels.has('blocked'), `the preflight cases cover ready, thin and blocked (${[...levels].join(', ')})`);
  const inv = preflight({ ...baseConfig(8), from: '2021-01-01', to: '2020-01-01' }, dataFor(8));
  ok(inv.valid === false && inv.errors.some((e) => e.setting === 'from'), 'preflight of an invalid config returns the validation errors');
  const again = runBacktest(cfg, data);
  ok(again.fingerprint === a.fingerprint && JSON.stringify(again) === JSON.stringify(a), 'runBacktest output is unchanged after preflight calls');
}

// ---- catalogVersion on every result and preflight output (category-tabs Requirement 4, Property 3)
{
  const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
  const expected = crypto.createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 12);
  const engine = require('../lib/backtest/index.js');
  ok(/^[0-9a-f]{12}$/.test(expected), 'the expected catalog version is 12 hex characters');
  ok(engine.CATALOG_VERSION === expected, `CATALOG_VERSION is exported and equals the catalog hash (${engine.CATALOG_VERSION})`);
  const safe = (fn) => { try { return fn(); } catch { return {}; } };
  const okRun = safe(() => runBacktest(baseConfig(8), dataFor(8)));
  const lowRun = safe(() => runBacktest(baseConfig(8, { contribution: { plan: 'lump', startingCapital: 10000 } }), dataFor(8)));
  const refRun = safe(() => runBacktest(baseConfig(8, { from: '2023-08-01' }), dataFor(8)));
  ok(okRun.verdict?.level === 'ok' || okRun.verdict?.level === 'low-confidence', 'catalogVersion fixture: a completed run');
  ok(lowRun.verdict?.level === 'low-confidence', 'catalogVersion fixture: a low-confidence run');
  ok(refRun.verdict?.level === 'refused', 'catalogVersion fixture: a refused run');
  for (const [name, r] of [['ok/completed', okRun], ['low-confidence', lowRun], ['refused', refRun]]) {
    ok(r.catalogVersion === expected, `a ${name} result carries catalogVersion ${expected} (got ${r.catalogVersion})`);
  }
  const pf = safe(() => preflight(baseConfig(8), dataFor(8)));
  ok(pf.catalogVersion === expected, `preflight output carries catalogVersion ${expected} (got ${pf.catalogVersion})`);
}

globalThis.fetch = realFetch;
if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-engine-check: all checks passed');
