# Backtest result storage and CLI (tasks 6.1, 6.2, 7.1, 7.2)

Local-only result store (`store.backtests`) and the `npm run backtest` CLI. Both refuse any endpoint that is not localhost, 127.0.0.1 or ::1, and the coder's recorded run shows both new suites and the existing suites passing (not re-run here). Reviewed against requirements 1, 13, 14, 16 and the key decisions given for this slice.

Watch for: task 19 text in `.kiro/specs/aws-deployment/tasks.md` contains control characters (confirmed). Nothing blocks the store or CLI behavior.

**Verdict**: APPROVED

## High-level view

The Local_Endpoint rule is one function, `isLocalEndpoint`, that compares the parsed hostname exactly, so look-alike hosts such as `localhost.evil.com` or `localhost@evil.com` are refused. The same rule gates three things: creating the Backtests_Table in `ensureTables()`, every `store.backtests` method (exact error "Backtest storage is available only against DynamoDB Local", code BACKTEST_NOT_LOCAL, status 403), and the CLI, which exits 2 before any network call when the endpoint is unset or not local.

A run is stored as a small summary item in Backtests_Table plus the full result gzipped in Cache_Table under `backtest:result:<runId>` with a 10-year TTL. It reuses the existing gzip/chunk helper. Trial_Count is computed at save from same-market runs with overlapping date ranges, including the new one, and the repeated-testing note is appended above 1.

The CLI maps invalid settings to exit 1 with nothing saved, a refused verdict to exit 2 after printing Verdict, Coverage and Disclaimer with no performance figure, and data or store failures to exit 3 (the spec is silent here). All output passes through a scrubber for emails, cookie, crumb and token values.

<details>
<summary>Issues (3)</summary>

1. **Control characters in aws-deployment task 19** (confirmed, non-blocking) — the paragraph the infra hook wrote contains ESC, backspace and tab characters where `\ensureTables`, `\backtest` and `\template` escapes were interpreted, so it reads "sureTables()", "acktest", "emplate.yaml" and "unId". Rewrite that paragraph as plain text.
2. **Trial_Count read-then-write race** (possible, non-blocking) — count and save are separate scan and put calls, so two concurrent CLI runs could both get the same count. Acceptable for a single-user local tool; no action unless runs become concurrent.
3. **Summary items have no TTL** (confirmed, non-blocking) — the result expires after 10 years but its summary remains and `get` then returns null. Irrelevant in practice; note only.

</details>

<details>
<summary>Details</summary>

## Local-only guard and table creation

`ensureTables()` adds Backtests_Table (key `runId`) only when the endpoint is local, so a deployed or AWS-pointed store never creates it. Each `backtests` method calls `assertLocal()` first, so no request is built against a non-local endpoint. The store test covers the exact message for each method against unset, AWS and look-alike endpoints, and checks that the Periods, snapshots and Users tables are unchanged by a backtest save and delete. Diffs for `template.yaml` and `lambda/handler.js` contain no backtest reference, so the "no template or lambda change" decision holds; their other modifications come from earlier specs and are out of scope here.

## Trial_Count and saved result

`put` never overwrites: it generates a new UUID and a strictly increasing createdAt, which keeps newest-first listing stable within the same millisecond. Trial_Count uses `config.from/to`, falling back to the coverage window, with an open end treated as unbounded. The tests cover overlap, no overlap, a third run (count 3 with the warning text) and a separate market. `delete` removes the summary and all result chunks and returns false for an unknown run.

## CLI exit codes and output

Argument errors and config validation failures return 1 before `ensureTables()` or any data load, and the test asserts nothing was saved and no loader was called. A refused run is still saved, so it counts as a trial, then exits 2. `--signal` runs the whole engine, drops the strategy section and saves with `mode: 'signal'`. The scrubber also covers the failure path (exit 3), and the test seeds a fake email and cookie into an error to prove it. The unset-endpoint case is tested with a real child process. The extra options (`--fixed-weights`, `--capital`, `--min-coverage`) go beyond the design list but are needed by the `fixed` weighting method and the starting capital.

## Scope notes

`store.js` also carries `users.list`, `periods.put/get/list` and the Periods table from earlier specs. Only `periods.symbols()` belongs to this slice, and it is read-only. `fast-check` in package.json comes from the engine property tests.

</details>

<details>
<summary>File map</summary>

- lib/store.js: isLocalEndpoint, Backtests_Table, `backtests` and `periods.symbols()` (the Periods and Users additions belong to earlier specs)
- scripts/backtest.mjs: new CLI and report formatter
- package.json: `backtest` script (`capture` script and `fast-check` come from earlier work)
- test/backtest-store-check.mjs, test/backtest-cli-check.mjs: new suites
- .kiro/specs/backtest/tasks.md: tasks 6, 6.1, 6.2, 7, 7.1, 7.2 ticked
- .kiro/specs/aws-deployment/tasks.md: task 19 added (control-character defect)

Full diff: `git diff` plus the untracked files above.

</details>