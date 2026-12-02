// Property 5 check for lib/sources/yahoo-periods.js. Run: node test/lib/yahoo-periods-check.mjs
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { periodKeyAndLabel, calendarQuarterKey, normalisePeriods } = require('../../lib/sources/yahoo-periods.js');

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const pad = (n) => String(n).padStart(2, '0');

const dateArb = fc.record({
  year: fc.integer({ min: 1990, max: 2050 }),
  month: fc.integer({ min: 1, max: 12 }),
  day: fc.integer({ min: 1, max: 28 })
}).map(({ year, month, day }) => ({ year, month, iso: `${year}-${pad(month)}-${pad(day)}` }));

// Feature: quarterly-history, Property 5: Period key and fiscal label are derived consistently from the period's end date
// **Validates: Requirements 7.2, 7.9, 7.10**
fc.assert(fc.property(
  dateArb, fc.constantFrom('annual', 'quarterly'), fc.integer({ min: 1, max: 12 }),
  fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
  ({ year, month, iso }, kind, fyEnd, idx) => {
    const r = periodKeyAndLabel({ kind, date: iso, fiscalYearEndMonth: fyEnd, fiscalQuarterIndex: idx });
    if (!r || typeof r.fiscalLabel !== 'string' || r.fiscalLabel.length === 0) return false;
    if (kind === 'annual') return /^FY\d{4}$/.test(r.period) && r.period === `FY${year}`;
    // Quarter key follows the calendar quarter containing the end date, not the fiscal quarter number.
    return /^\d{4}-Q[1-4]$/.test(r.period)
      && r.period === `${year}-Q${Math.ceil(month / 3)}`
      && r.period === calendarQuarterKey(iso);
  }
), { numRuns: 200 });

// Example: September quarter end of a September fiscal year is calendar 2025-Q3
{
  const r = periodKeyAndLabel({ kind: 'quarterly', date: '2025-09-28', fiscalYearEndMonth: 9 });
  ok(r.period === '2025-Q3' && /^FY2025 Q4$/.test(r.fiscalLabel), 'Sep FY quarter end keys to 2025-Q3 with fiscal label FY2025 Q4');
}

// Structural check: every normalised record carries all required Period_Record fields
{
  const ts = {
    TotalRevenue: {
      annual: [{ date: '2024-09-30', value: 100 }, { date: '2025-09-30', value: 120 }],
      quarterly: [{ date: '2025-06-30', value: 28 }, { date: '2025-09-30', value: 32 }]
    },
    NetIncome: { annual: [{ date: '2025-09-30', value: null }], quarterly: [{ date: '2025-09-30', value: 5 }] }
  };
  const recs = normalisePeriods(ts);
  const fields = ['period', 'kind', 'periodEnd', 'fiscalLabel', 'raw', 'price', 'metrics', 'scores', 'methods', 'valueSource', 'capturedAt', 'revisedAt', 'ttl'];
  ok(recs.length === 4, 'normalisePeriods returns 4 records');
  for (const r of recs) {
    ok(fields.every((f) => f in r), `record ${r.period} has all fields`);
    ok(r.kind === 'annual' ? /^FY\d{4}$/.test(r.period) : /^\d{4}-Q[1-4]$/.test(r.period), `record ${r.period} key format`);
    ok(typeof r.fiscalLabel === 'string' && r.fiscalLabel.length > 0, `record ${r.period} fiscalLabel`);
  }
  ok(!('NetIncome' in recs.find((r) => r.period === 'FY2025').raw), 'missing annual NetIncome is absent, not zero');
}

// Property 6: merge
const { mergePeriod, ttlForPeriodEnd } = require('../../lib/sources/yahoo-periods.js');
const SECTION_NAMES = ['raw', 'metrics', 'scores', 'methods', 'valueSource'];
const keyArb = fc.constantFrom('a', 'b', 'c', 'd');
const valArb = fc.oneof(fc.integer({ min: -5, max: 5 }), fc.constantFrom('peer', 'fixed', 'self'));
const sectionArb = fc.dictionary(keyArb, valArb);
const priceArb = fc.option(fc.integer({ min: 1, max: 4 }), { nil: null });
const NOW = Date.UTC(2026, 0, 1);
const STAMP = new Date(NOW).toISOString();

const recordArb = fc.record({
  raw: sectionArb, metrics: sectionArb, scores: sectionArb, methods: sectionArb, valueSource: sectionArb,
  price: priceArb
}).map((s) => ({
  period: '2025-Q3', kind: 'quarterly', periodEnd: '2025-09-28', fiscalLabel: 'FY2025 Q4',
  ...s, capturedAt: '2025-12-01T00:00:00.000Z', revisedAt: null, ttl: ttlForPeriodEnd('2025-09-28')
}));

// Feature: quarterly-history, Property 6: Merge updates changed fields and sets revisedAt if and only if a reported value changed (derived-only changes set scoredAt)
// **Validates: Requirements 7.4, 7.11, 7.12**
fc.assert(fc.property(recordArb, recordArb, (existing, incoming) => {
  const before = JSON.stringify(existing);
  const { record, changed } = mergePeriod(existing, incoming, NOW);
  if (JSON.stringify(existing) !== before) return false; // inputs not mutated

  let expectChanged = false, expectReported = false;
  for (const s of SECTION_NAMES) {
    for (const [k, v] of Object.entries(incoming[s])) {
      if (!(k in existing[s]) || existing[s][k] !== v) { expectChanged = true; if (s === 'raw') expectReported = true; }
      if (record[s][k] !== v) return false; // incoming value wins
    }
    for (const [k, v] of Object.entries(existing[s])) {
      if (!(k in incoming[s]) && record[s][k] !== v) return false; // untouched fields kept
    }
  }
  if (incoming.price !== null) {
    if (incoming.price !== existing.price) { expectChanged = true; expectReported = true; }
    if (record.price !== incoming.price) return false;
  } else if (record.price !== existing.price) return false;

  if (changed !== expectChanged) return false;
  if (expectReported) return record.revisedAt === STAMP;
  if (expectChanged) return record.revisedAt === null && record.scoredAt === STAMP;
  return record.revisedAt === null && JSON.stringify(record) === JSON.stringify(existing);
}), { numRuns: 200 });

// Examples
{
  const base = { period: '2025-Q3', kind: 'quarterly', periodEnd: '2025-09-28', fiscalLabel: 'FY2025 Q4',
    raw: { TotalRevenue: 10 }, price: 5, metrics: {}, scores: {}, methods: {}, valueSource: {},
    capturedAt: 'x', revisedAt: null, ttl: ttlForPeriodEnd('2025-09-28') };
  const same = mergePeriod(base, { ...base, raw: { TotalRevenue: 10 } }, NOW);
  ok(!same.changed && same.record.revisedAt === null, 'equal incoming leaves record and revisedAt untouched');
  const diff = mergePeriod(base, { ...base, raw: { TotalRevenue: 11 } }, NOW);
  ok(diff.changed && diff.record.raw.TotalRevenue === 11 && diff.record.revisedAt === STAMP, 'changed value is replaced and revisedAt set');
}

// Re-scoring is not a revision (category-tabs task 3.1)
// **Validates: Requirements 3.1, 3.2, 3.3**
{
  const base = { period: '2025-Q3', kind: 'quarterly', periodEnd: '2025-09-28', fiscalLabel: 'FY2025 Q4',
    raw: { TotalRevenue: 10 }, price: 5, metrics: { m: { value: 1 } }, scores: { s: 3 }, methods: { s: 'peer' }, valueSource: { m: 'self' },
    capturedAt: 'x', revisedAt: null, ttl: ttlForPeriodEnd('2025-09-28') };
  for (const [name, patch] of [
    ['scores', { scores: { s: 4 } }], ['metrics', { metrics: { m: { value: 2 } } }],
    ['methods', { methods: { s: 'fixed' } }], ['valueSource', { valueSource: { m: 'yahoo' } }]
  ]) {
    const r = mergePeriod(base, { ...base, ...patch }, NOW);
    ok(r.changed && r.record.scoredAt === STAMP && r.record.revisedAt === null, `${name}-only change: changed, scoredAt set, revisedAt kept`);
  }
  const keep = mergePeriod({ ...base, revisedAt: 'R' }, { ...base, scores: { s: 9 } }, NOW);
  ok(keep.record.revisedAt === 'R' && keep.record.scoredAt === STAMP, 'derived-only change keeps an existing revisedAt');
  for (const [name, patch] of [
    ['raw', { raw: { TotalRevenue: 11 } }], ['price', { price: 6 }], ['periodEnd', { periodEnd: '2025-09-29' }],
    ['kind', { kind: 'annual' }], ['fiscalLabel', { fiscalLabel: 'FY2025 Q5' }]
  ]) {
    const r = mergePeriod(base, { ...base, ...patch }, NOW);
    ok(r.changed && r.record.revisedAt === STAMP, `${name} change sets revisedAt`);
  }
  const none = mergePeriod(base, { ...base }, NOW);
  ok(!none.changed && none.record.scoredAt === undefined && none.record.revisedAt === null, 'unchanged incoming sets neither stamp');

  // Feature: category-tabs, Property 2: Re-scoring keeps revisedAt
  // **Validates: Requirements 3.1, 3.2**
  fc.assert(fc.property(recordArb, recordArb, fc.option(fc.constant('2025-12-02T00:00:00.000Z'), { nil: null }), (existing, other, rev) => {
    const ex = { ...existing, revisedAt: rev };
    const inc = { ...ex, metrics: other.metrics, scores: other.scores, methods: other.methods, valueSource: other.valueSource };
    const { record, changed } = mergePeriod(ex, inc, NOW);
    if (record.revisedAt !== rev) return false;
    return changed ? record.scoredAt === STAMP : record.scoredAt === ex.scoredAt;
  }), { numRuns: 200 });
}

// Property 7: kept periods
// Feature: quarterly-history, Property 7: A capture never drops a previously stored period
// **Validates: Requirements 7.5**
{
  const keyOf = (i) => `${2020 + Math.floor(i / 4)}-Q${(i % 4) + 1}`;
  const recFor = (i, v) => ({
    period: keyOf(i), kind: 'quarterly', periodEnd: `${2020 + Math.floor(i / 4)}-${pad((i % 4) * 3 + 3)}-28`,
    fiscalLabel: `FY${2020 + Math.floor(i / 4)} Q${(i % 4) + 1}`,
    raw: { TotalRevenue: v }, price: null, metrics: {}, scores: {}, methods: {}, valueSource: {},
    capturedAt: null, revisedAt: null, ttl: null
  });
  const setArb = fc.uniqueArray(fc.integer({ min: 0, max: 15 }), { maxLength: 12 });
  fc.assert(fc.property(
    setArb, setArb, fc.integer({ min: 1, max: 100 }),
    (storedIdx, incomingIdx, v) => {
      // The store, keyed by period, as the capture loop would see it.
      const store = new Map(storedIdx.map((i) => [keyOf(i), mergePeriod(null, recFor(i, 1), NOW).record]));
      const before = new Map(store);
      // A capture: merge every incoming period against what is stored and write the result.
      for (const i of incomingIdx) {
        const inc = recFor(i, v);
        const { record } = mergePeriod(store.get(inc.period) || null, inc, NOW);
        store.set(inc.period, record);
      }
      for (const [k, rec] of before) {
        const after = store.get(k);
        if (!after) return false; // a stored period was dropped
        // A period Yahoo did not return must be untouched.
        if (!incomingIdx.some((i) => keyOf(i) === k) && JSON.stringify(after) !== JSON.stringify(rec)) return false;
      }
      return true;
    }
  ), { numRuns: 200 });
}

// Property 8: TTL
// Feature: quarterly-history, Property 8: Period TTL is always exactly 10 years past the period end
// **Validates: Requirements 7.6**
{
  const expected = ({ year, month, iso }) => Date.UTC(year + 10, month - 1, Number(iso.slice(8, 10))) / 1000;
  fc.assert(fc.property(dateArb, fc.constantFrom('annual', 'quarterly'), (d, kind) => {
    const want = expected(d);
    if (ttlForPeriodEnd(d.iso) !== want) return false;
    // A normalised record carries the same ttl, and merging keeps it.
    const ts = { TotalRevenue: { [kind]: [{ date: d.iso, value: 1 }] } };
    const [rec] = normalisePeriods(ts);
    if (!rec || rec.ttl !== want) return false;
    const { record } = mergePeriod(rec, { ...rec, raw: { TotalRevenue: 2 } }, NOW);
    return record.ttl === want;
  }), { numRuns: 200 });
  ok(ttlForPeriodEnd('2025-09-30') === Date.UTC(2035, 8, 30) / 1000, 'example: 2025-09-30 ttl is 2035-09-30');
}

// Property 9: gaps
// Feature: quarterly-history, Property 9: A missing statement field is never stored as zero
// **Validates: Requirements 7.13**
{
  const TYPES = ['TotalRevenue', 'NetIncome', 'OperatingCashFlow', 'FreeCashFlow'];
  // A reported value is a non-zero integer; a gap is null, undefined or NaN.
  const cellArb = fc.oneof(
    fc.integer({ min: 1, max: 1000 }), fc.integer({ min: -1000, max: -1 }),
    fc.constant(null), fc.constant(undefined), fc.constant(NaN)
  );
  const isGap = (v) => v === null || v === undefined || Number.isNaN(v);
  const yearsArb = fc.uniqueArray(fc.integer({ min: 2015, max: 2030 }), { minLength: 1, maxLength: 6 });
  const quartersArb = fc.uniqueArray(fc.tuple(fc.integer({ min: 2015, max: 2030 }), fc.integer({ min: 1, max: 4 })),
    { minLength: 1, maxLength: 8, selector: ([y, q]) => `${y}-${q}` });
  fc.assert(fc.property(
    yearsArb, quartersArb, fc.array(cellArb, { minLength: 56, maxLength: 56 }),
    (years, quarters, cells) => {
      let n = 0;
      const ts = {};
      const rows = []; // { type, key, value }
      for (const type of TYPES) {
        const annual = years.map((y) => ({ date: `${y}-12-28`, value: cells[n++] }));
        const quarterly = quarters.map(([y, q]) => ({ date: `${y}-${pad(q * 3)}-28`, value: cells[n++] }));
        ts[type] = { annual, quarterly };
        annual.forEach((r, i) => rows.push({ type, key: `FY${years[i]}`, value: r.value }));
        quarterly.forEach((r, i) => rows.push({ type, key: `${quarters[i][0]}-Q${quarters[i][1]}`, value: r.value }));
      }
      const recs = normalisePeriods(ts);
      const byKey = new Map(recs.map((r) => [r.period, r]));
      for (const { type, key, value } of rows) {
        const rec = byKey.get(key);
        if (isGap(value)) {
          if (rec && type in rec.raw) return false; // a gap must be absent, not 0 or null
        } else if (!rec || rec.raw[type] !== value) return false;
      }
      // No record holds a zero: every input value was either non-zero or a gap.
      return recs.every((r) => Object.values(r.raw).every((v) => v !== 0 && Number.isFinite(v)));
    }
  ), { numRuns: 200 });
}

if (fail) { console.log(`${fail} failure(s)`); process.exit(1); }
console.log('yahoo-periods-check OK');
