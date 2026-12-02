# Requirements Document

## Introduction

The dashboard tabs (Overview, Health, Financials, Valuation, Growth, History) do not match the five scoring categories, the Overview repeats every metric table, several metrics sit in the wrong category or are counted twice, and the glossary explains formulas but not what a metric means or how to read it. This feature makes the tabs follow the catalog categories, cleans up the catalog, adds plain explanations from `docs/final-report.md` (without its citations) and a full worked explanation of how scores are calculated.

The change alters category scores, the health score and backtest scores. It needs no data migration: saved Period_Records are keyed by metric key and category scores are recomputed on every read. It adds a Catalog_Version to backtest results so runs scored with different catalogs can be told apart, and stops score-only re-scoring from looking like a Yahoo restatement.

Owner decisions: Overview keeps a summary only; misplaced and duplicated metrics move; the glossary rewrites the report's content and drops its links; only exact twins are removed; debt and liquidity metrics stay in Profitability, renamed "Profitability & Balance Sheet"; re-scoring is not a revision (1=a); backtest results carry a catalog version (2=a); nine of the eleven info-only metrics become scored (RSI, volume change, basic and diluted EPS, operating, investing and financing cash flow, free cash flow, capex); only the 1-day and 5-day price changes stay info-only and feed a new Event check; the Health Checks chart gets an optional close-price overlay (month-end close on a left axis, off by default, choice kept in the browser) instead (an Overview panel, not in the score), which the backtest can also use; the unusual-move threshold is set by the user, default 2.5 times the normal move.

Constraints: no real AWS change, no commit without the owner's say-so, test servers on port 3100 (never stop the owner's port 3000 server).

## Glossary

- **Catalog**: `data/metrics-catalog.json`, the five categories and their metrics.
- **Category_Tab**: A dashboard tab generated from one Catalog category, showing only that category's metrics.
- **Overview_Tab**: The first dashboard tab: company panels, key cards, category chart, top and bottom metrics, coverage summary.
- **Coverage_Summary**: The line "N of M metrics scored for SYMBOL · ... against K industry peers ..." plus one link per category.
- **Metric_Doc**: The entry for a metric in `src/metric-docs.js` (formula `f`, `inputs`, `src`, and the new `about` and `read`).
- **About_Text**: What a metric means, in plain words.
- **Read_Text**: How to read a metric: direction, typical ranges and caveats.
- **Snapshot**: A daily saved record of a stock's category scores, keyed by category display name.
- **Period_Record**: A saved statement period in the periods table.
- **Catalog_Version**: A short hash of the Catalog content, stored with each backtest result.
- **Normal_Move**: The standard deviation of a stock's daily close-to-close returns over the 252 trading days before the last 5.
- **Move_Multiple**: A price change divided by the Normal_Move scaled to its length (1 day: Normal_Move; 5 days: Normal_Move × √5). Signed: negative for a drop.
- **Market_Adjusted_Move**: The stock's 5-day change minus the market index's 5-day change (S&P 500 for US, TDEX.BK for Thai stocks).
- **Volume_Spike**: The latest session volume divided by the average of the previous 30 sessions.
- **Event_Threshold**: The Move_Multiple at or beyond which a move counts as unusual; set by the user, default 2.5.
- **Event_Check**: The Overview panel that shows the Move_Multiples, the Market_Adjusted_Move, the Volume_Spike, the news of those days and a verdict.
- **Score_Explanation**: The "How scores work" section of `glossary.html` and the dashboard's "How the scores are calculated" legend.

## Requirements

### Requirement 1: Catalog clean-up

**User Story:** As a user, I want each metric in the category it belongs to and counted once, so that category scores mean what their names say.

#### Acceptance Criteria

1. THE Catalog SHALL remove `epsGrowthYoY`, `netIncomeGrowthYoY`, `revenueGrowthYoY` and `ebitdaGrowthYoY` from the `profitability` category and keep them in `growth` with the Growth thresholds.
2. THE Catalog SHALL remove `dividendPayoutRatio` from `profitability` and keep it in `relative-value`.
3. THE Catalog SHALL move `operatingCashFlowMargin` and `qualityOfEarnings` from `profitability` to `cash-flow`, with their `category` field set to `cash-flow`.
4. THE Catalog SHALL remove `freeCashFlowMargin` (twin of `fcfMargin`) and `fcfGrowthYoY` (twin of `freeCashFlowGrowthYoY`).
5. THE Catalog SHALL rename the `profitability` category to "Profitability & Balance Sheet" and keep its id `profitability`.
6. THE Catalog SHALL rename "Asset Growth Rate" to "Total Assets Growth (QoQ)" and "Financing Cash Flow (FCF)" to "Financing Cash Flow (CFF)", keeping their keys.
7. THE Catalog SHALL give each category a `color`.
8. THE Catalog SHALL hold 97 rows, 95 scored and 2 info-only, with every metric key appearing once.
9. THE Metrics_Engine (`src/metrics.js`) SHALL stop computing `freeCashFlowMargin` and `fcfGrowthYoY`, and `src/metric-docs.js` SHALL drop their entries.

### Requirement 2: Category names and colours come from the Catalog

**User Story:** As a user, I want the Health tab, charts and peer tables to keep working after a category is renamed, so that nothing goes blank silently.

#### Acceptance Criteria

1. THE dashboard SHALL take category display names and colours from the Catalog for the Health tab series, sector rank bars, peer table, category chart, History tab chart and category headers, and SHALL keep the Health tab order and titles (Cash Flow, Price Momentum, Profitability & Balance Sheet, Growth, Relative Value).
2. THE dashboard SHALL look up the Growth Score and Value Score cards by category id.
3. WHEN a Snapshot saved before the rename holds the key "Profitability", THE snapshots route SHALL return it under "Profitability & Balance Sheet".
4. THE History tab default rows SHALL use `m:fcfMargin` instead of `m:freeCashFlowMargin`.

### Requirement 3: Re-scoring is not a revision

**User Story:** As the owner, I want `revisedAt` to mean Yahoo changed a reported number, so that a catalog change does not look like a restatement and does not change backtest fingerprints.

#### Acceptance Criteria

1. WHEN a capture finds a changed statement value, price, period end, kind or fiscal label, THE Capture_Job SHALL set `revisedAt`.
2. WHEN only metrics, scores, methods or value sources change, THE Capture_Job SHALL save them and set `scoredAt`, and SHALL NOT change `revisedAt`.
3. A second capture of unchanged data SHALL leave the table identical.

### Requirement 4: Backtest results record the catalog they used

**User Story:** As the owner, I want to see which catalog scored a backtest, so that I do not compare runs scored differently.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL store a Catalog_Version (the first 12 hex characters of the SHA-256 of `JSON.stringify` of the parsed Catalog) in every result, including refused results and readiness checks.
2. THE Backtest_Store summary and `npm run backtest -- --list` SHALL show the Catalog_Version.
3. WHEN a saved run's Catalog_Version differs from the current one or is missing, THE Backtest_Page SHALL show the note "Scored with an earlier metric catalog; not comparable with runs scored today."
4. THE Trial_Count SHALL keep counting runs of every Catalog_Version.
5. THE backtest spec SHALL record that this feature changes catalog thresholds in effect for the four growth metrics and the category membership.

### Requirement 5: Category tabs

**User Story:** As a user, I want one tab per scoring category, so that each tab shows only that category's metrics.

#### Acceptance Criteria

1. THE dashboard SHALL show tabs in this order: Overview, one Category_Tab per Catalog category in Catalog order, Health, History.
2. THE dashboard SHALL generate the Category_Tabs from the Catalog with `data-tab="cat-<id>"`, panel `#tab-cat-<id>` and content `#cat-<id>-content`.
3. EACH Category_Tab SHALL show the collapsed score legend and exactly one category table holding every metric of that category and no other.
4. WHEN peer scores arrive, THE Category_Tabs SHALL refresh with the peer scores.
5. THE tab bar SHALL scroll sideways on narrow screens instead of wrapping.
6. THE Financials, Valuation and Growth tabs SHALL be removed.

### Requirement 6: Overview summary

**User Story:** As a user, I want the Overview to summarise the stock and lead me to each category, without repeating every table.

#### Acceptance Criteria

1. THE Overview_Tab SHALL keep the company panels, the five key cards, the category chart and the top and bottom five metrics.
2. THE Overview_Tab SHALL show the Coverage_Summary in `#metrics-coverage` and, per category, its name, score and "N of M scored", linking to its Category_Tab.
3. WHEN a bar of the category chart is clicked, THE dashboard SHALL open that category's tab.
4. THE Overview_Tab SHALL show no metric table.

### Requirement 7: What a metric means and how to read it

**User Story:** As an end user, I want each metric explained in plain words, so that I understand what a good or bad value means.

#### Acceptance Criteria

1. EVERY Metric_Doc of a Catalog metric SHALL have an About_Text and a Read_Text, rewritten in plain words from the Purpose and Interpretation in `docs/final-report.md` where it covers the metric and from standard definitions otherwise.
2. No About_Text or Read_Text SHALL contain a URL, a citation marker such as `[12]`, or chat text from the report.
3. WHERE the report defines a metric differently from the dashboard (for example Debt-to-Equity from total liabilities, ROE and ROA from average balances), THE Read_Text SHALL say so, and the formula SHALL stay as the dashboard computes it.
4. THE Glossary_Page SHALL show a "What it means · how to read it" column and a short introduction per category.
5. THE dashboard's metric detail SHALL show the About_Text and the Read_Text.
6. Named threshold sources in the Catalog (`thresholdSource`) SHALL stay as they are.

### Requirement 8: How scores work

**User Story:** As a user, I want to follow one score from a metric value to the health grade, so that I can trust and check it.

#### Acceptance Criteria

1. THE Score_Explanation SHALL cover the straight-line fixed rule with its fade below Poor, the peer bands with ties counting half and the minimum of 5 peers, the peer, fixed, hybrid and info modes, the category average that skips missing values, the health score as the equal-weight average of the 5 categories, the rating, grade and recommendation scales, the history rules, and the backtest value, quality and momentum groupings with the 60% coverage minimum.
2. THE Score_Explanation SHALL include a worked example from one metric value to a category score.
3. A test SHALL reproduce the worked example's numbers with `scoreAgainst`, `peerBand` and `resolveScore`.
4. THE dashboard legend SHALL state the same rules and link to `glossary.html#scoring`.

### Requirement 10: Score nine former info-only metrics

**User Story:** As the owner, I want RSI, volume change, EPS and the cash-flow amounts to count in the scores, so that the health score uses them.

#### Acceptance Criteria

1. THE Catalog SHALL score `rsi14Day`, `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `investingCashFlow`, `financingCashFlow`, `freeCashFlow` and `capex`, removing their `inHealthScore: false` and `infoNote`; `priceChange1Day` and `priceChange5Day` SHALL stay info-only.
2. THE Metrics_Engine SHALL score `rsi14Day` with Score_Mode `fixed` and a band shape: 5 for 50 to 60, 4 for 45 to 70, 3 for 40 to 75, 2 for 30 to 80, 1 outside 30 to 80, never against peers.
3. THE Catalog SHALL give `volumeChange`, `epsBasic`, `epsDiluted`, `operatingCashFlow`, `freeCashFlow` and `capex` the direction higher-is-better, and `investingCashFlow` and `financingCashFlow` lower-is-better.
4. THE eight metrics of criterion 3 SHALL be Peer_Only: Score_Mode `peer` with `peerOnly: true`; WHEN fewer than 5 peers have a value, THE Metrics_Engine SHALL leave the metric unscored (no fixed-rule fallback) and the metric detail SHALL say why.
5. THE Health tab history (fixed rules only) SHALL skip Peer_Only metrics, and the capture and backtest scoring SHALL follow criteria 2 and 4 through `resolveScore`.
6. THE quarterly-history spec Requirement 15.11 and 16.13 SHALL be amended to the two remaining info-only metrics.

### Requirement 11: Event check on the Overview

**User Story:** As a user, I want to see when a stock moved unusually in the last days and why, so that I can tell an event-driven drop (a scandal, a CEO change, an outage) from normal movement and judge whether it is a buying opportunity.

#### Acceptance Criteria

1. THE Metrics_Engine SHALL compute, from daily prices only, the 1-day and 5-day changes, their Move_Multiples, the Normal_Move, the Market_Adjusted_Move and the Volume_Spike, as a pure function `eventCheck(full, { threshold })`; WHEN fewer than 60 daily returns are available, it SHALL return no multiple and say why.
2. THE Overview_Tab SHALL show the Event_Check with each value in plain words, for example "−11.8% in 5 days, 3.4× its normal 5-day move; market −0.6% over the same days".
3. THE Event_Check SHALL list the news headlines and earnings or dividend events dated within the last 5 trading days, taken from the events data the dashboard already loads, each linking to its source.
4. WHEN the larger of the absolute 1-day and 5-day Move_Multiples is below the Event_Threshold, THE verdict SHALL be "No unusual move".
5. WHEN a drop reaches the Event_Threshold and the health score is 3.5 or more, THE verdict SHALL be "Unusual drop on a healthy company: possible buying opportunity, check the news first"; WHEN the health score is below 2.5, "Unusual drop and weak fundamentals: caution"; otherwise "Unusual drop: check the news".
6. WHEN a rise reaches the Event_Threshold, THE verdict SHALL be "Unusual rise: check the news".
7. WHEN the absolute Market_Adjusted_Move is less than half the absolute 5-day change, THE Event_Check SHALL add "Mostly a market-wide move, not company news".
8. THE Event_Check SHALL let the user set the Event_Threshold from 1 to 6 in steps of 0.5, default 2.5, keep it in the browser (localStorage) and recompute the verdict at once.
9. THE Event_Check SHALL state that it is not investment advice and that a scandal can keep a price falling.
10. `priceChange1Day` and `priceChange5Day` SHALL stay info-only and out of the health score.

### Requirement 12: Event fields in the backtest

**User Story:** As the owner, I want to backtest "buy unusual drops of healthy companies", so that I can see whether event-driven dips were good entries.

#### Acceptance Criteria

1. THE Backtest_Engine SHALL compute, point in time on each Decision_Date from prices up to that date, the Rule_Fields `event:move1d` and `event:move5d` (Move_Multiples), `event:excess5d` (Market_Adjusted_Move in %) and `event:volumeSpike`, using the same `eventCheck` code as the dashboard.
2. THE Run_Config validation and the Form_Validator SHALL accept the four event fields, SHALL NOT apply the 0 to 5 score range to them, and the parity test SHALL cover them.
3. THE Backtest_Page rule builder SHALL offer the event fields in an "Event check" group with help text, and the user SHALL set the threshold in the rule itself (for example `event:move5d <= -2.5`).
4. THE Backtest_Page SHALL offer a fifth Strategy_Template "Buy unusual drops of healthy companies": entry all of [`event:move5d` <= −2.5, health >= 3.5], exit health < 3.0, signal-driven trigger, which SHALL be a valid Run_Config.
5. THE Non_Point_In_Time_List and the help text SHALL state that news headlines are not used in a backtest, because Yahoo keeps no dated news history.

### Requirement 13: Close price overlay on the Health Checks chart

**User Story:** As a user, I want to see the stock's close price on the Health Checks chart, so that I can tell whether a score change came before or after a price move.

#### Acceptance Criteria

1. THE Metrics_Engine SHALL provide `closesAt(chart, points)`, which returns for each history point the last finite close on or before the point's time, `null` when there is none, and one value per point.
2. THE Health Checks chart SHALL draw the close price per point as a line on a left axis in the stock's currency, and SHALL keep the five category score lines on the 0 to 5 right axis unchanged.
3. THE Health Checks legend SHALL show a "Close price" pill after the five score pills; clicking it, or pressing Enter or Space on it, SHALL show or hide the close line and the left axis together.
4. THE close line SHALL be hidden by default, and THE dashboard SHALL keep the user's choice in the browser (`localStorage['healthShowClose']`) across stocks and reloads.
5. WHEN the close line is hidden, THE chart SHALL look as it did before this requirement (no left axis).
6. THE tooltip SHALL show the close with its currency, for example "Close (USD): 228.52".
7. A point without a price SHALL be a gap, never zero.
8. THE note under the chart SHALL say that the close price is the last close on or before each month end.

### Requirement 9: Documents and verification

**User Story:** As the owner, I want every document and test to match the change, so that nothing is left stale.

#### Acceptance Criteria

1. THE README (including the Event check and the close-price overlay), `docs/requirements.md`, `docs/metric-self-calc-audit.md`, the quarterly-history spec (Requirement 16.7, 16.12, 16.14, 16.16 and its design) and the backtest spec SHALL describe the new tabs, catalog, counts and rules.
2. `test/metrics-check.mjs` and `test/self-calc-audit.mjs` SHALL check 97 rows, 95 scored, 2 info-only and no duplicate key.
3. `test/browser-check.mjs` SHALL check the tab order, that each Category_Tab shows only its own metrics, the Overview summary and links, the chart-bar navigation, and the metric detail texts.
4. Every suite (`metrics`, `history`, `period-scoring`, `capture`, `store`, `handler`, `docs`, `browser`, `self-calc-audit`, `live-equality` and every `backtest-*`) SHALL pass against a server on port 3100.
5. No task SHALL create, change or delete an AWS resource or commit to git.
