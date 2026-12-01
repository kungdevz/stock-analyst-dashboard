# Backtest engine, stage 4: results (tasks 4.4, 5.1, 5.2, 5.3)

Not committed (per instructions). Run offline, no server, no DynamoDB, no AWS.

| Suite | Result |
|---|---|
| test/backtest-config-check.mjs | pass |
| test/backtest-rules-check.mjs | pass |
| test/backtest-pit-check.mjs | pass |
| test/backtest-signal-check.mjs | pass |
| test/backtest-rebalance-check.mjs | pass |
| test/backtest-contributions-check.mjs | pass |
| test/backtest-smoke-check.mjs (stage 3 smoke, kept) | pass |
| test/backtest-strategy-check.mjs (new) | pass |
| test/backtest-engine-check.mjs (new) | pass |
| test/period-scoring-check.mjs | pass |
| test/live-equality-check.mjs | pass |
| test/live-equality-property-check.mjs | pass |
| test/metrics-check.mjs, offline sections only (lines 1-449 run from a temporary copy, deleted afterwards) | pass, fail = 0 |

Not run: the live section of test/metrics-check.mjs (needs the dev server on :3000 and Yahoo). Store, CLI, API and UI suites belong to tasks 6 to 9.

## Changes
- New: lib/backtest/fingerprint.js, lib/backtest/index.js (runBacktest, assertPlainJson), test/backtest-strategy-check.mjs, test/backtest-engine-check.mjs, test/backtest-fixtures.mjs (shared fixtures, not a test).
- Defect fix in lib/backtest/splits.js: splitDecisionDates could put every date out of sample for a share near 1 (found by the new property); it now always keeps at least one in-sample date.
- tasks.md: 4.4, 5.1, 5.2, 5.3 and parents 4 and 5 ticked.

## Interface and choices
- runBacktest(runConfig, data): data = { metrics (src/metrics.js module), inputs {SYM:{base:{chart}, records}}, charts {STATIC_SYM: chart}, indexChart }. The metrics module is injected so the engine stays free of ESM and I/O. An invalid config returns { invalid: true, errors }.
- Price warm-up: 252 closes (1-year momentum), or volWindow + 1 for inverse-vol if larger.
- A usable Decision_Date has at least one symbol with a usable score and a price on the Execution_Date. The median symbol count is taken over those dates.
- Refused results (fewer than 4 usable dates or median under 5 symbols, small-universe exempt) carry config, verdict, coverage, disclaimer, non-PIT list, notes, fingerprint and seed, and no strategy, signal or sample section.
- The result has no runId or createdAt (the store adds them); trialCount is 1 until the store computes it.
- Walk-forward: each test window starts a fresh portfolio; the training window picks the Entry threshold by total return before the test start; only test windows are stitched. Windows are auto-sized, so a "does not fit" refusal is covered at the splits level and the engine refuses only when the Entry_Rule has no numeric Primary_Threshold.
