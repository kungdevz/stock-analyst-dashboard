// Capture_Job status properties (offline, pure logic, in-memory fake store, no AWS calls).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { summarisePeriods } = require('../lib/capture-job.js');

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const runProp = (name, prop) => {
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `${name}: ${String(e.message).split('\n')[0]}`); }
};

const DAY = 86400000;
const BASE = Date.UTC(2015, 0, 1);
const iso = (n) => new Date(BASE + n * 3600000).toISOString();
const stamp = fc.option(fc.integer({ min: 0, max: 200000 }).map(iso), { nil: undefined });

// Random Period_Records with unique periodEnd values, a random kind and random stamp combinations.
const records = fc.uniqueArray(fc.integer({ min: 0, max: 5000 }), { minLength: 0, maxLength: 30 }).chain((days) =>
  fc.tuple(...days.map((d) => fc.record({
    kind: fc.constantFrom('annual', 'quarterly'),
    capturedAt: stamp, revisedAt: stamp, scoredAt: stamp
  }).map((r) => {
    const periodEnd = new Date(BASE + d * DAY).toISOString().slice(0, 10);
    const out = { ...r, periodEnd, period: `P-${periodEnd}` };
    for (const k of ['capturedAt', 'revisedAt', 'scoredAt']) if (out[k] === undefined) delete out[k];
    return out;
  }))));

// In-memory fake store: only the period list the job reads.
const fakeStore = (recs) => ({ periods: { list: async () => recs } });

// Feature: admin-console, Property 10: Saved-period counts match the Period_Table
// **Validates: Requirements 4.1, 4.3**
{
  const prop = fc.asyncProperty(records, async (recs) => {
    const s = summarisePeriods(await fakeStore(recs).periods.list('X'));
    const annual = recs.filter((r) => r.kind === 'annual').length;
    const quarterly = recs.filter((r) => r.kind === 'quarterly').length;
    let latest = null;
    for (const r of recs) if (latest === null || r.periodEnd > latest.periodEnd) latest = r;
    return s.fiscalYearCount === annual && s.quarterCount === quarterly
      && s.latestPeriod === (latest ? latest.period : null);
  });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 10: ${String(e.message).split('\n')[0]}`); }
  ok(JSON.stringify(summarisePeriods([])) === JSON.stringify({ fiscalYearCount: 0, quarterCount: 0, latestPeriod: null, lastCapture: null }), 'Property 10: no records gives zeros and null');
  console.log('Property 10 done');
}

// Feature: admin-console, Property 11: Last-capture date is the maximum of the three stamps
// **Validates: Requirements 7.3**
{
  const prop = fc.asyncProperty(records, async (recs) => {
    const s = summarisePeriods(await fakeStore(recs).periods.list('X'));
    const all = recs.flatMap((r) => [r.capturedAt, r.revisedAt, r.scoredAt]).filter(Boolean);
    const expected = all.length ? all.reduce((a, b) => (b > a ? b : a)) : null;
    return s.lastCapture === expected;
  });
  try { await fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `Property 11: ${String(e.message).split('\n')[0]}`); }
  ok(summarisePeriods([]).lastCapture === null, 'Property 11: null with no records');
  ok(summarisePeriods([{ kind: 'annual', periodEnd: '2020-12-31', period: 'FY2020' }]).lastCapture === null, 'Property 11: null when a record has no stamps');
  console.log('Property 11 done');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('capture-job-check: all passed');
