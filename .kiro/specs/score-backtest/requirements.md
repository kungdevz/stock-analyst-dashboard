# Retired: merged into `backtest`

This spec has been consolidated into `.kiro/specs/backtest` and is retired.

The former `score-backtest` measured whether the dashboard's score ranks predict forward
returns (information coefficient, quantile-group spreads, factor sleeves, risk-adjusted
group stats). Those requirements now live in `.kiro/specs/backtest/requirements.md` as the
**Signal_Diagnostics** layer — Requirements 19 to 22 — where they share one engine, one
point-in-time scorer, one price loader, one set of benchmarks and one limitations module
with the Strategy_Simulation.

Nothing was lost in the merge:

| Former score-backtest | Now in backtest |
|---|---|
| Universe and as-of dates (R1) | Requirement 2, 3 (Coverage_Report) |
| As-of scoring reuses the metrics engine (R2) | Requirement 4, 19.1 |
| Forward returns (R3) | Requirement 19.2, 19.3 |
| Quantile grouping and spread (R4) | Requirement 19.4, 19.5 |
| Information coefficient (R5) | Requirement 19.6 |
| Benchmark comparison (R6) | Requirement 19.7 |
| Decomposition by component (R7) | Requirement 19.8 |
| Factor-family decomposition (R14) | Requirement 20 |
| Risk-adjusted outcomes (R15) | Requirement 21 |
| Mandatory limitations (R9) | Requirement 5, 12 |
| Determinism and testing (R11) | Requirement 17, 18.5 |

Reason for the merge: both specs owned `npm run backtest` and both needed the same
point-in-time scoring, price loading, benchmarks and limitations. Neither was implemented
when they were consolidated, so no code moved. See `.kiro/specs/backtest/design.md`.

Do not add requirements here. This folder may be deleted once the team is comfortable the
merge is complete.
