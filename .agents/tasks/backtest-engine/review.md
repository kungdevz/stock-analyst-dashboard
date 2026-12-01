# Review: backtest engine slice (tasks 1.1-5.3)

Verdict: APPROVED. No blockers.

- Scope: lib/backtest/ and test/backtest-*.mjs are new. tasks.md has 1.1-5.3 and parents 1-5 ticked, 6-11 unticked. The modified lib/store.js, lib/api.js, server.js, template.yaml, README.md and package.json contain no backtest text. Their mtimes (5:38-6:10 PM) precede the first backtest file (10:50 PM), so they come from earlier work, not this slice.
- Purity: every require under lib/backtest/ is a local module, the metrics catalog JSON, lib/period-scoring.js or node:crypto. There is no network or database import.
- Guard: lib/backtest/guard.js refuses only for usable Decision_Dates < 4 or median usable symbols < 5. The symbol condition is exempt when the universe has fewer than 5 symbols. Trade count only lowers confidence. index.js passes completedTrades only after simulation.
- Scores: they come from src/metrics.js through pit-score.js and lib/period-scoring.js. runBacktest adds no new metric formula.
- Refused result: it carries coverage, verdict, disclaimer and notes, with no strategy or signal section. assertPlainJson enforces JSON hygiene.
- Tests: property tests use fast-check with numRuns of 100 or more and the 'Feature: backtest, Property' tag. coder-results.md records all suites as passing. The live section of metrics-check was not run, which is outside this slice.
