# Stock Analyst Dashboard - Requirements Document

## Overview

This document describes the requirements for the Stock Analyst Dashboard, a web application for analyzing stock market data, financial metrics, and investment insights. It also holds the full metric catalog (five categories, 97 metrics: 95 scored and 2 info-only) that the dashboard scores.

**Data source:** Yahoo Finance, fetched by a local Express server (`server.js`) and cached in DynamoDB (DynamoDB Local on the PC, selected with `DYNAMODB_ENDPOINT`; Amazon DynamoDB in prod). The Cache and Snapshots tables use TTL.
**Reference stocks:** `data/TSLA.json` (Tesla, Inc., NASDAQ, USD) and `data/UNKNOWN2.json` (placeholder sample, USD) are sample files used for layout and import testing. Live data is loaded by symbol, for example `TSLA`, `KBANK`, `PTT.BK`.

---

## Current Dashboard (as implemented)

### Header
- Symbol input (examples: `KBANK`, `PTT.BK`, `TSLA`) with a **Load** button.
- **Compare** (multi-stock comparison), **Refresh** (reload from the API), and **Import JSON** (load a stock file that follows `data/stock.schema.json`).
- Feedback and error panels (import result, load error with Retry), a loading state, and a "waiting for symbol" state.

### Stock Health strip
Five health series, each scored 0 to 5 and shown with a history line chart built from stored daily snapshots:

| Series | Metric category |
|---|---|
| Cash Flow Health | Cash Flow |
| Price Momentum | Price Momentum |
| Profitability Health | Profitability & Balance Sheet |
| Growth Health | Growth |
| Relative Value | Relative Value |

### Stock overview
- Symbol, company name, exchange, current price, change and change percent.
- After-hours price and change.
- Analyst target (mean) and its difference from the current price.
- Market cap and volume.

### Tabs

| Tab | Content |
|---|---|
| **Overview** | Health score, overall grade, recommendation, growth score, value score. Category Performance chart (a bar opens that category's tab), top and bottom five metrics, a coverage summary with a link per category, and the Event check. No metric table. |
| **Health** | Health Checks, score history chart (with an optional close-price overlay on a left axis: the last close on or before each month end, toggled by a "Close price" pill, off by default, choice kept in the browser), and Sector Peers (score position against the sector's min/max range, and a peer table sorted by health score). |
| **Price Momentum, Profitability & Balance Sheet, Cash Flow, Growth, Relative Value** | One tab per catalog category, in catalog order, each with only that category's metrics. The tab names and colours come from the catalog. |

### Metric rows
- Each metric shows its value, a 1 to 5 rating (Poor, Weak, Fair, Good, Great) and a color.
- Clicking a row expands a calculation detail: definition, formula, the input values used, and the rating thresholds. Lower-is-better metrics use reversed thresholds.
- Missing data is shown as `N/A`. Metrics that cannot be derived from Yahoo data are calculated from the financial statements where possible (see `docs/metric-self-calc-audit.md`).
- Non-USD financials show the FX rate used for conversion.

### Regions and sectors
- Supported regions for sector comparison: Thailand (SET) and United States.
- Sector peers are fetched through `GET /api/stock/:symbol/sector` and cached for 12 hours.

### Data freshness
- Main stock data cache: 10 minutes.
- Chart, index and FX data cache: 6 hours.
- Sector peers cache: 12 hours.
- Daily score snapshots are stored in the DynamoDB Snapshots table and served by `GET /api/stock/:symbol/snapshots`.

---

## Static HTML Requirements

### 1. Dashboard Layout

**Priority:** High
**Status:** Required for v1

The dashboard must provide a responsive layout with the following sections:

- **Header:** Stock symbol input, load/compare/refresh/import actions
- **Main Content Area:**
  - Stock health strip
  - Stock overview card (price, change, after hours, analyst target, market cap, volume)
  - Tabbed views (Overview, one tab per catalog category, Health, History)
  - Category performance chart, top and bottom metrics, coverage summary, Event check
- **Footer:** Data source attribution (Yahoo Finance), version info

### 2. Data Display Components

**Priority:** High
**Status:** Required for v1

#### Stock Overview Card
- Current price and percentage change
- After-hours price and change
- Analyst target price (mean)
- Market capitalization
- Trading volume
- P/E ratio (TTM)
- EPS (TTM)

#### Financial Metrics Grid
- Grid layout of score cards
- Values with color-coded indicators (positive/negative)
- Tooltips with metric definitions

#### Chart Components
- Radar/bar chart for category performance
- Line chart for health score history
- Responsive to screen size changes

### 3. Responsive Design

**Priority:** High
**Status:** Required for v1

- Mobile-first design approach
- Breakpoints: 320px, 768px, 1024px, 1440px
- Touch-friendly navigation for mobile devices
- Collapsible sections for smaller screens

---

## JSON Schema Requirements

The authoritative schema is `data/stock.schema.json`. The structures below summarize it.

### 1. Stock Data Schema

**Priority:** High
**Status:** Required for v1

```json
{
  "stock": {
    "symbol": "string (required)",
    "name": "string (required)",
    "exchange": "string",
    "currency": "string (default: USD)",
    "lastUpdated": "string (ISO 8601 date)",
    "priceData": {
      "currentPrice": "number",
      "previousClose": "number",
      "open": "number",
      "high": "number",
      "low": "number",
      "volume": "number",
      "change": "number",
      "changePercent": "number",
      "marketCap": "number",
      "peRatio": "number",
      "eps": "number",
      "dividendYield": "number",
      "fiftyTwoWeekHigh": "number",
      "fiftyTwoWeekLow": "number"
    }
  }
}
```

### 2. Financial Metrics Schema

**Priority:** High
**Status:** Required for v1

```json
{
  "financialMetrics": {
    "stockSymbol": "string",
    "period": "QUARTERLY|ANNUAL",
    "fiscalYear": "number",
    "fiscalPeriod": "number",
    "timestamp": "string (ISO 8601)",
    "categories": {
      "profitability": {
        "grossMargin": "number",
        "operatingMargin": "number",
        "netProfitMargin": "number",
        "ebitdaMargin": "number",
        "returnOnEquity": "number",
        "returnOnAssets": "number",
        "returnOnInvestedCapital": "number"
      },
      "growth": {
        "revenueGrowthYoY": "number",
        "revenueGrowthQoQ": "number",
        "epsGrowthYoY": "number",
        "epsGrowthQoQ": "number",
        "netIncomeGrowthYoY": "number",
        "freeCashFlowGrowthYoY": "number"
      },
      "valuation": {
        "peRatio": "number",
        "psRatio": "number",
        "pbRatio": "number",
        "evToEbitda": "number",
        "evToRevenue": "number",
        "pegRatio": "number"
      },
      "cashFlow": {
        "operatingCashFlow": "number",
        "freeCashFlow": "number",
        "capex": "number",
        "netChangeInCash": "number"
      },
      "balanceSheet": {
        "totalAssets": "number",
        "totalLiabilities": "number",
        "shareholderEquity": "number",
        "debtToEquity": "number",
        "currentRatio": "number",
        "quickRatio": "number"
      }
    }
  }
}
```

### 3. Metric Catalog Schema

**Priority:** High
**Status:** Required for v1

The catalog is stored in `data/metrics-catalog.json`.

```json
{
  "metricCatalog": {
    "version": "string",
    "lastUpdated": "string (ISO 8601)",
    "categories": [
      {
        "id": "string",
        "name": "string",
        "description": "string",
        "metrics": [
          {
            "id": "string",
            "name": "string",
            "description": "string",
            "type": "PERCENTAGE|NUMBER|CURRENCY|RATIO",
            "unit": "string",
            "decimalPlaces": "number",
            "isPositiveBetter": "boolean",
            "source": "string",
            "calculationFormula": "string"
          }
        ]
      }
    ]
  }
}
```

---

## Metric Catalog Requirements

### 1. Metric Categories

**Priority:** High
**Status:** Required for v1

| Category | Count | Description |
|----------|-------|-------------|
| **Price Momentum** | 12 | Price trends, momentum indicators, and technical analysis |
| **Profitability & Balance Sheet** | 16 | Profitability, margins, and balance-sheet strength (category id `profitability`) |
| **Cash Flow** | 21 | Operating, investing, and financing cash flows |
| **Growth** | 24 | Revenue, earnings, and asset growth rates |
| **Relative Value** | 24 | Valuation multiples and comparative analysis |

Metric `key` values (for example `grossMargin`, `peRatioTTM`) are defined in `data/metrics-catalog.json`.

#### Price Momentum (12 Metrics)

1. **Price Change (1-Day)** - Daily price change percentage
2. **Price Change (5-Day)** - 5-day price change percentage
3. **Price Change (1-Month)** - 1-month price change percentage
4. **Price Change (3-Month)** - 3-month price change percentage
5. **Price Change (YTD)** - Year-to-date price change percentage
6. **Price Change (1-Year)** - 1-year price change percentage
7. **Relative Strength (1-Year)** - vs. market index
8. **Moving Average (50-Day)** - 50-day SMA price relationship
9. **Moving Average (200-Day)** - 200-day SMA price relationship
10. **RSI (14-Day)** - Relative Strength Index
11. **MACD Line** - Moving Average Convergence Divergence
12. **Volume Change** - Volume vs. 30-day average

#### Profitability & Balance Sheet (16 Metrics)

1. **Gross Margin** - Gross profit / Revenue
2. **Operating Margin** - Operating income / Revenue
3. **Net Profit Margin** - Net income / Revenue
4. **EBITDA Margin** - EBITDA / Revenue
5. **Return on Equity (ROE)** - Net income / Shareholder equity
6. **Return on Assets (ROA)** - Net income / Total assets
7. **Return on Invested Capital (ROIC)** - NOPAT / Invested capital
8. **Operating ROIC** - Operating income / Invested capital
9. **EPS (Basic)** - Earnings per share (basic)
10. **EPS (Diluted)** - Earnings per share (diluted)
11. **Profit Margin Trend** - 5-year profit margin trend
12. **ROE Trend** - 5-year ROE trend
13. **Debt-to-Equity Ratio** - Total debt / Shareholder equity
14. **Current Ratio** - Current assets / Current liabilities
15. **Quick Ratio** - (Current assets - Inventory) / Current liabilities
16. **Interest Coverage Ratio** - EBIT / Interest expense

#### Cash Flow (21 Metrics)

1. **Operating Cash Flow (OCF)** - Net cash from operating activities
2. **Investing Cash Flow (ICF)** - Net cash from investing activities
3. **Financing Cash Flow (CFF)** - Net cash from financing activities
4. **Free Cash Flow (FCF)** - OCF - Capital expenditures
5. **FCF Margin** - Free cash flow / Revenue
6. **OCF Growth (YoY)** - Year-over-year operating cash flow growth
7. **CapEx** - Capital expenditures
8. **CapEx as % of Revenue** - Capital expenditures / Revenue
9. **CapEx as % of OCF** - Capital expenditures / Operating cash flow
10. **Debt Repayment** - Principal debt repayments
11. **Dividends Paid** - Dividend distributions
12. **Stock Issuance/Repurchase** - Net stock issuance or repurchase
13. **Net Change in Cash** - Net increase/(decrease) in cash
14. **Operating Cash Flow Coverage** - OCF / Total debt
15. **FCF Coverage** - FCF / Total debt
16. **Cash Conversion Cycle** - Days inventory + Days receivable - Days payable
17. **Days Sales Outstanding (DSO)** - Average collection period
18. **Days Inventory Outstanding (DIO)** - Average inventory period
19. **Days Payable Outstanding (DPO)** - Average payment period
20. **Operating Cash Flow Margin** - Operating cash flow / Revenue
21. **Quality of Earnings** - Operating cash flow / Net income
#### Growth (24 Metrics)

1. **Revenue Growth (YoY)** - Year-over-year revenue percentage change
2. **Revenue Growth (QoQ)** - Quarter-over-quarter revenue percentage change
3. **EPS Growth (YoY)** - Year-over-year earnings per share growth
4. **EPS Growth (QoQ)** - Quarter-over-quarter EPS growth
5. **Net Income Growth (YoY)** - Year-over-year net income growth
6. **Net Income Growth (QoQ)** - Quarter-over-quarter net income growth
7. **EBITDA Growth (YoY)** - Year-over-year EBITDA growth
8. **EBITDA Growth (QoQ)** - Quarter-over-quarter EBITDA growth
9. **Operating Income Growth (YoY)** - Year-over-year operating income growth
10. **Gross Profit Growth (YoY)** - Year-over-year gross profit growth
11. **Free Cash Flow Growth (YoY)** - Year-over-year free cash flow growth
12. **Free Cash Flow Growth (QoQ)** - Quarter-over-quarter FCF growth
13. **Total Assets Growth (YoY)** - Year-over-year total assets growth
14. **Book Value Growth (YoY)** - Year-over-year book value growth
15. **Dividend Growth (YoY)** - Year-over-year dividend growth
16. **Average Revenue Growth (3-Year)** - 3-year average revenue growth
17. **Average EPS Growth (3-Year)** - 3-year average EPS growth
18. **Average Net Income Growth (3-Year)** - 3-year average net income growth
19. **Revenue CAGR (5-Year)** - 5-year compound annual growth rate
20. **EPS CAGR (5-Year)** - 5-year EPS compound annual growth rate
21. **Operating Income CAGR (5-Year)** - 5-year operating income CAGR
22. **Total Assets Growth (QoQ)** - Current period assets vs. prior period
23. **Working Capital Growth** - Change in working capital
24. **Shareholder Equity Growth** - Year-over-year equity growth

#### Relative Value (24 Metrics)

1. **P/E Ratio (TTM)** - Price to Earnings (Trailing Twelve Months)
2. **P/E Ratio (Forward)** - Forward Price to Earnings
3. **P/E Ratio (NTM)** - Next Twelve Months P/E
4. **P/S Ratio (TTM)** - Price to Sales
5. **P/B Ratio** - Price to Book Value
6. **P/C Ratio** - Price to Cash Flow
7. **EV/EBITDA** - Enterprise Value to EBITDA
8. **EV/Revenue** - Enterprise Value to Revenue
9. **EV/FCF** - Enterprise Value to Free Cash Flow
10. **EV/Invested Capital** - EV to Invested Capital
11. **PEG Ratio** - P/E to Growth ratio
12. **PEG Ratio (5-Year)** - 5-year PEG ratio
13. **Price-to-Tangible Book** - Price to Tangible Book Value
14. **Price-to-Operating Cash Flow** - Price to Operating Cash Flow
15. **Price-to-Free Cash Flow** - Price to Free Cash Flow
16. **Enterprise Value Multiple** - EV / (EBITDA - Interest)
17. **Dividend Yield** - Annual dividend / Stock price
18. **Dividend Payout Ratio** - Dividends / Net Income
19. **FCF Yield** - Free Cash Flow / Market Cap
20. **FCF Yield (Enterprise)** - FCF / Enterprise Value
21. **ROE-based P/E** - P/E adjusted for ROE
22. **ROIC-based P/E** - P/E adjusted for ROIC
23. **Graham Number** - Intrinsic value measure
24. **Relative PE vs Sector** - P/E ratio vs. sector average

### 2. Metric Metadata

**Priority:** High
**Status:** Required for v1

Each metric must include:
- Unique identifier (`key`)
- Display name
- Category
- Tooltip description
- Unit (`$`, `%`, `x`, `days`, or none)
- Direction (is higher better?)
- Rating thresholds for the 1 to 5 scale (Poor, Weak, Fair, Good, Great)
- Data source (Yahoo Finance, or calculated from Yahoo financial statements)
- Calculation formula and input fields (`src/metric-docs.js`)

### 3. Scoring

- Metrics are scored 1 to 5 against peers: the largest companies (up to 12) in the same industry, or the sector when the industry has fewer than 5 others. Better than 0–20% of peers = 1 Poor … 80–100% = 5 Great. A metric needs at least 5 peers with a value; otherwise, and for stocks without a peer group, the fixed thresholds in the catalog are used. Each score is labelled "peer" or "fixed rule".
- Only `priceChange1Day` and `priceChange5Day` are info-only (`inHealthScore: false`): they are shown but not scored, and feed the Event check instead. The other 95 metrics are scored. RSI uses a fixed band rule. Volume change, basic and diluted EPS, operating, investing and financing cash flow, free cash flow and capex are peer-only: with fewer than 5 peers they stay unscored and the metric detail says why.
- Every metric key appears once (the duplicate growth rates, dividend payout ratio, `freeCashFlowMargin` and `fcfGrowthYoY` were removed). The four YoY growth rates sit in Growth with the Growth thresholds. `evMultiple` is EV ÷ (EBITDA − interest), not EV/EBITDA.
- The history chart uses the fixed rules. `glossary.html` lists every metric, its Yahoo inputs, its rule and the source of that rule.
- Category score is the average of its scored metrics. Metrics with no data are excluded and reported as coverage.
- Overall health is the average of the five category scores.
- The same scoring code (`src/metrics.js`) runs in the browser and on the server (for snapshots and sector stats).
- Every backtest result carries a Catalog_Version (the first 12 hex characters of the SHA-256 of the parsed catalog), so runs scored with different catalogs can be told apart.
- The Event check (Overview) uses the 1-day and 5-day price changes, the stock's normal move over 252 trading days, the market-adjusted 5-day move and the 30-day volume spike. The threshold is set by the user (1 to 6, default 2.5). It is not part of the score.

### 4. Data Freshness

**Priority:** Medium
**Status:** Required for v1

- Quote data refresh: cached for 10 minutes by default
- Financial metrics update: quarterly (after earnings reports)
- Historical data retention: minimum 5 years of price history; score snapshots are stored daily

### 5. Data Notes and Gaps

1. Some price momentum metrics (specific RSI levels, MACD) need price history, which the server fetches from the Yahoo chart endpoint.
2. Cash conversion metrics (DSO, DIO, DPO) are calculated from balance sheet and income statement data.
3. Trend metrics beyond four quarters need annual statement data.
4. Sector-relative values need peer data. Peers are available for the Thailand (SET) and United States regions.
5. Enterprise value calculations need debt and cash from the balance sheet.
6. Graham Number and other derived values are calculated from other fields.

---

## v1 Feature Requirements

### 1. Stock Selection and Comparison

**Priority:** High
**Status:** Required for v1

- Select stocks by ticker symbol
- Multi-stock comparison view
- Import stock data from a JSON file

### 2. Dashboard Views

**Priority:** High
**Status:** Required for v1

- **Overview:** Health score, grade, recommendation, category performance, top and bottom metrics
- **Health:** Health checks, score history (optional close-price overlay), sector peers
- **Category tabs (Price Momentum, Profitability & Balance Sheet, Cash Flow, Growth, Relative Value):** one per catalog category, each showing only its own metrics
- **Overview** shows a summary only: company panels, key cards, category chart (a bar opens that tab), top and bottom five metrics, a coverage summary with a link per category, and the Event check
- **Event check:** 1-day and 5-day moves as multiples of the stock's normal move, market-adjusted move, volume spike, recent news and earnings or dividend events, and a verdict. The user sets the threshold (1 to 6, default 2.5, kept in the browser). Not in the score and not investment advice.

### 3. Data Visualization

**Priority:** High
**Status:** Required for v1

- Interactive charts (category performance, health history)
- Metric cards and tables with color-coded ratings
- Expandable per-metric calculation detail

### 4. Search and Filter

**Priority:** Medium
**Status:** Stretch goal

- Search stocks by symbol or name
- Filter by market cap, sector, industry
- Sort metrics by value or category

### 5. Export Functionality

**Priority:** Low
**Status:** Stretch goal

- Export dashboard data to CSV
- Export charts as PNG
- Export full report to PDF

---

## Out of Scope

1. **Trading Functionality:** order execution, portfolio management, trade history, account balance display
2. **Advanced Analytics:** machine learning predictions, sentiment analysis, options pricing, implied volatility surfaces
3. **Social Features:** user profiles, social feeds, chat, commentary sharing
4. **Enterprise Features:** multi-user access, role-based permissions, institutional API access, white-label branding
5. **Data Sources:** alternative data feeds, news sentiment, ESG scoring, supply chain analysis
6. **Technical Features:** backtesting engine, strategy testing, algorithmic trading, custom indicators

---

## Data Source Integration

### Yahoo Finance

**Priority:** High
**Status:** Primary data source

Accessed through the local Express server, which caches responses in the DynamoDB Cache table (DynamoDB Local on the PC, Amazon DynamoDB in prod):

- Stock quotes and price history (chart endpoint)
- Quote summary modules (financial data, key statistics, profile)
- Income statements, balance sheets, and cash flow statements
- Analyst targets
- FX rates for non-USD financials
- Sector peer lists

| Endpoint | Description |
|---|---|
| `GET /api/stock/:symbol/quotes` | One year of daily prices |
| `GET /api/stock/:symbol/full` | Combined data used by the dashboard |
| `GET /api/stock/:symbol/events` | Description, upcoming and recent events |
| `GET /api/stock/:symbol/sector` | Sector information and peers |
| `GET /api/stock/:symbol/snapshots` | Stored daily score snapshots |
| `GET /api/stock/:symbol/history` | Saved statement periods, category scores per period, and 10 years of daily prices |
| `/api/auth/*` (`signin`, `new-password`, `otp`, `forgot`, `reset`, `signout`, `signout-all`, `session`) | Invite-only sign-in with Cognito; the only `/api` routes that need no session |
| `/api/me`, `POST /api/me/password` | Profile (display name, watchlist up to 50 symbols) and password change |
| `/api/admin/users` | Administrator only: list, invite, resend, disable, enable, delete users |
| `GET /api/admin/system` | Administrator only: health checks (DynamoDB, Cognito, Yahoo), table item counts, catalog version, server start time, Node version |
| `GET /api/admin/capture` | Administrator only: last run, resume point, progress, run history (20), saved-period counts |
| `POST /api/admin/capture/run` | Administrator only, Server-only (404 on Lambda): starts a capture in the background, 202 with `runId`, 409 while one runs |
| `POST /api/admin/capture/resume/clear` | Administrator only: clears the resume point, 409 while a capture runs |
| `GET /api/admin/jobs` | Administrator only: running state of the capture and backtest jobs |
| `GET /api/admin/tracked` | Administrator only: tracked symbols with source, market, exchange and last capture date, no user identity |
| `GET /api/admin/capture/log` | Administrator only: newest 200 capture activity events, newest first |
| `GET /api/admin/stocks/:symbol` | Administrator only: one stock's saved periods (raw items, metrics, scores), 400 invalid symbol, 404 unknown and untracked |
| `POST /api/admin/stocks/:symbol/capture` | Administrator only, Server-only (404 on Lambda): re-captures one stock without a time budget, 60 s limit (504), 409 while a capture runs; returns counts and the list of changes |
| `/api/backtest/runs*`, `POST /api/backtest/check` | Localhost only, see Backtest below |

**Admin page.** `admin.html` is for administrators (others see "Administrators only"). It shows system health, capture status with a "Start capture now" button (Server only), running jobs, the tracked list and user management. A stock panel (`admin.html#tracked/SYMBOL`) shows one stock's saved data and can recapture that stock on the Server; the Jobs section shows a one-line live step ("Scoring periods 3 of 9") and an activity log (newest 200 events, kept in `capture:log`), and a selected run shows its per-stock results (up to 500 per run, kept in the `capture:runs` entry). Market is TH for `.BK`, US for no suffix, Other for any other suffix (`lib/market.js`); values stay in each statement's own currency, with no conversion. A left menu shows one section at a time and keeps it in the URL `#fragment` (a row of tabs on narrow screens). The tracked list, saved periods, run history, failed symbols and Users tables have search, sort by column header and pagination (10, 25, 50, 100); the System table list has sort only. All of this runs in the browser (`src/table-control.js`) and changes no API route. Every `/api/admin/*` route needs an administrator session: 401 without a session, 403 for a non-administrator.

**DynamoDB tables.** `stock-dashboard-${Stage}-` followed by `cache` (TTL), `snapshots` (TTL), `sessions` (GSI `byUser`, TTL), `users` and `periods` (TTL). No new table: `capture:log` is a new key in `cache`. Locally the Stage is `local`. The `backtests` table exists only on DynamoDB Local.

### Statement History

Yahoo's fundamentals timeseries returns only the latest 4 fiscal years and 5 quarters. A weekly capture job saves every period Yahoo returns, so history builds up beyond that window.

**History endpoint.** `GET /api/stock/:symbol/history` needs a signed-in session, like every `/api` route except `/api/auth/*`. It returns the saved Period_Records, the category scores per period, and the Price Momentum series computed from 10 years of daily open, high, low, close and volume (Yahoo chart API, `range=10y`). The daily series is cached in the cache table under `prices10y:<symbol>` and is never stored as one item per day. Status codes: 400 for an invalid symbol, 401 without a session, 404 when Yahoo does not know the symbol and no period is saved. A symbol outside the tracked list still returns its prices and any saved periods. Express and Lambda return the same bodies and status codes.

**Periods table.** `stock-dashboard-${Stage}-periods`, partition key `symbol`, sort key `period`, TTL on `ttl` (period end plus 10 years). The key is `FY2025` for a fiscal year and `2026-Q3` for a quarter. A quarter is keyed by the calendar quarter that contains its end date, so Apple's quarter ending September 2025 is `2025-Q3`. Each record holds:

- the fiscal label (for example `FY2026 Q4`) and the period end date
- the raw statement values, with a field Yahoo did not report left missing and not set to zero
- the price at period end
- the metric values, scores, scoring method (`peer`, `fixed`, `hybrid` or `info`) and Value_Source
- `capturedAt`; `revisedAt`, which changes only when Yahoo changes a reported value (a statement value, price, period end, kind or fiscal label); and `scoredAt`, which changes when only the derived values (metrics, scores, methods, value sources) change, for example after a catalog change. Re-scoring is not a revision.

When Yahoo returns a different value for a saved period, the saved value is replaced. When Yahoo stops returning a period, the saved record is kept. The daily snapshots table is unchanged.

**Capture command.**

| Command | Effect |
|---|---|
| `npm run capture` | Saves a record for every period Yahoo returns for each symbol in the tracked list. Stops starting new symbols when its time budget is used and continues from a saved resume point on the next run. A failure for one symbol is logged and the run continues. |
| `npm run capture -- --list` | Prints the tracked list and captures nothing. |
| `npm run capture -- --budget-seconds=N` | Sets the time budget in seconds (default 240). |
| `npm run capture -- --symbol=SYM` | Captures only that stock (for example `--symbol=KBANK.BK`). No time budget and no resume point. An invalid symbol prints `capture failed: invalid symbol` and exits 1. The run record carries `symbol`. |

The tracked list is every symbol in any user's watchlist plus the peer group of each (the same peer group selection as the sector route). Each run saves a last-run status with start and end time, symbols done, symbols failed and whether a resume point remains. Status lives in the cache table under `capture:last-run` (latest run), `capture:resume` (resume point), `capture:runs` (the newest 20 run records, each with at most 50 failures of 200 characters) and `capture:progress` (the symbol being captured, null when idle; it also carries the current step: `step`, `stepStartedAt`, `market`, `exchange`, `periodIndex`, `periodTotal`, `periodName`, `okCount`, `failedCount`, `writtenCount`, `budgetLeftMs`) and `capture:log` (the newest 200 log events of the current or last run: `at`, `symbol`, `market`, `step`, `detail`). Each run record also lists a result per stock (`ok`, `failed` or `not-reached` when the time budget ran out, with duration, periods found, added, revised, rescored, unchanged and a note of at most 200 characters). All of these stay in the existing cache table; no new table. The weekly schedule (`CaptureFunction` in `template.yaml`) is defined but not deployed. Locally the job runs against DynamoDB Local.

**Expected availability.** Prices cover 10 years at once. Statements start at the first capture with 4 fiscal years and 5 quarters. True 5-year spans need 6 fiscal years (about 2028), 10 years of annual history is reached about 2032, and 40 quarters about 2035.

**History tab.** Shows one line per metric category over the saved periods, a table of default metrics (health score, revenue, net income, EPS, net margin, ROE, free cash flow margin, debt-to-equity, P/E, dividend yield) with a picker to add or remove metrics, and Price Momentum over the full 10 years. A period with no value shows a gap, not zero. An endpoint error shows the message and a Retry button.

### Additional Data Sources (Future)

- Alpha Vantage (alternative quotes)
- Financial Modeling Prep (additional metrics)

---

## Performance Requirements

### 1. Load Times

- Dashboard load: < 2 seconds (cached data)
- Chart rendering: < 1 second
- Data refresh: < 5 seconds

### 2. Browser Compatibility

- Chrome (latest 2 versions)
- Firefox (latest 2 versions)
- Safari (latest 2 versions)
- Edge (latest 2 versions)

### 3. Mobile Performance

- Touch interactions: < 100ms response
- Page scrolling: smooth 60fps
- Image loading: optimized compression

---

## Security Requirements

### 1. Data Security

- HTTPS for all upstream API calls
- No storage of sensitive personal data
- Rate limiting for API requests

### 2. Access Control

- Public access (no authentication required)
- Configuration in `.env`, which is git-ignored

### 3. Privacy

- No user tracking or analytics
- No personal data collection
- Transparent data sources

---

## Maintenance Requirements

### 1. Documentation

- API documentation (this document and README)
- Metric calculation audit (`docs/metric-self-calc-audit.md`)
- User guides

### 2. Monitoring

- API error tracking
- Data freshness checks

### 3. Updates

- Quarterly metric updates
- Annual schema reviews
- Version changelog

---

## Success Criteria

1. Dashboard loads and displays data correctly
2. All v1 metrics are available and accurate
3. Responsive design works on mobile and desktop
4. Charts render without errors
5. Compare and import functions work
6. Data refreshes without page reload

---

## References

- Yahoo Finance data
- Stock market data standards
- Financial metric definitions
- HTML/CSS/JS best practices

## Backtest (localhost only)
Owner spec: `.kiro/specs/backtest`. The feature runs only against DynamoDB Local and has no AWS resource.
**Backtest_API routes** (Express only, behind the session guard; 403 against a non-local endpoint; absent from `lambda/handler.js`):
| Route | Description |
|---|---|
| `GET /api/backtest/runs` | List saved runs, newest first |
| `GET /api/backtest/runs/:runId` | One full result; 404 if unknown |
| `POST /api/backtest/runs` | Validate (400), run, save, return `{ runId, verdict }`; 409 while another run is in progress |
| `DELETE /api/backtest/runs/:runId` | Delete a saved run |
| `POST /api/backtest/check` | Readiness check: validates, loads the same data as a run and returns `{ readiness, coverage, universe }` with `readiness` of `blocked` (a run would be refused), `thin` (a run would be low-confidence) or `ready`. No simulation, nothing saved, not a trial; 400 invalid, 401 no session, 403 non-local endpoint, 409 while a run is in progress, 502 data cannot be loaded |
**Backtests_Table:** `stock-dashboard-local-backtests` (partition key `runId`), created by `ensureTables()` only against a local endpoint. It holds one summary item per run; the full gzipped result goes to the cache table under `backtest:result:<runId>`. It is not in `template.yaml`.
**Command:** `npm run backtest` (see README). **Page:** `backtest.html`, with browser-side validation matching the server's, per-setting help and five settings templates (Custom, Buy quality hold, Momentum rotation, Monthly DCA into my watchlist, Buy unusual drops of healthy companies), a "Check data" button that calls the readiness check (Run also calls it first, and does not start a run that would be refused; a thin result offers "Run anyway"), basic settings with the expert ones in a collapsed Advanced section, a "How a backtest works" guide, and "Use my watchlist" (`src/backtest-validate.js`, `backtest-help.js`, `backtest-templates.js`; check: `npm run test:backtest-form`). A backtest cannot promise profit and is not investment advice.
