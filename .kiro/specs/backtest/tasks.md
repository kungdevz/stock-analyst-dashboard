# Implementation Plan

## Overview

Build the consolidated backtest feature on one pure engine in `lib/backtest/`, with a localhost-only store, a CLI, an Express-only API and a page. Signal_Diagnostics (information coefficient, quantiles, factor sleeves, risk) and the Strategy_Simulation (portfolio, costs, benchmarks, verdict) share the engine, the point-in-time scorer, the price loader, the benchmarks and the limitations module.

Everything is local: the engine makes no network or database call, the store is DynamoDB Local only, and no task creates, changes or deletes an AWS resource or touches `template.yaml` / `lambda/`. Language is JavaScript (ES modules, Node). Tests are `node test/*.mjs`; property tests use fast-check. Scores always come from `src/metrics.js` via `lib/period-scoring.js`; no new metric formula is added.

**Precondition (done):** engine readiness landed (quarterly-history task 14): in the past-dated path `relativePeVsSector` is live-only (never scored, resolves to `info`, not counted as a missing scored metric). Task 2 relies on it.

## Tasks

- [x] 1. Engine scaffolding: config, guard, disclaimer, limitations, RNG
  - [x] 1.1 Create `lib/backtest/config.js`: defaults from the requirements Introduction table, `validate(runConfig)` with ranges (thresholds 0–5, max positions 1–100, max weight 0< w ≤1, execution lag 1–5, cost 0–500 bps), "one market per run" check, single-currency check (every Universe and Static_Sleeve symbol in the market currency), Entry_Rule/Exit_Rule well-formedness, Rebalance_Trigger, Rebalance_Mode, No_Trade_Band, Static_Sleeve weights, Weighting_Method, Cash_Reserve, Deployment_Cap and Contribution_Plan validation, and `withDefaults(runConfig)`.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 25.1, 25.7_
  - [x] 1.2 Create `lib/backtest/guard.js` with the `GUARD` thresholds in one place and `verdict(metrics)` → `ok` / `low-confidence` / `refused`, listing failed conditions with value and limit.
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.7, 11.10_
  - [x] 1.3 Create `lib/backtest/disclaimer.js` (`Disclaimer_Text`), `lib/backtest/limitations.js` (`Non_Point_In_Time_List`, Requirements 5 and 12) and `lib/backtest/rng.js` (seeded deterministic generator).
    - _Requirements: 5.1–5.9, 12.1–12.7_
  - [x] 1.4 Write `test/backtest-config-check.mjs`: valid/invalid configs, each range, one-market and entry≥exit rules; property test that `verdict` is monotonic in Decision_Date, Trade and symbol counts (tag `Property: guard monotonic`, ≥100 runs); a run with enough usable Decision_Dates and symbols but fewer than 10 completed Trades (for example a lump-sum or single-stock run) is `low-confidence`, not `refused`, and a run with fewer than 4 usable Decision_Dates is `refused`.
    - _Requirements: 2.3, 2.4, 2.5, 11.1, 11.3, 11.9_
  - [x] 1.5 Create `lib/backtest/rebalance.js`: build Decision_Dates from the Rebalance_Trigger (periodic every N trading days or months, or signal-driven) with the minimum-holding period and per-symbol cooldown; no calendar dates. Write its test (periodic stepping; signal-driven respects the guards).
    - _Requirements: 24.1, 24.2, 24.3, 24.4, 24.5, 24.6_
  - [x] 1.6 Create `lib/backtest/contributions.js`: Lump_Sum, DCA and Value_Averaging as dated cash flows, exposing flows for the Time_Weighted_Return and the XIRR; Value_Averaging only tops up by default. Write its test (flow schedule per plan; XIRR on a known fixture).
    - _Requirements: 26.1, 26.2, 26.3, 26.4, 26.8_

- [x] 2. Point-in-time scoring and price alignment
  - [x] 2.1 Create `lib/backtest/prices.js`: align daily closes, "last close on or before a date", adjusted-close selection with a "dividends missing" flag.
    - _Requirements: 3.3, 6.9, 19.2, 19.3_
  - [x] 2.2 Create `lib/backtest/pit-score.js`: for a (symbol, Decision_Date) build the `asOf` input via `lib/period-scoring.js` (`buildPastInput`), call `computeMetrics`/`buildStockData`, return overall + category scores and Score_Coverage; use only prices ≤ date and statements with `periodEnd + PublishLag ≤ date`; pass no `summary`, `sectorPE` or analyst fields; skip `relativePeVsSector`. Peer bands use the other Universe symbols' scores on the same date, falling back to the fixed rule below 5 peers.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7_
  - [x] 2.3 Write `test/backtest-pit-check.mjs`: property test that post-dated price/statement changes never alter a score (tag `Property: point-in-time invariance`, ≥100 runs); example that Score_Coverage follows the 60% rule and `relativePeVsSector` is never scored.
    - _Requirements: 4.8, 2.2 (coverage default)_
  - [x] 2.4 Create `lib/backtest/rules.js`: parse, serialise and evaluate a Signal_Rule (all-of / any-of / at-least-N-of over Rule_Terms) against a Point_In_Time_Score; an unknown field makes the term false and is recorded; Rule_Fields cover the overall score, category scores, Factor_Family scores, a metric score and a metric value. Write `test/backtest-rules-check.mjs`: parse/serialise round trip; the example rules of Requirement 23.11 (Price Momentum category >= 4; at least four of a metric-score set >= 4; exit health < 3.0 matching the old threshold); an unknown-field term is false.
    - _Requirements: 23.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8, 23.9, 23.10, 23.11_

- [x] 3. Signal diagnostics
  - [x] 3.1 Create `lib/backtest/signal.js`: Forward_Return, quantile grouping (default 5), Top_Minus_Bottom_Spread, Spearman Information_Coefficient, Average_IC, Signal_Hit_Rate; per-component over the overall score and each category; Index_Benchmark forward return and group-minus-benchmark.
    - _Requirements: 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 19.8_
  - [x] 3.2 Add factor sleeves (Value, Quality = Profitability+Cash Flow, Momentum) and risk-adjusted group stats (Group_Volatility, Group_Drawdown) to `signal.js`.
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 21.1, 21.2, 21.3, 21.4_
  - [x] 3.3 Write `test/backtest-signal-check.mjs`: IC ∈ [-1,1] (property, ≥100 runs); a perfect-ranking fixture gives ordered quantile means; Forward_Return equals the fixture's known close-to-close return; sleeve composition is correct.
    - _Requirements: 19.6, 21.*, score ordering_

- [x] 4. Strategy simulation, costs and benchmarks
  - [x] 4.1 Create `lib/backtest/strategy.js` and `lib/backtest/sizing.js`: `strategy.js` evaluates the Entry_Rule and Exit_Rule (via `rules.js`) to select buys (Entry true, Exit false, not held) and sells (Exit true, held; Exit wins when both true), keeps held positions with no usable score (with a note), holds the Static_Sleeve, and ranks buy candidates by overall health score then symbol; `sizing.js` sizes holdings by the Weighting_Method (equal/score/inverse-vol/fixed), caps each at the max position weight, holds the Cash_Reserve, keeps unfilled slots in cash, applies the Deployment_Cap, under rebalance-to-target returns drifted holdings to target outside the No_Trade_Band, and falls back to equal weight when the inverse-vol window is short.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 23.1, 25.2, 25.7, 27.1, 27.2, 27.3, 27.4, 27.5, 27.6, 27.7, 27.8, 27.9, 27.10, 27.11_
  - [x] 4.2 Create `lib/backtest/portfolio.js`: day-by-day simulation with the Static_Sleeve and the Contribution_Plan cash flows (from `contributions.js`), trade only on Execution_Dates, commission and slippage per side (including on contribution trades), skip trades with no price on/after the Execution_Date (with reason), dividend-adjusted closes with the fallback mark, Equity_Curve, the Allocation_Series (stocks / static sleeve / cash), the Time_Weighted_Return and Money_Weighted_Return inputs, Trades list and per-year turnover.
    - _Requirements: 4.9, 4.10, 6.7, 6.8, 6.9, 6.10, 7.1, 7.2, 7.3, 7.4, 7.6, 25.2, 26.5, 26.9, 28.1, 28.2, 28.3_
  - [x] 4.3 Create `lib/backtest/benchmarks.js` (Buy_And_Hold and Index_Benchmark curves under the same Contribution_Plan; omit the index with a reason when an endpoint price is missing), `lib/backtest/stats.js` (CAGR, annualised volatility, Sharpe/Sortino/Calmar with the Risk_Free_Rate, beta/alpha/tracking error/information ratio vs the index, Max_Drawdown, Hit_Rate, average holding period, Time_Weighted_Return, Money_Weighted_Return via XIRR, seeded percentile bootstrap CI) and `lib/backtest/splits.js` (in/out-of-sample by time, walk-forward windows).
    - _Requirements: 8.1–8.9, 9.1–9.9, 10.1–10.8, 25.3, 25.4, 25.5, 26.6, 26.7_
  - [x] 4.4 Write `test/backtest-strategy-check.mjs`: property that higher cost never raises final equity (tag `Property: cost monotonic`, ≥100 runs); Hit_Rate ∈ [0,1] and Max_Drawdown ∈ [-1,0]; selection/sizing caps hold; out-of-sample dates all follow in-sample dates; walk-forward uses only pre-window data and refuses when windows don't fit; a single-symbol run completes and skips the Signal_Diagnostics with a reason; DCA and VA cash flows produce ratios on the Time_Weighted_Return and a correct XIRR on a known fixture; both benchmarks use the same Contribution_Plan; each Weighting_Method sizes within caps and the weights plus cash sum to 1; the Cash_Reserve and Deployment_Cap hold back and stagger cash, and unfilled slots stay in cash until a later date redeploys them; rebalance-to-target trades drift outside the No_Trade_Band and leaves within-band holdings; a mixed-currency run is refused; Max_Drawdown and ratios use the Time_Weighted_Return curve; the price warm-up gates the first Decision_Date; and the Allocation_Series plus per-sleeve contribution are consistent.
    - _Requirements: 7.5, 10.6, 6.6, 9.2, 9.6, 9.8, 25.1, 25.6, 26.6, 26.7_

- [x] 5. Engine orchestrator
  - [x] 5.1 Create `lib/backtest/fingerprint.js` (stable hash of symbols, price ranges, Period_Record keys and `revisedAt`) and `lib/backtest/index.js` `runBacktest(runConfig, data)`: validate, build Decision_Dates, score the grid once, run signal, run strategy, attach Disclaimer_Text, Non_Point_In_Time_List, the signal gate note when overall Average_IC ≤ 0, the Coverage_Report and the Verdict; a `refused` verdict returns coverage + reasons + disclaimer and no performance figures.
    - _Requirements: 3.1–3.6, 11.2, 11.6, 11.8, 22.1, 22.2, 22.3_
  - [x] 5.2 Add JSON hygiene (reject `undefined`/`NaN`/`Infinity`) and store the seed and fingerprint.
    - _Requirements: 17.2, 17.3_
  - [x] 5.3 Write `test/backtest-engine-check.mjs`: determinism (same config + data → identical result incl. CI), JSON round trip, `refused` returns no performance figures, signal summary is attached to a strategy result, gate note appears when IC ≤ 0; assert no module under `lib/backtest/` imports a network or database module (the engine is pure).
    - _Requirements: 1.6, 17.1, 17.4, 11.2, 22.2, 22.3_

- [x] 6. Result storage in DynamoDB Local
  - [x] 6.1 Write `test/backtest-store-check.mjs` first (DynamoDB Local): summary round trip, full result via Cache_Table `backtest:result:<runId>` round trip, list newest-first, delete, Trial_Count on overlapping runs, Periods/snapshots/Users tables unchanged, and the non-local endpoint guard error.
    - _Requirements: 1.1, 13.1–13.7_
  - [x] 6.2 Add `store.backtests.{put,get,list,delete}` and the Backtests_Table to `ensureTables()` in `lib/store.js`, guarded to a Local_Endpoint, reusing the existing gzip/chunk cache helper; compute the Trial_Count at save.
    - _Requirements: 1.1, 1.5, 13.1–13.7, 12.3_

- [x] 7. Command line
  - [x] 7.1 Create `scripts/backtest.mjs`: load saved Period_Records and Yahoo prices, run the engine, save via the store; options for market, universe, dates, the Entry_Rule and Exit_Rule, the Rebalance_Trigger, the Static_Sleeve, the Contribution_Plan with amount and cadence, the Risk_Free_Rate, the Weighting_Method, the Cash_Reserve target, the Deployment_Cap, the Rebalance_Mode, the No_Trade_Band, positions, weight, costs, out-of-sample share, `--walk-forward`, `--seed`, `--horizon`, `--groups`, `--signal`, `--out <file>`, `--list`; default universe = market symbols with saved periods; print Verdict → Coverage → Disclaimer → signal summary → Requirement 10 figures; exit 1 on invalid setting (no save), exit 2 on `refused`; no email/cookie/crumb in output. Wire `npm run backtest`.
    - _Requirements: 1.2, 2.6, 14.1–14.8, 22.4, 22.5, 24.2, 26.1_
  - [x] 7.2 Write `test/backtest-cli-check.mjs`: `--list` prints saved runs and writes nothing; `--signal` runs diagnostics only; an invalid setting exits 1 without saving; a `refused` run exits 2 with no performance figure; output contains no email/cookie/crumb.
    - _Requirements: 14.4, 14.5, 14.7, 14.8, 22.5_

- [x] 8. API behind sign-in (Express only)
  - [x] 8.1 Add `/api/backtest/runs` (GET list, POST start), `/api/backtest/runs/:runId` (GET, DELETE) to `lib/api.js` behind the shared `/api/*` guard; 400 on invalid config, 404 unknown runId, 403 on a non-local endpoint, 409 when a run is already in progress; POST returns `{ runId, verdict }`; every result GET includes disclaimer, non-PIT list and verdict. Register in `server.js`; do not add to `lambda/handler.js`.
    - _Requirements: 15.1–15.8, 1.3_
  - [x] 8.2 Write `test/backtest-api-check.mjs` (DynamoDB Local + signed-in session helper): 200/400/401/404/403/409 paths, single in-flight run, Express/Lambda parity that the route is absent from Lambda. Add an infra-guard check that `template.yaml` and `lambda/handler.js` contain no backtest resource or route.
    - _Requirements: 15.2, 15.3, 15.4, 15.5, 15.7, 1.3, 1.4, 18.7_

- [x] 9. Backtest page
  - [x] 9.1 Create `backtest.html` and `src/backtest.js`, linked from the dashboard header: settings form with defaults including a rule builder for the Entry_Rule and Exit_Rule, a Rebalance_Trigger chooser, a Static_Sleeve editor, a Contribution_Plan chooser, a Weighting_Method chooser, Cash_Reserve controls, a Rebalance_Mode chooser and an allocation-over-time (stacked area) view, and a signal-only toggle; result order Disclaimer → Verdict → Coverage → signal summary → Requirement 10 figures → equity-curve chart (strategy + both benchmarks) → Trades table → Non_Point_In_Time_List → Trial_Count; in-sample and out-of-sample side by side; `refused` hides return/drawdown/chart; missing values as gaps; 401 → sign-in message; API error → message + Retry; saved-runs list with open and delete.
    - _Requirements: 16.1–16.10, 22.4, 28.4_
  - [x] 9.2 Write the Chrome test in `test/backtest-ui-check.mjs` (puppeteer): run flow, signal-only view, `refused` hides the chart, gaps not zeros, 401 view, Retry, saved-run open/delete, no page errors.
    - _Requirements: 16.2, 16.5, 16.6, 16.9, 16.10_

- [x] 10. Documentation and retire score-backtest
  - [x] 10.1 Update `README.md` (`npm run backtest`, options, defaults, the page, localhost-only, cannot-promise-profit, short-history-grows-over-time, AWS-comes-later) and `docs/requirements.md` (Backtest_API routes and Backtests_Table). Extend `test/docs-check.mjs` to assert these.
    - _Requirements: 18.1, 18.2, 18.3, 18.4_
  - [x] 10.2 Retire `.kiro/specs/score-backtest`: replace its `requirements.md` with a short tombstone pointing to this spec (its requirements are folded in as Requirements 19–22), so no history is lost.
    - _Requirements: consolidation (Introduction)_

- [x] 11. Final checkpoint
  - Run every new suite (`backtest-config`, `backtest-pit`, `backtest-signal`, `backtest-strategy`, `backtest-engine`, `backtest-store`, `backtest-cli`, `backtest-api`, `backtest-ui`) and the existing suites, with the dev server and DynamoDB Local as needed, stopping the server after. Then `npm run check:template` and `sam validate --lint` to confirm no backtest resource leaked into the template. No command may create, change or delete an AWS resource.
  - _Requirements: 18.5, 18.6, 18.7, 18.8, 18.9_

- [x] 12. Page usability: input checks, explanations, readiness and templates (Requirement 29)
  - [x] 12.1 Engine `preflight`, test first: split `runBacktest` into `prepare()` + simulation, export `preflight(runConfig, data)` returning `blocked` / `thin` / `ready` with plain reasons, the `diagnose()` hint and the per-symbol Coverage_Report. Checks in `test/backtest-engine-check.mjs`: blocked exactly when the Run is refused on several fixtures (including no saved statements, whose hint names `npm run capture`), never the Trade count, plain JSON, ready/thin/blocked all covered, `runBacktest` output unchanged.
    - _Requirements: 29.9, 17.1_
  - [x] 12.2 `POST /api/backtest/check` in `lib/api.js`, sharing `prepareBacktest()` with `POST /runs`; never saves. Checks in `test/backtest-api-check.mjs`: 200 with readiness and per-stock data, 400 with `{ setting, message }`, 405 for GET, 409 during a Run, 502 on a load failure, blocked with the capture hint when no statements are saved, 403 non-local, 401 signed out, no run saved.
    - _Requirements: 29.8_
  - [x] 12.3 Form_Validator `src/backtest-validate.js` and the offline `test/backtest-form-check.mjs` (`npm run test:backtest-form`): parity with `validate()` on more than 80 edge cases, same `DEFAULTS`, every setting name mapped to a form field, rule problems carry the condition path, plain messages.
    - _Requirements: 29.4, 29.6, 29.7_
  - [x] 12.4 Layout and help: basic sections plus a collapsed Advanced section with a "changed from default" badge; `src/backtest-help.js` hints, ⓘ toggles and the "How a backtest works" guide; every Requirement 16 id kept. The form check asserts help for every field; the UI test asserts Advanced collapsed, ⓘ by mouse and keyboard, the guide, and that the untouched form still sends the defaults.
    - _Requirements: 29.1, 29.2, 29.3, 29.13, 29.14_
  - [x] 12.5 Inline errors and the Run flow: errors next to the setting, `aria-invalid`, focus, Advanced opened, "N settings need fixing", live re-check after a failed check; server 400 placed on its field or in the panel; Run → Readiness_Check → ready runs / thin offers Run anyway / blocked stops; Check data never runs; a failed check has Retry. Covered in `test/backtest-ui-check.mjs`.
    - _Requirements: 29.4, 29.5, 29.7, 29.10_
  - [x] 12.6 Strategy_Templates `src/backtest-templates.js` and "Use my watchlist": reset then apply, "Custom (edited)" after an edit, the DCA template and the button read `GET /api/me` for the chosen market. The form check validates every template; the UI test covers Custom reset, Momentum, the DCA template, an empty watchlist and "Custom (edited)".
    - _Requirements: 29.11, 29.12_
  - [x] 12.7 Docs and checkpoint: README Backtest section and Tests table, `docs/requirements.md` routes, this spec; run every backtest suite, `docs-check` and `handler-check`.
    - _Requirements: 18.1, 18.5_

## Notes

- Scores come only from `src/metrics.js` via `lib/period-scoring.js`; the backtest adds no metric formula or threshold.
- The engine is pure: no network or database call lives in `lib/backtest/`. The CLI, the API and `lib/store.js` do all I/O.
- No task deploys, creates, changes or deletes an AWS resource, or edits `template.yaml` / `lambda/`.
- Each task ends with a demo and its tests.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3"] },
    { "id": 1, "tasks": ["1.4", "1.5", "1.6", "2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3", "2.4", "3.1"] },
    { "id": 4, "tasks": ["3.2", "4.1", "4.2"] },
    { "id": 5, "tasks": ["3.3", "4.3"] },
    { "id": 6, "tasks": ["4.4", "5.1"] },
    { "id": 7, "tasks": ["5.2"] },
    { "id": 8, "tasks": ["5.3", "6.1"] },
    { "id": 9, "tasks": ["6.2"] },
    { "id": 10, "tasks": ["7.1"] },
    { "id": 11, "tasks": ["7.2", "8.1"] },
    { "id": 12, "tasks": ["8.2", "9.1"] },
    { "id": 13, "tasks": ["9.2", "10.1", "10.2"] },
    { "id": 14, "tasks": ["11"] },
    { "id": 15, "tasks": ["12.1", "12.3"] },
    { "id": 16, "tasks": ["12.2", "12.4"] },
    { "id": 17, "tasks": ["12.5", "12.6"] },
    { "id": 18, "tasks": ["12.7"] }
  ]
}
```
