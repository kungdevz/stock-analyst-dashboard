# Requirements Document

## Introduction

This feature measures whether the dashboard's health score, and each of its category scores, predicts forward stock returns. It is a measurement and research tool for the owner, so the owner can see which parts of the score carry any signal and which do not. It is not a claim that the score is profitable, and it is not investment advice. Honesty about the limitations of the measurement is a hard requirement: every report states them.

The backtest reuses the existing scoring code in `src/metrics.js` (`computeMetrics(full, { asOf })` and `buildStockData`). It adds no new metric formulas. For a universe of symbols and a set of as-of dates, it computes the health score and each category score as of each date, then measures the forward return of each stock over a horizon from Yahoo daily prices. It ranks stocks into quantile groups per date, measures each group's forward return and the top-minus-bottom spread, computes the rank correlation between score and forward return (the information coefficient), and compares group returns with a market benchmark. It runs the same measurement for the overall score and for each category score, so the owner sees which part carries signal.

As-of scores can only be computed where statements exist. Yahoo gives 10 years of daily prices but only about 4 fiscal years and 5 quarters of statements, so the usable statement span is about 3 years now and grows as the quarterly-history capture accumulates (roughly 10 years by about 2035). This feature depends on the quarterly-history spec's saved periods data for older as-of scores.

Version 1 is a local on-demand script (`npm run backtest`) and a written markdown report under `docs/`. It reads saved periods from the quarterly-history store plus Yahoo daily prices. It deploys nothing to AWS. There is no new API route and no new dashboard tab in version 1.

## Glossary

- **Metrics_Engine**: The scoring code in `src/metrics.js`, the only place metric formulas are written, exposing `computeMetrics(full, { asOf })` and `buildStockData`.
- **Store**: The DynamoDB store in `lib/store.js`.
- **Periods_Table**: The DynamoDB table of saved statement periods, added by the quarterly-history spec.
- **Period_Record**: One saved item for a symbol and one fiscal period, as defined by the quarterly-history spec.
- **Backtest_Engine**: The code that runs the backtest, reused by the script and by any test.
- **Backtest_Script**: The local command `npm run backtest`.
- **Report**: The markdown output file `docs/backtest-result.md`.
- **Universe**: The set of symbols included in one backtest run.
- **As_Of_Date**: A past date at which a score is computed using only prices and statements available on that date, passed to `computeMetrics` as `asOf`.
- **Horizon**: The forward window over which a return is measured, in trading days or calendar days, default 1 year.
- **Forward_Return**: The price return of a symbol from an As_Of_Date to the end of the Horizon, using Yahoo daily close prices, adjusted for the currency of that symbol.
- **Score_Series**: The set of score values across the Universe for one As_Of_Date and one scored component (the overall health score or one category score).
- **Scored_Component**: The overall health score, one category score, or one Factor_Family produced from `buildStockData`.
- **Factor_Family**: A Scored_Component built by combining one or more catalog categories into a named research factor, one of Value_Sleeve, Quality_Sleeve or Momentum_Sleeve.
- **Value_Sleeve**: The Factor_Family equal to the Relative Value category score.
- **Quality_Sleeve**: The Factor_Family equal to the Profitability category score and the Cash Flow category score combined.
- **Momentum_Sleeve**: The Factor_Family equal to the Price Momentum category score.
- **Volatility**: The standard deviation of the Forward_Return values of the symbols in one Quantile_Group on one As_Of_Date.
- **Drawdown**: The worst-case loss proxy for one Quantile_Group, either the most negative Forward_Return in the group or, where a price path is available, the largest peak-to-trough decline of an equal-weight path of the group.
- **In_Sample**: A measurement run over the same recent period on which the metric thresholds were hand-chosen, so the result is fitted to that period and likely flatters the score.
- **Quantile_Group**: One of N equal-count groups the Universe is sorted into by a Scored_Component on one As_Of_Date, default 5 groups (quintiles), group 1 lowest score and group N highest.
- **Top_Minus_Bottom_Spread**: The mean Forward_Return of the highest Quantile_Group minus the mean Forward_Return of the lowest Quantile_Group, for one Scored_Component.
- **Information_Coefficient**: The Spearman rank correlation between a Score_Series and the matching Forward_Return values across the Universe for one As_Of_Date and one Scored_Component, a number in the range -1 to 1.
- **Average_IC**: The mean of the Information_Coefficient values across all As_Of_Dates for one Scored_Component.
- **Hit_Rate**: The share of As_Of_Dates on which the Top_Minus_Bottom_Spread is greater than zero, for one Scored_Component.
- **Benchmark**: The reference index return over the same As_Of_Date and Horizon: `^GSPC` for United States symbols and `TDEX.BK` for Thai symbols.
- **Survivorship_Bias**: The distortion caused by building the Universe and peer lists only from companies that still trade today, so companies that were delisted are missing from the measurement.
- **Fixture**: A saved offline input file of prices and statements used to run the Backtest_Engine without any network call.
- **Limitations_Section**: The part of the Report that states the limitations of the measurement.
- **README**: `README.md` in the project root.

## Requirements

### Requirement 1: Universe and as-of dates

**User Story:** As the owner, I want to choose which symbols and which past dates the backtest measures, so that I can run it over the span where scores can be computed.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL accept a Universe of symbols as input.
2. THE Backtest_Engine SHALL accept a set of As_Of_Dates as input, defaulting to each fiscal quarter end for which an As_Of_Date score can be computed.
3. WHEN statements for a symbol do not exist on an As_Of_Date, THE Backtest_Engine SHALL exclude that symbol from that As_Of_Date and record the exclusion count.
4. WHEN fewer than two symbols have a score on an As_Of_Date, THE Backtest_Engine SHALL skip that As_Of_Date and record the reason.
5. THE Backtest_Engine SHALL read saved Period_Records from the Store for As_Of_Date scores and SHALL read daily prices from Yahoo.

### Requirement 2: As-of scoring reuses the metrics engine

**User Story:** As the owner, I want the backtest to score past dates with the same code the dashboard uses, so that the measurement reflects the real score.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL compute each As_Of_Date score by calling `computeMetrics` with the As_Of_Date as `asOf` and `buildStockData` from the Metrics_Engine.
2. THE Backtest_Engine SHALL contain no metric formula and SHALL add no scoring rule outside the Metrics_Engine.
3. THE Backtest_Engine SHALL record the overall health score and each category score as the Scored_Components for every symbol and As_Of_Date.
4. WHEN a Scored_Component has no value for a symbol on an As_Of_Date, THE Backtest_Engine SHALL exclude that symbol from that Scored_Component on that As_Of_Date.

### Requirement 3: Forward returns

**User Story:** As the owner, I want the forward return of each stock measured from Yahoo prices, so that I can compare it with the score.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL calculate each Forward_Return as the Yahoo daily close at the end of the Horizon divided by the Yahoo daily close on the As_Of_Date, minus one.
2. THE Backtest_Engine SHALL accept the Horizon as input and SHALL default the Horizon to one year.
3. WHEN a trading day does not fall exactly on the As_Of_Date or the Horizon end, THE Backtest_Engine SHALL use the last close on or before that date.
4. IF a symbol has no price on or before the As_Of_Date or no price on or before the Horizon end, THEN THE Backtest_Engine SHALL exclude that symbol from that As_Of_Date and record the exclusion.
5. THE Backtest_Engine SHALL measure each Forward_Return in the price currency of its own symbol.

### Requirement 4: Quantile grouping and spread

**User Story:** As the owner, I want stocks sorted into score groups per date, so that I can see whether higher-scored stocks return more.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL accept the group count as input and SHALL default the group count to 5.
2. WHEN a Scored_Component has values for the Universe on an As_Of_Date, THE Backtest_Engine SHALL sort the symbols by that Scored_Component into equal-count Quantile_Groups, group 1 lowest and the top group highest.
3. THE Backtest_Engine SHALL calculate the mean Forward_Return of each Quantile_Group per As_Of_Date and the mean across all As_Of_Dates.
4. THE Backtest_Engine SHALL calculate the Top_Minus_Bottom_Spread per As_Of_Date and the mean across all As_Of_Dates for each Scored_Component.
5. WHEN fewer symbols than the group count have a value on an As_Of_Date, THE Backtest_Engine SHALL skip grouping for that As_Of_Date and record the reason.

### Requirement 5: Information coefficient

**User Story:** As the owner, I want the rank correlation between score and forward return, so that I have a single measure of predictive strength.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL calculate the Information_Coefficient as the Spearman rank correlation between the Score_Series and the matching Forward_Return values across the Universe for each As_Of_Date and each Scored_Component.
2. THE Backtest_Engine SHALL produce an Information_Coefficient in the range -1 to 1 inclusive.
3. THE Backtest_Engine SHALL calculate the Average_IC across all As_Of_Dates for each Scored_Component.
4. THE Backtest_Engine SHALL calculate the Hit_Rate for each Scored_Component.
5. IF fewer than two symbols have both a score and a Forward_Return on an As_Of_Date, THEN THE Backtest_Engine SHALL return no Information_Coefficient for that As_Of_Date and record the reason.

### Requirement 6: Benchmark comparison

**User Story:** As the owner, I want group returns compared with a market index, so that I can tell signal from a rising market.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL calculate the Benchmark return over each As_Of_Date and Horizon using `^GSPC` for United States symbols and `TDEX.BK` for Thai symbols.
2. THE Backtest_Engine SHALL report each Quantile_Group mean Forward_Return minus the Benchmark return for the matching market.
3. WHEN the Universe mixes United States and Thai symbols, THE Backtest_Engine SHALL compare each symbol with the Benchmark of its own market.
4. IF the Benchmark has no price on or before an As_Of_Date or Horizon end, THEN THE Backtest_Engine SHALL report the group returns without the Benchmark comparison for that As_Of_Date and record the reason.

### Requirement 7: Decomposition by component

**User Story:** As the owner, I want the same measurement for the overall score and for every category score, so that I can see which part carries signal.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL run the Quantile_Group measurement, the Top_Minus_Bottom_Spread, the Average_IC and the Hit_Rate for the overall health score.
2. THE Backtest_Engine SHALL run the same measurements for each category score produced by `buildStockData`.
3. THE Report SHALL show the Average_IC, the Hit_Rate and the Top_Minus_Bottom_Spread for the overall health score and for each category score side by side.

### Requirement 8: Report content

**User Story:** As the owner, I want a written report, so that I can read the results without rerunning the script.

#### Acceptance Criteria

1. WHEN the Backtest_Script runs, THE Report SHALL be written to `docs/backtest-result.md`.
2. THE Report SHALL state the Universe, the As_Of_Dates used, the Horizon, the group count and the run date.
3. THE Report SHALL show for each Scored_Component the Average_IC, the Hit_Rate, the mean Forward_Return of each Quantile_Group and the mean Top_Minus_Bottom_Spread.
4. THE Report SHALL show the Benchmark comparison for each Scored_Component.
5. THE Report SHALL show the count of symbols and the count of As_Of_Dates used, and the count of symbols excluded with the reason.

### Requirement 9: Mandatory limitations

**User Story:** As the owner, I want every report to state its limitations plainly, so that no one mistakes the measurement for investment advice.

#### Acceptance Criteria

1. WHEN the Backtest_Script runs, THE Report SHALL include a Limitations_Section.
2. THE Limitations_Section SHALL state that the statement history is short, about 3 years now, and grows over time.
3. THE Limitations_Section SHALL state that the measurement has Survivorship_Bias because the Universe and peer lists are today's survivors and delisted companies are missing.
4. THE Limitations_Section SHALL state that the thresholds are hand-chosen and so the result carries overfitting risk.
5. THE Limitations_Section SHALL state that the Forward_Return includes no transaction costs, no taxes and no slippage.
6. THE Limitations_Section SHALL state that the Report is not investment advice.
7. THE Limitations_Section SHALL state that the metric thresholds were hand-chosen on recent data, so any test over that recent period is In_Sample and likely flatters the result, and that a genuine out-of-sample test needs the score frozen before the test window, which happens naturally only as the quarterly-history data accumulates forward from now.
8. THE Backtest_Script SHALL write the Limitations_Section on every run.

### Requirement 10: Run mode

**User Story:** As the owner, I want the backtest to run as a local script on demand, so that it needs no deployment and no live service.

#### Acceptance Criteria

1. WHEN `npm run backtest` runs, THE Backtest_Script SHALL run the backtest and write the Report.
2. THE Backtest_Script SHALL read saved Period_Records from the Store and daily prices from Yahoo.
3. THE Backtest_Script SHALL deploy nothing to AWS and SHALL create, change or delete no AWS resource.
4. THE feature SHALL add no API route and no dashboard tab in version 1.
5. THE Backtest_Script SHALL accept the Universe, the As_Of_Dates, the Horizon and the group count as command options and SHALL use the documented defaults when an option is absent.

### Requirement 11: Determinism and testing

**User Story:** As the owner, I want the backtest to give the same numbers from the same input, so that I can trust and test it.

#### Acceptance Criteria

1. WHEN the Backtest_Engine runs twice on the same Fixture, THE Backtest_Engine SHALL produce the same numbers both times.
2. THE feature SHALL include offline tests that run the Backtest_Engine against Fixtures with no network call.
3. THE tests SHALL assert that every Information_Coefficient is in the range -1 to 1 inclusive.
4. WHEN a Fixture has a Scored_Component that perfectly ranks the Forward_Return, THE tests SHALL assert that the Quantile_Group mean Forward_Returns are ordered from the lowest group to the highest group.
5. THE tests SHALL assert that the Forward_Return of a Fixture equals the known close-to-close return of that Fixture.
6. THE existing test suites SHALL pass after the change.

### Requirement 12: Dependency on quarterly-history

**User Story:** As the owner, I want the backtest to use the saved period history, so that older as-of scores are available as the history accumulates.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL read the As_Of_Date statement data from the Periods_Table provided by the quarterly-history spec.
2. WHERE the Periods_Table holds a saved Period_Record for a symbol and period, THE Backtest_Engine SHALL use that Period_Record for the matching As_Of_Date.
3. WHEN the Periods_Table holds no Period_Record for a symbol and As_Of_Date, THE Backtest_Engine SHALL exclude that symbol from that As_Of_Date and record the reason.
4. THE README SHALL state that the span of the backtest grows as the quarterly-history capture accumulates saved periods.
5. THE README SHALL state that a short backtest of about three years is possible now from the statements Yahoo returns today without waiting, that such a short span is too short to trust, and that a trustworthy multi-year backtest depends on the quarterly-history periods data accumulating over time.
6. THE README SHALL state that prices are not the limiting factor on the backtest span because Yahoo provides ten years of daily prices now.

### Requirement 13: Documentation

**User Story:** As the owner, I want the backtest documented, so that I know how to run it and how to read the result.

#### Acceptance Criteria

1. THE README SHALL describe `npm run backtest`, its options and its defaults.
2. THE README SHALL state that the Report is written to `docs/backtest-result.md`.
3. THE README SHALL state that the backtest is a measurement tool and not investment advice.

### Requirement 14: Factor-family decomposition

**User Story:** As the owner, I want the backtest to measure value, quality and momentum factor families on their own, so that I can see which family carries signal that the equal-weight blend can mask.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL build the Value_Sleeve, the Quality_Sleeve and the Momentum_Sleeve from the catalog category scores produced by `buildStockData`.
2. THE Backtest_Engine SHALL set the Value_Sleeve equal to the Relative Value category score.
3. THE Backtest_Engine SHALL set the Quality_Sleeve equal to the Profitability category score and the Cash Flow category score combined.
4. THE Backtest_Engine SHALL set the Momentum_Sleeve equal to the Price Momentum category score.
5. THE Backtest_Engine SHALL run the Quantile_Group forward returns, the Top_Minus_Bottom_Spread, the Average_IC, the Hit_Rate and the Benchmark comparison for each Factor_Family, using the same method as for the overall health score.
6. THE Report SHALL show the Value_Sleeve, the Quality_Sleeve and the Momentum_Sleeve side by side with the Average_IC, the Hit_Rate and the Top_Minus_Bottom_Spread for each.

### Requirement 15: Risk-adjusted outcomes

**User Story:** As the owner, I want each score group's risk reported alongside its return, so that I can see when a group protects against losses even without beating the benchmark on return.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL calculate the Volatility of each Quantile_Group for each Scored_Component.
2. THE Backtest_Engine SHALL calculate the Drawdown of each Quantile_Group as the most negative Forward_Return in the group.
3. WHERE a price path for an equal-weight Quantile_Group is available, THE Backtest_Engine SHALL calculate the Drawdown as the largest peak-to-trough decline of that path instead.
4. THE Report SHALL show the mean Forward_Return, the Volatility and the Drawdown of each Quantile_Group for each Scored_Component.
5. THE Report SHALL state that quality factors have historically protected against losses more than they have raised raw return, so a Quantile_Group that does not beat the Benchmark on return but has lower Volatility or smaller Drawdown is still informative.

## Out of scope

- Live trading and any order placement.
- Portfolio optimisation and position sizing.
- Intraday prices.
- A dashboard tab or any user interface for the backtest in version 1.
- An API route for the backtest in version 1.
- Data sources other than Yahoo.
- Deploying anything to AWS.
