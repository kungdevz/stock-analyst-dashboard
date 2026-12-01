# Backtest slice 2, store and CLI (tasks 6.1, 6.2, 7.1, 7.2), iteration 1
Not committed (per instructions). DynamoDB Local on :8000 only; no AWS, no dev server touched.

| Suite | Result |
|---|---|
| test/backtest-store-check.mjs (new, written first) | pass, 0 FAIL |
| test/backtest-cli-check.mjs (new) | pass, 0 FAIL |
| test/store-check.mjs | pass |
| test/backtest-config, contributions, engine, pit, rebalance, rules, signal, smoke, strategy | all exit 0, 0 FAIL |

## Changes
- lib/store.js: `isLocalEndpoint`, `BACKTEST_LOCAL_ONLY` exports; Backtests_Table (`stock-dashboard-local-backtests`, key `runId`) added to `ensureTables()` only when the endpoint is local; `store.backtests.{put,get,list,delete}` (all assert a Local_Endpoint first, error "Backtest storage is available only against DynamoDB Local", code BACKTEST_NOT_LOCAL, status 403); full result via the existing gzip/chunk `put()` under `backtest:result:<runId>`, TTL 10 years; Trial_Count at save (same market, overlapping date range, including this run) and the repeated-testing note appended when above 1; `periods.symbols()` (read-only scan) for the default Universe.
- scripts/backtest.mjs (new) and `npm run backtest`; exports `main()` and `report()` so tests inject store, data loader and output.
- test/backtest-store-check.mjs, test/backtest-cli-check.mjs (new).
- .kiro/specs/backtest/tasks.md: 6, 6.1, 6.2, 7, 7.1, 7.2 ticked. .kiro/specs/aws-deployment/tasks.md: task 19 records the local-only Backtests_Table (hook infra-to-aws-deployment). Hook docs-readme-sync: README and docs/requirements.md are task 10.1, left for that stage.

## Choices where the spec is silent
- Endpoint unset or not local: CLI prints the exact error to stderr and exits 2, before any network call. The CLI does not default DYNAMODB_ENDPOINT (Requirement 1.2), so run it with `$env:DYNAMODB_ENDPOINT='http://localhost:8000'`.
- Exit 3 for a data or store failure (not specified). Messages are scrubbed of emails, cookie, crumb and token values.
- `--signal` runs the full engine, drops the strategy section, saves the run with `mode: 'signal'` and prints diagnostics only.
- A `refused` run is saved (it counts as a trial) and exits 2 after Verdict, Coverage, Disclaimer and notes.
- Extra options beyond the design list: `--fixed-weights` (JSON, needed by the `fixed` method), `--capital` (starting capital), `--min-coverage`.
- Prices come from `api.full()` (5-year Yahoo chart), so history is about 5 years minus the 252-close warm-up.
- Date range for Trial_Count and the summary: config from/to, else the coverage window; a missing end is treated as open.
