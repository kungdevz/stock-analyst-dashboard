// Price helpers: align daily closes, look up the last close on or before a date, choose
// dividend-adjusted closes when Yahoo provides them.
//
// Input is a Yahoo chart object: { timestamp: [unix seconds], indicators: { quote: [{ close }], adjclose: [{ adjclose }] } }.
// A series is { dates: [ISO], closes: [number], adjusted: boolean, dividendsMissing: boolean }.
'use strict';
const DIVIDENDS_MISSING = 'price return only, dividends missing';

const isoOf = (unixSeconds) => new Date(unixSeconds * 1000).toISOString().slice(0, 10);

// Build a series. Uses adjusted closes only when every valid close has a matching adjusted close;
// otherwise plain closes with the dividendsMissing flag.
function toSeries(chart) {
  const ts = chart?.timestamp;
  const close = chart?.indicators?.quote?.[0]?.close;
  const adj = chart?.indicators?.adjclose?.[0]?.adjclose;
  const empty = { dates: [], closes: [], adjusted: false, dividendsMissing: true, note: DIVIDENDS_MISSING };
  if (!Array.isArray(ts) || !Array.isArray(close)) return empty;
  const rows = [];
  for (let i = 0; i < ts.length; i++) {
    if (Number.isFinite(ts[i]) && Number.isFinite(close[i])) rows.push({ date: isoOf(ts[i]), close: close[i], adj: Array.isArray(adj) ? adj[i] : undefined });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const dedup = rows.filter((r, i) => i === rows.length - 1 || rows[i + 1].date !== r.date); // keep the last of a date
  const useAdj = dedup.length > 0 && dedup.every((r) => Number.isFinite(r.adj));
  const series = { dates: dedup.map((r) => r.date), closes: dedup.map((r) => (useAdj ? r.adj : r.close)), adjusted: useAdj, dividendsMissing: !useAdj };
  if (!useAdj) series.note = DIVIDENDS_MISSING;
  return series;
}

// Index of the last date <= target, or -1.
function indexOnOrBefore(dates, target) {
  let lo = 0, hi = dates.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (dates[mid] <= target) lo = mid + 1; else hi = mid; }
  return lo - 1;
}

// Index of the first date >= target, or -1.
function indexOnOrAfter(dates, target) {
  let lo = 0, hi = dates.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (dates[mid] < target) lo = mid + 1; else hi = mid; }
  return lo < dates.length ? lo : -1;
}

// Last close on or before `date`: { date, close, index } or null.
function lastCloseOnOrBefore(series, date) {
  const i = indexOnOrBefore(series?.dates || [], date);
  return i < 0 ? null : { date: series.dates[i], close: series.closes[i], index: i };
}

// First close on or after `date`: { date, close, index } or null.
function firstCloseOnOrAfter(series, date) {
  const i = indexOnOrAfter(series?.dates || [], date);
  return i < 0 ? null : { date: series.dates[i], close: series.closes[i], index: i };
}

// Execution_Date: the trading day `lag` days after the Decision_Date on the shared calendar
// (lag 1 = the first trading day strictly after it). Null when the calendar ends first.
function executionDate(calendar, decisionDate, lag = 1) {
  const i = indexOnOrBefore(calendar, decisionDate);
  const j = i + lag;
  return j >= 0 && j < calendar.length ? calendar[j] : null;
}

// Sorted union of the dates of several series.
function buildCalendar(seriesList) {
  const set = new Set();
  for (const s of seriesList) for (const d of s?.dates || []) set.add(d);
  return [...set].sort();
}

// Closes of `series` on every calendar date: null before the first price and after the last,
// carrying the previous close across gaps inside the range.
function alignTo(series, calendar) {
  const out = new Array(calendar.length).fill(null);
  const dates = series?.dates || [];
  if (!dates.length) return out;
  const first = dates[0], last = dates[dates.length - 1];
  let j = -1;
  for (let i = 0; i < calendar.length; i++) {
    const d = calendar[i];
    if (d < first || d > last) continue;
    while (j + 1 < dates.length && dates[j + 1] <= d) j++;
    out[i] = series.closes[j];
  }
  return out;
}

module.exports = { DIVIDENDS_MISSING, toSeries, lastCloseOnOrBefore, firstCloseOnOrAfter, indexOnOrBefore, executionDate, buildCalendar, alignTo };

