# Implementation Plan

## Overview

Make the dashboard tabs follow the five Catalog categories, clean up the Catalog (97 rows, no duplicate keys), keep names and colours in the Catalog, stop re-scoring from setting `revisedAt`, mark backtest results with a Catalog_Version, and add plain explanations and a worked score example to the glossary. Test first where a check can express the rule. Test servers run on port 3100 (never stop the owner's port 3000 server); long output goes to a log under `$env:TEMP`; no AWS change and no git commit.

## Tasks

- [x] 1. Catalog clean-up
  - [x] 1.1 Update `test/metrics-check.mjs` first: totals 97 rows, 86 scored, 11 info-only (task 1.3 moves them to 95 and 2); replace check 16.7 with "every metric key appears once"; drop `fcfGrowthYoY` from the HYBRID list and `freeCashFlowMargin` from the PEER list; assert `operatingCashFlowMargin` and `qualityOfEarnings` are in `cash-flow`, the four YoY growth keys only in `growth`, `dividendPayoutRatio` only in `relative-value`, the removed keys absent, the `profitability` name is "Profitability & Balance Sheet", every category has a `color`. Update `test/self-calc-audit.mjs` to 97 rows, 86 scored, 11 info-only.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 9.2_
  - [x] 1.2 Edit `data/metrics-catalog.json` (a small Node script that parses, edits and writes with 2-space indentation, keeping the rest byte-identical): the removals, moves (set `category` to `cash-flow`), renames and a `color` per category (`price-momentum` #3b82f6, `profitability` #22c55e, `cash-flow` #eab308, `growth` #8b5cf6, `relative-value` #ec4899). Remove the `freeCashFlowMargin` and `fcfGrowthYoY` `put` lines in `src/metrics.js` and their entries in `src/metric-docs.js`. Run `metrics-check` and `self-calc-audit`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9_
  - [x] 1.3 Checks first in `test/metrics-check.mjs` for Requirement 10: the nine metrics are scored (no `inHealthScore: false`), only `priceChange1Day` and `priceChange5Day` are info; `scoreBand` gives 5 at 55, 4 at 47 and 65, 3 at 42 and 72, 2 at 35 and 78, 1 at 25 and 85; `rsi14Day` ignores injected peers; each Peer_Only metric is unscored with 4 peers and peer-scored with 5, in the stated direction; `buildHistory` category scores skip Peer_Only metrics; update the HYBRID/PEER/FIXED/INFO lists; change the totals in `metrics-check` and `test/self-calc-audit.mjs` to 97 rows, 95 scored, 2 info-only.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_
  - [x] 1.4 Implement: catalog flags (`scoreMode`, `peerOnly`, `direction`, `scoreShape`, bands; remove `inHealthScore: false` and `infoNote` for the nine), `scoreBand`, `resolveScore`, `higherIsBetter` and `categoryScores` in `src/metrics.js`, the "not scored: fewer than 5 peers" line in the dashboard metric detail, and the glossary's band and peer-only wording. Run `metrics-check`, `period-scoring-check`, `live-equality-check` and the `backtest-pit` and `backtest-engine` suites.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5_

- [x] 2. Names and colours from the Catalog, snapshot fallback
  - [x] 2.1 In `src/dashboard.js`: `HEALTH_SERIES` becomes `{ id, title, color }` in the current order (cash-flow "Cash Flow Health", price-momentum "Price Momentum", profitability "Profitability & Balance Sheet Health", growth "Growth Health", relative-value "Relative Value") with the category name read from the Catalog for the history chart, sector rank, peer table; replace `CATEGORY_COLORS` and the map in `src/charts.js` with the Catalog `color`; find the Growth and Value cards by id; change `HISTORY_DEFAULT_METRICS` and the matching `defaultIds` in `test/browser-check.mjs` to `m:fcfMargin`.
    - _Requirements: 2.1, 2.2, 2.4_
  - [x] 2.2 In `lib/api.js` `snapshots`: return a stored `Profitability` key under the current `profitability` Catalog name (a small id-to-old-names map). Add a check (in `test/handler-check.mjs` or a new block in `test/store-check.mjs` through `createApi`) that a Snapshot saved with "Profitability" comes back as "Profitability & Balance Sheet". Run `history-check`, `period-scoring-check`, `live-equality-check` and every `backtest-*` suite.
    - _Requirements: 2.3_

- [x] 3. Re-scoring is not a revision
  - [x] 3.1 Write the checks first in `test/capture-check.mjs` (and `test/lib/yahoo-periods-check.mjs` for `mergePeriod`): a change only in `scores`/`metrics`/`methods`/`valueSource` writes the record, sets `scoredAt` and keeps `revisedAt`; a change in `raw` or `price` sets `revisedAt`; a second unchanged capture writes nothing.
    - _Requirements: 3.1, 3.2, 3.3_
  - [x] 3.2 Change `mergePeriod` in `lib/sources/yahoo-periods.js` to split reported and derived sections as in the design; keep `changed` true for either. Update the glossary "Saved periods and history" Revisions bullet to say re-scoring sets `scoredAt`, not `revisedAt`.
    - _Requirements: 3.1, 3.2, 3.3_

- [x] 4. Backtest Catalog_Version
  - [x] 4.1 Checks first: `test/backtest-engine-check.mjs` (every result and `preflight` carry a 12-hex `catalogVersion` equal to the hash of the Catalog; refused results too), `test/backtest-store-check.mjs` (the summary has it), `test/backtest-cli-check.mjs` (`--list` prints it).
    - _Requirements: 4.1, 4.2_
  - [x] 4.2 Implement: `CATALOG_VERSION` in `lib/backtest/index.js` (exported, added to the result head and `preflight`), `summaryOf` in `lib/store.js`, `--list` in `scripts/backtest.mjs`, `catalogVersion` in `GET /api/backtest/runs` and `POST /api/backtest/check` responses in `lib/api.js`. Keep the engine's import guard (only `node:crypto` is new).
    - _Requirements: 4.1, 4.2, 4.4_
  - [x] 4.3 `src/backtest.js`: show "Scored with an earlier metric catalog; not comparable with runs scored today." in the Verdict section when an opened run's `catalogVersion` is missing or differs. Add the check to `test/backtest-ui-check.mjs` (a seeded run without `catalogVersion` shows the note, a current one does not). Amend `.kiro/specs/backtest/requirements.md` (out-of-scope line on catalog thresholds; Quality_Sleeve is the mean of the two category scores) and `design.md` ("What this design does not do") to record this feature's change.
    - _Requirements: 4.3, 4.5_

- [x] 5. Category tabs and the Overview summary
  - [x] 5.1 Rewrite the tab checks in `test/browser-check.mjs` first: tab order Overview, the 5 categories in Catalog order, Health, History; each `#tab-cat-<id>` has exactly one `.metric-category` whose rows equal the Catalog rows of that category; Overview has no `.metric-category` but has `#metrics-coverage` and 5 `#category-links a`; clicking a chart bar (via the chart's onClick handler) shows that tab; move every `#all-metrics-content` check (method labels, row count summed over the category tabs, mode labels, hybrid detail, legend, Relative PE row, detail links, size-free rows, collapse, screenshot) to the right Category_Tab, clicking the tab first.
    - _Requirements: 5.1, 5.2, 5.3, 6.1, 6.2, 6.3, 6.4, 9.3_
  - [x] 5.2 Implement in `index.html` (remove the Financials, Valuation and Growth buttons and panels and the All Metrics tables; keep `#metrics-coverage`, add `#category-links`), `src/dashboard.js` (generate Category_Tabs from the Catalog after it loads, fill them in `render()`, the Overview links and chart onClick, the legend collapsed on Overview) and `styles.css` (sideways-scrolling tab bar, link list). Run `browser-check` against a port-3100 server.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 6.1, 6.2, 6.3, 6.4_

- [x] 6. What a metric means and how to read it
  - [x] 6.1 Extend `test/docs-check.mjs` first: every Catalog key's Metric_Doc has non-empty `about` and `read`; none contains `http`, `www.`, a `[n]` marker or the report's chat phrases ("Of course", "I can certainly", "Hello!"); `CATEGORY_INTRO` has every category id.
    - _Requirements: 7.1, 7.2_
  - [x] 6.2 Write `about` and `read` for all 97 metrics in `src/metric-docs.js` and `CATEGORY_INTRO`, rewritten from `docs/final-report.md` Purpose and Interpretation (no links or citations) and standard definitions where the report is silent; note where the report's definition differs from the dashboard's (Debt-to-Equity, ROE, ROA and any others found).
    - _Requirements: 7.1, 7.2, 7.3, 7.6_
  - [x] 6.3 Show them: a "What it means · how to read it" column and the category introduction in `src/glossary.js`; drop the duplicate-anchor code and the "appear in two categories" summary clause; show both lines at the top of the dashboard metric detail (`metricDetail`). Add a `browser-check` assertion that a metric detail shows "What it means".
    - _Requirements: 7.4, 7.5_

- [x] 7. How scores work
  - [x] 7.1 Add the worked-example check to `test/metrics-check.mjs` first: from the real ROE thresholds compute the straight-line score for the example value, `peerBand` for the example peers, the hybrid minimum through `resolveScore`, and the example category average; store the expected numbers in the test and in the glossary text.
    - _Requirements: 8.2, 8.3_
  - [x] 7.2 Rewrite `glossary.html#scoring` with every rule of Requirement 8.1 and the worked example; align the dashboard `scoringLegend` and link it to `glossary.html#scoring`. Extend `docs-check` to find the worked example numbers and each scale in `#scoring`.
    - _Requirements: 8.1, 8.2, 8.4_

- [x] 9. Event check on the Overview
  - [x] 9.1 Checks first in `test/metrics-check.mjs`, then `eventCheck` and `eventVerdict` in `src/metrics.js`: known synthetic returns give the expected Normal_Move and multiples; fewer than 60 returns gives a reason and no multiple; Market_Adjusted_Move and the market-wide flag; Volume_Spike; every verdict branch, and a move exactly at the threshold counts as unusual.
    - _Requirements: 11.1, 11.4, 11.5, 11.6, 11.7, 11.10_
  - [x] 9.2 Panel `#event-check` in `index.html`, `src/dashboard.js` and `styles.css`: values in plain words, the news and events of the last 5 trading days from the loaded events data with links, the verdict, the threshold input saved in localStorage, the not-advice line. Add `browser-check` assertions: values and verdict shown, threshold change updates the verdict without reload, no JS errors.
    - _Requirements: 11.2, 11.3, 11.8, 11.9_

- [x] 10. Event fields in the backtest
  - [x] 10.1 Checks first (`test/backtest-pit-check.mjs`, `test/backtest-rules-check.mjs`, `test/backtest-form-check.mjs` parity cases), then: `events` on each Point_In_Time_Score in `lib/backtest/pit-score.js` from the truncated chart and index, `event:<name>` in `lib/backtest/rules.js`, the four fields in `lib/backtest/config.js` and `src/backtest-validate.js` without the 0 to 5 check, the news line in `lib/backtest/limitations.js`.
    - _Requirements: 12.1, 12.2, 12.5_
  - [x] 10.2 `src/backtest.js` "Event check" option group, help text in `src/backtest-help.js`, the fifth template in `src/backtest-templates.js` (form check expects five and validates it), `test/backtest-ui-check.mjs` (the template fills the event rule and a signal-driven trigger). Amend backtest spec Requirement 29.11 to five templates.
    - _Requirements: 12.3, 12.4, 12.5_

- [x] 11. Close price overlay on the Health Checks chart
  - [x] 11.1 Checks first in `test/metrics-check.mjs` (offline part), then `closesAt(chart, points)` in `src/metrics.js`: last close on or before each point, `null` before the first price, previous finite close when a day's close is missing, latest close for today's point, same length as the points, nulls without a chart.
    - _Requirements: 13.1, 13.7_
  - [x] 11.2 `renderHistory` in `src/dashboard.js`: the close dataset on a left axis, the "Close price" pill (click and keyboard), hidden by default, the choice in `localStorage['healthShowClose']`, the tooltip with the currency, the chart note; pill style in `styles.css`. `test/browser-check.mjs` Health tab: 6 datasets (5 scores + close), default hidden with the axis, the pill shows and saves, a redraw keeps it, a second click hides it, no zeros; reset the setting at the end.
    - _Requirements: 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8_
  - [x] 11.3 One line in `README.md` and `docs/requirements.md` (Health tab); run `metrics-check`, `docs-check` and `browser-check` against a port-3100 server and stop it.
    - _Requirements: 9.1, 9.4_

- [x] 8. Documents and final checkpoint
  - [x] 8.1 Update `README.md` (tabs, Overview, Event check, glossary, 97 metrics), `docs/requirements.md` (lines on counts, the Health series table, the tab lists, the JSON example, the category table, the duplicates note, the revision rule, Catalog_Version), the quarterly-history spec (Requirement 15.11, 16.7, 16.12, 16.13, 16.14, 16.16 and design lines 172-176 as a dated amendment), and regenerate `docs/metric-self-calc-audit.md` with `node test/self-calc-audit.mjs`.
    - _Requirements: 9.1_
  - [x] 8.2 Run every suite against a port-3100 server (`metrics`, `history`, `period-scoring`, `capture`, `store`, `handler`, `docs`, `browser`, `self-calc-audit`, `live-equality`, `events`, `auth` and every `backtest-*`), logging to `$env:TEMP`; fix failures; stop the server. Remind the owner to restart the port-3000 dev server so it loads the new Catalog.
    - _Requirements: 9.4, 9.5_

## Notes

- No data migration: Period_Records are keyed by metric key and category scores are recomputed on read; old Snapshots are renamed on read.
- Category ids never change, so backtest rules, sleeves and saved Period_Records keep working.
- Editing spec files triggers the docs-readme-sync hook, which may also touch README.md and docs/requirements.md.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["1.4"] },
    { "id": 4, "tasks": ["2.1", "3.1", "4.1", "6.1", "7.1"] },
    { "id": 5, "tasks": ["2.2", "3.2", "6.2", "9.1"] },
    { "id": 6, "tasks": ["4.2", "5.1", "10.1"] },
    { "id": 7, "tasks": ["4.3", "5.2"] },
    { "id": 8, "tasks": ["6.3", "10.2"] },
    { "id": 9, "tasks": ["7.2"] },
    { "id": 10, "tasks": ["9.2"] },
    { "id": 11, "tasks": ["8.1"] },
    { "id": 12, "tasks": ["8.2"] },
    { "id": 13, "tasks": ["11.1"] },
    { "id": 14, "tasks": ["11.2"] },
    { "id": 15, "tasks": ["11.3"] }
  ]
}
```
