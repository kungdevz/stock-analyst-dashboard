// Yahoo period normaliser and merge.
//
// Turns the fundamentals-timeseries shape produced by fetchTimeseries in lib/api.js
//   { TypeName: { annual: [{date, value}], quarterly: [{date, value}] } }
// into Period_Records, and merges fresh captures into previously saved records.
//
// Period keys: fiscal years are 'FY2025'; quarters are keyed by the Calendar_Quarter that contains
// the fiscal quarter end date ('2025-Q3'), whatever the company's fiscal year. The company's own
// name for the quarter is kept in `fiscalLabel` ('FY2026 Q4').
//
// A field Yahoo does not report is left out of the record (missing), never stored as 0.
'use strict';

const SECTIONS = ['raw', 'metrics', 'scores', 'methods', 'valueSource'];
const TEN_YEARS_YEARS = 10;

const parts = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return null;
  const year = +m[1], month = +m[2];
  if (month < 1 || month > 12) return null;
  return { year, month, day: +m[3] };
};

// '2025-09-28' -> '2025-Q3'
function calendarQuarterKey(isoDate) {
  const p = parts(isoDate);
  if (!p) return null;
  return `${p.year}-Q${Math.ceil(p.month / 3)}`;
}

// Fiscal year end month (1-12) from annual end dates: the most common month, December if unknown.
function fiscalYearEndMonth(annualDates) {
  const counts = new Map();
  for (const d of annualDates || []) {
    const p = parts(d);
    if (p) counts.set(p.month, (counts.get(p.month) || 0) + 1);
  }
  let best = 12, bestN = 0;
  for (const [m, n] of counts) if (n > bestN) { best = m; bestN = n; }
  return best;
}

// { kind: 'annual'|'quarterly', date, fiscalQuarterIndex?, fiscalYearEndMonth? } -> { period, fiscalLabel }
// Fiscal year is named by the calendar year its last month falls in (FY ending Sep 2025 = FY2025).
// For quarters, a fiscalQuarterIndex (1-4) may be given; otherwise it is derived from the month
// distance to the fiscal year end (December when not given).
function periodKeyAndLabel({ kind, date, fiscalQuarterIndex, fiscalYearEndMonth: fyEnd = 12 }) {
  const p = parts(date);
  if (!p) return null;
  const fyYear = p.month > fyEnd ? p.year + 1 : p.year;
  if (kind === 'annual') return { period: `FY${p.year}`, fiscalLabel: `FY${p.year}` };
  const d = (p.month - fyEnd + 12) % 12;
  const idx = Number.isInteger(fiscalQuarterIndex) && fiscalQuarterIndex >= 1 && fiscalQuarterIndex <= 4
    ? fiscalQuarterIndex
    : (d === 0 ? 4 : Math.max(1, Math.min(3, Math.round(d / 3))));
  return { period: calendarQuarterKey(date), fiscalLabel: `FY${fyYear} Q${idx}` };
}

// ttl = period end + 10 years, epoch seconds (UTC).
function ttlForPeriodEnd(isoDate) {
  const p = parts(isoDate);
  if (!p) return null;
  return Math.floor(Date.UTC(p.year + TEN_YEARS_YEARS, p.month - 1, p.day) / 1000);
}

function emptyRecord(period, kind, periodEnd, fiscalLabel) {
  return {
    period, kind, periodEnd, fiscalLabel,
    raw: {}, price: null, metrics: {}, scores: {}, methods: {}, valueSource: {},
    capturedAt: null, revisedAt: null, ttl: ttlForPeriodEnd(periodEnd)
  };
}

const present = (v) => v !== null && v !== undefined && !(typeof v === 'number' && !Number.isFinite(v));

// Returns unscored Period_Record[] (raw statement values plus period, fiscalLabel, periodEnd, ttl),
// sorted by period end ascending. capturedAt/revisedAt are set by mergePeriod.
function normalisePeriods(raw) {
  const series = raw || {};
  const annualDates = [];
  for (const t of Object.values(series)) for (const r of t?.annual || []) annualDates.push(r.date);
  const fyEnd = fiscalYearEndMonth(annualDates);

  const byKey = new Map();
  for (const [type, byKind] of Object.entries(series)) {
    for (const kind of ['annual', 'quarterly']) {
      for (const row of byKind?.[kind] || []) {
        if (!row || !present(row.value)) continue; // missing, not zero
        const k = periodKeyAndLabel({ kind, date: row.date, fiscalYearEndMonth: fyEnd });
        if (!k || !k.period) continue;
        let rec = byKey.get(k.period);
        if (!rec) {
          rec = emptyRecord(k.period, kind, row.date, k.fiscalLabel);
          byKey.set(k.period, rec);
        }
        rec.raw[type] = row.value;
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

const same = (a, b) => (typeof a === 'object' && a && b ? JSON.stringify(a) === JSON.stringify(b) : a === b);

// existing: saved Period_Record | null. incoming: freshly built Period_Record. now: epoch ms or ISO string.
// Returns { record, changed }. Incoming present values replace differing saved ones; equal values are
// untouched; fields missing from incoming are kept from existing (so periods and fields Yahoo stopped
// returning survive). Reported changes (raw, price, periodEnd, kind, fiscalLabel) set revisedAt;
// derived-only changes (metrics, scores, methods, valueSource) set scoredAt and keep revisedAt.
// New records get neither stamp from the merge.
function mergePeriod(existing, incoming, now = Date.now()) {
  const stamp = typeof now === 'number' ? new Date(now).toISOString() : String(now);
  if (!existing) {
    const rec = { ...emptyRecord(incoming.period, incoming.kind, incoming.periodEnd, incoming.fiscalLabel), ...incoming };
    for (const s of SECTIONS) rec[s] = { ...(incoming[s] || {}) };
    rec.capturedAt = incoming.capturedAt || stamp;
    rec.revisedAt = incoming.revisedAt ?? null;
    rec.ttl = ttlForPeriodEnd(rec.periodEnd);
    return { record: rec, changed: true };
  }

  const record = { ...existing };
  let reported = false;
  let derived = false;
  for (const s of SECTIONS) {
    const merged = { ...(existing[s] || {}) };
    for (const [k, v] of Object.entries(incoming[s] || {})) {
      if (!present(v)) continue;
      if (!(k in merged) || !same(merged[k], v)) { merged[k] = v; if (s === 'raw') reported = true; else derived = true; }
    }
    record[s] = merged;
  }
  for (const f of ['price', 'fiscalLabel', 'periodEnd', 'kind']) {
    if (present(incoming[f]) && !same(existing[f], incoming[f])) { record[f] = incoming[f]; reported = true; }
  }
  record.ttl = ttlForPeriodEnd(record.periodEnd);
  if (reported) record.revisedAt = stamp;
  else if (derived) record.scoredAt = stamp;
  return { record, changed: reported || derived };
}

module.exports = {
  calendarQuarterKey, periodKeyAndLabel, normalisePeriods, mergePeriod, ttlForPeriodEnd, fiscalYearEndMonth
};
