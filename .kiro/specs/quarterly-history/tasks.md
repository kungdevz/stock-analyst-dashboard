# Implementation Plan: Quarterly History

## Overview

The work runs in this order: self-calculation first (TTM, own value before Yahoo value, shared Peer_Group_Selector, relative P/E, honest spans, size-free ratios for four Cash Flow rows, per-metric Score_Mode, then the audit so it reflects the final methods), then the Periods_Table and store methods, the Yahoo period normaliser and merge, the Tracked_List, the Capture_Job, period scoring, the History_Endpoint, the History tab, and finally the schedule, template checks, glossary and docs. Implementation language is JavaScript (ES modules, Node), matching the design. Tests are `node test/*.mjs` scripts. Property tests use fast-check (add it as a devDependency in task 1.2). Everything runs locally against DynamoDB Local and the AWS Emulator in Podman. No task deploys, creates, changes or deletes AWS resources.

## Tasks

- [x] 1. Self-calculation first (no new table)
  - [x] 1.1 Add the TTM helper to `src/metrics.js`
    - Add `isConsecutive` and `ttm(ts, name, ...)` as in the design. It sums the last 4 consecutive quarters and labels them "TTM <first>..<last>". With fewer than 4 consecutive quarters it uses the latest fiscal year and labels it "FY, not TTM".
    - Use `ttm` for revenue, net income, EPS, EBITDA, operating income, operating cash flow, free cash flow and dividends paid. Balance-sheet items use the latest quarter, falling back to the fiscal year.
    - _Requirements: 1.1, 1.2, 1.3, 1.4_

  - [x] 1.2 Write property test for the TTM helper
    - Add `fast-check` to `devDependencies` in `package.json`.
    - In `test/metrics-check.mjs`, add example tests for the "FY, not TTM" label and the non-consecutive-quarters case.
    - **Property 1: TTM is the sum of 4 consecutive quarters, with fallback labelled**
    - **Validates: Requirements 1.1, 1.2, 1.4**

  - [x] 1.3 Return own value first, with `source` and `yahooValue`
    - Extend `put()` in `src/metrics.js` with `source` (default `self`) and optional `yahooValue`.
    - For `peRatioTTM`, `psRatioTTM`, `pbRatio`, `evToEbitda`, `evToRevenue`, `priceToOperatingCashFlow` and `dividendPayoutRatio`, put the self-calculated value first and pass the Yahoo value as `yahooValue`. When no self value exists and a Yahoo value does, return it with `source: 'yahoo-fallback'` and the label "Yahoo value".
    - Return `source: 'yahoo-estimate'` for `peRatioForward`, `peRatioNTM`, `pegRatio` and `pegRatio5Year`.
    - Show `yahooValue` next to the own value in the metric detail in `src/dashboard.js`. Label the four analyst metrics "Yahoo analyst estimate".
    - Keep all formulas in `src/metrics.js`, with none in `lib/api.js` or the frontend.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2_

  - [x] 1.4 Write property test for Value_Source
    - In `test/metrics-check.mjs`, add example tests that the 7 flipped metrics carry `yahooValue` and that the 4 analyst metrics are always `yahoo-estimate`.
    - **Property 2: Every metric with a value carries a Value_Source**
    - **Validates: Requirements 2.4**

  - [x] 1.5 Extract the Peer_Group_Selector into `lib/peer-group.js`
    - Move the industry-or-sector choice (em-dash industry-name fallback and `MIN_PEERS` threshold) out of the sector route in `lib/api.js` into `selectPeerGroup(...)`. Export `sectorPeers` from `lib/api.js` for reuse.
    - The sector route calls the new function. Its responses do not change.
    - _Requirements: 8.4_

  - [x] 1.6 Calculate Relative P/E vs sector from peers' TTM EPS
    - In `src/metrics.js`, add a pure function taking the stock's P/E and `[{ symbol, price, ttmEps }]`. It excludes peers with zero or negative TTM EPS. It returns no value, with the reason in the period label, when fewer than 3 valid peers remain. Otherwise it returns the stock's P/E divided by the peers' median P/E with `source: 'self'`.
    - In the sector route of `lib/api.js`, fetch peer prices and TTM EPS using `selectPeerGroup`, and pass them in. Add no formula to `lib/api.js`.
    - In `src/dashboard.js`, list each peer's symbol and P/E in the Relative P/E metric detail.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5_

  - [x] 1.7 Write property test for Relative P/E
    - **Property 3: Relative P/E is the stock's P/E divided by the median of peers' valid TTM-based P/E**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4**

  - [x] 1.8 Add honest spans for multi-year metrics
    - Add `spanLabel` to `src/metrics.js` and use the real number of fiscal years for `revenueCAGR5Year`, `epsCAGR5Year`, `operatingIncomeCAGR5Year`, `profitMarginTrend` and `roeTrend`, capped at 5 years. Use the same rule for `averageRevenueGrowth3Year`, `averageEpsGrowth3Year` and `averageNetIncomeGrowth3Year`, capped at 3 years.
    - With fewer than 6 fiscal years, set the metric name suffix and period label to the real span, for example "CAGR, 3 years: FY2022–FY2025". With 6 fiscal years, label it 5-year.
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

  - [x] 1.9 Write property test for spans
    - Add boundary examples: 5 versus 6 fiscal years, and 3 versus 4 for the 3-year metrics.
    - **Property 4: Multi-year span never exceeds its cap and the label states the real span**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4**

  - [x] 1.10 Score four Cash Flow rows in the catalog
    - In `data/metrics-catalog.json`, for `stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment` and `dividendsPaid`: set `inHealthScore` to `true`, delete `infoNote`, set `thresholdSource` to "Dashboard choice, no external source.", set the unit to `%`, and set `ratingLabels` to the Fixed_Rule thresholds (Poor..Great) from Requirement 15: `5, 2, 0, -1, -3`; `-10, -3, 0, 3, 10`; `0, 5, 10, 20, 30`; `120, 100, 80, 60, 40` respectively.
    - Keep the row keys. Leave `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow`, `capex`, `epsBasic`, `epsDiluted`, `priceChange1Day`, `priceChange5Day`, `volumeChange` and `rsi14Day` info-only. The catalog then has 93 scored and 11 info-only rows.
    - _Requirements: 15.1, 15.8, 15.11, 15.13_

  - [x] 1.11 Calculate the size-free ratios in `src/metrics.js`
    - Add the `ratioRow` helper from design Component 1b and use it for the four rows. `value` stays the dollar amount and `scoreValue` is the ratio. Use the `ttm()` values from task 1.1 for flow items.
    - `stockIssuanceRepurchase`: (issuance + repurchase) ÷ market cap × 100, lower is better. `netChangeInCash`: net change in cash ÷ revenue × 100, higher is better. `debtRepayment`: |repayment of debt| ÷ operating cash flow × 100, higher is better. `dividendsPaid`: |dividends paid| ÷ free cash flow × 100, lower is better.
    - Set `display` to `<amount> (<ratio>% of <base>)`. When the base is not usable, keep the dollar amount, leave `scoreValue` null and put the reason in the period label: "Market cap not available", "Revenue not positive", "Operating cash flow not positive", or "No dividend paid, or free cash flow not positive".
    - Make sure peer bands, the Fixed_Rule and the Capture_Job path (`computeMetrics` with `asOf`) read `scoreValue` for these rows, as they do for `grahamNumber`.
    - _Requirements: 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8, 15.9, 15.10_

  - [x] 1.12 Update the formula and score text in `src/metric-docs.js`
    - For the four rows, add a `score` line with the formula and direction as in design Component 1b, and add the inputs and sources the ratio uses (`A:TotalRevenue`, `A:OperatingCashFlow`, `A:FreeCashFlow`, market cap).
    - The Glossary_Page reads these entries, so it needs no separate edit.
    - _Requirements: 15.12_

  - [x] 1.13 Update `test/metrics-check.mjs` for the four scored rows
    - Check that the four rows are `inHealthScore` in the catalog with no `infoNote`, and that the other 11 rows stay info-only.
    - With a fixture, check that `value` is the dollar amount and `scoreValue` is the ratio, that `display` has the form `<amount> (<ratio>% of <base>)`, and that the not-scorable cases (operating cash flow ≤ 0, no dividend, free cash flow ≤ 0, no market cap, revenue ≤ 0) give a null `scoreValue` and a reason in the period label.
    - Read the scored and info-only totals (93 and 11) from the catalog, not hard-coded numbers.
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.9, 15.11, 15.13_

  - [x] 1.14 Update `test/browser-check.mjs` for the new counts and detail
    - Take the scored and info-only counts from the catalog (93 and 11).
    - Check that the metric detail of each of the four rows shows both the dollar amount and the ratio. If the detail in `src/dashboard.js` does not already show the full `display` text, change it to show it.
    - _Requirements: 15.9, 15.13_

  - [x] 1.15 Write property test for the size-free ratios
    - In `test/metrics-check.mjs`, generate statement data and check each of the four rows: `value` is the dollar amount, `scoreValue` is numerator ÷ base × 100 when the base is usable and null with a reason otherwise, and the better ratio in the stated direction never gets a lower fixed-rule score than the worse one.
    - **Property 15: Size-free ratio rows are scored on numerator ÷ base × 100, unscored when the base is not positive, and rated in the stated direction**
    - **Validates: Requirements 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8**

  - [x] 1.16 Add `scoreMode` to every catalog entry
    - In `data/metrics-catalog.json`, add a `scoreMode` field to every row. Set `fixed` for `movingAverage50Day`, `movingAverage200Day`, `macdLine`, `profitMarginTrend`, `roeTrend`, `qualityOfEarnings` and `grahamNumber`. Set `hybrid` for the 16.12 list plus `dividendsPaid`. Set `info` for the 11 info-only rows (`priceChange1Day`, `priceChange5Day`, `rsi14Day`, `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow`, `capex`). Set `peer` for every other scored row, including `stockIssuanceRepurchase`, `netChangeInCash` and `debtRepayment`.
    - Give each duplicated key (`revenueGrowthYoY`, `epsGrowthYoY`, `netIncomeGrowthYoY`, `ebitdaGrowthYoY`, `dividendPayoutRatio`) the same `scoreMode` in both category entries. Keep the catalog at 104 rows (93 scored, 11 info-only).
    - _Requirements: 16.1, 16.5, 16.7, 16.11, 16.12, 16.13, 16.14, 16.15, 16.16_

  - [x] 1.17 Apply the Score_Mode in `buildStockData`
    - In `src/metrics.js`, read `def.scoreMode` (default `peer` when absent) and resolve the score as in design Component 1c. `fixed`: always the fixed-rule thresholds, never peers. `peer`: peer band when at least 5 peers have a value, else the fixed rule. `hybrid`: `min(peerScore, fixedScore)` when at least 5 peers have a value with method `hybrid`, else the fixed rule. `info`: not scored.
    - Add a `hybrid` bucket to the `methods` count. Keep the `peer` object in `hybrid` mode and attach `fixedScore` and a `binding` flag (`fixed` when the fixed score is the lower, binding one) for the metric detail. The resolved method is one of `peer`, `fixed`, `hybrid`, `info` or `null`.
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.5, 16.6_

  - [x] 1.18 Show the Score_Mode in the dashboard and glossary
    - In `src/dashboard.js`, show each metric's Score_Mode label and a "Scored by" line in the detail. For a `hybrid` metric, state the score is the worse of the peer-band and fixed scores, and when `peer.binding === 'fixed'` say the fixed score was the binding one. Name the `hybrid` bucket alongside `peer` and `fixed` in any scoring-method count text.
    - In `glossary.html` and `src/glossary.js`, describe the four Score_Modes and the hybrid "worse of the two" rule.
    - _Requirements: 16.8, 16.10_

  - [x] 1.19 Update `test/metrics-check.mjs` and `test/browser-check.mjs` for Score_Mode
    - In `test/metrics-check.mjs`, assert every row has a `scoreMode` of `peer`, `fixed`, `hybrid` or `info`, that duplicated keys share the same mode across both categories, and that the mode assignments match the 16.11–16.15 lists. Assert every scored metric resolves to method `peer`, `fixed` or `hybrid`, that no `fixed`-mode metric ever uses method `peer`, that injecting peer values does not change a `fixed`-mode metric's score, and that a `hybrid` metric with at least 5 peers records method `hybrid` with score `min(peer, fixed)`.
    - In `test/browser-check.mjs`, check that each metric's Score_Mode label is shown and that a `hybrid` metric's detail states the score is the worse of the peer and fixed scores.
    - _Requirements: 16.7, 16.8, 16.9, 16.10, 16.16_

  - [x] 1.20 Write property test for Score_Mode
    - In `test/metrics-check.mjs`, generate peer values and a metric value and check: a `fixed`-mode metric's score is the fixed-rule score and never depends on the peers; a `hybrid`-mode metric with at least 5 peers scores `min(peer, fixed)` with method `hybrid`; a `peer`-mode (or absent) metric with fewer than 5 peers scores the fixed rule with method `fixed`.
    - **Property 16: Score_Mode selects the scoring rule, with hybrid taking the worse of peer and fixed**
    - **Validates: Requirements 16.1, 16.2, 16.3, 16.4, 16.6**

  - [x] 1.21 Regenerate the self-calculation audit
    - Update `test/self-calc-audit.mjs` so `docs/metric-self-calc-audit.md` covers the current catalog of 104 rows (93 scored, 11 info-only), reflecting the final scoring methods (`peer`, `fixed`, `hybrid`, `info`) from task 1.17. For each metric and audited stock it shows Own_Value, Yahoo_Value, difference and Value_Source. It also lists metric counts per Value_Source and per audited stock.
    - Run it and commit the regenerated report.
    - _Requirements: 6.1, 6.2, 6.3, 6.4_

- [x] 2. Checkpoint - self-calculation complete
  - Run `test/store-check.mjs`, `test/handler-check.mjs`, `test/events-check.mjs`, `test/e2e-check.mjs`, `test/docs-check.mjs`, `test/metrics-check.mjs`, `test/history-check.mjs`, `test/browser-check.mjs`, `test/auth-check.mjs`, `test/auth-ui-check.mjs` and `test/seed-auth-check.mjs`. Then run `npm run check:template` and `sam validate --lint`.
  - This run includes the updated `test/metrics-check.mjs` (four rows scored, other 11 info-only, totals 93 and 11; every scored metric resolves to method `peer`/`fixed`/`hybrid`, `fixed`-mode metrics unaffected by peers, `hybrid` equals the worse of the two) and `test/browser-check.mjs` (counts from the catalog, detail shows amount and ratio, Score_Mode label shown).
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 14.2, 14.3, 15.13, 16.9, 16.10_

- [x] 3. Periods table and store methods
  - [x] 3.1 Write the store tests first
    - In `test/store-check.mjs`, add checks that `ensureTables()` creates the Periods_Table with keys `symbol`/`period` and TTL on `ttl`. Add `store.periods.put/get/list` round-trip checks against DynamoDB Local (list is ascending). Add a check that the snapshots table is unchanged.
    - _Requirements: 7.1, 7.2, 7.8_

  - [x] 3.2 Implement the Periods_Table and store methods
    - In `lib/store.js`, add the `periods` table spec to `ensureTables()` and implement `store.periods.put`, `get` and `list`. Reuse the generic cache for the `capture:resume` and `capture:last-run` JSON blobs.
    - In `template.yaml`, add `PeriodsTable` named `stock-dashboard-${Stage}-periods` (keys `symbol`/`period`, PAY_PER_REQUEST, TTL on `ttl`, SSE enabled).
    - _Requirements: 7.1, 7.7, 7.8_

- [x] 4. Yahoo period normaliser and merge
  - [x] 4.1 Create `lib/sources/yahoo-periods.js`
    - Implement `calendarQuarterKey`, `periodKeyAndLabel`, `normalisePeriods` and `mergePeriod`, plus a helper that sets `ttl` to the period end plus 10 years in epoch seconds.
    - Key non-December fiscal quarters by the Calendar_Quarter containing the quarter end (for example September 2025 is `2025-Q3`). Keep the Fiscal_Label. Treat a field Yahoo does not report as missing, never zero.
    - `mergePeriod` replaces changed values with Yahoo's latest and sets `revisedAt` only when something changed. It leaves equal values untouched and keeps periods Yahoo no longer returns.
    - A Period_Record holds raw statement values, price at period end, metrics, scores, method of each score, Value_Source, `capturedAt` and `revisedAt`.
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.6, 7.9, 7.10, 7.11, 7.12, 7.13_

  - [x] 4.2 Write property test for period keys
    - Create `test/lib/yahoo-periods-check.mjs` with a structural check of all required Period_Record fields.
    - **Property 5: Period key and fiscal label are derived consistently from the period's end date**
    - **Validates: Requirements 7.2, 7.9, 7.10**

  - [x] 4.3 Write property test for merge
    - **Property 6: Merge updates changed fields and sets revisedAt if and only if something changed**
    - **Validates: Requirements 7.4, 7.11, 7.12**

  - [x] 4.7 Read merged saved periods in TTM and multi-year metrics
    - In `lib/api.js`, merge saved Period_Records from `store.periods.list(symbol)` into the Yahoo timeseries before `computeMetrics`. A saved period Yahoo no longer returns still feeds the TTM helper and the span calculations. When no periods are saved, behaviour is unchanged.
    - _Requirements: 1.1, 5.1, 5.3, 7.5_

  - [x] 4.4 Write property test for kept periods
    - **Property 7: A capture never drops a previously stored period**
    - **Validates: Requirements 7.5**

  - [x] 4.8 Write unit test for merged-period metrics
    - In `test/metrics-check.mjs`, check that a TTM and a 6-fiscal-year span calculate from merged saved plus Yahoo periods, and that 6 fiscal years give a 5-year label.
    - _Requirements: 1.1, 5.3_

  - [x] 4.5 Write property test for TTL
    - **Property 8: Period TTL is always exactly 10 years past the period end**
    - **Validates: Requirements 7.6**

  - [x] 4.6 Write property test for gaps
    - **Property 9: A missing statement field is never stored as zero**
    - **Validates: Requirements 7.13**

- [x] 5. Tracked list
  - [x] 5.1 Create `lib/tracked.js`
    - Implement `buildTrackedList({ store, selectPeerGroup, sectorPeers, buildFull })`. It reads every user's watchlist, takes the union of symbols, adds each symbol's Peer_Group through `selectPeerGroup`, and removes duplicates.
    - _Requirements: 8.1, 8.2, 8.3, 8.4_

  - [x] 5.2 Add the `--list` command
    - Create `scripts/capture.mjs` handling `--list`, which prints the Tracked_List and captures nothing. Add the `capture` script to `package.json`.
    - _Requirements: 8.5_

  - [x] 5.3 Write property test for the Tracked_List
    - Create `test/tracked-check.mjs`.
    - **Property 10: The Tracked_List contains every watchlisted symbol and every member of its Peer_Group**
    - **Validates: Requirements 8.1**

  - [x] 5.4 Write example test for `--list`
    - In `test/tracked-check.mjs`, check that `npm run capture -- --list` prints the list and writes nothing to the Periods_Table. Check that a symbol added to a watchlist appears in the next list.
    - _Requirements: 8.3, 8.5_

- [x] 6. Capture job
  - [x] 6.1 Create `lib/capture.js` with the per-symbol loop
    - Implement `runCapture({ store, buildFull, timeBudgetMs, now, logger })`. For each symbol, fetch the timeseries, call `normalisePeriods`, call `mergePeriod` against the stored record, and write only new or changed records.
    - Catch a failure for one symbol, log only the symbol and `error.message`, count it as failed and continue. Write no email addresses, cookies or crumbs to logs. Let a store outage abort the run.
    - _Requirements: 9.1, 9.5, 9.6, 9.7_

  - [x] 6.2 Add time budget, resume point and last-run status
    - Stop starting new symbols when the budget is used and save `capture:resume`. Continue from a saved resume point, and skip forward if that symbol has left the list. Clear the resume point when the list completes.
    - Always save `capture:last-run` with start, end, symbols done, symbols failed and `resumePointRemains`. A failed status write is logged, not thrown.
    - _Requirements: 9.2, 9.3, 9.4, 9.8_

  - [x] 6.3 Wire `npm run capture`
    - In `scripts/capture.mjs`, call `runCapture` against DynamoDB Local when `--list` is absent.
    - _Requirements: 9.1, 14.2_

  - [x] 6.4 Write property test for resume
    - Create `test/capture-check.mjs` using fixture data.
    - **Property 11: A capture run sets a resume point exactly when it does not finish the list, and clears it when it does**
    - **Validates: Requirements 9.2, 9.3, 9.4**

  - [x] 6.5 Write property test for failure isolation
    - **Property 12: A failure for one symbol does not stop the run and is reflected only in that symbol's outcome**
    - **Validates: Requirements 9.6**

  - [x] 6.6 Write example tests for the capture run
    - In `test/capture-check.mjs`, check that a full run writes every fixture period, that a second run on unchanged data leaves the Periods_Table identical including `revisedAt`, that the last-run status is saved, and that log output has no email, cookie or crumb text.
    - _Requirements: 9.1, 9.5, 9.7, 9.8_

- [x] 7. Period scoring from past-dated input
  - [x] 7.1 Build the Past_Input for a period
    - Create `lib/period-scoring.js` with a function that builds Past_Input from the saved Period_Records up to that period plus the price at the period end.
    - _Requirements: 10.5_

  - [x] 7.2 Score each period and wire it into the capture job
    - Call `computeMetrics(pastInput, { asOf: periodEnd })` for each period. Score a metric with peer bands when at least 5 peers have a value in the same calendar period (method `peer`), otherwise with the fixed rule (method `fixed`). Record method `info` for metrics outside the health score.
    - Store metrics, scores, methods and Value_Source in the Period_Record from `lib/capture.js`.
    - _Requirements: 7.3, 10.1, 10.2, 10.3, 10.4_

  - [x] 7.3 Write property test for the scoring method
    - Create `test/period-scoring-check.mjs`.
    - **Property 13: A metric is scored with peer bands when at least 5 peers have a value for it in the same period, and with the fixed rule otherwise**
    - **Validates: Requirements 10.2, 10.3**

  - [x] 7.4 Check that the newest period equals the live dashboard
    - In `test/history-check.mjs`, extend the live-equality check to the capture path. Category scores for the newest Period must equal `buildStockData`'s scores, excluding `yahoo-estimate` metrics.
    - _Requirements: 10.6_

  - [x] 7.5 Write property test for live equality
    - **Property 14: Scoring the newest period reproduces the live dashboard's category scores**
    - **Validates: Requirements 10.6**

- [x] 8. Checkpoint - capture and scoring complete
  - Run `test/store-check.mjs`, `test/handler-check.mjs`, `test/events-check.mjs`, `test/e2e-check.mjs`, `test/docs-check.mjs`, `test/metrics-check.mjs`, `test/history-check.mjs`, `test/browser-check.mjs`, `test/auth-check.mjs`, `test/auth-ui-check.mjs`, `test/seed-auth-check.mjs`, `test/tracked-check.mjs`, `test/capture-check.mjs` and `test/period-scoring-check.mjs`. Then run `npm run check:template` and `sam validate --lint`.
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 14.2, 14.3_

- [x] 9. History endpoint
  - [x] 9.1 Add the history handler to `lib/api.js`
    - Implement `GET /api/stock/:symbol/history`. Return saved Period_Records, category scores per Period and the Price Momentum series computed from 10 years of daily open, high, low, close and volume.
    - Fetch Yahoo's chart API with `range=10y` and cache the series in the Cache_Table under `prices10y:${symbol}`. Store no per-day rows in any table.
    - Return 400 for an invalid symbol, and 404 when the symbol is unknown to Yahoo and has no saved periods. For a symbol outside the Tracked_List, return the prices and any saved periods.
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.7, 11.8, 11.9_

  - [x] 9.2 Register the route in Express and Lambda
    - Register `history` in `server.js` and `lambda/handler.js` behind the existing session guard so both return the same bodies and status codes, including 401 without a session.
    - _Requirements: 11.2, 11.6, 14.1_

  - [x] 9.3 Write endpoint tests
    - In `test/handler-check.mjs`, check 200, 400, 404 and Express/Lambda parity, that the chart request uses `range=10y`, and that a second call is served from the cache. In `test/auth-check.mjs`, check 401 without a session.
    - _Requirements: 11.2, 11.3, 11.4, 11.6, 11.7, 11.8, 14.1_

- [x] 10. History tab
  - [x] 10.1 Add the History tab
    - Add the tab button in `index.html`. In `src/dashboard.js`, add `loadHistory(symbol)` with one line per metric category over the saved Periods, a table of the default metrics (health score, revenue, net income, EPS, net margin, ROE, free cash flow margin, debt-to-equity, P/E, dividend yield), and a picker to add or remove metrics using names from `data/metrics-catalog.json`.
    - Show Price Momentum over the full 10 years. Show a gap and not zero where a Period has no value. Show the note that statement history builds up from the first capture. On an endpoint error, show the message and a Retry button.
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [x] 10.2 Write the Chrome test
    - In `test/browser-check.mjs`, check the categories, default table, picker, 10-year Price Momentum chart, a gap for a missing value, the note, and the error message with Retry. Save a screenshot.
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

- [x] 11. Schedule, template, glossary and docs
  - [x] 11.1 Create the capture Lambda handler
    - Create `lambda/capture-handler.js`, which calls `runCapture` with the Lambda time budget. Nothing is deployed.
    - _Requirements: 9.2, 13.1, 13.3_

  - [x] 11.2 Add `CaptureFunction` and its schedule to `template.yaml`
    - Add `CaptureFunction` with handler `lambda/capture-handler.handler`, environment variables for the cache, periods and users tables, an `Events.Schedule` of `rate(7 days)`, and a log group like `ApiFunctionLogGroup`. Give it `DynamoDBCrudPolicy` on its own stage's `CacheTable` and `PeriodsTable` and `DynamoDBReadPolicy` on `UsersTable`, with nothing broader.
    - _Requirements: 13.1, 13.2, 13.3_

  - [x] 11.3 Extend `scripts/check-template.mjs`
    - Check that `PeriodsTable` has keys `symbol`/`period` and TTL on `ttl`, that `CaptureFunction` exists with the right handler, environment and policies, and that its weekly schedule exists. Confirm `npm run check:template` and `sam validate --lint` pass.
    - _Requirements: 13.4, 13.7_

  - [x] 11.4 Update the glossary
    - In `glossary.html` and `src/glossary.js`, describe the Value_Sources, the TTM rules, honest spans and the Period rules. Explain that history starts with 4 fiscal years and 5 quarters because Yahoo returns no more, and state when it reaches 10 years (about 2032 for annual, about 2035 for 40 quarters).
    - _Requirements: 13.5, 13.8_

  - [x] 11.5 Update `docs/requirements.md` and `README.md`
    - Describe the History_Endpoint, the Periods_Table and the capture command in `docs/requirements.md`. Describe `npm run capture` (including `-- --list`) and the History tab in `README.md`.
    - _Requirements: 13.6, 13.9_

  - [x] 11.6 Extend the docs checks
    - In `test/docs-check.mjs` (and `test/check-links.mjs` if it applies), check that README, `docs/requirements.md` and `glossary.html` cover the new command, endpoint, table and terms.
    - _Requirements: 13.5, 13.6, 13.8, 13.9_

- [x] 12. Final checkpoint - Ensure all tests pass
  - Run all suites: `test/store-check.mjs`, `test/handler-check.mjs`, `test/events-check.mjs`, `test/e2e-check.mjs`, `test/docs-check.mjs`, `test/metrics-check.mjs`, `test/history-check.mjs`, `test/browser-check.mjs`, `test/auth-check.mjs`, `test/auth-ui-check.mjs`, `test/seed-auth-check.mjs`, `test/tracked-check.mjs`, `test/capture-check.mjs` and `test/period-scoring-check.mjs`. Then run `npm run check:template` and `sam validate --lint`. No command may create, change or delete AWS resources.
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 14.2, 14.3_

- [x] 13. Replace the SQLite wording in `docs/requirements.md` with DynamoDB
  - Lines 7, 60 and 502 still say SQLite and `data/stock-cache.db`. Change them to DynamoDB (DynamoDB Local on the PC, Amazon DynamoDB in prod; Cache and Snapshots tables). Grep the file for any other SQLite, `stock-cache.db` or `node:sqlite` mention and fix it too. Run `node test/docs-check.mjs`. Edit only `docs/requirements.md`.


- [x] 14. Engine readiness for the backtest (prerequisite)
  - [x] 14.1 Treat `relativePeVsSector` as live-only in the past-dated path
    - In `src/metrics.js` (`buildStockData`, the `!live` branch) and `lib/period-scoring.js`, mark `relativePeVsSector` as not scored and not counted as a missing scored metric when there is no live sector-peer data, so Score_Coverage is honest. Keep it scoring on the live Health/sector route. Add or extend a check in `test/period-scoring-check.mjs` (and `test/metrics-check.mjs` as needed) asserting it is never numeric in the `asOf` path and not counted as a missing scored metric.
    - _Requirements: backtest spec precondition (Req 25.7); quarterly-history Req 4, 6_
  - [x] 14.2 Regenerate the self-calculation audit via the sector route
    - Update `test/self-calc-audit.mjs` to fetch the sector endpoint for each audited symbol and set `full.sectorPE` before `computeMetrics`, so Relative PE vs Sector shows a real value where at least 3 valid peers exist and a clear reason otherwise. Run it to rewrite `docs/metric-self-calc-audit.md`. No AWS changes.
    - _Requirements: quarterly-history Req 6_
  - [x] 14.3 Point the research reference at the PDF
    - Replace references to `docs/final-report.md` with `report/104_financial_stats_metrics.pdf` in `docs/` and the backtest spec, noting the PDF external citations are unverified and were not used to set thresholds. Edit docs and specs only.
    - _Requirements: documentation_
  - [x] 14.4 Verify
    - Run `node test/metrics-check.mjs`, `node test/period-scoring-check.mjs`, `node test/history-check.mjs`, `node test/docs-check.mjs` and `node test/self-calc-audit.mjs` (dev server and DynamoDB Local as needed; stop the server afterwards). No command creates, changes or deletes an AWS resource.
    - _Requirements: quarterly-history Req 14.2, 14.3_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Each task references specific requirements for traceability.
- Deploying this spec's infrastructure (PeriodsTable, CaptureFunction, schedule) to prod is tracked in `.kiro/specs/aws-deployment/tasks.md`, task 16, so all infra creation and provisioning sits in one view.
- Checkpoints run every existing suite plus the template checks.
- Property tests use fast-check, run at least 100 iterations and carry the tag `// Feature: quarterly-history, Property N: <text>`.
- Unit and example tests cover specific cases and edge conditions.
- Task 4.7 follows the order in the approved plan: the merged-period read comes after the normaliser, and its optional tests (4.4 to 4.6, 4.8) can be skipped without blocking later tasks.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.5"] },
    { "id": 1, "tasks": ["1.2", "1.3"] },
    { "id": 2, "tasks": ["1.4", "1.6"] },
    { "id": 3, "tasks": ["1.7", "1.8"] },
    { "id": 4, "tasks": ["1.9", "1.10", "1.11"] },
    { "id": 5, "tasks": ["1.12", "1.13", "1.14"] },
    { "id": 6, "tasks": ["1.15", "1.16"] },
    { "id": 7, "tasks": ["1.17"] },
    { "id": 8, "tasks": ["1.18", "1.19"] },
    { "id": 9, "tasks": ["1.20"] },
    { "id": 10, "tasks": ["1.21"] },
    { "id": 11, "tasks": ["2"] },
    { "id": 12, "tasks": ["3.1", "4.1"] },
    { "id": 13, "tasks": ["3.2", "4.2"] },
    { "id": 14, "tasks": ["4.3", "4.7", "5.1"] },
    { "id": 15, "tasks": ["4.4", "4.8", "5.2"] },
    { "id": 16, "tasks": ["4.5", "5.3", "6.1"] },
    { "id": 17, "tasks": ["4.6", "5.4", "6.2"] },
    { "id": 18, "tasks": ["6.3", "6.4"] },
    { "id": 19, "tasks": ["6.5", "7.1"] },
    { "id": 20, "tasks": ["6.6", "7.2"] },
    { "id": 21, "tasks": ["7.3", "7.4"] },
    { "id": 22, "tasks": ["7.5"] },
    { "id": 23, "tasks": ["8"] },
    { "id": 24, "tasks": ["9.1", "11.1", "11.4", "11.5"] },
    { "id": 25, "tasks": ["9.2", "10.1", "11.2", "11.6"] },
    { "id": 26, "tasks": ["9.3", "10.2", "11.3"] },
    { "id": 27, "tasks": ["12"] },
    { "id": 28, "tasks": ["13"] },
    { "id": 29, "tasks": ["14.1", "14.3"] },
    { "id": 30, "tasks": ["14.2"] },
    { "id": 31, "tasks": ["14.4"] }
  ]
}
```
