# Design Document

## Overview

This feature changes how metrics are sourced and adds persisted statement history.

1. **Own-calculation first.** `src/metrics.js` already computes most metrics from prices and statements; in live mode it currently prefers several Yahoo key-statistics fields (`trailingPE`, `priceToSalesTrailing12Months`, `priceToBook`, `enterpriseToEbitda`, `enterpriseToRevenue`, `financialData.operatingCashflow`, `payoutRatio`) ahead of the self-calculated value. This design flips that order: the self-calculated value is returned first, with the Yahoo value attached as a comparison field, except for the four Analyst_Metrics which stay Yahoo-only. Every metric result gets a `source` field (`self`, `yahoo-fallback`, `yahoo-estimate`) and, where Yahoo also has a value, a `yahooValue` field.
2. **True TTM.** Flow metrics (revenue, net income, EPS, EBITDA, operating income, OCF, FCF, dividends paid) are computed from the last 4 consecutive quarters when available, instead of the latest fiscal year. Balance-sheet items already use the latest quarter where available; this design makes that explicit and consistent.
3. **Honest spans.** Multi-year metrics (`revenueCAGR5Year`, `epsCAGR5Year`, `operatingIncomeCAGR5Year`, `profitMarginTrend`, `roeTrend`, `averageRevenueGrowth3Year`, `averageEpsGrowth3Year`, `averageNetIncomeGrowth3Year`) report the real number of fiscal years used in their label.
4. **Relative P/E from peers' own TTM EPS**, not Yahoo's peer P/E, using the same peer-group selection as peer scoring.
5. **Period storage.** A new `Periods_Table` keeps one record per symbol per fiscal year or fiscal quarter, built by a weekly `Capture_Job`, so statement history survives Yahoo's 4-year/5-quarter window.
6. **History API and tab.** A new `GET /api/stock/:symbol/history` route serves saved periods, their category scores, and a 10-year daily price series (cached, not persisted per-day). A new History tab charts this.
7. **Size-free ratios for four Cash Flow rows.** `stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment` and `dividendsPaid` move from info-only to scored. Each keeps its dollar amount as `value` and is scored on a ratio carried in `scoreValue`. The catalog then has 93 scored rows and 11 info-only rows (104 in total).
8. **Per-metric scoring mode.** Each catalog row gains a `scoreMode` (`peer`, `fixed`, `hybrid` or `info`). `buildStockData` (and the Capture_Job's period scoring) picks the scoring rule from this field instead of always preferring peer bands: `fixed`-mode metrics never score against peers, `hybrid`-mode metrics take the worse of the peer and fixed scores, `peer`-mode metrics keep today's behaviour, and `info` metrics stay unscored. A missing `scoreMode` defaults to `peer`, so the field is additive.

Everything is Yahoo-sourced, built and tested locally only (DynamoDB Local + AWS Emulator). Nothing here is deployed to AWS; the capture schedule exists in `template.yaml` but is only exercised by `scripts/check-template.mjs` against the emulator.

## Architecture

```mermaid
flowchart TB
    subgraph Browser
      Dashboard[src/dashboard.js]
      HistoryTab[History tab - new]
      Glossary[src/glossary.js]
    end

    subgraph Server["lib/api.js (Express + Lambda)"]
      Full["full route"]
      Sector["sector route"]
      History["history route - new"]
      Events["events route"]
    end

    subgraph Shared["Shared logic"]
      Metrics[src/metrics.js<br/>computeMetrics, buildStockData,<br/>ttm helper, span helper - new]
      PeerSelector[lib/peer-group.js<br/>Peer_Group_Selector - new]
      YahooPeriods[lib/sources/yahoo-periods.js<br/>normaliser + merge - new]
      Tracked[lib/tracked.js - new]
      Capture[lib/capture.js - new]
    end

    subgraph Store["lib/store.js"]
      CacheTable[(Cache table)]
      PeriodsTable[(Periods table - new)]
      SnapshotsTable[(Snapshots table)]
      UsersTable[(Users table)]
      SessionsTable[(Sessions table)]
    end

    Yahoo[(Yahoo Finance)]

    Dashboard --> Full
    HistoryTab --> History
    Full --> Metrics
    Sector --> Metrics
    Sector --> PeerSelector
    History --> PeriodsTable
    History --> CacheTable
    Full --> Yahoo
    Capture --> Tracked
    Capture --> YahooPeriods
    Capture --> PeerSelector
    Capture --> Metrics
    Capture --> PeriodsTable
    Capture --> CacheTable
    YahooPeriods --> Yahoo
    Tracked --> UsersTable
    Tracked --> PeerSelector
```

CaptureFunction (new, in `template.yaml`) runs on a weekly EventBridge schedule. It is never deployed as part of this feature; `npm run capture` runs it locally against DynamoDB Local, and `scripts/check-template.mjs` deploys it into the AWS Emulator only to check the template.

## Components and Interfaces

### 1. `src/metrics.js` changes

**TTM helper**

```js
// Returns { value, quartersUsed, label, fellBackToFY } for a flow item.
function ttm(ts, name, period /* annual fallback label */) {
  const q = (ts[name]?.quarterly || []).slice(-4);
  const consecutive = q.length === 4 && isConsecutive(q.map(x => x.date));
  if (consecutive) {
    return { value: sum(q.map(x => x.value)), label: `TTM ${q[0].date}..${q[3].date}`, fellBackToFY: false };
  }
  const fy = ts[name]?.annual?.at(-1);
  return fy ? { value: fy.value, label: 'FY, not TTM', fellBackToFY: true } : { value: null, label: '', fellBackToFY: false };
}
```

`isConsecutive` checks each quarter's date is the next calendar quarter after the previous one (allows the fiscal-quarter-end dates already stored, since those are in strict chronological order from `fetchTimeseries`). This replaces the existing `fy()`/`rev()`/`ni()` 0-offset accessors for the 8 flow items named in Requirement 1; balance-sheet items keep using the latest quarter value (`q('X') ?? fy('X')`, already the pattern `metrics.js` uses for `CurrentAssets`, `CurrentLiabilities`, `Inventory`, `TangibleBookValue`).

**Result shape.** `put()` gains a `source` and optional `yahooValue`:

```js
const put = (key, value, fmt, period, { scoreValue, reason, source = 'self', yahooValue } = {}) => {
  ...
  R[key] = { value: v, display: fmt(v), period, source, ...(yahooValue !== undefined ? { yahooValue } : {}) };
};
```

Call sites for the metrics that currently prefer a Yahoo field (`peRatioTTM`, `psRatioTTM`, `pbRatio`, `evToEbitda`, `evToRevenue`, `priceToOperatingCashFlow`, `dividendPayoutRatio`) swap the `??` order: self-calculated value first, Yahoo value passed as `yahooValue` when present. When the self-calculated value cannot be produced (e.g. no statement data) and a Yahoo value exists, `source: 'yahoo-fallback'` and the Yahoo value becomes `R[key].value`. The four Analyst_Metrics (`peRatioForward`, `peRatioNTM`, `pegRatio`, `pegRatio5Year`) keep `source: 'yahoo-estimate'` always.

**Span helper**

```js
// yrs: number of fiscal years actually used (2..5). Suffix mirrors the catalog's "5-year" naming.
function spanLabel(yrs, kind /* 'CAGR' | 'average' | 'trend' */, fyFirst, fyLast) {
  if (kind === 'trend') return `${kind === 'trend' ? '' : ''}${yrs < 5 ? `, ${yrs} years` : ''}: ${fyFirst}–${fyLast}`;
  return yrs < 5 ? `${kind}, ${yrs} years: ${fyFirst}–${fyLast}` : `${kind}, 5-year: ${fyFirst}–${fyLast}`;
}
```

`cagr()`, `avgGrowth()`, and `trend()` already compute over `overYears(fn)`, whose length is `nYears` (every fiscal year Yahoo/the Periods_Table returns, capped at 5 by slicing `fyDates.slice(-6)` before use so at most 6 FY are available — 6 FY gives 5 year-over-year deltas). The existing `SPAN` string is replaced by `spanLabel(...)` for the five Requirement 5 metrics and the three Requirement 5.4 metrics (capped at 3 years there).

**Metrics_Engine stays the only place formulas live** (Requirement 2.5): the Relative-P/E peer TTM EPS calculation (Requirement 4) is implemented in `src/metrics.js` as a pure function taking `{ pe, peerEpsAndPrice: [{symbol, price, ttmEps}] }`, called from `lib/api.js`'s sector route and from `lib/capture.js`. `lib/api.js` only fetches peer prices/EPS; it does not compute the ratio itself.

### 1b. Size-free ratio rows (Requirement 15)

**`src/metrics.js` `computeMetrics`.** The four Ratio_Metrics keep `value` = the dollar amount and set `scoreValue` = the Size_Free_Ratio, the same pattern `grahamNumber` already uses (`value` is the displayed figure, `scoreValue` is what `buildStockData` and `categoryScores` score). Because those two functions already read `r.scoreValue`, and the peer-band path (`peerBand` on `metricScoreValues`) and the Capture_Job read the same field, no change is needed in scoring, peer bands, history or capture beyond the catalog edit.

A small helper builds each row so the display and reason text stay uniform:

```js
// amount: dollar amount shown; base: the denominator; baseOk: whether the base may be used.
// Returns the put() options. ratio = numerator / base * 100.
const ratioRow = (key, amount, numerator, base, baseName, baseOk, reason) => {
  const ratio = baseOk && numerator != null && base != null ? (numerator / base) * 100 : null;
  put(key, amount, (v) => ratio != null ? `${M(v)} (${ratio.toFixed(1)}% of ${baseName})` : M(v),
      period, { scoreValue: ratio, reason });
};
```

| Row | Numerator | Base | Base usable when | Better |
|---|---|---|---|---|
| `stockIssuanceRepurchase` | issuance + repurchase (negative = buyback) | market cap (`mcapFin`) | `mcapFin > 0` | lower |
| `netChangeInCash` | net change in cash | TTM revenue | `rev > 0` | higher |
| `debtRepayment` | abs(repayment of debt) | TTM operating cash flow | `ocf > 0` | higher |
| `dividendsPaid` | abs(cash dividends paid) | TTM free cash flow | `paysDividend && fcf > 0` | lower (dividend cover) |

- **Display.** `display` is `"<amount> (<ratio>% of <base>)"`, for example `-1.20B USD (-0.8% of market cap)`. `value` stays the dollar amount, so the History table and the dollar-amount tooltips are unchanged.
- **Not scorable.** When the base is not usable, `value` still shows the dollar amount, `scoreValue` is `null`, and the period label carries the reason: `Operating cash flow not positive` for `debtRepayment`, `No dividend paid, or free cash flow not positive` for `dividendsPaid`, `Market cap not available` for `stockIssuanceRepurchase`, and `Revenue not positive` for `netChangeInCash`. `buildStockData` then records method `null` for that row, as it does for any metric without a score value.
- **TTM values.** The numerators and bases use the `ttm()` helper from section 1 (`ttm(ts, 'RepaymentOfDebt')`, `'CashDividendsPaid'`, `'IssuanceOfCapitalStock'`, `'RepurchaseOfCapitalStock'`, `'ChangesInCash'`, `'TotalRevenue'`, `'OperatingCashFlow'`, `'FreeCashFlow'`). When fewer than 4 consecutive quarters exist, the helper falls back to the latest fiscal year and the period label says "FY, not TTM". Market cap is a current figure, not a flow, so it is not summed. Existing zero rules are kept: no reported debt repayment is 0, and no reported issuance and repurchase is a net of 0 when statements exist.
- **Capture_Job.** `computeMetrics(past, { asOf })` runs the same code, so Period scores use the same ratios (Requirement 15.10). In `asOf` mode market cap comes from the period-end price times shares, as other market-cap metrics already do.

**`data/metrics-catalog.json`.** For each of the four rows: set `inHealthScore` to `true`, delete `infoNote`, set `thresholdSource` to `"Dashboard choice, no external source."`, and replace `ratingLabels` with the Fixed_Rule thresholds from Requirement 15, written as strings in Poor..Great order and in the metric's own direction:

| Key | Poor | Weak | Fair | Good | Great |
|---|---|---|---|---|---|
| `stockIssuanceRepurchase` | 5 | 2 | 0 | -1 | -3 |
| `netChangeInCash` | -10 | -3 | 0 | 3 | 10 |
| `debtRepayment` | 0 | 5 | 10 | 20 | 30 |
| `dividendsPaid` | 120 | 100 | 80 | 60 | 40 |

`pointsFor()` parses these labels and `higherIsBetter()` derives the direction from them (`Great < Poor` means lower is better), so the stated directions need no extra code. The unit field of each row is changed to `%` to describe the score value. The other 11 info-only rows keep `inHealthScore: false` (Requirement 15.11). The catalog totals are 93 scored and 11 info-only rows.

**`src/metric-docs.js`.** The four entries gain ratio formulas and a `score` line, following `grahamNumber`:

- `stockIssuanceRepurchase`: `f` unchanged; `score`: `Scored as net issuance ÷ market cap × 100. Lower is better (negative = net buyback).`
- `netChangeInCash`: `score`: `Scored as net change in cash ÷ revenue × 100. Higher is better.`
- `debtRepayment`: `score`: `Scored as |repayment of debt| ÷ operating cash flow × 100. Higher is better. Not scored when operating cash flow is zero or negative.`
- `dividendsPaid`: `score`: `Scored as |dividends paid| ÷ free cash flow × 100 (dividend cover). Lower is better. Not scored when no dividend is paid or free cash flow is zero or negative.`

`inputs` and `src` gain `A:TotalRevenue`, `A:OperatingCashFlow`, `A:FreeCashFlow` or the market cap source where used. The Glossary_Page reads the formulas and directions from the catalog and `metric-docs.js`, so it needs no separate edit (Requirement 15.12).

### 1c. Per-metric scoring mode (Requirement 16)

**`data/metrics-catalog.json`.** Every scored row gains a `scoreMode` string, one of `peer`, `fixed`, `hybrid` or `info`, assigned exactly as Requirement 16.11–16.15 lists:

- `fixed` (16.11): `movingAverage50Day`, `movingAverage200Day`, `macdLine`, `profitMarginTrend`, `roeTrend`, `qualityOfEarnings`, `grahamNumber` — per-stock technical signals and metrics with an absolute distress/sustainability line.
- `hybrid` (16.12, plus `dividendsPaid` from 16.15): `returnOnEquity`, `returnOnInvestedCapital`, `operatingROIC`, `debtToEquity`, `currentRatio`, `quickRatio`, `interestCoverage`, `dividendPayoutRatio`, `revenueGrowthYoY`, `epsGrowthYoY`, `netIncomeGrowthYoY`, `ebitdaGrowthYoY`, `ocfGrowthYoY`, `fcfGrowthYoY`, `dividendsPaid`, `ocfCoverage`, `fcfCoverage`, `revenueGrowthQoQ`, `epsGrowthQoQ`, `netIncomeGrowthQoQ`, `ebitdaGrowthQoQ`, `operatingIncomeGrowthYoY`, `grossProfitGrowthYoY`, `freeCashFlowGrowthYoY`, `freeCashFlowGrowthQoQ`, `bookValueGrowthYoY`, `dividendGrowthYoY`, `averageRevenueGrowth3Year`, `averageEpsGrowth3Year`, `averageNetIncomeGrowth3Year`, `revenueCAGR5Year`, `epsCAGR5Year`, `operatingIncomeCAGR5Year`, `shareholderEquityGrowth`, `dividendYield`.
- `info` (16.13): `priceChange1Day`, `priceChange5Day`, `rsi14Day`, `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow`, `capex` — the 11 info-only rows, each also keeping `inHealthScore: false` (16.5). Amended 2026-12-02 by category-tabs: only priceChange1Day and priceChange5Day stay info (2 rows); si14Day is ixed with bands, and the other eight former info rows are peer with peerOnly: true.
- `peer` (16.14, plus `stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment` from 16.15): every other scored metric. Amended 2026-12-02 by category-tabs: reeCashFlowMargin was removed; operatingCashFlowMargin is in Cash Flow.
 Amended 2026-12-02 by category-tabs: the Requirement 16.7 duplicate-key rule no longer applies, because every key now appears once (the four YoY growth metrics sit in Growth, dividendPayoutRatio in Relative Value). The catalog has 97 rows, 95 scored and 2 info-only (16.16).
Duplicated keys (`revenueGrowthYoY`, `epsGrowthYoY`, `netIncomeGrowthYoY`, `ebitdaGrowthYoY` in Profitability and Growth; `dividendPayoutRatio` in Profitability and Relative Value) get the **same** `scoreMode` in both category entries (Requirement 16.7). The four Requirement 15 Ratio_Metrics take the modes from 16.15 (`peer` for three, `hybrid` for `dividendsPaid`); this is the only interaction between sections 1b and 1c. The catalog stays at 104 rows, 93 scored and 11 info-only (16.16).

**`src/metrics.js` `buildStockData`.** The scoring block that today reads

```js
if (!inHealthScore(def)) {
  method = 'info';
} else if (r.value != null) {
  peer = peerValues ? peerBand(sv, peerValues[def.key], higherIsBetter(def)) : null;
  if (peer) { score = peer.score; method = 'peer'; }
  else { score = round1(scoreAgainst(sv, pointsFor(def))); method = score == null ? null : 'fixed'; }
}
```

becomes a `scoreMode`-driven resolution (default `'peer'` when the field is absent — Requirement 16.1):

```js
const mode = def.scoreMode || 'peer';
if (mode === 'info' || !inHealthScore(def)) {
  method = 'info';
} else if (r.value != null) {
  const fixedScore = round1(scoreAgainst(sv, pointsFor(def)));
  if (mode === 'fixed') {
    // never consult peers (Requirement 16.3)
    score = fixedScore; method = fixedScore == null ? null : 'fixed';
  } else {
    peer = peerValues ? peerBand(sv, peerValues[def.key], higherIsBetter(def)) : null;
    if (peer) {
      if (mode === 'hybrid') {
        // worse (lower) of the two scores (Requirement 16.4)
        score = fixedScore != null ? Math.min(peer.score, fixedScore) : peer.score;
        peer.fixedScore = fixedScore;            // kept for the detail
        peer.binding = fixedScore != null && fixedScore < peer.score ? 'fixed' : 'peer';
        method = 'hybrid';
      } else {
        score = peer.score; method = 'peer';     // peer mode, unchanged (Requirement 16.2)
      }
    } else {
      // fewer than MIN_PEERS peers → fixed rule for peer and hybrid modes
      score = fixedScore; method = fixedScore == null ? null : 'fixed';
    }
  }
}
```

Notes:
- The `peer` object is still attached for the metric detail in `hybrid` mode, now carrying `fixedScore` and a `binding` flag so the UI can state when the fixed score was the lower, binding one.
- `inHealthScore(def)` already returns `false` when `inHealthScore: false`; an explicit `scoreMode: 'info'` is treated identically, so the two stay consistent (Requirement 16.5).
- The resolved `method` is now one of `peer`, `fixed`, `hybrid`, `info` or `null` (not scorable) — Requirement 16.6.

**Method counts.** `buildStockData`'s `methods` object gains a `hybrid` bucket:

```js
const methods = {
  peer: all.filter((m) => m.method === 'peer').length,
  fixed: all.filter((m) => m.method === 'fixed').length,
  hybrid: all.filter((m) => m.method === 'hybrid').length,
  info: all.filter((m) => m.method === 'info').length
};
```

Any UI count text that lists the scoring methods is extended to name the `hybrid` bucket alongside `peer` and `fixed`.

**Period scoring (Requirement 10).** `lib/capture.js` scores each period through the same `buildStockData` resolution (or the shared helper it calls), so a period's stored `method` per metric is likewise one of `peer`, `fixed`, `hybrid` or `info`, and `hybrid` metrics take the worse of the period's peer-band and fixed scores using the same calendar-period peer counts already described in section 5.

**Frontend and glossary.** `src/dashboard.js` shows each metric's Score_Mode label and a "Scored by" line in the detail; for a `hybrid` metric it states the score is the worse of the peer-band and fixed scores and, when `peer.binding === 'fixed'`, that the fixed score was the binding one (Requirement 16.8, 16.10). `glossary.html` / `src/glossary.js` describe the four Score_Modes and the hybrid "worse of the two" rule (Requirement 16.8).

### 2. `lib/peer-group.js` (new) — Peer_Group_Selector

Extracted from the sector-route logic already in `lib/api.js` (industry-name fallback for the em-dash mismatch, `MIN_PEERS` threshold):

```js
// Returns { type: 'industry'|'sector', name, list } — list is the raw sectorPeers() result,
// already excluding the subject symbol is NOT guaranteed; callers filter that themselves.
async function selectPeerGroup({ sym, region, sectorName, industry, sectorPeers, minPeers }) { ... }
```

`lib/api.js`'s `sector` route, `lib/tracked.js`, and `lib/capture.js` all call this one function (Requirement 8.4), passing in their own `sectorPeers` (same function already in `lib/api.js`, exported for reuse).

### 3. `lib/sources/yahoo-periods.js` (new)

Normalises Yahoo's fundamentals-timeseries rows (the same shape `fetchTimeseries` in `lib/api.js` already produces: `{ TypeName: { annual: [{date, value}], quarterly: [...] } }`) into Period_Records, and merges fresh captures into previously saved records.

```js
// Fiscal quarter end date -> calendar quarter key, e.g. 2025-09-28 -> "2025-Q3"
function calendarQuarterKey(isoDate) { ... }

// Builds the period key ('FY2025' or '2026-Q3') and Fiscal_Label ('FY2026 Q4') for one statement row set.
function periodKeyAndLabel({ kind /* 'annual'|'quarterly' */, date, fiscalQuarterIndex }) { ... }

// raw: { TypeName: { annual: [...], quarterly: [...] } } for one symbol, as returned by fetchTimeseries.
// Returns Period_Record[] (unscored: raw statement values + period/fiscalLabel only).
function normalisePeriods(raw) { ... }

// existing: Period_Record | null (from the Periods_Table), incoming: Period_Record (freshly built).
// Returns { record, changed } — merged record with missing fields treated as gaps (never written as 0),
// revisedAt set only when changed is true, and fields Yahoo stopped returning kept from `existing`.
function mergePeriod(existing, incoming, now) { ... }
```

### 4. `lib/tracked.js` (new)

```js
// Every watch-listed symbol plus each one's Peer_Group members (via selectPeerGroup).
async function buildTrackedList({ store, selectPeerGroup, sectorPeers, buildFull }) { ... }
```

Reads all `users` items (watchlists), unions symbols, resolves each symbol's sector/industry from `buildFull`, and calls `selectPeerGroup`. Used by `lib/capture.js` and by `npm run capture -- --list` (prints the list, captures nothing — Requirement 8.5).

### 5. `lib/capture.js` (new) — Capture_Job

```js
async function runCapture({ store, buildFull, timeBudgetMs = 4 * 60 * 1000, now = Date.now, logger = console }) { ... }
```

Steps:
1. Load `resumePoint` from the cache table (key `capture:resume`); if present, start the Tracked_List from that symbol, else build a fresh Tracked_List via `lib/tracked.js`.
2. For each symbol: `buildFull(symbol)`, `normalisePeriods(timeseries)`, for each normalised period compute metrics with `computeMetrics(pastFull, { asOf: periodEnd })` (Requirement 10.1) where `pastFull` is built from saved Period_Records up to that period plus the period-end price (Past_Input, Requirement 10.5), score with peer bands when >= 5 peers have a value for that metric in the same calendar period else fixed rule (Requirement 10.2/10.3), `mergePeriod` against the existing stored record, and `store.periods.put(...)` only if `changed` (Requirement 7.11/7.12) or the record is new.
3. On error for one symbol: log the symbol (no PII — Requirement 9.7) and continue (Requirement 9.6).
4. If `now() - start > timeBudgetMs`: save `resumePoint` = next symbol, stop (Requirement 9.2/9.3).
5. On completing the whole list: clear `resumePoint` (Requirement 9.4).
6. Always save `lastRunStatus` (key `capture:last-run`) with start, end, done count, failed count, `resumePointRemains` boolean (Requirement 9.8).

CLI entry (`scripts/capture.mjs`, invoked by `npm run capture`) parses `--list` to call only `buildTrackedList` and print it (Requirement 8.5), otherwise calls `runCapture`.

**Idempotency** (Requirement 9.5): `mergePeriod` compares every field; running capture twice on unchanged Yahoo data produces `changed: false` both times, so the stored record (including `revisedAt`) is identical after both runs.

**Period scoring reproducing live scores** (Requirement 10.6): when the newest Period's Past_Input is exactly today's `full` data truncated at today (no truncation needed — all data is already published), `computeMetrics(full, { asOf: today })` and `computeMetrics(full)` (live, no `asOf`) must agree for every flow metric now sourced from TTM quarters instead of live-mode Yahoo fields, because live mode's own preference order was changed in `src/metrics.js` change 1 above to also prefer `self` first. Both call sites therefore run the same formula; the only legitimate difference is the Analyst_Metrics which only live mode can provide (Yahoo estimates are not stored per period) — these are excluded from the equality check in `test/history-check.mjs`'s existing live-equality assertion, extended for periods.

### 6. `lib/store.js` additions

```js
// Periods table: symbol (pk) + period (sk), TTL on ttl.
periods: {
  async put(symbol, period, record) { ... },   // whole-item put; capture.js already merged
  async get(symbol, period) { ... },
  async list(symbol) { ... }                   // all periods for a symbol, ascending
}
```

`ensureTables()` gains the `periods` table spec (`symbol`/`period` keys, TTL `ttl`), alongside the existing four. Resume point and last-run status are small JSON blobs stored via the existing generic `cache` table (`put`/`get` with keys `capture:resume` and `capture:last-run`, no TTL needed beyond the default) — no new table for those (Requirement 7.8 only requires the daily snapshots table be unchanged; resume/last-run are operational state, not snapshots).

The 10-year daily price series (Requirement 11.7–11.9) is cached under `prices10y:${symbol}` in the existing cache table with the existing gzip+chunk scheme (`store.cached`), not persisted per day — satisfying 11.9 by construction since the cache table's items are keyed by symbol, not by symbol+day.

### 7. `lib/api.js` additions

```js
// GET /api/stock/:symbol/history
const history = route(async (symbol) => {
  const periods = await store.periods.list(symbol);              // [] if never captured
  const prices = await cached(`prices10y:${symbol}`, 24 * HOUR, () => fetchChart(symbol, '10y'));
  if (!periods.length && !prices) return { status: 404, body: { error: `Symbol not found: ${symbol}` } };
  return ok({ symbol, periods, priceSeries: toOHLCV(prices), note: HISTORY_BUILDUP_NOTE });
});
```

`route()`'s existing 400/404/502 mapping is reused unchanged (Requirement 11.3/11.4). The 401 for no session (Requirement 11.2/14.1) is enforced the same way every other `/api/stock/*` route already is: `lib/auth.js`'s `guard()` runs before any handler in `server.js`/`lambda/handler.js`, so `history` needs no extra auth code — only a route registration in both entry points, mirroring the existing `full`/`sector`/`events`/`snapshots` routes (Requirement 11.6: same guard, same code path, so bodies and statuses already match between Express and Lambda).

### 8. `server.js` / `lambda/handler.js`

Both already dispatch `/api/stock/:symbol/<name>` to the matching function returned by `createApi()`. Add one line each mapping `history` the same way `full`, `sector`, `events`, `snapshots` are mapped today.

### 9. `template.yaml`

Add:
- `PeriodsTable`: `AWS::DynamoDB::Table`, keys `symbol`(pk)/`period`(sk), `PAY_PER_REQUEST`, TTL on `ttl`, `SSESpecification.SSEEnabled: true` (statement data is non-public but not PII; SSE matches `SessionsTable`'s pattern).
- `CaptureFunction`: `AWS::Serverless::Function`, `CodeUri: .`, `Handler: lambda/capture-handler.handler`, env vars for all four relevant tables (`CACHE_TABLE`, `PERIODS_TABLE`, `USERS_TABLE`, `SNAPSHOT_TABLE` is not needed by capture), `Policies`: `DynamoDBCrudPolicy` on `CacheTable`, `PeriodsTable`, read-only (`DynamoDBReadPolicy`) on `UsersTable` (Requirement 13.2: only its own stage's tables, least privilege).
- `CaptureSchedule`: an `Events.Schedule` block on `CaptureFunction` with `Schedule: rate(7 days)` (weekly — Requirement 13.1).
- `CaptureFunctionLogGroup`: mirrors `ApiFunctionLogGroup`.

`scripts/check-template.mjs` gains checks (Requirement 13.7): `PeriodsTable` has keys `symbol`/`period` and TTL enabled on `ttl`; `CaptureFunction` exists with the right handler/env/policies; its schedule rule exists with a 7-day rate. These follow the existing pattern in that file (`table()`, `ttl()`, `keys()` helpers already defined there).

### 10. Frontend

- `index.html`: add a "History" tab button alongside the existing tabs.
- `src/dashboard.js`: add a `loadHistory(symbol)` that calls the new endpoint, renders one Chart.js line series per category over the saved periods (gaps for missing values via `null` data points — Chart.js already skips nulls when `spanGaps: false`), a table of the Requirement 12.2 default metrics with an add/remove picker backed by `data/metrics-catalog.json` metric names, a full Price Momentum chart from `priceSeries`, a static note (Requirement 12.6, text pulled from a constant also used in `glossary.html`), and a Retry button on error (Requirement 12.7), consistent with existing tab error handling already in `dashboard.js`.
- `glossary.html` / `src/glossary.js`: add entries for Value_Source (`self`/`yahoo-fallback`/`yahoo-estimate`), the TTM rule, honest Span labelling, and the Period/first-capture/10-year buildup note (Requirement 13.5, 13.8).
- `README.md`: document `npm run capture` (including `-- --list`) and the History tab (Requirement 13.9).
- `docs/requirements.md`: document the History_Endpoint, Periods_Table schema and the capture command (Requirement 13.6).

## Data Models

### Period_Record (one item in the Periods_Table)

```
{
  symbol: string,            // partition key, e.g. "KBANK.BK"
  period: string,            // sort key, "FY2025" or "2026-Q3"
  kind: "annual" | "quarterly",
  fiscalLabel: string,       // e.g. "FY2026 Q4"
  periodEndDate: string,     // ISO date, the statement's asOfDate
  priceAtPeriodEnd: number | null,
  statements: {              // raw values; a field Yahoo never reported for this period is absent (not 0)
    TotalRevenue?: number, NetIncome?: number, ... // same field names as TS_TYPES in lib/api.js
  },
  metrics: {                 // computeMetrics() output for this period, keyed by catalog metric key
    [metricKey]: { value: number | null, display: string, period: string, source: string, scoreValue?: number }
  },
  scores: {                  // buildStockData()-style per-metric score + method
    [metricKey]: { score: number | null, method: "peer" | "fixed" | "hybrid" | "info" }
  },
  capturedAt: string,        // ISO timestamp, set once
  revisedAt: string | null,  // ISO timestamp, set only when a later capture changes a value
  ttl: number                // epoch seconds, periodEndDate + 10 years
}
```

### Cache-table keys added

- `capture:resume` → `{ symbol: string, startedAt: string }` or absent.
- `capture:last-run` → `{ startedAt, endedAt, done: number, failed: number, resumePointRemains: boolean }`.
- `prices10y:${symbol}` → gzip-chunked Yahoo chart payload (`range=10y`), same scheme as `full2:${symbol}`.

### History_Endpoint response

```
{
  symbol: string,
  periods: Period_Record[],          // ascending by period end date; [] if never captured
  priceSeries: [{ date, open, high, low, close, volume }],  // up to 10 years, from prices10y cache
  note: string                       // buildup note (Requirement 12.6 text)
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

**Property reflection notes:** Properties 1.1/1.4 are one TTM property with two label-format assertions. Properties 4.1/4.2/4.3/4.4 describe one relative-P/E function and are combined into Property 4. Properties 5.1/5.2/5.3 (5-year cap) and 5.4 (3-year cap) are the same span rule with a different cap, so they become two properties parameterised by cap. Properties 7.4/7.11/7.12 (merge sets values and `revisedAt` on change, leaves them on no change) are one merge property stated as an iff. Property 7.2 absorbs 7.10 (fiscal label presence). Properties 9.2/9.3/9.4 (resume point set/continued/cleared) are one run-loop property. Properties 10.2/10.3 (peer vs fixed scoring threshold) are one property, already the existing `peerBand`/`scoreAgainst` selection rule applied to historical peer counts.

### Property 1: TTM is the sum of 4 consecutive quarters, with fallback labelled

For any flow item (revenue, net income, EPS, EBITDA, operating income, operating cash flow, free cash flow, or dividends paid) and any generated quarterly series, if the latest 4 quarters are chronologically consecutive, the TTM helper returns their sum and a period label naming the first and last quarter covered; otherwise it returns the latest fiscal year's value with the period label "FY, not TTM".

**Validates: Requirements 1.1, 1.4, 1.2**

### Property 2: Every metric with a value carries a Value_Source

For any full dataset accepted by `computeMetrics`, every metric result whose `value` is not null has a `source` field equal to one of `self`, `yahoo-fallback`, or `yahoo-estimate`.

**Validates: Requirements 2.4**

### Property 3: Relative P/E is the stock's P/E divided by the median of peers' valid TTM-based P/E, computed only from peers with positive TTM earnings

For any stock P/E and any generated list of peers each with a price and a TTM EPS, the peers with zero or negative TTM EPS are excluded before computing the median; if fewer than 3 peers remain with a valid P/E, the function returns no value; otherwise it returns the stock's P/E divided by the median of the remaining peers' P/E, with Value_Source `self`.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4**

### Property 4: Multi-year span never exceeds its cap and the label states the real span

For any number of available fiscal years and any cap (5 for CAGR/trend metrics, 3 for the average-growth metrics), the number of years actually used by the span helper equals the minimum of (available years − 1) and the cap, and the generated label's embedded year count equals that same number.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4**

### Property 5: Period key and fiscal label are derived consistently from the period's end date

For any statement row with a kind (`annual` or `quarterly`) and an end date, `periodKeyAndLabel` returns a period key matching `FY\d{4}` for annual rows or `\d{4}-Q[1-4]` for quarterly rows, where the year and quarter in the key are determined by the calendar quarter containing the end date (not by the fiscal quarter number), and a non-empty `fiscalLabel` string is always present alongside the key.

**Validates: Requirements 7.2, 7.9, 7.10**

### Property 6: Merge updates changed fields and sets revisedAt if and only if something changed

For any existing Period_Record and any incoming Period_Record for the same period, `mergePeriod` returns a record whose fields equal the incoming record's fields wherever they differ from the existing record's fields, and `revisedAt` is non-null after the merge if and only if at least one field actually changed; when no field changed, the returned record is deeply equal to the existing record.

**Validates: Requirements 7.4, 7.11, 7.12**

### Property 7: A capture never drops a previously stored period

For any set of previously stored Period_Records for a symbol and any new capture that returns a subset of those periods (plus possibly new ones), the set of periods stored after the capture is a superset of the periods stored before it.

**Validates: Requirements 7.5**

### Property 8: Period TTL is always exactly 10 years past the period end

For any period end date, the `ttl` written for that Period_Record equals that date plus 10 years, expressed in epoch seconds.

**Validates: Requirements 7.6**

### Property 9: A missing statement field is never stored as zero

For any normalised Period_Record built from a statement payload where a given field is absent, the resulting record does not contain that field with the value 0; the field is absent from the record.

**Validates: Requirements 7.13**

### Property 10: The Tracked_List contains every watchlisted symbol and every member of its Peer_Group

For any set of user watchlists and any peer-group resolution function, the built Tracked_List contains every symbol appearing in any watchlist and every symbol returned as a peer of each watchlisted symbol.

**Validates: Requirements 8.1**

### Property 11: A capture run sets a resume point exactly when it does not finish the list, and clears it when it does

For any ordered symbol list and any time budget, running the Capture_Job either processes the whole list and ends with no resume point, or stops partway through and ends with a resume point naming the next unprocessed symbol; starting a subsequent run with that resume point begins processing from that symbol rather than from the start of the list.

**Validates: Requirements 9.2, 9.3, 9.4**

### Property 12: A failure for one symbol does not stop the run and is reflected only in that symbol's outcome

For any symbol list and any subset of symbols whose fetch is made to fail, the Capture_Job processes every symbol in the list, the failed count in the Last_Run_Status equals the size of that subset, and every symbol outside the subset completes successfully.

**Validates: Requirements 9.6**

### Property 13: A metric is scored with peer bands when at least 5 peers have a value for it in the same period, and with the fixed rule otherwise

For any metric and any generated count of peers with a value for it in a given calendar period, the capture scoring selects method `peer` when that count is 5 or more and method `fixed` when it is fewer than 5, matching the existing `peerBand`/`scoreAgainst` selection rule used for live scoring.

**Validates: Requirements 10.2, 10.3**

### Property 14: Scoring the newest period reproduces the live dashboard's category scores

For any full dataset, scoring the newest Period through the capture path (Past_Input built from saved periods plus period-end price, `computeMetrics` with `asOf` at the period end) produces category scores equal to `buildStockData`'s live category scores for every category, excluding metrics whose Value_Source is `yahoo-estimate`.

**Validates: Requirements 10.6**

### Property 15: Size-free ratio rows are scored on numerator ÷ base × 100, unscored when the base is not positive, and rated in the stated direction

For any generated statement data and for each of `stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment` and `dividendsPaid`: the row's `value` equals the dollar amount; when the base (market cap, revenue, operating cash flow, free cash flow respectively) is positive, and for `dividendsPaid` a dividend is paid, `scoreValue` equals numerator ÷ base × 100; otherwise `scoreValue` is null, the row has no score, and its period label gives the reason. For any two valid ratios, the better ratio in the stated direction (lower for `stockIssuanceRepurchase` and `dividendsPaid`, higher for `netChangeInCash` and `debtRepayment`) never receives a lower fixed-rule score than the worse one.

**Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8**

### Property 16: Score_Mode selects the scoring rule, with hybrid taking the worse of peer and fixed

For any metric and any generated peer values and metric value: when the metric's Score_Mode is `fixed`, the resulting score equals the fixed-rule score and is identical for every set of peer values (it never depends on the peers); when the Score_Mode is `hybrid` and at least 5 peers have a value for the metric, the resulting score equals the minimum of the peer-band score and the fixed-rule score and the method is `hybrid`; and when the Score_Mode is `peer` (or absent) and fewer than 5 peers have a value, the resulting score equals the fixed-rule score with method `fixed`.

**Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.6**

## Error Handling

- **Yahoo fetch failures during `buildFull`** already map to 404 (unknown symbol) or 502 (upstream unavailable) via `lib/api.js`'s existing `fail()`/`route()` wrappers. The History_Endpoint reuses this unchanged; it additionally treats "no periods and no price data" as 404 even when Yahoo itself returns 200 with an empty series, per Requirement 11.4.
- **Capture per-symbol failures** are caught inside `runCapture`'s loop (Requirement 9.6): the symbol and error message are logged, the symbol is counted in `failed`, and the loop continues. No cookie, crumb, or email value is ever interpolated into a log line — `lib/capture.js` logs only `symbol` and `error.message`, never the raw Yahoo auth object or user records (Requirement 9.7).
- **Partial Yahoo responses for one symbol during capture** (e.g. `fetchTimeseries` succeeds but `fetchSummary` fails) do not block saving the periods that could be built from the statements that did arrive; capture only needs `timeseries`, not `summary`, so a `summary` failure does not fail the whole symbol.
- **Store unavailability** (DynamoDB Local or AWS down) surfaces the same `STORE_UNAVAILABLE` error `lib/store.js` already raises; `lib/capture.js` lets this abort the whole run (not per-symbol) since a store outage means no progress is possible, and the run's `lastRunStatus` write itself may fail silently (logged, not thrown) so a crashed run doesn't also crash on its own status write.
- **Resume point pointing at a since-removed symbol** (dropped from the Tracked_List between runs): `runCapture` skips forward to the next symbol still present in the freshly-built list, rather than failing.
- **History route with no session**: handled entirely by the existing `lib/auth.js` `guard()`, unchanged (401, Requirement 11.2/14.1).
- **Invalid symbol on the history route**: handled by the existing `validSymbol` check inside `route()`, unchanged (400, Requirement 11.3).
- **Frontend history fetch failure**: `dashboard.js`'s History tab shows the server's `error` message and a Retry button, following the same pattern already used by the other tabs (Requirement 12.7).

## Testing Strategy

**Unit and example-based tests** (new or extended files):

- `test/metrics-check.mjs` (extend): TTM fallback label text for fewer-than-4-quarters and non-consecutive-quarters cases; `source`/`yahooValue` fields present and correctly set for the 7 metrics whose Yahoo-preference order flips; the 4 Analyst_Metrics always carry `source: 'yahoo-estimate'`; span label text at the exact boundary (5 vs 6 fiscal years available, 3 vs 4 for the 3-year metrics).
- `test/metrics-check.mjs` (extend, Requirement 15): assert that the four Ratio_Metrics are `inHealthScore` in the catalog with no `infoNote`, that `computeMetrics` returns `value` = dollar amount and `scoreValue` = the ratio for a fixture, that the display text has the form `<amount> (<ratio>% of <base>)`, that the not-scorable cases (operating cash flow ≤ 0, no dividend, free cash flow ≤ 0) give a null `scoreValue` and a reason in the period label, and that the other 11 rows stay info-only. The scored and info-only totals (93 and 11) are read from the catalog, not hard-coded.
- `test/browser-check.mjs` (extend, Requirement 15.9, 15.13): counts of scored and info-only rows come from the catalog; each Ratio_Metric's detail shows both the dollar amount and the ratio.
- `test/metrics-check.mjs` (extend, Requirement 16): assert every catalog row has a `scoreMode` of `peer`, `fixed`, `hybrid` or `info`, that duplicated keys share the same mode across both categories (16.7), and that the mode assignments match the 16.11–16.15 lists; assert every scored metric resolves to a method in {`peer`, `fixed`, `hybrid`} and no `fixed`-mode metric ever uses method `peer` (16.9); assert that injecting peer values does not change the score of any `fixed`-mode metric; assert a `hybrid` metric with ≥ 5 peers records method `hybrid` with score = min(peer, fixed).
- `test/browser-check.mjs` (extend, Requirement 16.10): the Score_Mode label of each metric is shown, and a `hybrid` metric's detail states the score is the worse of the peer and fixed scores.
- `test/self-calc-audit.mjs` / `docs/metric-self-calc-audit.md` (extend): regenerate and assert the report shows Own_Value, Yahoo_Value, difference, and Value_Source per metric per audited stock, plus the per-source and per-stock counts (Requirements 6.2, 6.3, 6.4).
- `test/history-check.mjs` (extend): newest-period-equals-live-scores check extended to the Periods_Table-backed path (Property 14), in addition to its existing `buildHistory` live-equality check.
- `test/lib/yahoo-periods-check.mjs` (new): example-based structural check that a constructed Period_Record contains all required fields (Requirement 7.3).
- `test/tracked-check.mjs` (new): `npm run capture -- --list` prints the Tracked_List and calls the capture function zero times (Requirement 8.5).
- `test/capture-check.mjs` (new): one full run against fixtures writes a Period_Record for every period in the fixture data (Requirement 9.1); two runs on unchanged fixture data leave the Periods_Table in the same state after both (Requirement 9.5, integration-level restatement of Property 6); a log-hygiene scan over captured log output asserts no email, cookie, or crumb substrings appear (Requirement 9.7).
- `test/store-check.mjs` (extend): `store.periods.put/get/list` round-trip against DynamoDB Local; `ensureTables()` creates the Periods_Table with TTL enabled.
- `test/handler-check.mjs` (extend): `GET /api/stock/:symbol/history` returns identical status and body from Express and Lambda for the ok/400/401/404 scenarios (Requirement 11.6); asserts the Yahoo chart fetch for the 10-year series is requested with `range=10y` (Requirement 11.7) and is served from cache on a second call without a second Yahoo fetch (Requirement 11.8).
- `test/auth-check.mjs` (extend): the history route returns 401 with no session, consistent with every other `/api/stock/*` route (Requirement 11.2, 14.1).
- `scripts/check-template.mjs` (extend): `PeriodsTable` has keys `symbol`/`period` and TTL enabled on `ttl`; `CaptureFunction` exists with handler `lambda/capture-handler.handler`, the expected env vars, and policies scoped to `CacheTable`/`PeriodsTable`/`UsersTable` only; its EventBridge schedule has a 7-day rate (Requirement 13.7).
- `test/browser-check.mjs` / a new screenshot check (extend): History tab renders categories, the default metrics table, a metric picker, and the Price Momentum chart; a period with a missing value renders as a gap, not a zero point (Requirement 12.5); an endpoint error shows the message and a Retry button.
- `test/docs-check.mjs` / `test/check-links.mjs` (extend): `README.md`, `docs/requirements.md`, and `glossary.html` cover the new command, endpoint, table, and terms (Requirements 13.5, 13.6, 13.8, 13.9).

**Property-based tests**: use [fast-check](https://fast-check.dev/) (already idiomatic for this kind of pure-function testing in a Node/JS codebase; add as a devDependency). Each property below runs at least 100 iterations and is implemented as a single property test tagged with the property number and text.

| # | Property | Test file |
|---|---|---|
| 1 | TTM sum / fallback | `test/metrics-check.mjs` |
| 2 | Every valued metric has a Value_Source | `test/metrics-check.mjs` |
| 3 | Relative P/E from peer TTM EPS | `test/metrics-check.mjs` |
| 4 | Span never exceeds cap, label matches | `test/metrics-check.mjs` |
| 5 | Period key / fiscal label derivation | `test/lib/yahoo-periods-check.mjs` |
| 6 | Merge sets values and revisedAt iff changed | `test/lib/yahoo-periods-check.mjs` |
| 7 | Capture never drops a stored period | `test/lib/yahoo-periods-check.mjs` |
| 8 | Period TTL is period end + 10 years | `test/lib/yahoo-periods-check.mjs` |
| 9 | Missing field never stored as zero | `test/lib/yahoo-periods-check.mjs` |
| 10 | Tracked_List is a superset of watchlist + peers | `test/tracked-check.mjs` |
| 11 | Resume point set/continued/cleared correctly | `test/capture-check.mjs` |
| 12 | One symbol's failure isolated from the rest | `test/capture-check.mjs` |
| 13 | Peer vs fixed scoring threshold at 5 peers | `test/metrics-check.mjs` |
| 14 | Newest period equals live scores | `test/history-check.mjs` |
| 15 | Size-free ratio scoring and direction | `test/metrics-check.mjs` |
| 16 | Score_Mode selects rule; hybrid = worse of peer/fixed | `test/metrics-check.mjs` |

Tag format used in each test: `// Feature: quarterly-history, Property N: <property text>`.

**Why PBT is not used for the remaining acceptance criteria**: infrastructure/template checks (Requirements 7.1, 7.7, 7.8, 13.1–13.4, 13.7-as-config) are schema/config checks with no meaningful input variation — covered by `scripts/check-template.mjs` and `test/store-check.mjs` smoke checks. Catalog `scoreMode` assignment and count checks (Requirements 16.5, 16.7, 16.11–16.16) are fixed-data assertions over the catalog, covered by `test/metrics-check.mjs` example checks. UI rendering and text content (Requirements 2.2, 3.2, 4.5, 12.1–12.4, 12.6, 12.7, 16.8, 16.10) are covered by the existing browser/screenshot check pattern. Wiring and cross-entry-point parity (Requirements 10.1, 10.4, 10.5, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 14.1) are one-shot integration checks against fixtures, matching the existing `handler-check.mjs`/`auth-check.mjs` pattern — repeating them with random inputs would not find more bugs than the 1–3 example scenarios already used elsewhere in this codebase. Documentation and audit-report content (Requirements 6.1, 13.5, 13.6, 13.8, 13.9) are example-based content checks on a fixed, small set of generated files.
