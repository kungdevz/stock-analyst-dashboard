// Period scoring checks (offline, no network, no database).
import fs from 'node:fs';
import { createRequire } from 'node:module';
import fc from 'fast-check';
import * as metricsModule from '../src/metrics.js';
const require = createRequire(import.meta.url);
const { scorePeriod } = require('../lib/period-scoring.js');
const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

const KEY = 'grossMargin'; // a Score_Mode `peer` metric computed from two statement fields
const def = catalog.categories.flatMap((c) => c.metrics).find((m) => m.key === KEY);
ok(def && (def.scoreMode || 'peer') === 'peer', `${KEY} is a peer-mode metric in the catalog`);

const rec = (gross, revenue) => ({
  symbol: 'TEST', period: 'FY2024', kind: 'annual', periodEnd: '2024-12-31',
  raw: { GrossProfit: gross, TotalRevenue: revenue }
});
const base = { symbol: 'TEST', chart: null };
const peerRec = (v) => ({ metrics: { [KEY]: { value: v } } });
const score = (own, peers) => scorePeriod({
  base, records: [rec(own, 100)], period: 'FY2024', metricsModule, catalog, peerRecords: peers.map(peerRec)
});

// Example: own gross margin 40%, no peers -> fixed rule
{
  const s = score(40, []);
  ok(s && s.metrics[KEY]?.value === 40, 'gross margin is calculated from the period record');
  ok(s?.methods[KEY] === 'fixed', 'no peers -> fixed');
}
// Example: 4 peers -> fixed, 5 peers -> peer
ok(score(40, [10, 20, 30, 50])?.methods[KEY] === 'fixed', '4 peers -> fixed');
ok(score(40, [10, 20, 30, 50, 60])?.methods[KEY] === 'peer', '5 peers -> peer');

// Feature: quarterly-history, Property 13: A metric is scored with peer bands when at least 5 peers have a value for it in the same period, and with the fixed rule otherwise
// **Validates: Requirements 10.2, 10.3**
{
  const prop = fc.property(
    fc.integer({ min: 1, max: 95 }),                                    // own gross margin, %
    fc.array(fc.integer({ min: -50, max: 100 }), { maxLength: 12 }),    // peers' gross margins
    (own, peerVals) => {
      const s = score(own, peerVals);
      if (!s) return false;
      const v = s.metrics[KEY].value; // the engine's own value (own gross profit / revenue * 100)
      const fixed = metricsModule.resolveScore(def, { value: v }, null).score;
      if (peerVals.length >= 5) {
        const band = metricsModule.peerBand(v, peerVals, metricsModule.higherIsBetter(def));
        return s.methods[KEY] === 'peer' && s.scores[KEY] === band.score;
      }
      return s.methods[KEY] === 'fixed' && s.scores[KEY] === fixed;
    });
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 13 failed: ${e.message}`); }
  console.log('Property 13 done');
}

// Engine readiness: relativePeVsSector is live-only. Past-dated scoring never gives it a number, a score
// or a method other than 'info', so it is not counted as a missing scored metric.
{
  const LIVE_ONLY = 'relativePeVsSector';
  const s = score(40, [10, 20, 30, 50, 60]);
  ok(s && !(LIVE_ONLY in s.metrics), 'relativePeVsSector has no value in a past period');
  ok(s && !(LIVE_ONLY in s.scores), 'relativePeVsSector has no score in a past period');
  ok(s?.methods[LIVE_ONLY] === 'info', 'relativePeVsSector is info (not scored, not missing) in a past period');
  const past = metricsModule.computeMetrics({ symbol: 'TEST', chart: null, timeseries: {}, sectorPE: { peers: [{ symbol: 'A', price: 10, ttmEps: 1 }, { symbol: 'B', price: 20, ttmEps: 1 }, { symbol: 'C', price: 30, ttmEps: 1 }] } }, { asOf: 1735689599 });
  ok(past.relativePeVsSector?.value == null && past.relativePeVsSector?.liveOnly === true, 'asOf path flags relativePeVsSector liveOnly even when sector peers are passed in');
  const defRel = catalog.categories.flatMap((c) => c.metrics).find((m) => m.key === LIVE_ONLY);
  ok(metricsModule.resolveScore(defRel, { value: 1.2, liveOnly: true }, null).method === 'info', 'resolveScore treats liveOnly as info');
  // Live path still scores it
  ok(metricsModule.resolveScore(defRel, { value: 1.2 }, null).method !== 'info', 'live relativePeVsSector is still scored');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('period-scoring-check: all checks passed');
