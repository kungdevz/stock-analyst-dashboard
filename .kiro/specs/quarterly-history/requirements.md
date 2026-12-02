# Requirements Document

## Introduction

This feature does four things for the stock analyst dashboard.

1. It calculates every metric from prices and financial statements first, and uses Yahoo's precomputed value only for comparison or as a labelled fallback. This covers the 21 metrics with audit status B and Relative P/E vs sector (status P) in `docs/metric-self-calc-audit.md`.
2. It makes multi-year metrics report the span they really cover. Yahoo returns only 4 fiscal years, so the "5-year" metrics currently cover 3 years.
3. It saves statement history, because Yahoo's fundamentals timeseries returns only the latest 4 fiscal years and 5 quarters. A weekly capture job stores every period Yahoo returns for 10 years. A new History tab shows the saved periods, plus 10 years of prices from Yahoo's chart API.

4. It scores four Cash Flow rows that are info-only today (`stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment`, `dividendsPaid`) on a size-free ratio, so that large and small companies compare fairly. Each row keeps its key and still shows its dollar amount. The catalog then has 93 scored rows and 11 info-only rows, still 104 rows in total.

Each scored metric is assigned one of four scoring modes in `data/metrics-catalog.json`: `peer` (peer band when 5 or more peers have a value, else the fixed rule), `fixed` (always the catalog fixed-rule thresholds), `hybrid` (the worse of the peer-band score and the fixed-rule score when 5 or more peers have a value, else the fixed rule) and `info` (shown only, not scored). The mode is chosen per metric so that per-stock technical signals and metrics with a universal distress or sustainability line are not scored purely against peers.

Yahoo is the only data source. Everything is built and tested locally (DynamoDB Local and the AWS Emulator in Podman). Nothing is deployed to AWS.

Expected availability:

| Data | When it is available |
|---|---|
| Prices | 10 years at once |
| Statements at first capture | 4 fiscal years and 5 quarters (US from about FY2023, Thai from about FY2022) |
| True 5-year spans | About 2028 (6 fiscal years) |
| 10 years of annual history | About 2032 |
| 40 quarters | About 2035 |

## Glossary

- **API**: The shared route code in `lib/api.js`, used by Express (`server.js`) and Lambda (`lambda/handler.js`).
- **Metrics_Engine**: The scoring code in `src/metrics.js`, the only place metric formulas are written.
- **Store**: The DynamoDB store in `lib/store.js`.
- **Periods_Table**: The DynamoDB table `stock-dashboard-${Stage}-periods`. Partition key `symbol`, sort key `period`, TTL attribute `ttl`.
- **Period**: One fiscal year (key `FY2025`) or one fiscal quarter (key `2026-Q3`).
- **Period_Record**: The item stored for one symbol and one Period.
- **TTM**: Trailing twelve months, the sum of the last 4 consecutive quarters.
- **Own_Value**: A metric value calculated by the Metrics_Engine from prices and statements.
- **Yahoo_Value**: A metric value precomputed by Yahoo.
- **Value_Source**: The origin of a metric value: `self`, `yahoo-fallback` or `yahoo-estimate`.
- **Analyst_Metric**: One of `peRatioForward`, `peRatioNTM`, `pegRatio`, `pegRatio5Year`.
- **Span**: The number of fiscal years a multi-year metric covers, at most 5.
- **Peer_Group**: The industry of a stock, or its sector when the industry has fewer than 5 other companies. Same rule as peer scoring.
- **Tracked_List**: Every symbol in any user's watchlist plus the Peer_Group of each of those symbols.
- **Capture_Job**: The scheduled job that saves Period_Records for the Tracked_List (`npm run capture` locally, `CaptureFunction` in `template.yaml`).
- **Resume_Point**: The saved position in the Tracked_List where an interrupted Capture_Job continues.
- **History_Endpoint**: `GET /api/stock/:symbol/history`.
- **History_Tab**: The new dashboard tab that shows saved history.
- **Audit**: `test/self-calc-audit.mjs` and its output `docs/metric-self-calc-audit.md`.
- **Glossary_Page**: `glossary.html`.
- **Session**: A signed-in Cognito-backed session.
- **Cache_Table**: The existing DynamoDB table `stock-dashboard-${Stage}-cache` (`CacheTable` in `template.yaml`).
- **Calendar_Quarter**: A quarter of the calendar year, keyed like `2026-Q3`, that contains the end date of a fiscal quarter.
- **Fiscal_Label**: The company's own name for a fiscal quarter, for example `FY2026 Q4`.
- **Last_Run_Status**: The saved record of the most recent Capture_Job run.
- **Peer_Group_Selector**: The single shared function that chooses the Peer_Group for a symbol.
- **Past_Input**: The data passed to `computeMetrics` to score a past Period.
- **README**: `README.md` in the project root.
- **Catalog**: `data/metrics-catalog.json`, the list of 104 metric rows.
- **Ratio_Metric**: One of `stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment`, `dividendsPaid`. Each displays a dollar amount and is scored on a Size_Free_Ratio.
- **Size_Free_Ratio**: The percentage a Ratio_Metric is scored on, as defined in Requirement 15.
- **Fixed_Rule**: The scoring rule that compares a value with five fixed thresholds, used when fewer than 5 peers have a value.
- **Metrics_Check**: The existing metrics check script that compares the Catalog with the Metrics_Engine.
- **Browser_Check**: The existing browser check script that tests the dashboard in a browser.
- **Score_Mode**: The scoring mode of a metric in the Catalog, one of `peer`, `fixed`, `hybrid` or `info`, set by the `scoreMode` field.
- **Hybrid_Score**: For a metric with Score_Mode `hybrid` and at least 5 peers with a value, the worse (lower) of the peer-band score and the fixed-rule score.

## Requirements

### Requirement 1: True TTM values

**User Story:** As an analyst, I want trailing-twelve-month figures built from quarterly statements, so that valuation and margin metrics reflect the latest year and not an old fiscal year.

#### Acceptance Criteria

1. WHEN the last 4 consecutive quarters of a flow item exist, THE Metrics_Engine SHALL calculate the TTM value as the sum of those 4 quarters. Flow items are revenue, net income, EPS, EBITDA, operating income, operating cash flow, free cash flow and dividends paid.
2. WHEN fewer than 4 consecutive quarters exist for a flow item, THE Metrics_Engine SHALL use the latest fiscal year and set the period label to "FY, not TTM".
3. WHEN a metric uses a balance-sheet item, THE Metrics_Engine SHALL use the value from the latest quarter.
4. WHEN a metric uses a TTM value, THE Metrics_Engine SHALL set the period label to the 4 quarters covered.

### Requirement 2: Own calculation first, with Yahoo comparison

**User Story:** As an analyst, I want every metric calculated from raw data and compared with Yahoo's value, so that I can trust and check the numbers.

#### Acceptance Criteria

1. WHEN a metric can be calculated from prices and statements, THE Metrics_Engine SHALL return the Own_Value with Value_Source `self`.
2. WHERE a Yahoo_Value exists for a metric with an Own_Value, THE dashboard SHALL show the Yahoo_Value in the metric detail next to the Own_Value.
3. IF a metric cannot be calculated from prices and statements and a Yahoo_Value exists, THEN THE Metrics_Engine SHALL return the Yahoo_Value with Value_Source `yahoo-fallback` and the label "Yahoo value".
4. THE Metrics_Engine SHALL return a Value_Source on every metric result that has a value.
5. THE Metrics_Engine SHALL contain all metric formulas, with none in `lib/api.js` or the frontend.

### Requirement 3: Analyst-estimate metrics stay on Yahoo

**User Story:** As an analyst, I want estimate-based metrics clearly marked, so that I do not confuse them with calculated values.

#### Acceptance Criteria

1. THE Metrics_Engine SHALL return the Yahoo_Value for each Analyst_Metric with Value_Source `yahoo-estimate`.
2. THE dashboard SHALL label each Analyst_Metric "Yahoo analyst estimate".

### Requirement 4: Relative P/E vs sector from peer statements

**User Story:** As an analyst, I want the sector P/E comparison calculated from peers' own earnings, so that it does not depend on Yahoo's peer P/E.

#### Acceptance Criteria

1. THE API SHALL calculate each peer's P/E as its current price divided by its TTM EPS, using the same Peer_Group as peer scoring.
2. WHEN a peer has zero or negative TTM earnings, THE API SHALL exclude that peer from the median.
3. IF fewer than 3 peers have a valid P/E, THEN THE Metrics_Engine SHALL return no value for Relative P/E vs sector and give the reason in the period label.
4. WHEN at least 3 peers have a valid P/E, THE Metrics_Engine SHALL return the stock's P/E divided by the peers' median P/E with Value_Source `self`.
5. THE dashboard SHALL list each peer's symbol and P/E in the Relative P/E metric detail.

### Requirement 5: Honest spans for multi-year metrics

**User Story:** As an analyst, I want a "5-year" metric to say how many years it really covers, so that I am not misled.

#### Acceptance Criteria

1. THE Metrics_Engine SHALL calculate `revenueCAGR5Year`, `epsCAGR5Year`, `operatingIncomeCAGR5Year`, `profitMarginTrend` and `roeTrend` over the longest Span available, up to 5 years.
2. WHILE fewer than 6 fiscal years are available, THE Metrics_Engine SHALL set the metric name suffix and period label to the real Span, for example "CAGR, 3 years: FY2022–FY2025".
3. WHEN 6 fiscal years are available, THE Metrics_Engine SHALL calculate over 5 years and label the metric as 5-year.
4. THE Metrics_Engine SHALL use the same Span rule for `averageRevenueGrowth3Year`, `averageEpsGrowth3Year` and `averageNetIncomeGrowth3Year`, up to 3 years.

### Requirement 6: Self-calculation audit

**User Story:** As the owner, I want a regenerated audit, so that I can see where our values differ from Yahoo's.

#### Acceptance Criteria

1. WHEN `test/self-calc-audit.mjs` runs, THE Audit SHALL write `docs/metric-self-calc-audit.md` covering the current catalog of 104 rows (93 scored, 11 info-only).
2. THE Audit SHALL show for each metric and each audited stock the Own_Value, the Yahoo_Value and the difference.
3. THE Audit SHALL show the Value_Source of each metric.
4. THE Audit SHALL list the count of metrics per Value_Source and per audited stock.

### Requirement 7: Period storage

**User Story:** As an analyst, I want every statement period saved, so that history is kept after Yahoo stops returning it.

#### Acceptance Criteria

1. THE Store SHALL provide the Periods_Table with partition key `symbol` and sort key `period`.
2. THE Store SHALL save one Period_Record per symbol and Period, keyed `FY2025` for fiscal years and `2026-Q3` for quarters.
3. THE Period_Record SHALL contain the raw statement values, the price at period end, the metric values, the scores, the method of each score (`peer`, `fixed` or `info`), the Value_Source, `capturedAt` and `revisedAt`.
4. WHEN Yahoo returns a different value for a saved Period, THE Store SHALL replace the saved values with the latest Yahoo values and set `revisedAt`.
5. WHEN Yahoo no longer returns a saved Period, THE Store SHALL keep the saved Period_Record.
6. THE Store SHALL set `ttl` on each Period_Record to the period end plus 10 years.
7. THE `template.yaml` SHALL define the Periods_Table named `stock-dashboard-${Stage}-periods` with TTL enabled on `ttl`.
8. THE Store SHALL leave the daily snapshots table unchanged.
9. WHEN a company's fiscal year does not end in December, THE Store SHALL key each quarterly Period_Record by the Calendar_Quarter that contains the fiscal quarter end date, for example Apple's quarter ending in September 2025 is keyed `2025-Q3`.
10. THE Period_Record SHALL contain the Fiscal_Label of the Period in addition to its key.
11. WHEN a captured value equals the saved value, THE Store SHALL leave that value unchanged.
12. THE Store SHALL set `revisedAt` only when at least one value of the Period_Record changes. Amended 2026-12-02 by category-tabs: WHEN only derived values (metrics, scores, methods or value sources) change, THE Store SHALL set `scoredAt` and SHALL NOT change `revisedAt`; `revisedAt` changes only when a reported value (a statement value, price, period end, kind or fiscal label) changes.
13. IF Yahoo does not report a field for a Period, THEN THE Store SHALL save that field as missing and not as zero.

### Requirement 8: Tracked list

**User Story:** As the owner, I want history kept only for stocks people follow, so that storage stays small.

#### Acceptance Criteria

1. THE Capture_Job SHALL build the Tracked_List from every symbol in any user's watchlist plus the Peer_Group of each of those symbols.
2. WHEN a symbol leaves the Tracked_List, THE Capture_Job SHALL stop capturing it and THE Store SHALL keep its saved Period_Records until their `ttl`.
3. WHEN a symbol joins a user's watchlist, THE Capture_Job SHALL include it from its next run.
4. THE API and THE Capture_Job SHALL both call the Peer_Group_Selector to choose a Peer_Group, the same function the sector route uses.
5. WHEN `npm run capture -- --list` runs, THE Capture_Job SHALL print the Tracked_List and capture nothing.

### Requirement 9: Capture job

**User Story:** As the owner, I want a weekly job that saves history, so that it builds up without manual work.

#### Acceptance Criteria

1. WHEN `npm run capture` runs, THE Capture_Job SHALL save a Period_Record for every Period Yahoo returns for each symbol in the Tracked_List.
2. THE Capture_Job SHALL stop starting new symbols when its time budget is used and save a Resume_Point.
3. WHEN the Capture_Job starts with a saved Resume_Point, THE Capture_Job SHALL continue from that point.
4. WHEN the Capture_Job completes the Tracked_List, THE Capture_Job SHALL clear the Resume_Point.
5. WHEN the Capture_Job runs twice on unchanged Yahoo data, THE Store SHALL hold the same Period_Records after the second run as after the first.
6. IF Yahoo fails for one symbol, THEN THE Capture_Job SHALL log the symbol and continue with the next symbol.
7. THE Capture_Job SHALL write no email addresses, cookies or crumbs to logs.
8. WHEN a Capture_Job run ends, THE Capture_Job SHALL save the Last_Run_Status with the start time, end time, number of symbols done, number of symbols failed, and whether a Resume_Point remains.

### Requirement 10: Period scoring

**User Story:** As an analyst, I want past periods scored the way today is scored, so that history is comparable.

#### Acceptance Criteria

1. THE Capture_Job SHALL calculate the metrics of each Period with `computeMetrics` using the Period end as `asOf`.
2. WHEN at least 5 peers have a value for a metric in the same calendar period, THE Capture_Job SHALL score the metric with peer bands against those values and record method `peer`.
3. IF fewer than 5 peers have a value for a metric in the same calendar period, THEN THE Capture_Job SHALL score the metric with the fixed rule and record method `fixed`.
4. THE Capture_Job SHALL record method `info` for metrics not in the health score.
5. THE Capture_Job SHALL build the Past_Input of each Period from the saved Period_Records up to that Period plus the price at the Period end.
6. WHEN the newest Period is scored with the same data as the live dashboard, THE Capture_Job SHALL produce scores equal to the dashboard's scores.

### Requirement 11: History endpoint

**User Story:** As a signed-in user, I want an API for a stock's saved history, so that the dashboard can chart it.

#### Acceptance Criteria

1. WHEN a signed-in user requests the History_Endpoint for a valid symbol, THE API SHALL return the saved Period_Records, category scores per Period and the Price Momentum series computed from 10 years of daily prices.
2. IF the request has no valid Session, THEN THE API SHALL return status 401.
3. IF the symbol is invalid, THEN THE API SHALL return status 400.
4. IF the symbol is unknown to Yahoo and has no saved Period_Records, THEN THE API SHALL return status 404.
5. WHEN the History_Endpoint is requested for a symbol not in the Tracked_List, THE API SHALL return the 10 years of price history and any saved Period_Records.
6. THE API SHALL return the same bodies and status codes from Express and from Lambda.
7. THE API SHALL read 10 years of daily open, high, low, close and volume from Yahoo's chart API with `range=10y`.
8. THE API SHALL cache the 10-year daily series in the Cache_Table.
9. THE API SHALL store no daily price rows, one item per day, in any table.

### Requirement 12: History tab

**User Story:** As an analyst, I want a History tab, so that I can see how a company's scores and numbers changed over time.

#### Acceptance Criteria

1. THE History_Tab SHALL show one line per metric category over the saved Periods.
2. THE History_Tab SHALL show a table of these default metrics: health score, revenue, net income, EPS, net margin, ROE, free cash flow margin, debt-to-equity, P/E and dividend yield.
3. THE History_Tab SHALL provide a picker to add or remove metrics in the table.
4. THE History_Tab SHALL show Price Momentum for the full 10 years from daily prices.
5. WHEN a Period has no value, THE History_Tab SHALL show a gap and not zero.
6. THE History_Tab SHALL show a note that statement history builds up from the first capture.
7. IF the History_Endpoint returns an error, THEN THE History_Tab SHALL show the error message and a Retry button.

### Requirement 13: Schedule, template, glossary and docs

**User Story:** As the owner, I want the schedule defined and documented, so that it is ready for a later deployment.

#### Acceptance Criteria

1. THE `template.yaml` SHALL define `CaptureFunction` and an EventBridge schedule that starts it weekly.
2. THE `template.yaml` SHALL give `CaptureFunction` permissions only for its own stage's tables.
3. THE Capture_Job SHALL deploy nothing to AWS.
4. THE `npm run check:template` command and `sam validate --lint` SHALL pass with the new resources.
5. THE Glossary_Page SHALL describe the Value_Sources, the TTM rules, the honest Spans and the Period rules.
6. THE `docs/requirements.md` SHALL describe the History_Endpoint, the Periods_Table and the capture command.
7. THE `npm run check:template` command SHALL check that the Periods_Table has the keys `symbol` and `period` and TTL on `ttl`, and that `CaptureFunction` and its weekly schedule exist.
8. THE Glossary_Page SHALL explain that statement history starts with 4 fiscal years and 5 quarters at the first capture because Yahoo returns no more, and SHALL state when history reaches 10 years.
9. THE README SHALL describe `npm run capture` and the History_Tab.

### Requirement 14: Existing rules unchanged

**User Story:** As the owner, I want existing guarantees kept, so that this feature does not weaken them.

#### Acceptance Criteria

1. THE API SHALL require a Session on every `/api/*` route except `/api/auth/*`, including the History_Endpoint.
2. THE feature SHALL be tested locally against DynamoDB Local and the AWS Emulator, with no command creating, changing or deleting AWS resources.
3. THE existing test suites SHALL pass after the change.

### Requirement 15: Size-free ratios for dollar-amount metrics

**User Story:** As an analyst, I want four Cash Flow rows scored on a ratio and not on a raw dollar amount, so that a large company and a small company are compared fairly.

#### Acceptance Criteria

1. THE Catalog SHALL mark `stockIssuanceRepurchase`, `netChangeInCash`, `debtRepayment` and `dividendsPaid` with `inHealthScore` true, keep their row keys, remove their `infoNote`, and set `thresholdSource` to "Dashboard choice, no external source."
2. THE Metrics_Engine SHALL score `stockIssuanceRepurchase` on net issuance divided by market cap, times 100, where net issuance is issuance plus repurchase, and a lower value is better.
3. THE Metrics_Engine SHALL score `netChangeInCash` on net change in cash divided by revenue, times 100, and a higher value is better.
4. THE Metrics_Engine SHALL score `debtRepayment` on the absolute value of repayment of debt divided by operating cash flow, times 100, and a higher value is better.
5. THE Metrics_Engine SHALL score `dividendsPaid` on the absolute value of dividends paid divided by free cash flow, times 100 (dividend cover), and a lower value is better.
6. IF operating cash flow is zero or negative, THEN THE Metrics_Engine SHALL leave `debtRepayment` unscored and give the reason in the period label.
7. IF the company pays no dividend or free cash flow is zero or negative, THEN THE Metrics_Engine SHALL leave `dividendsPaid` unscored and give the reason in the period label.
8. WHEN fewer than 5 peers have a value for a Ratio_Metric, THE Metrics_Engine SHALL score the Size_Free_Ratio with the Fixed_Rule thresholds in the table below. WHEN at least 5 peers have a value, THE Metrics_Engine SHALL score the Size_Free_Ratio with peer bands in the direction given in criteria 2 to 5.
9. THE dashboard SHALL show both the dollar amount and the Size_Free_Ratio in the metric detail of each Ratio_Metric.
10. WHEN a Ratio_Metric uses a flow item, THE Metrics_Engine SHALL use the TTM value under Requirement 1, and THE Capture_Job SHALL use the same values when it scores a Period under Requirement 10.
11. THE Catalog SHALL keep `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow`, `capex`, `epsBasic`, `epsDiluted`, `priceChange1Day`, `priceChange5Day`, `volumeChange` and `rsi14Day` as info-only. Amended 2026-12-02 by category-tabs: THE Catalog SHALL keep only `priceChange1Day` and `priceChange5Day` as info-only; `rsi14Day`, `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow` and `capex` are scored.
12. THE Glossary_Page SHALL show the formula and the direction (higher or lower is better) of each Ratio_Metric.
13. THE Metrics_Check and THE Browser_Check SHALL take their scored and info-only counts from the Catalog, which has 93 scored rows and 11 info-only rows. Amended 2026-12-02 by category-tabs: THE Catalog SHALL have 97 rows, 95 scored and 2 info-only.

Fixed_Rule thresholds for Ratio_Metrics (a value at or beyond a threshold in the better direction earns the matching grade):

| Metric | Better | Poor | Weak | Fair | Good | Great |
|---|---|---|---|---|---|---|
| `stockIssuanceRepurchase` | Lower | 5 | 2 | 0 | -1 | -3 |
| `netChangeInCash` | Higher | -10 | -3 | 0 | 3 | 10 |
| `debtRepayment` | Higher | 0 | 5 | 10 | 20 | 30 |
| `dividendsPaid` | Lower | 120 | 100 | 80 | 60 | 40 |

### Requirement 16: Per-metric scoring mode

**User Story:** As an analyst, I want each metric scored by the method that fits it, so that per-stock technical signals and metrics with an absolute floor or ceiling are not judged purely against peers.

#### Acceptance Criteria

1. THE Catalog SHALL give each metric a `scoreMode` of `peer`, `fixed`, `hybrid` or `info`, and THE Metrics_Engine SHALL score the metric by the rule of its Score_Mode. WHERE the `scoreMode` field is absent, THE Metrics_Engine SHALL treat the Score_Mode as `peer`.
2. WHEN a metric has Score_Mode `peer` and at least 5 peers have a value for the same calendar period, THE Metrics_Engine SHALL score the metric with peer bands and record method `peer`. WHEN fewer than 5 peers have a value, THE Metrics_Engine SHALL score the metric with the Fixed_Rule and record method `fixed`.
3. THE Metrics_Engine SHALL score a metric with Score_Mode `fixed` with the Fixed_Rule thresholds and record method `fixed`, and SHALL never score that metric against peers.
4. WHEN a metric has Score_Mode `hybrid` and at least 5 peers have a value for the same calendar period, THE Metrics_Engine SHALL set the score to the Hybrid_Score and record method `hybrid`. WHEN fewer than 5 peers have a value, THE Metrics_Engine SHALL score the metric with the Fixed_Rule and record method `fixed`.
5. THE Metrics_Engine SHALL not score a metric with Score_Mode `info` and SHALL set its `inHealthScore` to false.
6. THE method recorded per metric under Requirement 10 and on the live dashboard SHALL be one of `peer`, `fixed`, `hybrid` or `info`.
7. THE Catalog SHALL give each duplicated metric key the same Score_Mode in both of its categories, namely `revenueGrowthYoY`, `epsGrowthYoY`, `netIncomeGrowthYoY` and `ebitdaGrowthYoY` in Profitability and in Growth, and `dividendPayoutRatio` in Profitability and in Relative Value. Amended 2026-12-02 by category-tabs: THE Catalog SHALL list each metric key once, so no key is duplicated: the four YoY growth metrics and `dividendPayoutRatio` keep one entry each (in Growth and Relative Value), with the Growth thresholds for the growth metrics.
8. THE Glossary_Page SHALL show the Score_Mode of each metric and, for each `hybrid` metric, SHALL state that the score is the worse of the peer and fixed scores.
9. THE Metrics_Check SHALL assert that every scored metric resolves to one of the four methods `peer`, `fixed`, `hybrid` or `info`, and that no metric with Score_Mode `fixed` uses method `peer`.
10. THE Browser_Check SHALL show the Score_Mode label of each metric.
11. THE Catalog SHALL set `scoreMode` to `fixed` for these metrics: `movingAverage50Day`, `movingAverage200Day`, `macdLine`, `profitMarginTrend`, `roeTrend`, `qualityOfEarnings` and `grahamNumber`.
12. THE Catalog SHALL set `scoreMode` to `hybrid` for these metrics: `returnOnEquity`, `returnOnInvestedCapital`, `operatingROIC`, `debtToEquity`, `currentRatio`, `quickRatio`, `interestCoverage`, `dividendPayoutRatio`, `revenueGrowthYoY`, `epsGrowthYoY`, `netIncomeGrowthYoY`, `ebitdaGrowthYoY`, `ocfGrowthYoY`, `fcfGrowthYoY`, `dividendsPaid`, `ocfCoverage`, `fcfCoverage`, `revenueGrowthQoQ`, `epsGrowthQoQ`, `netIncomeGrowthQoQ`, `ebitdaGrowthQoQ`, `operatingIncomeGrowthYoY`, `grossProfitGrowthYoY`, `freeCashFlowGrowthYoY`, `freeCashFlowGrowthQoQ`, `bookValueGrowthYoY`, `dividendGrowthYoY`, `averageRevenueGrowth3Year`, `averageEpsGrowth3Year`, `averageNetIncomeGrowth3Year`, `revenueCAGR5Year`, `epsCAGR5Year`, `operatingIncomeCAGR5Year`, `shareholderEquityGrowth` and `dividendYield`. Amended 2026-12-02 by category-tabs: THE `fcfGrowthYoY` and `dividendPayoutRatio` entries listed here are no longer separate rows: `fcfGrowthYoY` was removed as a twin of `freeCashFlowGrowthYoY`, and `dividendPayoutRatio` stays only in Relative Value.
13. THE Catalog SHALL keep `scoreMode` `info` for these metrics: `priceChange1Day`, `priceChange5Day`, `rsi14Day`, `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow` and `capex`. Amended 2026-12-02 by category-tabs: THE Catalog SHALL keep `scoreMode` `info` only for `priceChange1Day` and `priceChange5Day`. `rsi14Day` is `fixed` with a band shape (5 for 50 to 60, 4 for 45 to 70, 3 for 40 to 75, 2 for 30 to 80, 1 outside), and `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow` and `capex` are `peer` with `peerOnly: true` (unscored when fewer than 5 peers have a value).
14. THE Catalog SHALL set `scoreMode` to `peer` for every other scored metric, namely `priceChange1Month`, `priceChange3Month`, `priceChangeYTD`, `priceChange1Year`, `relativeStrength1Year`, `grossMargin`, `operatingMargin`, `netProfitMargin`, `ebitdaMargin`, `returnOnAssets`, `freeCashFlowMargin`, `operatingCashFlowMargin`, `fcfMargin`, `capexRevenueRatio`, `capexOcfRatio`, `debtRepayment`, `stockIssuanceRepurchase`, `netChangeInCash`, `cashConversionCycle`, `daysSalesOutstanding`, `daysInventoryOutstanding`, `daysPayableOutstanding`, `totalAssetsGrowthYoY`, `assetGrowthRate`, `workingCapitalGrowth`, `peRatioTTM`, `peRatioForward`, `peRatioNTM`, `psRatioTTM`, `pbRatio`, `pcRatio`, `evToEbitda`, `evToRevenue`, `evToFcf`, `evToInvestedCapital`, `pegRatio`, `pegRatio5Year`, `priceToTangibleBook`, `priceToOperatingCashFlow`, `priceToFreeCashFlow`, `evMultiple`, `fcfYield`, `fcfYieldEnterprise`, `roeBasedPe`, `roicBasedPe` and `relativePeVsSector`. Amended 2026-12-02 by category-tabs: `freeCashFlowMargin` was removed (twin of `fcfMargin`), `assetGrowthRate` is shown as "Total Assets Growth (QoQ)", and `operatingCashFlowMargin` is now in Cash Flow; the nine former info-only metrics are not in this list (see 16.13).
15. THE four size-free Ratio_Metrics of Requirement 15 SHALL take Score_Mode `peer` for `stockIssuanceRepurchase`, `netChangeInCash` and `debtRepayment`, and Score_Mode `hybrid` for `dividendsPaid`.
16. THE Catalog SHALL keep 104 rows in total, 93 scored and 11 info-only, after the Score_Mode field is added. Amended 2026-12-02 by category-tabs: THE Catalog SHALL keep 97 rows in total, 95 scored and 2 info-only.

## Out of scope

- Data sources other than Yahoo (Finnomena, TradingView, Webull and SEC EDGAR were checked and rejected).
- Deploying anything to AWS, including `CaptureFunction` and its schedule.
- Intraday prices.
- Changing the daily snapshots table.

## Amendment 2026-12-03 by admin-console
- WHEN the capture job runs, THE capture job SHALL also write two status records to the cache table: `capture:runs` (the newest 20 run records, newest first, 90-day TTL, at most 50 failures per record with each error cut to 200 characters) and `capture:progress` (the current symbol and a heartbeat while a run is active, `null` after it ends). The `capture:last-run` record is unchanged: same fields, same single write.
- IF a write to `capture:runs` or `capture:progress` fails, THEN THE capture job SHALL log the failure and leave the run's done, failed and written counts unchanged.
