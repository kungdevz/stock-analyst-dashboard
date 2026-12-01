# Backtest slice 2, final checkpoint (task 11), iteration 1

Not committed (per instructions). No code changes were needed: every suite passed. Only `.kiro/specs/backtest/tasks.md` changed (parents 8 and 9, whose subtasks were already ticked, and task 11 ticked). Tasks 1 to 11 are now all ticked.

Environment: DynamoDB Local (`stock-dashboard-dynamodb-1`) and the AWS Emulator (`aws-emulator`) were already running, and the emulator `ca.pem` and credentials were in place. The user's dev server on port 3000 was not running and was not started. Suites that need a running server (e2e, docs, metrics, history, browser) used a temporary `node server.js` on PORT=3100 with BASE_URL=http://localhost:3100, stopped afterwards (port 3100 confirmed free). backtest-api, backtest-ui and auth start their own servers on random ports from 3100 to 3899.

`gate-final.json` did not exist at the start of this step, so there were no final-gate findings to fix.

## Per-suite results (all exit 0, no FAIL)

| Suite | Result |
|---|---|
| backtest-config | pass |
| backtest-pit | pass (Property 1) |
| backtest-signal | pass |
| backtest-strategy | pass |
| backtest-engine | pass |
| backtest-store | pass |
| backtest-cli | pass |
| backtest-api (with infra guard: template.yaml and lambda/ contain no backtest resource or route) | pass |
| backtest-ui (Chrome) | pass |
| backtest-rebalance, backtest-rules, backtest-contributions, backtest-smoke (extra slice suites) | pass |
| store-check | pass |
| handler-check (Express/Lambda parity) | pass |
| events-check | pass |
| metrics-check | pass |
| history-check | pass |
| docs-check | pass |
| e2e-check | pass |
| browser-check (Chrome) | pass |
| auth-check | 81 passed, 0 failed |
| auth-ui-check | 46 passed, 0 failed |
| seed-auth-check | 15 passed, 0 failed |
| capture-check | pass (Properties 11, 12) |
| tracked-check | pass (Property 10) |
| period-scoring-check | pass (Property 13) |
| live-equality-check | pass |
| live-equality-property-check | pass |
| `npm run check:template` (AWS Emulator, stack deleted afterwards) | 37 passed, 0 failed |
| `sam validate --lint` | template.yaml is a valid SAM template |

A plain-text search for "backtest" in template.yaml and lambda/*.js finds no matches.

Note on the first attempt: the first temporary 3100 server ended when the shell that started it exited. Because of that, e2e-check (fetch failed) and browser-check (ECONNREFUSED) failed on that attempt. Against a server started as a background process, both passed. The code was not at fault.

## Could not be run

Nothing. No AWS resource was created, changed or deleted: no `sam deploy` to AWS and no mutating `aws` CLI. `check:template` deploys only into the local AWS Emulator.

## Open review notes (gates APPROVED, findings not required to fix)

- review-api: a redundant re-assignment of disclaimer, nonPointInTime and verdict in the result GET (no effect on behavior). Confirm that a malformed JSON POST returns a JSON 400.
- review-page: a refused run hides the signal summary, which is stricter than Req 16.6. If the runs-list refresh fails after a successful POST, the new run is not opened. backtest-ui-check is not in an npm script (no aggregate test script exists; it is run directly like every other suite).

## Ambiguity decisions across the slice

Store and CLI (coder-store-cli.md):
- If the endpoint is unset or not local, the CLI prints the exact error and exits 2 before any network call. DYNAMODB_ENDPOINT is not defaulted (Req 1.2).
- A data or store failure exits 3. Messages are scrubbed of emails, cookie, crumb and token values.
- `--signal` runs the full engine, drops the strategy section, saves with `mode: 'signal'` and prints diagnostics only.
- A `refused` run is saved (it counts as a trial) and exits 2 after Verdict, Coverage, Disclaimer and notes.
- Extra options: `--fixed-weights` (JSON, for the `fixed` method), `--capital`, `--min-coverage`.
- Prices come from `api.full()` (5-year Yahoo chart), so history is about 5 years minus the 252-close warm-up.
- Trial_Count date range: config from/to, otherwise the coverage window. A missing end is treated as open.

API (coder-api.md):
- The POST body is the Run_Config with an optional `signalOnly`. Market defaults to US, and the universe defaults to the saved symbols, as in the CLI.
- A data-load failure returns 502 and other methods return 405. The 400 body has an `errors` list. The 409 in-flight check runs before validation.

Page (coder-page.md):
- "No forced investment" is shown as a checked, disabled box (Req 27.5).
- A blank universe is omitted, so the API uses the saved symbols. Rebalance_Mode has an "Auto" option that omits the setting.
- The risk-free rate is entered as a decimal (0.02 = 2%).
- The equity chart plots portfolio value for the strategy and both benchmarks, with the same contribution plan.
- Refused runs still show Disclaimer, Verdict, Coverage, Non_Point_In_Time_List and Trial_Count.
- The trades table is capped at 500 rows with a note. Delete asks for confirmation with window.confirm.
