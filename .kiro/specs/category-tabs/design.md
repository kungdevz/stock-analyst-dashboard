# Design Document

## Overview

The Catalog becomes the single source for categories, their names, colours and membership. The dashboard builds one tab per category from it, the Overview becomes a summary, and every display-name lookup switches to category ids or Catalog names. Saved data needs no migration; two small model changes keep history and backtests honest: `scoredAt` separates re-scoring from Yahoo revisions, and a Catalog_Version marks each backtest result.

## Architecture

```mermaid
flowchart LR
  C[data/metrics-catalog.json<br/>5 categories, 97 rows, color per category] --> D[src/dashboard.js<br/>tabs built from the catalog]
  C --> M[src/metrics.js buildStockData]
  C --> P[lib/period-scoring.js + lib/api.js periodCategoryScores]
  C --> B[lib/backtest pit-score, config<br/>+ catalogVersion]
  MD[src/metric-docs.js<br/>f, inputs, src, about, read] --> G[src/glossary.js]
  MD --> D
```

## Catalog change

| Category (id) | Rows before | Rows after | Change |
|---|---|---|---|
| Price Momentum (`price-momentum`) | 12 | 12 | none |
| Profitability & Balance Sheet (`profitability`) | 24 | 16 | drop 4 YoY growth, dividend payout, FCF margin; move OCF margin and quality of earnings out |
| Cash Flow (`cash-flow`) | 20 | 21 | add OCF margin and quality of earnings; drop `fcfGrowthYoY` |
| Growth (`growth`) | 24 | 24 | `assetGrowthRate` renamed "Total Assets Growth (QoQ)" |
| Relative Value (`relative-value`) | 24 | 24 | none |

Totals: 104 rows (99 distinct, 93 scored, 11 info) become 97 rows (97 distinct, 95 scored, 2 info). Colours move into the Catalog (`color`), taken from today's `CATEGORY_COLORS`. The Health tab keeps its own series colours and titles, keyed by category id.

Effect on scores: the Profitability, Cash Flow and health scores change; rules on the four growth metrics now use the Growth thresholds (Net Income Growth −30/−15/…/15/40 instead of −25/−10/…/10/25; Revenue Growth Poor −10 instead of −15; EPS Growth Great 25 instead of 20; EBITDA Growth Great 30 instead of 20); backtest coverage loses the double counting.

## Saved data

- **Period_Records** are keyed by metric key. Removed keys stay in old records and are ignored (every reader iterates the Catalog). Old `growth:<key>` scores are still read first by `periodCategoryScores` (`scores['<catId>:<key>'] ?? scores[key]`). The duplicate-key branches in `lib/period-scoring.js`, `lib/api.js` and `lib/backtest/pit-score.js` stay as guards.
- **Revision rule** (`lib/sources/yahoo-periods.js` `mergePeriod`): sections split into reported (`raw` plus the fields `price`, `periodEnd`, `kind`, `fiscalLabel`) and derived (`metrics`, `scores`, `methods`, `valueSource`). A change in a reported value sets `revisedAt`; a change only in derived values sets `scoredAt`. `changed` (whether to write) is true for either.
- **Snapshots** keep their stored keys. `lib/api.js` `snapshots` renames a `Profitability` key to the current Catalog name on read (an `OLD_CATEGORY_NAMES` map by id).
- **Caches** hold raw Yahoo data only; no key version changes. The dev server must be restarted to load the new Catalog.

## Backtest

- `lib/backtest/index.js` computes `CATALOG_VERSION = sha256(JSON.stringify(catalog)).slice(0, 12)` with `node:crypto` from the Catalog it already requires (the engine may not read files itself). It is added to the result head (`catalogVersion`) and to `preflight` output.
- `lib/store.js` `summaryOf` copies `catalogVersion`; `scripts/backtest.mjs --list` prints it.
- `src/backtest.js` reads the current version from the readiness check response (`POST /api/backtest/check` returns `catalogVersion`) and, before any check, from `GET /api/backtest/runs` (which returns `catalogVersion` beside `runs`), and shows the "earlier metric catalog" note in the Verdict section when it differs or is missing. Trial_Count is unchanged.
- The validator sets in `config.js` and `src/backtest-validate.js` follow the Catalog, so removed keys become "unknown field" (400) automatically.

## Dashboard

- **Tabs.** `index.html` keeps the Overview, Health and History buttons and panels; `dashboard.js` inserts the Category_Tab buttons and panels between Overview and Health after the Catalog loads (`data-tab="cat-<id>"`, `#tab-cat-<id>`, `#cat-<id>-content`). `showTab` is unchanged in shape. `render()` fills every `#cat-<id>-content` with `scoringLegend(data, false) + categoryTables([category])`.
- **Overview.** The All Metrics tables are removed. `#metrics-coverage` stays, followed by `#category-links`: one link per category ("Cash Flow · 3.4 / 5 · 15 of 17 scored →") that calls `showTab('cat-<id>')`. The category chart's `onClick` opens the clicked category's tab. The legend appears on the Overview collapsed.
- **Names and colours.** `HEALTH_SERIES` becomes a list of `{ id, title, color }`; its `category` name is read from the Catalog at render time. `CATEGORY_COLORS` and the map in `src/charts.js` are replaced by the Catalog `color`. `renderKeyCards` finds Growth and Relative Value by id.
- **Tab bar.** `.dashboard-tabs` gets `overflow-x: auto; flex-wrap: nowrap`, and the narrow-screen rule drops `flex: 1`.

## Explanations

- `src/metric-docs.js` entries gain `about` and `read`. `src/glossary.js` adds a "What it means · how to read it" column and a per-category introduction (`CATEGORY_INTRO` in `metric-docs.js`). The dashboard's `metricDetail` shows both lines first.
- Content comes from the report's Purpose and Interpretation lines, rewritten; its links, citation markers and opening chat text are never copied. Where the report disagrees with the dashboard formula, the Read_Text says so.
- **Score_Explanation.** `glossary.html#scoring` is rewritten with the rules of Requirement 8 and a worked example. Example: ROE of 18% against ROE's fixed thresholds, the straight-line score between two steps, a peer band from "better than 70% of 10 peers" = 4, hybrid = the lower of the two, then a category average of the scored metrics. `test/metrics-check.mjs` recomputes these numbers from the real thresholds, so the text cannot drift.

## Former info-only metrics

| Metric | Mode | Direction | No peers |
|---|---|---|---|
| `rsi14Day` | fixed, band shape (`scoreShape: "band"`, bands 50–60 / 45–70 / 40–75 / 30–80) | middle is best | always scored |
| `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `freeCashFlow`, `capex` | peer, `peerOnly: true` | higher is better | unscored |
| `investingCashFlow`, `financingCashFlow` | peer, `peerOnly: true` | lower is better | unscored |
| `priceChange1Day`, `priceChange5Day` | info | — | — |

- `src/metrics.js` gains `scoreBand(value, bands)` (stepped 5..1), used by `resolveScore` when `def.scoreShape === 'band'`; `SPECIAL_POINTS.rsi14Day` is replaced by the bands. `resolveScore` skips the fixed fallback when `def.peerOnly` (score `null`, method `null`, `reason: 'fewer than 5 peers'`). `higherIsBetter(def)` reads an explicit `direction` (`'higher'` or `'lower'`) when present, so the dollar thresholds no longer set the direction.
- `categoryScores` (history chart) skips `peerOnly` metrics and scores band metrics through `scoreBand`.
- These eight metrics partly repeat their size-free versions (margins, coverage, yields); the owner accepted the double count.

## Event check

```mermaid
flowchart LR
  P[daily closes + volume<br/>full.chart] --> E[eventCheck full, threshold]
  I[market index closes<br/>full.index.chart] --> E
  E --> V{max abs Move_Multiple >= threshold?}
  V -- no --> N[No unusual move]
  V -- drop --> H{health score}
  H -- ">= 3.5" --> O[possible buying opportunity]
  H -- "< 2.5" --> C[caution]
  H -- else --> K[check the news]
  V -- rise --> R[Unusual rise: check the news]
  EV[events data: news, earnings, dividends<br/>last 5 trading days] --> PANEL[Event_Check panel]
  E --> PANEL
```

- **`eventCheck(full, { threshold = 2.5, asOf })`** in `src/metrics.js`, pure: daily simple returns from the closes; Normal_Move = standard deviation of the returns over the 252 trading days before the last 5 (at least 60 returns); `move1d = r1 / σ`, `move5d = r5 / (σ·√5)`; `excess5d = r5 − index r5` in percentage points; `volumeSpike = v_last / mean(v over the previous 30)`. Returns `{ change1d, change5d, normalMove, move1d, move5d, excess5d, volumeSpike, unusual, direction, marketWide, reason? }`. The verdict needs the health score, so `eventVerdict(check, health)` is a separate small function.
- **Panel** `#event-check` on the Overview between the key cards and the category chart. News and events come from the `/events` response already loaded by `loadEvents` (filtered to dates within the last 5 trading days). The threshold input `#event-threshold` (1 to 6, step 0.5) is saved in `localStorage['eventThreshold']`.
- **Backtest.** `lib/backtest/pit-score.js` adds `events: eventCheck(truncated input)` to each Point_In_Time_Score; `lib/backtest/rules.js` reads `event:<name>` from `score.events`. `config.js` `fieldProblem` and `src/backtest-validate.js` accept `event:move1d|move5d|excess5d|volumeSpike` and treat them as value fields (no 0 to 5 check). `src/backtest.js` adds the "Event check" option group, `src/backtest-help.js` the help, `src/backtest-templates.js` the fifth template; `test/backtest-form-check.mjs` expects five templates. The backtest spec Requirement 29.11 is amended to five templates.
- News is never a backtest input (not point in time); `limitations.js` gains that line.

## Close price overlay (Health Checks)

- **`closesAt(chart, points)`** in `src/metrics.js`, pure and exported: walks the finite daily closes (`priceSeries`) and the points in time order, giving each point the last close with `t <= p.t`; `null` before the first price or without a chart.
- **`renderHistory(points, data)`** in `src/dashboard.js`: a sixth dataset after the five score lines (index 5, `isClose: true`, label `Close (<currency>)`, `yAxisID: 'y1'`, grey `#8b949e`, `spanGaps: false`, `hidden` from the saved choice). Scale `y1` is on the left with `display` following the same choice; scale `y` (0 to 5, right) is unchanged. The score pills keep toggling datasets 0 to 4 by index.
- **Pill** `.legend-pill.legend-pill-close` (`role="button"`, `tabindex="0"`, `aria-pressed`), `off` class when hidden; a click or Enter/Space toggles dataset 5 and `scales.y1.display`, writes `localStorage['healthShowClose']` (`'1'`/`'0'`) and calls `update()`. `renderHistory` reads the value on every draw, so a new stock or a reload keeps the choice. `this.lastHistoryPoints` keeps the last points so the chart can be redrawn without refetching.
- **Data**: the daily closes already loaded in `full.chart` (5 years); no API or Yahoo change.

## Components and Interfaces

| Component | Change | Interface |
|---|---|---|
| `data/metrics-catalog.json` | rows moved and removed, names, `color` per category | `{ categories: [{ id, name, color, description, metrics: [...] }] }` |
| `src/metrics.js` | drop two `put` lines | `computeMetrics`, `buildStockData` unchanged |
| `src/metric-docs.js` | `about`, `read` per entry; `CATEGORY_INTRO` | `getMetricDoc(key) -> { f, inputs, src, score?, about, read }` |
| `src/dashboard.js` | Category_Tabs, Overview summary, names and colours from the Catalog | `showTab('cat-<id>')`, `render(data)` |
| `src/glossary.js`, `glossary.html` | new column, intros, `#scoring` rewrite | anchors `#<metricKey>`, `#cat-<id>`, `#scoring` |
| `lib/sources/yahoo-periods.js` | `mergePeriod` reported vs derived | `mergePeriod(existing, incoming, now) -> { record, changed }` |
| `lib/api.js` | snapshot name fallback; `catalogVersion` in backtest list and check responses | `GET /api/stock/:symbol/snapshots`, `GET /api/backtest/runs`, `POST /api/backtest/check` |
| `lib/backtest/index.js`, `lib/store.js`, `scripts/backtest.mjs`, `src/backtest.js` | Catalog_Version | `CATALOG_VERSION`, result `catalogVersion`, summary `catalogVersion` |

## Data Models

- **Period_Record**: unchanged shape plus optional `scoredAt` (ISO time of the last derived-only change). `revisedAt` now changes only with reported values.
- **Backtest result**: adds `catalogVersion` (12 hex characters) to the head; `schema` stays 1 and a missing `catalogVersion` means "earlier catalog".
- **Backtest summary**: adds `catalogVersion`.
- **Snapshot**: unchanged in storage; the API renames `Profitability` to the current name on read.
- **Metric_Doc**: adds `about` and `read` (strings).

## Correctness Properties

### Property 1: Every metric key appears once

Every Catalog metric key appears in exactly one category, so no metric counts toward two category averages.

**Validates: Requirements 1.8**

### Property 2: Re-scoring keeps revisedAt

For any `mergePeriod(existing, incoming)` where `incoming` differs from `existing` only in derived sections (`metrics`, `scores`, `methods`, `valueSource`), `record.revisedAt === existing.revisedAt` and `record.scoredAt` is set.

**Validates: Requirements 3.1, 3.2**

### Property 3: The Catalog_Version follows the Catalog

`CATALOG_VERSION` is equal for identical Catalog content and changes when any category or metric definition changes.

**Validates: Requirements 4.1**

### Property 4: A Category_Tab shows exactly its category

For every Category_Tab, the set of rendered metric keys equals the Catalog keys of that category.

**Validates: Requirements 5.3**
## Error Handling

- The Catalog fails to load: the dashboard shows the existing load error; no Category_Tab is created.
- A saved backtest rule names a removed key: validation returns 400 "unknown field" next to the rule, as today.
- An opened run has no `catalogVersion`: the earlier-catalog note is shown; nothing fails.
- An old Snapshot has only `Profitability`: it is returned under the new name; a Snapshot with both keys keeps the new one.
## Testing strategy

- `metrics-check`: 97/95/2, unique keys, moved metrics in their new categories, removed keys gone, mode lists updated, the worked example.
- `self-calc-audit`: 97/95/2; regenerate `docs/metric-self-calc-audit.md`.
- `capture-check`: a score-only change sets `scoredAt` and leaves `revisedAt`; a raw change sets `revisedAt`; a second unchanged capture writes nothing.
- `store-check` or `handler-check`: an old "Profitability" Snapshot is returned under the new name.
- `backtest-engine-check`, `backtest-store-check`, `backtest-cli-check`, `backtest-ui-check`: `catalogVersion` present, in the summary and `--list`, and the earlier-catalog note.
- `browser-check`: tab order, one table per Category_Tab with the Catalog row count, Overview without tables but with the summary and 5 links, chart bar opens its tab, metric detail shows "What it means", all former `#all-metrics-content` checks moved to the Category_Tabs, History default rows.
- `metrics-check`: `eventCheck` on synthetic prices: known σ and returns give the expected multiples; fewer than 60 returns gives a reason; market-wide flag; `eventVerdict` for each verdict branch and threshold edge (exactly at the threshold counts as unusual).
- `backtest-pit-check`, `backtest-rules-check`, `backtest-form-check`: event fields are point in time (a later price spike cannot change an earlier date's value), rules on them evaluate, validation parity and five templates.
- `browser-check`: `#event-check` shows the values, a verdict and a threshold input; changing the threshold changes the verdict without a reload.
- `metrics-check`: `closesAt` gives the last close on or before each point, `null` before the first price, the previous finite close when a day's close is missing, the latest close for today's point, one value per point, and nulls without a chart.
- `browser-check` (Health tab): 5 score lines plus the close line; hidden by default with the left axis; the pill shows both and stores `'1'`; a redraw keeps the choice; a second click hides both and stores `'0'`; one close per point, no zeros.
- `docs-check`: every Catalog key has `about` and `read`, no URL, no `[n]`, no chat text; `#scoring` holds the worked example and each scale.
- Regression: every other suite, including `live-equality` and all `backtest-*`.

## What this design does not do

- No data migration, no change to stored Period_Records or Snapshots.
- No change to score formulas other than category membership and the removed twins.
- No AWS deploy; `template.yaml` and `lambda/` are unchanged (the Lambdas bundle the Catalog, so a later deploy must ship frontend and Lambdas together).
