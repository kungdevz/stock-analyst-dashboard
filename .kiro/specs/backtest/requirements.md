# Requirements Document

## Introduction

This feature tests whether the dashboard's scores carry a tradeable signal and whether a rule-based portfolio built on them would have made money. It runs on the owner's computer only (Express and DynamoDB Local). It creates no AWS resource, and the real AWS deployment comes after this backtest and is out of scope here.

The feature has two analysis modes that share one engine, one price loader, one point-in-time scorer, one set of benchmarks and one limitations module:

- **Signal_Diagnostics** (runs first): measures whether the score ranks predict forward returns. It sorts the universe into quantile groups by score on each past date, measures each group's forward return and the top-minus-bottom spread, computes the rank correlation between score and forward return (the information coefficient), and decomposes the result by category and by factor sleeve. It makes no trading assumption and charges no cost. It is the cheaper, less bias-prone check that tells the owner whether the strategy is worth trusting.
- **Strategy_Simulation**: simulates a portfolio that buys and sells on user-defined rules over past scores, rebalances on a user-defined trigger (not calendar dates), adds money by lump sum, DCA or value averaging, charges transaction costs and slippage, and compares the result with a buy-and-hold benchmark and a market index using standard risk and return ratios. It supports a single stock or many, plus an optional static sleeve of non-scored assets.

This spec **consolidates and supersedes** the former `.kiro/specs/score-backtest` spec, whose signal-measurement requirements are folded in here as Signal_Diagnostics (Requirements 19 to 22). The `score-backtest` spec is retired; nothing from it is lost.

A backtest result cannot promise profit. Every result states this, and every result shows how uncertain it is: the number of trades, the drawdown, the hit rate and a confidence interval, not only the return.

What the data allows, stated plainly:

| Data | What exists today | Consequence |
|---|---|---|
| Prices | About 10 years of daily prices from Yahoo | Prices do not limit the backtest. |
| Statements | About 4 fiscal years and 5 quarters from Yahoo at the first capture | Saved fundamental history starts short. Scores can be computed for roughly the last 3 years. |
| 10 years of annual history | Only around 2032 | A 10-year fundamental backtest is not possible before then. |
| 40 quarters | Only around 2035 | A 10-year quarterly backtest is not possible before then. |

The backtest therefore reports what history each symbol actually has, flags results that rest on too little data, and refuses to show a headline result when the data is below a hard minimum.

Look-ahead bias is avoided by scoring each decision date only from data that was available on that date: prices up to that date, statements only after the existing publication delay (75 days for annual statements, 50 days for quarterly statements), and no live Yahoo values. Some inputs cannot be made point-in-time with Yahoo data (restated statements, today's sector peers, today's survivors). The feature names these and shows them in every result.

Default strategy rules (the owner can change any of them):

| Setting | Default |
|---|---|
| Market | One market per run: Thai (`TH`) or United States (`US`) |
| Rebalance trigger | User-defined, not calendar dates; default periodic every 3 months. Also periodic every N trading days, or signal-driven (act whenever a held symbol's Exit_Rule or a candidate's Entry_Rule fires) |
| Entry rule | A user-defined Signal_Rule over any metric, category or sleeve score; default "overall health score >= 3.5" |
| Exit rule | A user-defined Signal_Rule; default "overall health score < 3.0" (a symbol satisfying neither rule is kept) |
| Position sizing | Weighting_Method: equal weight (default), score-weighted, inverse-volatility or fixed weights; at most 20 positions, at most 10% of equity per position |
| Cash reserve | Cash is a managed asset: a minimum cash target (default 0%), no forced full investment (unfilled slots stay in cash as a reserve), and a per-rebalance Deployment_Cap (default deploy all) to stagger re-allocation; cash earns the Risk_Free_Rate |
| Rebalancing | Rebalance_Mode: rebalance-to-target on periodic triggers (signal-only on signal-driven), with a No_Trade_Band of 20% relative drift |
| Currency | One currency per run: every Universe and Static_Sleeve symbol must be in the market's currency; no FX conversion |
| Direction | Long only, no leverage, no short selling |
| Execution | Close of the first trading day after the decision date |
| Costs | 10 basis points commission and 10 basis points slippage on each side of each trade |
| Out-of-sample split | The last 30% of decision dates, by time |
| Minimum score coverage | A score counts only when at least 60% of the scored metrics have a value |
| Universe | One or many symbols; a single-symbol run is allowed. Scored stocks plus an optional Static_Sleeve of non-scored assets (ETFs, bond funds) held at fixed weights |
| Contribution plan | Lump sum (default), DCA (fixed amount per period) or value averaging; benchmarks use the same plan |
| Risk-free rate | 0% by default, configurable; used for the Sharpe and Sortino ratios |
| Signal-driven guards | Minimum holding 21 trading days and a per-symbol cooldown, to limit churn |

## Glossary

- **Backtest_Engine**: The pure code in `lib/backtest/` that scores past dates, applies the rules, simulates the portfolio and computes statistics. It makes no network call and no database call itself.
- **Backtest_CLI**: The local command `npm run backtest` (`scripts/backtest.mjs`).
- **Backtest_API**: The Express routes under `/api/backtest/`, registered in `server.js` only.
- **Backtest_Page**: The page `backtest.html` and its script, opened from a link in the dashboard.
- **Readiness_Check**: A read-only check before a Run (`POST /api/backtest/check`). It loads the same data as a Run and predicts the Verdict as `ready`, `thin` (the Run would be `low-confidence`) or `blocked` (the Run would be `refused`). It saves nothing and is not counted in the Trial_Count.
- **Strategy_Template**: A named, ready-made partial Run_Config offered on the Backtest_Page as a starting point.
- **Form_Validator**: The browser-side checks in `src/backtest-validate.js`. They mirror the server's Run_Config validation in plain words and name the form field to mark.
- **Backtest_Store**: The part of `lib/store.js` that saves and reads backtest runs.
- **Backtests_Table**: The DynamoDB Local table `stock-dashboard-local-backtests`, partition key `runId`.
- **Metrics_Engine**: The scoring code in `src/metrics.js` (`computeMetrics`, `resolveScore`), the only place metric formulas are written.
- **Periods_Table**: The saved statement periods from the quarterly-history spec.
- **Period_Record**: One item in the Periods_Table for a symbol and one fiscal period.
- **Run**: One execution of the Backtest_Engine with one Run_Config.
- **Run_Config**: The inputs of a Run: market, Universe, date range, Strategy_Config, Cost_Config and split settings.
- **Strategy_Config**: The Rebalance_Trigger, the Entry_Rule, the Exit_Rule, the Static_Sleeve, maximum positions, maximum position weight and execution lag.
- **Rebalance_Trigger**: How Decision_Dates are produced without calendar dates: periodic (every N trading days or months, default every 3 months) or signal-driven (checked every trading day, acting when Entry/Exit rules fire), throttled by a minimum holding period and a per-symbol cooldown.
- **Signal_Rule**: A boolean combination of Rule_Terms using all-of (AND), any-of (OR) and at-least-N-of (K of M), nestable to at most 3 levels.
- **Rule_Term**: A comparison of a Rule_Field to a threshold with an operator (>=, >, <=, <, ==, between).
- **Rule_Field**: The overall health score, a category score, a Factor_Family score, a catalog metric's score (1 to 5) or a catalog metric's value, each by a stable key.
- **Primary_Threshold**: The one numeric threshold of the Entry_Rule that Walk_Forward tunes.
- **Static_Sleeve**: An optional set of non-scored assets held at fixed target weights (for example a bond ETF), with the rule-driven stock sleeve filling the remainder.
- **Weighting_Method**: How the rule-driven holdings are sized: equal (default), score (proportional to the overall health score), inverse-vol (proportional to one over trailing volatility) or fixed (user weights), each capped at the maximum position weight.
- **Cash_Reserve**: Cash treated as a managed asset: a minimum cash target, the choice not to force full investment (so unfilled slots stay in cash), and a per-rebalance Deployment_Cap; cash earns the Risk_Free_Rate.
- **Deployment_Cap**: The maximum fraction of available cash deployed at a single Decision_Date, to stagger re-allocation.
- **Rebalance_Mode**: Whether a periodic rebalance returns drifted positions to their target weights (rebalance-to-target) or only acts on Entry/Exit signals (signal-only). Default rebalance-to-target for periodic triggers, signal-only for signal-driven triggers.
- **No_Trade_Band**: The relative drift a position may have from its target weight before a rebalance-to-target trades it, to avoid churn. Default 20%.
- **Allocation_Series**: The daily split of portfolio value between the rule-driven stock sleeve, the Static_Sleeve and cash.
- **Contribution_Plan**: How money enters the portfolio over time: Lump_Sum, DCA or Value_Averaging.
- **Lump_Sum**: Invest all starting capital at the first Execution_Date.
- **DCA**: Contribute a fixed cash amount each contribution period, invested at the current target weights.
- **Value_Averaging**: Each period move the portfolio toward a target equity path that grows by a set increment; by default only top up toward target, never sell down.
- **Risk_Free_Rate**: The annual rate subtracted from returns for the Sharpe and Sortino ratios, default 0.
- **Sharpe_Ratio**: Annualised excess return over the Risk_Free_Rate divided by annualised volatility, on the Time_Weighted_Return.
- **Sortino_Ratio**: Annualised excess return divided by annualised downside deviation.
- **Calmar_Ratio**: CAGR divided by the absolute value of Max_Drawdown.
- **Time_Weighted_Return**: The Equity_Curve return with external contributions removed, used for every ratio figure.
- **Money_Weighted_Return**: The internal rate of return (XIRR) of the actual cash flows, reported for the investor's experience.
- **Cost_Config**: The commission and slippage in basis points per side.
- **Universe**: The list of symbols in a Run. All symbols belong to one market.
- **Decision_Date**: A rebalance date on which the rules read scores and choose the target portfolio.
- **Execution_Date**: The first trading day after a Decision_Date, on which trades happen at the close.
- **Publish_Lag**: The delay after a fiscal period end before its statements count as available: 75 days for annual statements and 50 days for quarterly statements, as in `truncateTimeseries` in `src/metrics.js`.
- **Point_In_Time_Score**: The overall health score of a symbol on a Decision_Date, computed with `computeMetrics(input, { asOf })` from prices up to the Decision_Date and statements published by the Decision_Date.
- **Score_Coverage**: The share of scored (non-info) metrics that have a value for a symbol on a Decision_Date.
- **Coverage_Report**: The per-symbol statement of what history exists: price range, number of saved fiscal years, number of saved quarters, first and last usable Decision_Date, and the count of usable Decision_Dates.
- **Trade**: One completed buy followed by its sell (a round trip). An open position at the end of a Run counts as an open trade, marked at the last close.
- **Hit_Rate**: The share of completed Trades with a net return above zero, after costs.
- **Max_Drawdown**: The largest peak-to-trough fall of the daily equity curve, as a negative fraction.
- **Equity_Curve**: The daily portfolio value of a Run after costs.
- **Buy_And_Hold_Benchmark**: An equal-weight portfolio of the scored Universe only (not the Static_Sleeve), bought on the first Execution_Date under the same Contribution_Plan, with the same entry costs, and never rebalanced.
- **Index_Benchmark**: The market index return over the same dates: `^GSPC` (S&P 500) for `US` and `TDEX.BK` for `TH`. `TDEX.BK` is a SET50 index fund used as a proxy because Yahoo returns no daily history for the SET index itself.
- **In_Sample_Segment**: The earlier part of the Decision_Dates in a Run.
- **Out_Of_Sample_Segment**: The later part of the Decision_Dates in a Run, never used to choose settings.
- **Walk_Forward**: A repeated procedure that chooses settings on a training window of Decision_Dates and applies them to the next test window.
- **Trial_Count**: The number of saved Runs on the same Universe and an overlapping date range, including the current Run. It measures how many configurations the owner tried on the same data.
- **Data_Guard**: The code that decides a Run's Verdict.
- **Verdict**: One of `ok`, `low-confidence` or `refused`.
- **Confidence_Interval**: A 95% percentile bootstrap interval of the mean excess return per rebalance period, computed with a seeded random generator.
- **Disclaimer_Text**: The fixed sentence in `lib/backtest/disclaimer.js` that states a backtest cannot promise profit and is not investment advice.
- **Non_Point_In_Time_List**: The fixed list in `lib/backtest/limitations.js` of inputs that are not point-in-time.
- **Signal_Diagnostics**: The analysis mode that measures whether a Scored_Component's ranks predict forward returns, without any trading rule or cost. Implemented in `lib/backtest/signal.js`.
- **Strategy_Simulation**: The analysis mode that simulates the rule-based portfolio with costs, implemented in `lib/backtest/strategy.js` and `lib/backtest/portfolio.js`.
- **Horizon**: The forward window over which a Signal_Diagnostics return is measured, default one year, taken from the last daily close on or before the window end.
- **Forward_Return**: The price return of a symbol from a Decision_Date to the end of the Horizon, from Yahoo daily closes, measured in that symbol's own currency.
- **Scored_Component**: The overall health score, one category score, or one Factor_Family, as produced by `buildStockData`.
- **Score_Series**: The set of one Scored_Component's values across the Universe for one Decision_Date.
- **Factor_Family**: A Scored_Component built by combining catalog categories into a named research sleeve: Value_Sleeve (Relative Value), Quality_Sleeve (Profitability and Cash Flow combined) or Momentum_Sleeve (Price Momentum).
- **Quantile_Group**: One of N equal-count groups the Universe is sorted into by a Scored_Component on one Decision_Date, default 5 (quintiles), group 1 lowest score and group N highest.
- **Top_Minus_Bottom_Spread**: The mean Forward_Return of the highest Quantile_Group minus that of the lowest, for one Scored_Component.
- **Information_Coefficient**: The Spearman rank correlation between a Score_Series and the matching Forward_Return values across the Universe for one Decision_Date and one Scored_Component, in the range -1 to 1.
- **Average_IC**: The mean Information_Coefficient across all Decision_Dates for one Scored_Component.
- **Signal_Hit_Rate**: The share of Decision_Dates on which the Top_Minus_Bottom_Spread is greater than zero, for one Scored_Component. (Distinct from the strategy's Hit_Rate over Trades.)
- **Group_Volatility**: The standard deviation of the Forward_Return values within one Quantile_Group on one Decision_Date.
- **Group_Drawdown**: The most negative Forward_Return in a Quantile_Group, or, where an equal-weight price path for the group is available, the largest peak-to-trough decline of that path.
- **Local_Endpoint**: A DynamoDB endpoint whose host is `localhost`, `127.0.0.1` or `::1`.
- **Session**: A signed-in Cognito-backed session.
- **README**: `README.md` in the project root.

## Requirements

### Requirement 1: Localhost only

**User Story:** As the owner, I want the backtest to run only against my local machine, so that it can never create or change real AWS resources before I launch.

#### Acceptance Criteria

1. IF the DynamoDB endpoint is not a Local_Endpoint, THEN THE Backtest_Store SHALL refuse every backtest read and write and return the error "Backtest storage is available only against DynamoDB Local".
2. IF the DynamoDB endpoint is not set, THEN THE Backtest_CLI SHALL stop before any network call and print the same error.
3. THE Backtest_API SHALL be registered in `server.js` and SHALL be absent from `lambda/handler.js`.
4. THE feature SHALL add no resource to `template.yaml` and no `backtest` entry to `lambda/`.
5. THE Backtests_Table SHALL be created by `ensureTables()` against DynamoDB Local only.
6. THE Backtest_Engine SHALL make no network call and no database call.

### Requirement 2: Run configuration and strategy defaults

**User Story:** As the owner, I want sensible default rules that I can change, so that I can run a first backtest without choosing every setting.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL accept a Run_Config with the market, the Universe, the start and end dates, the Strategy_Config, the Cost_Config and the split settings.
2. WHERE a setting is absent, THE Backtest_Engine SHALL use the default in the table of the Introduction.
3. IF the Universe contains symbols from more than one market, THEN THE Backtest_Engine SHALL refuse the Run with the reason "One market per run".
4. IF the Entry_Rule or the Exit_Rule is malformed (unknown field, bad operator, out-of-range threshold, or empty), THEN THE Backtest_Engine SHALL refuse the Run and name the fault.
5. IF a setting is outside its valid range, THEN THE Backtest_Engine SHALL refuse the Run and name the setting. The valid ranges are: score thresholds 0 to 5, maximum positions 1 to 100, maximum position weight above 0 and at most 1, execution lag 1 to 5 trading days, each cost 0 to 500 basis points, the cash target 0 to 1, and the Deployment_Cap above 0 and at most 1.
6. WHERE the Universe is absent, THE Backtest_CLI SHALL use every symbol of the chosen market that has saved Period_Records.
7. THE Backtest_Engine SHALL record the full Run_Config, with defaults filled in, in the result.
8. THE Backtest_Engine SHALL accept a Rebalance_Trigger and SHALL refuse the Run, naming the fault, WHEN it is neither a periodic interval (1 to 756 trading days, or 1 to 36 months) nor a signal-driven trigger.
9. THE Backtest_Engine SHALL accept a Static_Sleeve of non-scored assets with target weights, and SHALL refuse the Run WHEN a weight is below 0 or the weights sum above 1.
10. THE Backtest_Engine SHALL accept a Contribution_Plan of Lump_Sum, DCA or Value_Averaging with an amount and a cadence, and a Risk_Free_Rate at or above 0, and SHALL refuse the Run WHEN the plan is unknown or the amount is below 0.
11. THE Backtest_Engine SHALL accept a Weighting_Method of equal, score, inverse-vol or fixed, a Cash_Reserve target from 0 to 1 and a Deployment_Cap above 0 and at most 1, and SHALL refuse the Run WHEN the method is unknown, a bound is exceeded, or fixed weights name an absent symbol or sum above 1.
12. THE Backtest_Engine SHALL accept a Rebalance_Mode of rebalance-to-target or signal-only and a No_Trade_Band from 0 to 1, and SHALL refuse the Run WHEN the mode is unknown or the band is out of range.

### Requirement 3: Data coverage report

**User Story:** As the owner, I want to see what history each symbol actually has, so that I know what the result rests on.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL produce a Coverage_Report for every symbol in the Universe.
2. THE Coverage_Report SHALL state, for each symbol, the first and last daily price date, the number of saved fiscal years, the number of saved quarters, the first and last usable Decision_Date and the number of usable Decision_Dates.
3. THE Backtest_Engine SHALL count a Decision_Date as usable for a symbol only when the symbol has a Point_In_Time_Score with Score_Coverage at or above the minimum and a price on the Execution_Date.
4. WHEN a symbol has no usable Decision_Date, THE Backtest_Engine SHALL list it as excluded with the reason.
5. THE Backtest_Engine SHALL state the earliest and latest Decision_Date at which at least the minimum number of symbols have a usable score.
6. THE Backtest_Page and THE Backtest_CLI SHALL show the Coverage_Report before any performance figure.

### Requirement 4: Point-in-time scoring

**User Story:** As the owner, I want each past decision to use only data that existed on that date, so that the result is not inflated by look-ahead bias.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL compute each Point_In_Time_Score with `computeMetrics` and `resolveScore` from the Metrics_Engine, and SHALL add no metric formula.
2. THE Backtest_Engine SHALL use only daily closes dated on or before the Decision_Date for every price input of a Point_In_Time_Score.
3. THE Backtest_Engine SHALL use only statements whose fiscal period end plus the Publish_Lag is on or before the Decision_Date.
4. THE Backtest_Engine SHALL pass no live Yahoo key statistics, no analyst estimates and no current sector P/E into a Point_In_Time_Score, so metrics that need them have no value.
5. THE Backtest_Engine SHALL recompute each score at the Decision_Date and SHALL NOT read the `scores` stored in a Period_Record, because those scores use the price at the fiscal period end and ignore the Publish_Lag.
6. WHEN a score uses peer bands, THE Backtest_Engine SHALL build the peer values from the Point_In_Time_Scores of the other Universe symbols on the same Decision_Date.
7. WHEN fewer than 5 other symbols have a value for a metric on a Decision_Date, THE Backtest_Engine SHALL score that metric with the fixed rule, as `resolveScore` does.
8. THE Backtest_Engine SHALL produce the same Point_In_Time_Score for a symbol and Decision_Date when any price or statement dated after the Decision_Date is changed or removed.
9. THE Backtest_Engine SHALL execute each trade on the Execution_Date, at least one trading day after the Decision_Date, and SHALL NOT use the Decision_Date close as the trade price.
10. THE Backtest_Engine SHALL require, for the first usable Decision_Date, enough prior daily closes to warm up the price-momentum metrics and the inverse-volatility window, and SHALL exclude earlier Decision_Dates with the reason "insufficient price warm-up".

### Requirement 5: Disclosure of what is not point-in-time

**User Story:** As the owner, I want the result to say which inputs still carry look-ahead or selection bias, so that I discount it accordingly.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL attach the Non_Point_In_Time_List to every result.
2. THE Non_Point_In_Time_List SHALL state that Yahoo returns restated statement values and not the figures first published.
3. THE Non_Point_In_Time_List SHALL state that sector, industry and peer membership are today's, not those of the Decision_Date.
4. THE Non_Point_In_Time_List SHALL state that Yahoo analyst estimates, forward P/E and PEG are not available for past dates and so are left out of past scores.
5. THE Non_Point_In_Time_List SHALL state that the Universe contains today's listed companies and so excludes companies delisted or acquired during the period (survivorship bias).
6. THE Non_Point_In_Time_List SHALL state that Yahoo split-adjusted historical prices combined with as-reported per-share figures can distort per-share metrics around share splits.
7. THE Non_Point_In_Time_List SHALL state that the score thresholds were hand-chosen on recent data, so a test over that period is in-sample in the sense of the dashboard's own tuning.
8. THE Non_Point_In_Time_List SHALL state that the 75-day and 50-day Publish_Lag values are assumptions, and that actual filing dates can be later.
9. THE Backtest_Page, THE Backtest_CLI and the stored result SHALL show the Non_Point_In_Time_List.

### Requirement 6: Portfolio simulation

**User Story:** As the owner, I want the portfolio simulated day by day with explicit rules, so that I can follow every trade.

#### Acceptance Criteria

1. WHEN a Decision_Date arrives, THE Backtest_Engine SHALL select for purchase every scored symbol that is not held, whose Entry_Rule is true and whose Exit_Rule is false on that date's Point_In_Time_Score.
2. WHEN a Decision_Date arrives, THE Backtest_Engine SHALL select for sale every held scored symbol whose Exit_Rule is true on that date's Point_In_Time_Score, and WHEN both rules are true for a held symbol THE Backtest_Engine SHALL sell (the Exit_Rule takes precedence). THE Static_Sleeve assets are always held and are not subject to the Entry_Rule or Exit_Rule.
3. WHEN a held symbol has no usable Point_In_Time_Score on a Decision_Date, THE Backtest_Engine SHALL keep the position and record a "no score" note for that symbol and date.
4. WHEN more symbols qualify for purchase than free position slots remain, THE Backtest_Engine SHALL rank the candidates by overall health score descending, break ties by symbol in ascending alphabetical order, and fill the free slots in that order.
5. THE Backtest_Engine SHALL size each position by the Weighting_Method among the target holdings, cap each at the maximum position weight, hold at least the Cash_Reserve target in cash, and hold any undeployed weight as cash.
6. THE Backtest_Engine SHALL keep every position weight at or above 0, the sum of position weights plus cash at 1, and the number of positions at or below the maximum.
7. THE Backtest_Engine SHALL trade only on Execution_Dates.
8. WHEN no price exists on or after an Execution_Date for a symbol selected for trade, THE Backtest_Engine SHALL skip that trade and record the reason.
9. THE Backtest_Engine SHALL use dividend-adjusted closes when Yahoo provides them, and WHEN they are absent for a symbol, THE Backtest_Engine SHALL use plain closes and mark the symbol "price return only, dividends missing".
10. THE Backtest_Engine SHALL record every Trade with symbol, entry date, entry price, exit date, exit price, gross return, cost paid and net return.

### Requirement 7: Transaction cost and slippage

**User Story:** As the owner, I want trading costs included, so that the result is not flattered by free trading.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL charge the commission of the Cost_Config on the traded value of each buy and each sell.
2. THE Backtest_Engine SHALL apply the slippage of the Cost_Config against the trader on each buy and each sell, so a buy fills above the close and a sell fills below the close.
3. THE Backtest_Engine SHALL report the total cost paid as an amount and as a share of the starting equity.
4. THE Backtest_Engine SHALL report the final equity at zero cost, at the configured cost and at twice the configured cost.
5. FOR ALL Runs, the final equity at a higher cost SHALL be less than or equal to the final equity at a lower cost on the same inputs.
6. THE Backtest_Engine SHALL report the annual turnover, defined as the sum of traded value divided by average equity, per year.

### Requirement 8: Benchmarks

**User Story:** As the owner, I want my strategy compared with simply holding the same stocks and with the market, so that I can tell whether the score added anything.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL compute the Buy_And_Hold_Benchmark Equity_Curve over the same dates as the strategy, as an equal-weight portfolio of the scored Universe only (excluding the Static_Sleeve), under the same Contribution_Plan as the strategy.
2. THE Backtest_Engine SHALL compute the Index_Benchmark Equity_Curve over the same dates, with `^GSPC` for `US` and `TDEX.BK` for `TH`.
3. IF the Index_Benchmark has no price for the first or last date of the Run, THEN THE Backtest_Engine SHALL show the Run without the Index_Benchmark and state the reason.
4. THE Backtest_Engine SHALL report, for the strategy and for each benchmark, the total return, the annualised return, the annualised volatility, the Max_Drawdown and the final equity.
5. THE Backtest_Engine SHALL report the strategy's excess return over each benchmark, both as a total and per rebalance period.
6. THE result SHALL state that `TDEX.BK` is a SET50 index fund used as a proxy for the Thai market.
7. THE Backtest_Engine SHALL report the annualised return only when the Run spans at least one year, and SHALL otherwise report the total return only.
8. THE Backtest_Engine SHALL report, for the strategy and each benchmark, the CAGR, the annualised volatility, the Sharpe_Ratio, the Sortino_Ratio, the Calmar_Ratio, and the beta, alpha, tracking error and information ratio versus the Index_Benchmark, all computed on the Time_Weighted_Return.
9. WHEN a Contribution_Plan other than Lump_Sum is used, THE Backtest_Engine SHALL apply the same Contribution_Plan to both benchmarks, SHALL compute every ratio on the Time_Weighted_Return, and SHALL also report the Money_Weighted_Return (XIRR) of the actual cash flows for the strategy and each benchmark.

### Requirement 9: In-sample, out-of-sample and walk-forward

**User Story:** As the owner, I want the result split into an in-sample part and an out-of-sample part, so that I do not tune the rules to the past.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL split the Decision_Dates by time into the In_Sample_Segment and the Out_Of_Sample_Segment, with the Out_Of_Sample_Segment holding the last share of dates set by the split setting (default 30%).
2. THE Backtest_Engine SHALL place every Out_Of_Sample_Segment Decision_Date after every In_Sample_Segment Decision_Date.
3. THE Backtest_Engine SHALL report the statistics of Requirement 10 separately for the In_Sample_Segment and the Out_Of_Sample_Segment, and for the whole Run.
4. THE Backtest_Engine SHALL apply the same Strategy_Config to both segments and SHALL NOT change any setting based on the Out_Of_Sample_Segment.
5. WHERE Walk_Forward is turned on, THE Backtest_Engine SHALL tune the Primary_Threshold of the Entry_Rule over the grid 3.0, 3.5 and 4.0 on each training window, set the Exit_Rule's matching threshold to the chosen value minus 0.5, keep all other parts of the rules fixed, and apply the choice to the following test window.
6. WHERE Walk_Forward is turned on, THE Backtest_Engine SHALL choose the settings of a test window using only data dated before the first Decision_Date of that test window.
7. WHERE Walk_Forward is turned on, THE Backtest_Engine SHALL use non-overlapping test windows and SHALL report the stitched result of the test windows only.
8. IF Walk_Forward is turned on and fewer Decision_Dates exist than one training window plus one test window, THEN THE Backtest_Engine SHALL refuse the walk-forward part with the reason and the number of dates missing.
9. THE Backtest_Engine SHALL state in the result that the Out_Of_Sample_Segment is out of sample in time only, because the score thresholds were hand-chosen on recent data.

### Requirement 10: Uncertainty and risk figures

**User Story:** As the owner, I want to see how uncertain the result is, so that I do not trust a return figure alone.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL report, for the whole Run and for each segment, the number of completed Trades, the number of open Trades, the Hit_Rate, the average net return per Trade, the average holding period in days, the Max_Drawdown, the annualised volatility, the Sharpe_Ratio, the Sortino_Ratio and the Calmar_Ratio.
2. THE Backtest_Engine SHALL report the Confidence_Interval of the mean excess return per rebalance period over the Buy_And_Hold_Benchmark.
3. THE Backtest_Engine SHALL compute the Confidence_Interval with a seeded random generator, with the seed stored in the result.
4. THE Backtest_Engine SHALL report the number of Decision_Dates used and the number of symbols with a usable score on each Decision_Date.
5. IF fewer than 2 rebalance periods exist, THEN THE Backtest_Engine SHALL report no Confidence_Interval and state the reason.
6. FOR ALL results, THE Hit_Rate SHALL be between 0 and 1 inclusive, and THE Max_Drawdown SHALL be between -1 and 0 inclusive.
7. THE Backtest_Page SHALL show the number of Trades, the Max_Drawdown, the Hit_Rate and the Confidence_Interval in the same panel as the return, with the same prominence.
8. THE Backtest_Engine SHALL compute the Max_Drawdown and every risk and ratio figure on the Time_Weighted_Return (unit-value) Equity_Curve, not on the raw equity curve that includes contributions, so deposits cannot mask a drawdown.

### Requirement 11: Data sufficiency verdict

**User Story:** As the owner, I want the tool to refuse or flag results that rest on too little data, so that a short or thin run cannot look like proof.

#### Acceptance Criteria

1. THE Data_Guard SHALL set the Verdict to `refused` WHEN the Run has fewer than 4 usable Decision_Dates, OR fewer than 5 symbols with a usable score on the median Decision_Date. A small number of completed Trades does not by itself cause a refusal, because buy-and-hold, DCA and single-stock runs make few Trades.
2. WHEN the Verdict is `refused`, THE Backtest_Engine SHALL return the Coverage_Report, the reasons and the Disclaimer_Text, and SHALL return no return, drawdown or benchmark-comparison figure.
3. THE Data_Guard SHALL set the Verdict to `low-confidence` WHEN the Verdict is not `refused` AND at least one of these holds: fewer than 12 usable Decision_Dates, fewer than 30 completed Trades (including fewer than 10), fewer than 20 symbols in the Universe with a usable score, a span shorter than 3 years, or fewer than 4 Decision_Dates in the Out_Of_Sample_Segment.
4. THE Data_Guard SHALL set the Verdict to `ok` WHEN no condition of criteria 1 and 3 holds.
5. WHEN the Verdict is `low-confidence`, THE Backtest_Engine SHALL list every failed condition with its measured value and its limit.
6. THE Backtest_Page SHALL show the Verdict and its reasons above every performance figure, and SHALL label a `low-confidence` result "illustrative, not evidence".
7. THE Backtest_Engine SHALL keep the thresholds of this requirement in one module so that a test can read them.
8. WHEN the Verdict is `ok`, THE result SHALL still carry the Disclaimer_Text and the Non_Point_In_Time_List.
9. FOR ALL Runs, increasing the number of Decision_Dates, Trades or symbols with the other inputs unchanged SHALL NOT make the Verdict worse.
10. WHEN the Universe has fewer symbols than the Quantile_Group count, THE Data_Guard SHALL NOT apply the symbol-count condition of criteria 1 and 3, and THE Backtest_Engine SHALL skip the Signal_Diagnostics with the reason "universe too small for a cross-section"; the Strategy_Simulation and the other Verdict conditions still apply.

### Requirement 12: Bias and sample-size disclosure in every result

**User Story:** As the owner, I want survivorship bias, the small sample and repeated testing stated in every result, so that I read the numbers with the right caution.

#### Acceptance Criteria

1. THE result SHALL state that the Universe is made of today's survivors and name the symbols count of the Universe.
2. THE result SHALL state the sample size as the number of Decision_Dates, symbols and Trades.
3. THE Backtest_Store SHALL compute the Trial_Count when a Run is saved, and THE result SHALL show it.
4. WHEN the Trial_Count is greater than 1, THE result SHALL state "You have tested N configurations on this data; the best one is likely to look better than it will perform".
5. THE result SHALL state that fundamentals history grows only as the quarterly-history capture accumulates, with 10 years of annual history around 2032 and 40 quarters around 2035.
6. THE result SHALL state that liquidity, market impact, taxes, dividend withholding and trading halts are not modelled.
7. THE result SHALL state that fractional shares are assumed and that share lots (for example the Thai 100-share board lot) and minimum tick sizes are not modelled.

### Requirement 13: Result storage in DynamoDB Local

**User Story:** As the owner, I want every run saved locally, so that I can reopen it and compare runs.

#### Acceptance Criteria

1. THE Backtest_Store SHALL save each Run as a summary item in the Backtests_Table with `runId`, `createdAt`, market, Universe size, date range, Verdict, headline figures and the Trial_Count.
2. THE Backtest_Store SHALL save the full result (Equity_Curves, Trades, scores, Coverage_Report, limits) as a compressed value in the Cache_Table under the key `backtest:result:<runId>`, with a time-to-live of 10 years.
3. WHEN a saved Run is read, THE Backtest_Store SHALL return a result equal to the result that was saved.
4. THE Backtest_Store SHALL list saved Runs newest first.
5. THE Backtest_Store SHALL delete a saved Run and its result value on request.
6. THE Backtest_Store SHALL leave the Periods_Table, the daily snapshots table and the Users table unchanged.
7. THE Backtest_Store SHALL give every Run a new `runId` and SHALL NOT overwrite an earlier Run.

### Requirement 14: Command line

**User Story:** As the owner, I want `npm run backtest` to run and save a backtest, so that I can script it and read it in a terminal.

#### Acceptance Criteria

1. WHEN `npm run backtest` runs, THE Backtest_CLI SHALL read saved Period_Records and Yahoo daily prices, run the Backtest_Engine and save the Run through the Backtest_Store.
2. THE Backtest_CLI SHALL accept options for the market, the Universe, the start and end dates, the Entry_Rule, the Exit_Rule, the Rebalance_Trigger, the Static_Sleeve, the Contribution_Plan with its amount and cadence, the Risk_Free_Rate, the Weighting_Method, the Cash_Reserve target, the Deployment_Cap, the maximum positions, the maximum position weight, the commission, the slippage, the out-of-sample share, `--walk-forward` and `--seed`. A rule is given as a compact expression string or a JSON file.
3. THE Backtest_CLI SHALL print the Verdict and its reasons, the Coverage_Report summary, the Disclaimer_Text, then the figures of Requirement 10, in that order.
4. WHEN the Verdict is `refused`, THE Backtest_CLI SHALL exit with code 2 and print no performance figure.
5. IF a setting is invalid, THEN THE Backtest_CLI SHALL print the reason and exit with code 1 without saving a Run.
6. WHERE `--out <file>` is given, THE Backtest_CLI SHALL also write the result as a markdown report to that file.
7. THE Backtest_CLI SHALL write no email address, cookie or crumb to its output.
8. WHEN `npm run backtest -- --list` runs, THE Backtest_CLI SHALL print the saved Runs and run nothing.

### Requirement 15: API behind sign-in

**User Story:** As a signed-in user, I want the Backtest_Page to load saved runs and start new runs, so that I do not need the terminal.

#### Acceptance Criteria

1. THE Backtest_API SHALL provide `GET /api/backtest/runs` (list), `GET /api/backtest/runs/:runId` (one result), `POST /api/backtest/runs` (start a Run) and `DELETE /api/backtest/runs/:runId`.
2. IF a request to the Backtest_API has no valid Session, THEN THE Backtest_API SHALL return status 401, using the same guard as every other `/api/*` route.
3. IF the Run_Config of a `POST` is invalid, THEN THE Backtest_API SHALL return status 400 with the reason.
4. IF a `runId` is unknown, THEN THE Backtest_API SHALL return status 404.
5. IF the DynamoDB endpoint is not a Local_Endpoint, THEN THE Backtest_API SHALL return status 403 with the error of Requirement 1.1.
6. WHEN a `POST` completes, THE Backtest_API SHALL return the `runId` and the Verdict.
7. THE Backtest_API SHALL accept only one running Run at a time and SHALL return status 409 for a second `POST` while a Run is running.
8. THE Backtest_API SHALL return the result with the Disclaimer_Text, the Non_Point_In_Time_List and the Verdict in every `GET` of a result.

### Requirement 16: Backtest page

**User Story:** As the owner, I want a page that shows a run's result with its uncertainty, so that I can judge it at a glance.

#### Acceptance Criteria

1. THE Backtest_Page SHALL be opened from a "Backtest" link in the dashboard header and SHALL read all data from the Backtest_API.
2. IF the Backtest_API returns status 401, THEN THE Backtest_Page SHALL show a message to sign in and a link to the dashboard.
3. THE Backtest_Page SHALL provide a form with the settings of Requirement 2, showing the defaults, including a rule builder for the Entry_Rule and the Exit_Rule (add a term, choose a field, operator and threshold, and combine with all-of, any-of or at-least-N-of), a Rebalance_Trigger chooser, a Static_Sleeve editor, a Contribution_Plan chooser, a Weighting_Method chooser and Cash_Reserve controls (minimum cash, no-forced-investment, Deployment_Cap), and a button that starts a Run.
4. THE Backtest_Page SHALL show the Disclaimer_Text at the top of every result, in the same size as the result figures.
5. THE Backtest_Page SHALL show, in this order, the Verdict and reasons, the Coverage_Report, the figures of Requirement 10, the Equity_Curves of the strategy and both benchmarks, the Trades table, the Non_Point_In_Time_List and the Trial_Count.
6. WHEN the Verdict is `refused`, THE Backtest_Page SHALL show no return, drawdown or chart of the strategy.
7. THE Backtest_Page SHALL show the In_Sample_Segment and the Out_Of_Sample_Segment side by side.
8. THE Backtest_Page SHALL list saved Runs and allow opening and deleting a Run.
9. IF the Backtest_API returns an error, THEN THE Backtest_Page SHALL show the message and a Retry button.
10. THE Backtest_Page SHALL show a missing value as a gap and not as zero.

### Requirement 17: Reproducibility

**User Story:** As the owner, I want the same inputs to give the same numbers, so that I can trust and test the result.

#### Acceptance Criteria

1. WHEN the Backtest_Engine runs twice on the same Run_Config and the same input data, THE Backtest_Engine SHALL produce identical results, including the Confidence_Interval.
2. THE Backtest_Engine SHALL store in the result a fingerprint of the input data (symbols, price date ranges, Period_Record keys and `revisedAt` values) so that a later run on changed data is recognisable.
3. THE Backtest_Engine SHALL serialise its result to plain JSON with no `undefined`, `NaN` or `Infinity`.
4. FOR ALL valid results, serialising then parsing the result SHALL produce an equal result (round trip).

### Requirement 18: Documentation, tests and unchanged rules

**User Story:** As the owner, I want the feature documented and tested, so that I know how to run it, how to read it and that it does not break anything.

#### Acceptance Criteria

1. THE README SHALL describe `npm run backtest`, its options and defaults, the Backtest_Page, the default strategy rules and the localhost-only rule.
2. THE README SHALL state that a backtest cannot promise profit, is not investment advice, and that a result rests on a short statement history that grows over time.
3. THE README SHALL state that real AWS deployment comes after the backtest and is not part of this feature.
4. THE `docs/requirements.md` SHALL list the Backtest_API routes and the Backtests_Table.
5. THE feature SHALL include offline tests, run as `node test/*.mjs`, that call the Backtest_Engine with fixtures and make no network call.
6. THE feature SHALL include one test that uses DynamoDB Local for the Backtest_Store and the Backtest_API.
7. THE test suite SHALL assert that `template.yaml` and `lambda/handler.js` contain no backtest resource or route.
8. THE existing test suites SHALL pass after the change.
9. THE feature SHALL include no task that creates, changes or deletes an AWS resource.

### Requirement 19: Signal diagnostics

**User Story:** As the owner, I want to know whether the score ranks predict forward returns before I trust any strategy result, so that I do not act on a strategy whose edge is noise.

#### Acceptance Criteria

1. THE Signal_Diagnostics SHALL compute each Point_In_Time_Score with the Metrics_Engine exactly as the Strategy_Simulation does (Requirement 4), and SHALL add no metric formula.
2. THE Signal_Diagnostics SHALL accept a Horizon and SHALL default it to one year, taking the forward end price as the last daily close on or before the Horizon end.
3. THE Signal_Diagnostics SHALL compute each Forward_Return as the forward end close divided by the Decision_Date close minus one, in the symbol's own currency, and SHALL exclude a symbol from a Decision_Date when it has no close on or before the Decision_Date or on or before the Horizon end, recording the exclusion.
4. THE Signal_Diagnostics SHALL sort the Universe into Quantile_Groups by each Scored_Component on each Decision_Date (default 5 groups), and SHALL skip grouping for a Decision_Date with fewer symbols than the group count, recording the reason.
5. THE Signal_Diagnostics SHALL report, per Scored_Component, the mean Forward_Return of each Quantile_Group, the Top_Minus_Bottom_Spread, the Average_IC and the Signal_Hit_Rate.
6. THE Signal_Diagnostics SHALL produce every Information_Coefficient in the range -1 to 1 inclusive, and SHALL return no Information_Coefficient for a Decision_Date with fewer than two symbols that have both a score and a Forward_Return, recording the reason.
7. THE Signal_Diagnostics SHALL compute the Index_Benchmark forward return for each Decision_Date and Horizon (`^GSPC` for `US`, `TDEX.BK` for `TH`) and SHALL report each Quantile_Group mean Forward_Return minus the matching Benchmark return.
8. THE Signal_Diagnostics SHALL run for the overall health score and for each category score produced by `buildStockData`, and SHALL show them side by side in the result.

### Requirement 20: Factor-family decomposition

**User Story:** As the owner, I want value, quality and momentum measured on their own, so that I can see a sleeve's signal that the blended score can mask.

#### Acceptance Criteria

1. THE Signal_Diagnostics SHALL build the Value_Sleeve, the Quality_Sleeve and the Momentum_Sleeve from the catalog category scores produced by `buildStockData`.
2. THE Signal_Diagnostics SHALL set the Value_Sleeve equal to the Relative Value category score, the Quality_Sleeve equal to the mean of the Profitability & Balance Sheet and Cash Flow category scores, and the Momentum_Sleeve equal to the Price Momentum category score. Because the category-tabs feature moved metrics between categories, a metric move changes the Quality_Sleeve.
2a. THE Backtest_Engine SHALL record the Catalog_Version (a 12-character hash of the metric catalog) in every result, so that results scored with different catalogs can be told apart.
3. THE Signal_Diagnostics SHALL run the Quantile_Group forward returns, the Top_Minus_Bottom_Spread, the Average_IC, the Signal_Hit_Rate and the Benchmark comparison for each Factor_Family, by the same method as for the overall health score.
4. THE result SHALL show the three Factor_Families side by side with their Average_IC, Signal_Hit_Rate and Top_Minus_Bottom_Spread.

### Requirement 21: Risk-adjusted group outcomes

**User Story:** As the owner, I want each score group's risk shown next to its return, so that I can see when a group protects against losses without beating the benchmark on return.

#### Acceptance Criteria

1. THE Signal_Diagnostics SHALL compute the Group_Volatility of each Quantile_Group for each Scored_Component.
2. THE Signal_Diagnostics SHALL compute the Group_Drawdown of each Quantile_Group as the most negative Forward_Return in the group, and WHERE an equal-weight price path for the group is available SHALL use the largest peak-to-trough decline of that path instead.
3. THE result SHALL show the mean Forward_Return, the Group_Volatility and the Group_Drawdown of each Quantile_Group for each Scored_Component.
4. THE result SHALL state that a quality sleeve that does not beat the Benchmark on return but shows lower Group_Volatility or a smaller Group_Drawdown is still informative.

### Requirement 22: Diagnostics gate the strategy

**User Story:** As the owner, I want the signal result shown before and alongside the strategy result, so that I read a strategy's return in the light of whether the score predicts returns at all.

#### Acceptance Criteria

1. WHEN a Run executes the Strategy_Simulation, THE Backtest_Engine SHALL also compute the Signal_Diagnostics over the same Universe and Decision_Dates, reusing the same Point_In_Time_Scores.
2. THE Backtest_Engine SHALL attach the Signal_Diagnostics (at least the overall Average_IC, the overall Top_Minus_Bottom_Spread and the per-sleeve Average_IC) to every Strategy_Simulation result.
3. WHEN the overall Average_IC is at or below zero, THE Backtest_Engine SHALL add a result note that the score showed no forward-return signal over this Universe and period, so the strategy result is likely noise.
4. THE Backtest_CLI and THE Backtest_Page SHALL show the Signal_Diagnostics summary above the Strategy_Simulation performance figures.
5. THE Backtest_CLI SHALL run Signal_Diagnostics alone, without the Strategy_Simulation, when invoked with `--signal`, and THE Backtest_Page SHALL offer a signal-only view.

### Requirement 23: Dynamic entry and exit rules

**User Story:** As the owner, I want to define the buy and sell rules over any metric, category or sleeve score, not just one fixed overall-score threshold, so that I can test ideas like "buy when Price Momentum is high" or "buy when at least four chosen metrics are strong".

#### Acceptance Criteria

1. THE Entry_Rule and the Exit_Rule SHALL each be a Signal_Rule supplied by the user, defaulting to the rules in the Introduction.
2. A Signal_Rule SHALL be a boolean combination of Rule_Terms using all-of (AND), any-of (OR) and at-least-N-of (K of M), nestable to at most 3 levels.
3. A Rule_Term SHALL compare a Rule_Field to a threshold with an operator (>=, >, <=, <, ==, between).
4. A Rule_Field SHALL be one of: the overall health score, a category score, a Factor_Family score, a catalog metric's score (1 to 5), or a catalog metric's value, each identified by a stable key.
5. THE Backtest_Engine SHALL read every Rule_Field from the Decision_Date Point_In_Time_Score only, and SHALL add no metric formula.
6. WHEN a Rule_Term's field has no value on a Decision_Date, THE Backtest_Engine SHALL treat the term as false and SHALL record that the symbol had an incomplete rule evaluation.
7. THE at-least-N-of combinator SHALL support "at least four of these metric scores are >= 4".
8. THE Backtest_Engine SHALL validate score thresholds to 0 to 5 and value thresholds against the field's unit or sign where known, and SHALL refuse a malformed rule and name the fault (Requirement 2.4).
9. THE result SHALL record the exact Entry_Rule and Exit_Rule used, in a human-readable form.
10. THE Backtest_Engine SHALL parse and serialise a rule so that parsing then serialising yields an equal rule (round trip), and SHALL evaluate a rule deterministically.
11. THE Backtest_Engine SHALL be verified by example rules: (a) entry "Price Momentum category score >= 4"; (b) entry "at least four of a chosen metric-score set are >= 4"; (c) exit "overall health score < 3.0" behaving exactly as the former fixed threshold.

### Requirement 24: Rebalance trigger without calendar dates

**User Story:** As the owner, I want the rebalance cadence defined by me, not tied to specific calendar dates, so that the schedule is a rule rather than a date list.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL build the Decision_Dates from a Rebalance_Trigger and SHALL NOT require any explicit calendar date from the user.
2. THE Rebalance_Trigger SHALL be either periodic (every N trading days, or every N months) or signal-driven, defaulting to periodic every 3 months.
3. WHERE the Rebalance_Trigger is periodic, THE Backtest_Engine SHALL step N from the first usable date to produce the Decision_Dates.
4. WHERE the Rebalance_Trigger is signal-driven, THE Backtest_Engine SHALL evaluate the rules every trading day and act whenever a held symbol's Exit_Rule becomes true or a candidate's Entry_Rule becomes true.
5. THE Backtest_Engine SHALL apply a minimum holding period (default 21 trading days) and a per-symbol cooldown so a signal-driven trigger cannot trade the same symbol again within that gap.
6. THE Backtest_Engine SHALL record the Rebalance_Trigger and the resulting Decision_Dates in the result.

### Requirement 25: Single or multi-asset portfolio and standard ratios

**User Story:** As the owner, I want to backtest one stock or a portfolio of stocks and other assets, and see portfolio risk and return as standard ratios, so that I can judge risk-adjusted performance.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL accept a Universe of one or more symbols and SHALL run the Strategy_Simulation for any size at or above one.
2. THE Backtest_Engine SHALL accept an optional Static_Sleeve of non-scored assets held at fixed target weights, with the rule-driven stock sleeve filling the remaining weight and cash earning the Risk_Free_Rate (default 0).
3. THE Backtest_Engine SHALL compute the Time_Weighted_Return Equity_Curve of the portfolio and SHALL base every ratio on it.
4. THE Backtest_Engine SHALL report the CAGR, the annualised volatility, the Sharpe_Ratio, the Sortino_Ratio, the Calmar_Ratio, the Max_Drawdown, and the beta, alpha, tracking error and information ratio versus the Index_Benchmark, for the strategy and for each benchmark.
5. THE Backtest_Engine SHALL use the Risk_Free_Rate in the Sharpe_Ratio and the Sortino_Ratio and SHALL record the rate used.
6. WHEN the Universe is smaller than the Quantile_Group count, THE Backtest_Engine SHALL still run the Strategy_Simulation and SHALL skip the Signal_Diagnostics with a stated reason.
7. THE Backtest_Engine SHALL require every Universe and Static_Sleeve symbol to be in the market's currency, and SHALL refuse the Run, naming the symbol, WHEN one is not; no FX conversion is performed.

### Requirement 26: Contribution plan (lump sum, DCA, value averaging)

**User Story:** As the owner, I want to choose how money enters the portfolio over time, so that I can model lump-sum, dollar-cost-averaging or value-averaging investing.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL accept a Contribution_Plan of Lump_Sum, DCA or Value_Averaging, defaulting to Lump_Sum.
2. WHERE the plan is Lump_Sum, THE Backtest_Engine SHALL invest all starting capital at the first Execution_Date.
3. WHERE the plan is DCA, THE Backtest_Engine SHALL add the fixed amount each contribution period and invest it at the current target weights.
4. WHERE the plan is Value_Averaging, THE Backtest_Engine SHALL grow a target equity path by the set increment each period and move the portfolio toward it, by default only topping up and never selling down, with an option to allow selling to target.
5. THE Backtest_Engine SHALL charge commission and slippage on the trades that invest a contribution.
6. THE Backtest_Engine SHALL apply the same Contribution_Plan to the Buy_And_Hold_Benchmark and the Index_Benchmark, so the comparison is fair.
7. WHEN a Contribution_Plan other than Lump_Sum is used, THE Backtest_Engine SHALL report every ratio on the Time_Weighted_Return and SHALL also report the Money_Weighted_Return (XIRR) of the actual cash flows.
8. THE result SHALL record the Contribution_Plan, the amount and the cadence used.
9. THE Contribution_Plan SHALL follow its own cadence independent of the Rebalance_Trigger; each contribution SHALL land in cash and be deployed at the next Decision_Date subject to the Deployment_Cap, so a signal-driven Run still receives contributions.

### Requirement 27: Position sizing and cash management

**User Story:** As the owner, I want to choose how holdings are weighted and to treat cash as a managed asset I can hold in reserve and redeploy, so that I am not forced into equal weights or into being fully invested at the wrong time.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL size the rule-driven holdings by a Weighting_Method of equal (default), score, inverse-vol or fixed, defaulting to equal.
2. WHERE the method is score, THE Backtest_Engine SHALL set each holding's weight proportional to its overall health score among the holdings; WHERE inverse-vol, proportional to one over its trailing volatility (default 63-trading-day window); WHERE fixed, to the user's weights.
3. THE Backtest_Engine SHALL cap every holding at the maximum position weight, keep every weight at or above 0, renormalise so the holding weights plus cash sum to 1, and keep the number of positions at or below the maximum.
4. THE Backtest_Engine SHALL hold at least the Cash_Reserve target of equity in cash, and cash SHALL earn the Risk_Free_Rate.
5. THE Backtest_Engine SHALL NOT force full investment: WHEN fewer symbols satisfy the Entry_Rule than free slots, the unused weight SHALL stay in cash as a reserve, and a later Decision_Date SHALL redeploy it when symbols qualify.
6. THE Backtest_Engine SHALL deploy at most the Deployment_Cap fraction of available cash at a single Decision_Date, so re-allocation can be staggered; the default Deployment_Cap deploys all available cash.
7. THE Static_Sleeve SHALL be sized by its fixed weights regardless of the Weighting_Method, and the rule-driven sleeve SHALL size within the remaining weight.
8. THE result SHALL record the Weighting_Method and the Cash_Reserve settings and SHALL report the cash weight over time.
9. WHERE the Rebalance_Mode is rebalance-to-target, THE Backtest_Engine SHALL on each periodic Decision_Date trade drifted holdings back to their target weights; WHERE signal-only, THE Backtest_Engine SHALL trade only on Entry_Rule and Exit_Rule changes.
10. THE Backtest_Engine SHALL NOT trade a holding whose weight is within the No_Trade_Band of its target, to avoid churn.
11. WHEN a holding lacks enough price history for the inverse-volatility window, THE Backtest_Engine SHALL size it as equal weight for that Decision_Date and record the fallback.

### Requirement 28: Portfolio allocation view

**User Story:** As the owner, I want to see how the portfolio was split between stocks, other assets and cash over time, so that I can judge exposure and the cash reserve, not just the return.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL produce an Allocation_Series: the daily split of portfolio value between the rule-driven stock sleeve, the Static_Sleeve and cash.
2. THE Backtest_Engine SHALL report each sleeve's contribution to the total return over the Run.
3. THE result SHALL include the Allocation_Series and the per-sleeve contribution.
4. THE Backtest_Page SHALL show the Allocation_Series as a stacked area over time and the per-sleeve contribution, and SHALL show a missing value as a gap.

### Requirement 29: Page usability, input checks and explanations

**User Story:** As an end user who is not a quant, I want the Backtest_Page to explain each setting, check what I type and tell me before a Run whether my data is enough, so that I can test my own strategy without wasting runs on mistakes or missing data.

#### Acceptance Criteria

1. THE Backtest_Page SHALL show a basic part that is always visible (market, stocks, start and end dates, Entry_Rule, Exit_Rule, Rebalance_Trigger with its interval, Contribution_Plan with starting capital, amount and cadence) and SHALL place every other setting in an Advanced section that is collapsed on load and keeps its defaults.
2. THE Backtest_Page SHALL show a one-line hint under every setting and an "ⓘ" toggle that opens a longer explanation with an example; the toggle SHALL be a button operable from the keyboard that sets `aria-expanded`.
3. THE Backtest_Page SHALL offer a collapsible "How a backtest works" guide covering what a backtest is, how this one works (Decision_Dates, scores from saved statements, the publication lag, the execution lag), the data it needs (the watchlist and `npm run capture`), how to read the Verdict and the figures, and its limits.
4. WHEN the user presses Run or Check data, THE Form_Validator SHALL check every setting; WHEN a setting is invalid, THE Backtest_Page SHALL show a plain-English message next to it, mark it with `aria-invalid`, focus the first invalid setting, open the Advanced section when an invalid setting is inside it, state how many settings need fixing, and SHALL send no request.
5. AFTER a failed check, THE Backtest_Page SHALL re-check on every edit and clear a message as soon as its setting is fixed, without moving the focus.
6. THE Form_Validator SHALL give the same valid or invalid answer as the server's Run_Config validation, and SHALL use the same defaults; an empty number box takes the default, as on the server. The server SHALL stay the final authority.
7. WHEN the Backtest_API answers 400, THE Backtest_Page SHALL show each error next to the setting it names, and SHALL show any error whose setting has no form field in the error panel.
8. THE Backtest_API SHALL offer the Readiness_Check as `POST /api/backtest/check`: 200 with the readiness level, the reasons in plain words, a hint and the per-symbol Coverage_Report; 400 on an invalid Run_Config; 409 while a Run is in progress; 502 when the data cannot be loaded; 403 on a non-local endpoint; 401 without a session. It SHALL NOT save anything.
9. THE Readiness_Check SHALL be `blocked` exactly when a Run on the same Run_Config and data would be `refused`, SHALL be `thin` when the Run would be `low-confidence` for a reason other than the completed-Trade count, and SHALL never name the Trade count, which is only known after a Run.
10. WHEN the user presses Run and the form is valid, THE Backtest_Page SHALL first run the Readiness_Check: `ready` starts the Run; `thin` lists the warnings and offers "Run anyway"; `blocked` shows the reasons, the hint and the per-symbol data and does not start the Run. A "Check data" button SHALL run the Readiness_Check without starting a Run.
11. THE Backtest_Page SHALL offer Strategy_Templates "Custom (start from the defaults)", "Buy quality, hold", "Momentum rotation", "Monthly DCA into my watchlist" and "Buy unusual drops of healthy companies" (id `event-dip`: entry all of [`event:move5d` <= -2.5, health >= 3.5], exit health < 3.0, signal-driven trigger), five in all, each with a description. Applying one SHALL reset every setting to its default first. After the user edits a setting, the picker SHALL show "Custom (edited)". Every Strategy_Template SHALL be a valid Run_Config.
12. THE Backtest_Page SHALL offer "Use my watchlist", which fills the stocks from the signed-in user's watchlist for the chosen market and says when the watchlist has no stock of that market.
13. THE Advanced section SHALL show a "changed from default" badge while any of its settings differs from the default.
14. THE Backtest_Page SHALL keep every element id of Requirement 16, and the untouched form SHALL still send exactly the default Run_Config.

## Out of scope

- Real AWS deployment, any AWS resource, and any change to `template.yaml` or `lambda/`.
- Live trading, order placement and broker connections.
- Short selling, leverage, options and derivatives.
- Intraday prices.
- Runs that mix Thai and United States stocks, and currency conversion.
- Tax, dividend withholding, liquidity limits and market impact.
- Data sources other than Yahoo.
- Changes to the dashboard's score formulas or catalog thresholds. Exception: the category-tabs feature (`.kiro/specs/category-tabs`) changed the catalog: category membership moved, the four YoY growth metrics now use Growth thresholds, nine former info-only metrics are now scored, and event fields were added as Rule_Fields. Backtest results record the Catalog_Version, so results scored with a different catalog are flagged as not comparable.
