# Backtest API behind sign-in (tasks 8.1, 8.2)

Adds `/api/backtest/runs` (list, start) and `/api/backtest/runs/:runId` (get, delete) to `lib/api.js`, dispatched from `server.js` after the shared session guard, with a test that checks status codes, the single in-flight run and the Lambda/infra absence. Scope judged: `lib/api.js`, `server.js`, `lib/store.js` (the `backtestsAvailable` flag only), `test/backtest-api-check.mjs`, task ticks. Suites were not re-run; the coder's record (`coder-api.md`) reports the new check, handler-check, auth-check and the other backtest checks all exit 0.

Watch for: nothing blocking. Minor: result GET spreads the stored run and re-assigns `disclaimer`, `nonPointInTime` and `verdict` from the same object, which adds nothing (confirmed). Malformed JSON bodies are handled by the existing `express.json` error path, not by the backtest route (possible; not checked).

**Verdict**: APPROVED

## High-level view

The route sits behind the shared guard: `server.js` calls `auth.guard` first, so every backtest request without a session gets 401 before reaching the handler. Dispatch is by path prefix, so unknown methods and paths under `/api/backtest` return 405/404 from `api.backtest`, not through the stock-route table.

A module-level flag in `createApi` admits one run at a time. It is set synchronously after the check and released in `finally`, so a failed run does not leave a stuck 409. The 409 check runs before validation, which means a malformed second POST during a run returns 409 rather than 400; this is a stated assumption.

Storage is gated twice: `backtestsAvailable` short-circuits to the 403 with the exact error text, and the store's own `assertLocal` (`BACKTEST_NOT_LOCAL`) is mapped to the same 403. The routes exist only in the Express path. `lambda/handler.js` has no backtest route (its diff is an unrelated `history` addition), and `template.yaml` and `lambda/` contain no backtest string. The test enforces this.

<details>
<summary>Issues (2)</summary>

1. **Redundant field re-assignment on result GET** (confirmed, minor) — `{ ...r, disclaimer: r.disclaimer, nonPointInTime: r.nonPointInTime, verdict: r.verdict }` is a no-op; drop it or, better, keep it only if the stored shape could omit them. The test asserts all three are present, so behavior is covered.
2. **Malformed JSON body response** (possible, minor) — a bad JSON POST is rejected by `express.json` before the route; confirm it returns a JSON 400 and not Express's HTML error page. Not in scope of the spec's listed statuses.

</details>

<details>
<summary>Details</summary>

### Status mapping and ordering

POST validates the config after the in-flight check. A non-object body gives 400; an empty universe gives 400 with an `errors` list; `validate` failures and `runBacktest`'s `invalid` result give 400 with the reasons. Data-load failure gives 502 and frees the slot. Save failures and unexpected exceptions give a generic 500 and log only the message, with no stack or config echoed. The test checks that a 400 saves nothing and loads no data, and that a 403 loads no data.

### Test coverage

`test/backtest-api-check.mjs` runs the api in-process against throwaway tables, and a real server on a random port for 401 and signed-in paths. It covers 200/400/401/403/404/409, reads during a run, slot release after success and after failure, the Lambda 404 for both routes, and the infra guard over `template.yaml` and `lambda/`. It also checks the server log has no cookie or email. Not tested: 405 for unsupported methods, and the malformed-JSON path.

### Unrelated changes in the working tree

The tree holds many other uncommitted changes (history route, period merging in `buildFull`, sector P/E rework, template.yaml for other specs). They are outside tasks 8.1/8.2 and were not judged.

</details>

<details>
<summary>File map</summary>

- `lib/api.js`: `api.backtest`, `startBacktest`, default data loader, in-flight flag.
- `server.js`: dispatch `/api/backtest/*` after the guard.
- `lib/store.js`: `backtestsAvailable` flag.
- `test/backtest-api-check.mjs`: new API and infra-guard check.
- `.kiro/specs/backtest/tasks.md`: 8.1 and 8.2 ticked.

Full diff: `git diff` in the repo.

</details>
