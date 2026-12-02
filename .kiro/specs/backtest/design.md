# Design Document

## Overview

The backtest feature answers two questions over one engine: **does the score predict forward returns** (Signal_Diagnostics) and **would a rule-based portfolio on the score have made money** (Strategy_Simulation). It is localhost-only: the engine is pure (no network, no database), the CLI and API read saved periods and Yahoo prices through existing code, and results are stored in DynamoDB Local. Nothing is added to `template.yaml` or `lambda/`.

This spec consolidates the former `score-backtest` spec. Its information-coefficient / quantile / factor-sleeve measurement becomes the Signal_Diagnostics layer, which runs first and is attached to every strategy result (Requirement 22).

### Design principles

- **One source of scores.** Every past score comes from `computeMetrics(input, { asOf })` + `buildStockData` in `src/metrics.js` (the Metrics_Engine). The backtest adds no metric formula and no threshold.
- **Pure engine.** `lib/backtest/*` takes plain data in and returns a plain JSON result. All I/O (store, Yahoo, DynamoDB) lives in the CLI, the API and `lib/store.js`.
- **Point-in-time by construction.** Scoring uses only prices dated ≤ Decision_Date and statements whose period end + Publish_Lag ≤ Decision_Date. No live Yahoo key statistics, analyst estimates or current sector P/E enter a past score. This reuses the same `asOf` path that `lib/period-scoring.js` already uses.
- **Honest by default.** Every result carries the Disclaimer_Text, the Non_Point_In_Time_List, the Coverage_Report and a data-sufficiency Verdict, and shows uncertainty (trades, drawdown, hit rate, bootstrap CI) with the same prominence as the return.
- **Deterministic.** Same Run_Config + same input data → identical result, including the bootstrap confidence interval (seeded RNG). Results serialise to plain JSON with no `undefined`, `NaN` or `Infinity`.

### Research reference

The metric research behind the catalog is `report/104_financial_stats_metrics.pdf`. It confirms the existing metric definitions and rule-of-thumb benchmarks; it does not change any formula or threshold. Its external citations are unverified (several links do not match the claims they support), so they are not used to set or justify any threshold. Catalog thresholds keep the sources named in `data/metrics-catalog.json` (`thresholdSource`).

### Precondition

This feature depends on the approved engine-readiness change: in the past-dated path `relativePeVsSector` is treated as live-only (never scored, not counted as a missing scored metric), because point-in-time sector peer P/Es are not stored. The backtest's Score_Coverage and signal measurement assume that behaviour.

## Architecture

```
scripts/backtest.mjs ─┐                         server.js ── lib/api.js (/api/backtest/*)
  (CLI, I/O)          │                            (Express only; NOT lambda/handler.js)
                      │                                         │
                      ▼                                         ▼
        lib/backtest/index.js  runBacktest(runConfig, data) ── pure, no I/O
                      │
   ┌──────────────────┼───────────────────────────────────────────────┐
   ▼            ▼            ▼            ▼            ▼          ▼       ▼
 pit-score   prices      signal       strategy     portfolio  bench-   stats
 (asOf via   (align,    (IC, quant-  (rebalance,  (day sim,   marks    (vol, DD,
  Metrics_   adjusted   iles, sleeves, selection,  costs,     (B&H,    hit, boot-
  Engine)    closes)    risk-adj)     sizing)      slippage)  index)   strap CI)
                      │
         splits (IS/OOS, walk-forward) · guard (verdict) · disclaimer · limitations · fingerprint

lib/store.js: store.backtests.{put,get,list,delete}  +  Backtests_Table in ensureTables()
              (all guarded to Local_Endpoint only; full result gzipped in Cache_Table)
```

### Module responsibilities (`lib/backtest/`)

| Module | Responsibility | Pure? |
|---|---|---|
| `index.js` | `runBacktest(runConfig, data)`: validate config, build Decision_Dates, score the grid once, run signal + strategy, assemble result, fingerprint, guard. `preflight(runConfig, data)`: the shared `prepare()` step plus `verdict()` only, for the Readiness_Check (Req 29). | yes |
| `config.js` | Defaults (the Introduction table), validation and ranges (Req 2.3–2.5), `GUARD` thresholds live in `guard.js`. | yes |
| `pit-score.js` | For a (symbol, Decision_Date): build the `asOf` input from saved periods + prices, call `computeMetrics`/`buildStockData`, return overall + category scores and Score_Coverage. Peer values come from the other Universe symbols' Point_In_Time_Scores on the same date. | yes |
| `prices.js` | Align daily closes to a calendar, "last close on or before" lookup, adjusted-close selection with a "dividends missing" flag. | yes |
| `signal.js` | Quantiles, Top_Minus_Bottom_Spread, Spearman IC, Average_IC, Signal_Hit_Rate, factor sleeves, risk-adjusted group stats. | yes |
| `strategy.js` | Decision_Date logic: evaluate the Entry_Rule and Exit_Rule per symbol, rank buys by overall health score, tie-break by symbol, apply slot caps, and hold the Static_Sleeve. Sizing and cash are delegated to `sizing.js`. | yes |
| `sizing.js` | Size holdings by the Weighting_Method (equal / score / inverse-vol / fixed), enforce the max position weight, hold the Cash_Reserve, keep unfilled slots in cash, apply the Deployment_Cap, and under rebalance-to-target return drifted holdings to target outside the No_Trade_Band (inverse-vol falls back to equal when the window is short). | yes |
| `rules.js` | Parse, serialise and evaluate a Signal_Rule (all-of / any-of / at-least-N-of over Rule_Terms) against a Point_In_Time_Score; an unknown field makes the term false. | yes |
| `rebalance.js` | Build Decision_Dates from the Rebalance_Trigger (periodic every N days/months, or signal-driven) with the minimum-holding and cooldown guards. No calendar dates. | yes |
| `contributions.js` | Apply the Contribution_Plan (Lump_Sum / DCA / Value_Averaging) as dated cash flows; expose flows for the Time_Weighted_Return and the XIRR. | yes |
| `portfolio.js` | Day-by-day simulation with the Static_Sleeve and Contribution_Plan cash flows, trade execution on Execution_Date, commission + slippage, equity curve, Trades list, turnover. | yes |
| `benchmarks.js` | Buy_And_Hold_Benchmark and Index_Benchmark equity curves. | yes |
| `stats.js` | CAGR, annualised volatility, Sharpe/Sortino/Calmar, beta/alpha/tracking error/information ratio vs the index, Max_Drawdown, Hit_Rate, average holding period, Time_Weighted_Return, Money_Weighted_Return (XIRR), seeded percentile bootstrap CI. | yes |
| `splits.js` | In/out-of-sample split by time; walk-forward training/test windows. | yes |
| `guard.js` | `GUARD` thresholds and `verdict(metrics)` → `ok` / `low-confidence` / `refused`, monotonic in sample size. | yes |
| `disclaimer.js` | `Disclaimer_Text` (one fixed string). | yes |
| `limitations.js` | `Non_Point_In_Time_List` (fixed list, Req 5 and 12). | yes |
| `fingerprint.js` | Stable hash of symbols, price date ranges, Period_Record keys and `revisedAt`. | yes |
| `rng.js` | Seeded deterministic RNG (e.g. mulberry32) for the bootstrap. | yes |

### Seams into existing code

- **`src/metrics.js`** — reused unchanged: `computeMetrics`, `buildStockData`, `resolveScore`, `truncateTimeseries` (Publish_Lag). No new exports required beyond what `lib/period-scoring.js` already uses; if `pit-score.js` needs the same past-input shaping, it reuses `lib/period-scoring.js` helpers (`buildPastInput`) rather than duplicating them.
- **`lib/store.js`** — add a `backtests` namespace and the Backtests_Table to `ensureTables()`; reuse the existing gzip/chunk cache helper for the full result. Every backtest read/write first asserts a Local_Endpoint.
- **`lib/api.js`** — add the `/api/backtest/*` handlers to `createApi`, behind the existing `/api/*` session guard; a non-local endpoint returns 403.
- **`server.js`** — register the backtest routes. **`lambda/handler.js`** — must not list them.
- **Frontend** — `backtest.html` + `src/backtest.js`, linked from the dashboard header, with `src/backtest-validate.js` (Form_Validator), `src/backtest-help.js` (hints and guide) and `src/backtest-templates.js` (Strategy_Templates).

## Data flow

### A run (strategy, with signal attached)

1. **Config.** CLI/API build a Run_Config; `config.js` fills defaults and validates ranges (Req 2). Invalid → refuse with the named setting (CLI exit 1, API 400).
2. **Load (I/O layer).** CLI/API read saved Period_Records for the Universe from the store and Yahoo daily prices (strategy symbols + the Index_Benchmark). This is the only I/O. The data bundle passed to the engine is plain objects.
3. **Decision_Dates.** `rebalance.js` builds the Decision_Dates from the Rebalance_Trigger (periodic every N trading days/months, default every 3 months, or signal-driven), not from calendar dates. For a signal-driven trigger the candidate Decision_Dates are every trading day and the rules then filter them, so those dates are known only after the grid is scored (step 4); the minimum-holding and cooldown guards apply when the rules are evaluated. Scoring a daily grid is the expensive case, so scores are cached per (symbol, date) and computed once.
4. **Score the grid once.** For each (symbol, Decision_Date), `pit-score.js` computes the Point_In_Time_Score and Score_Coverage. Peer bands use the other symbols' scores on the same date; fewer than 5 peers with a value → fixed rule (as `resolveScore` does). `relativePeVsSector` is skipped (live-only). Scores are cached in memory and shared by signal and strategy.
5. **Coverage_Report.** `index.js` derives per-symbol coverage and the usable Decision_Date window (Req 3).
6. **Signal_Diagnostics.** `signal.js` runs over the scored grid for the overall score, each category and each sleeve (Req 19–21).
7. **Strategy_Simulation.** `strategy.js` evaluates the Entry_Rule and Exit_Rule to choose targets (plus the Static_Sleeve); `contributions.js` supplies the Contribution_Plan cash flows; `portfolio.js` simulates day by day on Execution_Dates with costs; `benchmarks.js` builds both benchmarks under the same Contribution_Plan; `stats.js` and `splits.js` produce whole-run and segment figures, the standard ratios on the Time_Weighted_Return, the Money_Weighted_Return, and the bootstrap CI.
8. **Guard + assemble.** `guard.js` sets the Verdict; `index.js` attaches Disclaimer_Text, Non_Point_In_Time_List, the signal summary and gate note (Req 22.3), and the input fingerprint. A `refused` verdict returns coverage + reasons + disclaimer and no performance figures.
9. **Persist (I/O layer).** The store writes a summary item to the Backtests_Table and the full gzipped result to the Cache_Table under `backtest:result:<runId>`, computes the Trial_Count, and returns `{ runId, verdict }`.

### Point-in-time guarantee

`pit-score.js` builds the `asOf` input so that: price inputs use only closes dated ≤ Decision_Date; a statement counts only when `periodEnd + PublishLag(kind) ≤ Decision_Date`; `summary`/`sectorPE`/analyst fields are null. A property test removes or mutates any datum dated after the Decision_Date and asserts the score is unchanged (Req 4.8). Trades fill on the Execution_Date (≥ 1 trading day after the Decision_Date), never at the Decision_Date close (Req 4.9).

## Result shape (plain JSON)

```jsonc
{
  "runId": "uuid", "createdAt": "ISO", "schema": 1,
  "config": { /* full Run_Config with defaults filled */ },
  "verdict": { "level": "ok|low-confidence|refused", "reasons": [ { "name", "value", "limit" } ] },
  "disclaimer": "…", "nonPointInTime": [ "…" ],
  "coverage": { "perSymbol": [ { "symbol", "priceFrom", "priceTo", "fy", "quarters",
                                "firstUsable", "lastUsable", "usableCount", "excludedReason?" } ],
                "window": { "firstDate", "lastDate", "minSymbols" } },
  "signal": {
    "horizonDays": 252, "groupCount": 5,
    "components": [ { "name": "health|<category>|Value_Sleeve|Quality_Sleeve|Momentum_Sleeve",
                      "averageIC", "signalHitRate", "topMinusBottom",
                      "groups": [ { "meanReturn", "volatility", "drawdown", "exBenchmark" } ] } ],
    "note?": "overall IC ≤ 0 …"
  },
  "strategy": {
    "segments": { "all": <seg>, "inSample": <seg>, "outOfSample": <seg> },
    "equityCurves": { "strategy": [...], "buyHold": [...], "index": [...] | null },
    "trades": [ { "symbol","entryDate","entryPrice","exitDate","exitPrice",
                  "grossReturn","cost","netReturn","open?","note?" } ],
    "staticSleeve": { "SYM": weight }, "contributions": [ { "date", "amount" } ],
    "allocationSeries": [ { "date", "stocks", "staticSleeve", "cash" } ],
    "sleeveContribution": { "stocks", "staticSleeve", "cash" },
    "costs": { "paid", "paidPctOfStart", "finalEquity0x", "finalEquity1x", "finalEquity2x",
               "turnoverPerYear": [ { "year", "turnover" } ] },
    "walkForward?": { … }
  },
  "trialCount": 1,
  "fingerprint": "…", "seed": 12345
}
// <seg> = { totalReturn, annualReturn?, annualVol, maxDrawdown, finalEquity,
//           trades, openTrades, hitRate, avgNetReturn, avgHoldingDays,
//           sharpe, sortino, calmar, beta, alpha, trackingError, informationRatio,
//           timeWeightedReturn, moneyWeightedReturn?, exReturnVsBuyHold, exReturnVsIndex, confidenceInterval? }
```

`index.js` runs a final pass that rejects `undefined`/`NaN`/`Infinity` (Req 17.3), and a round-trip test asserts `parse(stringify(r))` equals `r` (Req 17.4).

## Storage (DynamoDB Local)

- **Backtests_Table** `stock-dashboard-local-backtests`, partition key `runId`. Summary item: `runId`, `createdAt`, `market`, `universeSize`, `dateRange`, `verdict`, headline figures, `trialCount`. Created by `ensureTables()` only against a Local_Endpoint.
- **Full result** gzipped in the existing Cache_Table under `backtest:result:<runId>`, TTL 10 years, via the existing single-item/chunk helper.
- **Trial_Count** computed at save: count saved runs with the same market and an overlapping date range (including this one).
- **Guard:** `store.backtests.*` and the API throw/return 403 with "Backtest storage is available only against DynamoDB Local" when the endpoint host is not `localhost`/`127.0.0.1`/`::1`. The Periods, snapshots and Users tables are untouched.

## CLI (`scripts/backtest.mjs`)

- `npm run backtest` — run strategy (+ attached signal) over the chosen market/universe, save, print Verdict → Coverage summary → Disclaimer → signal summary → Requirement 10 figures.
- Options: `--market`, `--universe`, `--from`, `--to`, `--entry` (rule), `--exit` (rule), `--rebalance` (periodic `Nd`/`Nm` or `signal`), `--rebalance-mode` (`to-target`/`signal-only`), `--no-trade-band`, `--static-sleeve` (JSON symbol to weight), `--weighting` (`equal`/`score`/`inverse-vol`/`fixed`), `--cash-target`, `--max-deploy`, `--contrib` (`lump`/`dca`/`va`), `--contrib-amount`, `--contrib-every`, `--risk-free`, `--max-positions`, `--max-weight`, `--commission-bps`, `--slippage-bps`, `--oos`, `--walk-forward`, `--seed`, `--horizon`, `--groups`, `--signal` (diagnostics only), `--out <file>` (markdown), `--list`.
- Exit codes: invalid setting → 1 (no save); `refused` verdict → 2 (no performance figures). Output never contains an email, cookie or crumb.
- Default universe: every symbol of the market with saved Period_Records.

## API (`/api/backtest/*`, Express only)

| Route | Behaviour |
|---|---|
| `GET /runs` | List saved runs, newest first. |
| `GET /runs/:runId` | One full result (with disclaimer, non-PIT list, verdict). 404 if unknown. |
| `POST /runs` | Validate (400 on bad config), run, save, return `{ runId, verdict }`. 409 if a run is already in progress (single in-flight run). |
| `DELETE /runs/:runId` | Delete summary + result value. |
| `POST /check` | Readiness_Check (Req 29): same Universe defaulting, validation and data loader as `POST /runs`, then `preflight()`; returns `{ readiness, coverage, universe }`. Saves nothing, not a trial. 400 / 409 / 502 as for a run; it shares the one-at-a-time slot. |

`POST /runs` and `POST /check` share `prepareBacktest(body)` in `lib/api.js` (body shape, default market, default Universe from `store.periods.symbols()`, `validate()`, data load), so the check can never load different data from the run.

All behind the shared `/api/*` session guard (401 without a session). Non-local endpoint → 403 with the Requirement 1.1 error. Registered in `server.js`; absent from `lambda/handler.js`.

## Backtest page (`backtest.html`, `src/backtest.js`)

- Opened from a "Backtest" header link; reads everything from the API; 401 → sign-in message + dashboard link.
- A settings form (Requirement 2 defaults) with a rule builder for the Entry_Rule and Exit_Rule, a Rebalance_Trigger and Rebalance_Mode chooser, a Static_Sleeve editor, a Weighting_Method chooser, Cash_Reserve controls, a Contribution_Plan chooser, a Run button and a signal-only toggle.
- Result order: Disclaimer (top, same size as figures) → Verdict + reasons → Coverage_Report → **signal summary** → Requirement 10 figures → equity-curve chart (strategy + both benchmarks) → allocation-over-time stacked area and per-sleeve contribution (Req 28) → Trades table → Non_Point_In_Time_List → Trial_Count. In-sample and out-of-sample shown side by side.
- `refused` → no return/drawdown/chart. Missing values render as gaps, not zero. API error → message + Retry.
- Reuses the dashboard's existing chart helper; charts set `spanGaps: false`.

### Usability layer (Requirement 29)

```mermaid
flowchart TD
  A[Run pressed] --> B{Form_Validator passes?}
  B -- no --> C[Messages next to the settings, focus the first, no request]
  B -- yes --> D[POST /api/backtest/check]
  D -- 400 --> C
  D -- 200 --> E{readiness}
  E -- blocked --> F[Reasons + what to do + per-stock data; no run]
  E -- thin --> G[Warnings + Run anyway]
  E -- ready --> H[POST /api/backtest/runs]
  G -- Run anyway --> H
  H --> I[Result + saved runs]
```

- **Layout.** Numbered basic sections (template, what to test, buy rule, sell rule, rebalance, money) are always shown. Everything else is inside `<details id="bt-advanced">`, collapsed on load, with a "changed from default" badge (`#bt-adv-changed`). Every Requirement 16 element id is unchanged; each setting is wrapped in `.bt-field[data-field="<id>"]`.
- **Help** (`src/backtest-help.js`). `HELP[fieldId] = { hint, more }` is rendered at load into `#hint-<id>` (with an `ⓘ` button, `aria-expanded`, `aria-controls`), `#more-<id>` and an error line `#err-<id>`; the input's `aria-describedby` names the hint and the error line. `GUIDE_HTML` fills `<details id="bt-guide">`. Labels are plain words with the technical term in brackets, e.g. "Skip small trades (no-trade band)".
- **Form_Validator** (`src/backtest-validate.js`, pure ES module). `checkForm(runConfig, known)` mirrors `validate()` in `lib/backtest/config.js` rule for rule and returns `[{ field, message, path? }]`. It carries its own copy of `DEFAULTS` and `withDefaults`, because the browser cannot load the CommonJS module. `ruleProblems()` returns the child-index path of a bad condition so the page marks that term (`.bt-invalid`). `SETTING_FIELD` maps each server setting name to a form id for 400 errors. `known` holds the catalog category ids and metric keys from `data/metrics-catalog.json`. A missing Universe is allowed (the server then uses every saved stock).
- **Parity rule.** `test/backtest-form-check.mjs` runs a table of more than 80 edge cases through both validators and requires the same valid/invalid answer, the same `DEFAULTS`, and a form field for every setting name in `config.js`. A change to one validator without the other fails that test.
- **Readiness_Check.** `runBacktest` is split into `prepare(config, data)` (series, warm-up, Decision_Dates, scores, Coverage_Report, Data_Guard input) and the simulation. `preflight(runConfig, data)` runs `prepare` and `verdict()` only: `refused` → `blocked` with `diagnose()` as the hint; `low-confidence` without the `completedTrades` reason → `thin`; otherwise `ready`. `runBacktest` output and fingerprints are unchanged by the split.
- **Strategy_Templates** (`src/backtest-templates.js`). Each is `{ id, name, description, config, useWatchlist? }`. Applying one restores the load-time form snapshot, rebuilds the rule builder from the template's rules (`mountRule` accepts any rule shape), then applies the template. "Monthly DCA into my watchlist" and "Use my watchlist" read `GET /api/me` and keep the symbols of the chosen market. An `input`/`change` event or a builder button switches the picker to the hidden option "Custom (edited)".

## Error handling

- **Config errors** surface before any work: CLI exit 1 / API 400 with the named setting. On the page they are caught first by the Form_Validator; a server 400 is shown next to its setting, or in the error panel when the setting has no form field.
- **Missing data** is found before a Run by the Readiness_Check (`blocked`, with the `diagnose()` hint such as "run npm run capture"), so no run is spent on it.
- **Thin data** never throws: it flows into the Coverage_Report and the Verdict (`refused` / `low-confidence`).
- **Walk-forward without a tunable threshold** (the Entry_Rule has no numeric Primary_Threshold to tune) is refused with that reason; the rest of the Run still completes. at an endpoint → run shown without the index and a stated reason (Req 8.3), not an error.
- **Missing dividend-adjusted closes** → plain closes with a per-symbol "dividends missing" mark (Req 6.9).
- **Store/Yahoo failures** in the I/O layer are reported by the CLI (nonzero exit) or API (502), never from the pure engine.

## Testing strategy

- **Offline engine tests** (`node test/*.mjs`, fast-check where a property fits), all with fixtures and no network:
  - Point-in-time invariance (Req 4.8): post-date data cannot change a score.
  - Costs monotonic (Req 7.5): higher cost ⇒ final equity not higher.
  - Guard monotonic (Req 11.9): more dates/trades/symbols never worsens the Verdict; thresholds read from `guard.js`.
  - Hit_Rate ∈ [0,1], Max_Drawdown ∈ [-1,0] (Req 10.6); IC ∈ [-1,1] (Req 19.6).
  - Perfect-ranking fixture ⇒ ordered quantile means (Req 19, perfect-ranking fixture).
  - Forward_Return equals the known close-to-close return of a fixture.
  - Determinism + JSON round trip (Req 17).
  - Benchmark/segment/walk-forward window correctness.
  - Rule parse/serialise round trip and evaluation (unknown field makes the term false; at-least-N-of); the example rules of Requirement 23.11.
  - Rebalance_Trigger: periodic stepping and signal-driven with the minimum-holding and cooldown guards.
  - Contribution_Plan: lump/DCA/VA cash flows, benchmark parity, ratios on the Time_Weighted_Return, and a correct Money_Weighted_Return (XIRR) on a known fixture.
  - Single-symbol run completes and Signal_Diagnostics are skipped with a reason when the universe is below the group count.
  - Rebalance-to-target trades drift back to target outside the No_Trade_Band and leaves within-band positions alone; signal-only trades only on rule changes.
  - A mixed-currency Universe or Static_Sleeve is refused, naming the symbol.
  - Max_Drawdown and ratios are computed on the Time_Weighted_Return curve, so a large contribution cannot mask a drawdown.
  - First usable Decision_Date respects the price warm-up; inverse-vol falls back to equal when the window is short.
  - A signal-driven Run still receives DCA contributions into cash and deploys them subject to the Deployment_Cap.
  - Allocation_Series splits to stocks + static sleeve + cash summing to 1, and the per-sleeve contribution sums to the total return.
- **Local integration test** (DynamoDB Local): Backtest_Store round trip, Trial_Count, list newest-first, delete; API 200/400/401/404/403/409 via a signed-in session helper.
- **Usability (Req 29)**: `backtest-form-check` (offline: validator parity, setting-to-field map, help for every field, templates valid); `backtest-engine-check` (`preflight` is `blocked` exactly when the Run is `refused`, never names the Trade count, covers ready/thin/blocked); `backtest-api-check` (`/check` 200/400/401/403/405/409/502, saves nothing); `backtest-ui-check` (Advanced collapsed, ⓘ by mouse and keyboard, guide, inline errors block Run and clear when fixed, server 400 placed on its field, blocked/thin/ready/failed check, templates, watchlist).
- **Infra guard test**: assert `template.yaml` and `lambda/handler.js` contain no backtest resource or route (Req 18.7).
- **Regression**: the existing suites pass unchanged (Req 18.8).

## What this design does not do

- No change to score formulas or catalog thresholds, with one exception: the category-tabs feature (`.kiro/specs/category-tabs`) changed the catalog (category membership moved; the four YoY growth metrics now use Growth thresholds; nine former info-only metrics are now scored; event fields were added). The Quality_Sleeve is the mean of the Profitability & Balance Sheet and Cash Flow category scores, so those moves change it. Each result records a Catalog_Version, and the page notes runs scored with another catalog as not comparable.
- No new metrics from the research PDF (turnover ratios, debt-to-asset) — out of scope.
- No AWS resource, no `template.yaml`/`lambda/` change, no deploy. Real AWS deployment is tracked separately in `aws-deployment` and comes after this.
