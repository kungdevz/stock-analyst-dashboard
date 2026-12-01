# Backtest page and Chrome test (tasks 9.1 and 9.2)

Adds `backtest.html` and `src/backtest.js`: a settings form, a result view and a saved-runs list that read only from `/api/backtest/*`. It also adds a "Backtest" header link in `index.html`, a `/backtest.html` route in `server.js`, `.bt-*`/`.rule-*` styles, and `test/backtest-ui-check.mjs` (59 checks per the coder record). Tasks 9.1 and 9.2 are ticked and parent task 9 is left open. The page matches Requirements 16.1 to 16.10, 22.4 and 28.4. Both artifacts were read in full. The suites were not re-run, and I relied on `coder-page.md`, which records every suite exiting 0.

Watch for: (1) a refused run also hides the signal summary, which the spec does not ask for (confirmed, minor); (2) a failed list refresh after a successful run swallows the open step (confirmed, minor); (3) the new UI check is not wired into any npm script (possible, minor).

**Verdict**: APPROVED

## High-level view

The page computes nothing. It builds a Run_Config from the form, POSTs it, then renders the saved result. An untouched form sends exactly the engine defaults, and the test asserts this with `withDefaults(first)` deep-equal to `withDefaults({})`. That keeps the form and the engine defaults from drifting apart.

The rule builder covers a term (field, operator, threshold, `between` pair) and the all-of, any-of and at-least-N-of groups. It nests to three levels, which matches `MAX_RULE_DEPTH`. The other controls are exposed with their spec defaults: rebalance trigger and mode, the four weightings, cash reserve (minimum and Deployment_Cap), the static sleeve editor, the three contribution plans, costs, split, walk-forward and the signal-only toggle. "No forced investment" is a checked, disabled box. That is a defensible reading, because the engine never forces investment.

The result sections come in the required order: Disclaimer, Verdict, Coverage, signal summary, figures with in-sample and out-of-sample side by side, equity chart, allocation stacked area with sleeve contribution, trades, Non_Point_In_Time_List and Trial_Count. A refused run drops figures, charts and trades. Missing values render as a dash cell, and a null chart point has `spanGaps: false`, so nothing is plotted as zero.

A 401 shows a sign-in message with a link to the dashboard and hides the form. Other errors show the message, the per-setting list and a Retry button that replays the original action (run, open, delete or list). The page stores no tokens and prints no config echo or credentials. All dynamic text goes through `esc()`.

<details>
<summary>Issues (3)</summary>

1. **Refused run hides signal summary (likely)** — `resultHtml` skips `signalHtml` when the verdict is `refused`. Req 16.6 only hides return, drawdown and chart. The Signal_Diagnostics may still be informative, since Req 22.4 puts them above the performance figures. Show the summary when diagnostics exist, or document the choice.
2. **Open skipped after list refresh failure (confirmed)** — in `startRun`, `await loadSaved()` ignores its return value. If the list GET fails after a successful POST, the error panel retries only the list and the new run is never opened. Open the run first, or stop when `loadSaved` returns false.
3. **UI check not in an npm script (possible)** — `package.json` only gained `backtest`. Confirm that `backtest-ui-check.mjs` is run by whatever aggregates the other checks (e2e, auth-ui), or add it.

</details>

<details>
<summary>Details</summary>

## Form to Run_Config contract

`buildConfig` emits the same shape as `lib/backtest/config.js`: `strategy.rebalance` is `{type:'signal'}` or `{type:'periodic',unit,every}`, and `rebalanceMode` is omitted for "Auto" so the engine derives it. `weighting.fixed` is sent only for the fixed method. `contribution.every` is `{unit,n}`. A blank universe is omitted so the API falls back to the saved symbols. `signalOnly` is stripped by `api.js` before validation (line 634), so the engine never sees the unknown key.

The test checks that a nested, `between` and at-least-N builder output passes `validate()`. A deliberately invalid rule yields a 400 whose setting name is shown. This is good coverage for the riskiest control.

## Refused and signal-only views

For a refused run, the test asserts no canvas, no `[data-figure]`, no trades and no Total return, Max drawdown, CAGR or Sharpe wording. It also asserts that the saved-list row shows no percentage, because `renderSaved` nulls the headline for refused and signal runs. A refused run still keeps Disclaimer, Verdict reasons, Coverage, Non_Point_In_Time_List and Trial_Count. Dropping the signal summary there goes beyond Req 16.6 (Issue 1).

## Gaps, 401 and Retry

The gap tests set values to null in saved fixtures. They check null chart points in both the equity and allocation charts, dash cells with `data-gap`, and a missing trade price. The 401 path is exercised against the real server without a session, and the Retry test asserts that the replayed POST body is identical. This is the correct behavior for a transient 500.

In the 401 view `bt-content` stays hidden for the rest of the page's life. That is acceptable, because the only recovery is signing in on the dashboard.

## Saved runs and secrets

Open, Delete (cancel keeps the run, confirm removes it from the list and server, then a 404 on re-fetch) and the newest-first ordering are tested against the real server and DynamoDB Local. The test builds its own session cookie through `test/lib/session.mjs` and stays off port 3000. The page and test do not log or render cookies, tokens or env values. The cookie is set with `httpOnly` in the test browser only.

## Registration

`server.js` serves `/backtest.html` with an explicit route, like `glossary.html`. The coder's finding that `template.yaml`, `lambda/` and deploy scripts need no change is consistent with the diff. Nothing backtest-related was added there, and the Backtest API is Express-only behind the sign-in guard.

</details>

<details>
<summary>File map</summary>

- `backtest.html`: new page (form, result mount, 401 and error panels, saved runs)
- `src/backtest.js`: new module (rule builder, config builder, result rendering, charts, saved runs)
- `index.html`: "Backtest" header link (`#backtest-link`)
- `server.js`: `/backtest.html` route
- `styles.css`: `.backtest-*`, `.bt-*`, `.rule-*` styles
- `test/backtest-ui-check.mjs`: Chrome test, own server and tables
- `.kiro/specs/backtest/tasks.md`: 9.1 and 9.2 ticked

Full diff: `git diff` plus the untracked files above.

</details>
