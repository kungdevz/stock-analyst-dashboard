# Metric self-calculation audit

Generated 2026-12-01 15:34 UTC from live Yahoo data for KBANK.BK, PTT.BK, CPALL.BK, TSLA, AAPL, MSFT.

**Own_Value** = calculated by this project from daily prices, income statement, balance sheet and cash flow (plus FX for USD thresholds). **Yahoo_Value** = Yahoo's precomputed figure (key statistics, analyst data). **Difference** = Own_Value − Yahoo_Value (percent of Yahoo_Value in brackets). **Value_Source** = `self` (own value), `yahoo-fallback` (no own value, Yahoo value shown) or `yahoo-estimate` (analyst metric). Each cell reads: Own_Value / Yahoo_Value / difference / Value_Source. "–" means no value. Relative PE vs Sector uses the sector peers from `/api/stock/:symbol/sector`; it is live-only and is never scored for a past date.

## Catalog

104 catalog rows: 93 scored, 11 info-only.

| Scoring method | Rows |
|---|---|
| peer | 46 |
| fixed | 7 |
| hybrid | 40 |
| info | 11 |

## Metric counts per Value_Source

A row counts for a Value_Source when at least one audited stock has it.

| Value_Source | Rows |
|---|---|
| self | 100 |
| yahoo-fallback | 0 |
| yahoo-estimate | 4 |

## Metric counts per audited stock

| Stock | self | yahoo-fallback | yahoo-estimate | no value | with value |
|---|---|---|---|---|---|
| KBANK.BK | 86 | 0 | 4 | 14 | 90 |
| PTT.BK | 100 | 0 | 3 | 1 | 103 |
| CPALL.BK | 99 | 0 | 4 | 1 | 103 |
| TSLA | 97 | 0 | 4 | 3 | 101 |
| AAPL | 98 | 0 | 4 | 2 | 102 |
| MSFT | 100 | 0 | 4 | 0 | 104 |

## Price Momentum

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Price Change (1-Day) | info | -0.4% / – / – / self | +0.5% / – / – / self | +0.0% / – / – / self | +1.2% / – / – / self | -1.0% / – / – / self | -1.9% / – / – / self |
| Price Change (5-Day) | info | +0.8% / – / – / self | +2.1% / – / – / self | +1.0% / – / – / self | +8.7% / – / – / self | +0.4% / – / – / self | -3.0% / – / – / self |
| Price Change (1-Month) | peer | +4.5% / – / – / self | -7.1% / – / – / self | +16.6% / – / – / self | +4.8% / – / – / self | +1.7% / – / – / self | -8.4% / – / – / self |
| Price Change (3-Month) | peer | +2.0% / – / – / self | -6.5% / – / – / self | +10.3% / – / – / self | +17.6% / – / – / self | +7.8% / – / – / self | -4.6% / – / – / self |
| Price Change (YTD) | peer | +30.1% / – / – / self | +19.1% / – / – / self | +17.2% / – / – / self | -6.9% / – / – / self | +28.9% / – / – / self | -1.2% / – / – / self |
| Price Change (1-Year) | peer | +33.9% / – / – / self | +21.9% / – / – / self | +15.9% / – / – / self | -2.6% / – / – / self | +23.8% / – / – / self | -1.8% / – / – / self |
| Relative Strength (1-Year) | peer | +12.9 pp / – / – / self | +0.9 pp / – / – / self | -5.1 pp / – / – / self | -11.0 pp / – / – / self | +15.4 pp / – / – / self | -10.1 pp / – / – / self |
| Moving Average (50-Day) | fixed | 244.40 THB (+3.5%) / – / – / self | 40.03 THB (-4.8%) / – / – / self | 45.71 THB (+11.6%) / – / – / self | 379.71 USD (+10.3%) / – / – / self | 344.06 USD (+1.8%) / – / – / self | 518.85 USD (-7.9%) / – / – / self |
| Moving Average (200-Day) | fixed | 220.91 THB (+14.5%) / – / – / self | 37.73 THB (+1.0%) / – / – / self | 46.49 THB (+9.7%) / – / – / self | 381.00 USD (+9.9%) / – / – / self | 305.75 USD (+14.6%) / – / – / self | 446.14 USD (+7.1%) / – / – / self |
| RSI (14-Day) | info | 57.4 / – / – / self | 44.6 / – / – / self | 74.9 / – / – / self | 61.3 / – / – / self | 51.5 / – / – / self | 35.0 / – / – / self |
| MACD Line | fixed | 1.83 (signal 1.82) / – / – / self | -0.73 (signal -0.86) / – / – / self | 1.55 (signal 1.49) / – / – / self | 6.09 (signal 2.34) / – / – / self | 2.89 (signal 3.12) / – / – / self | -10.63 (signal -6.98) / – / – / self |
| Volume Change | info | -31.3% / – / – / self | -33.8% / – / – / self | +32.7% / – / – / self | -71.4% / – / – / self | -84.9% / – / – / self | -72.9% / – / – / self |

## Profitability

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Gross Margin | peer | – | 10.3% / – / – / self | 22.7% / – / – / self | 18.0% / – / – / self | 48.8% / – / – / self | 67.9% / – / – / self |
| Operating Margin | peer | 46.2% / – / – / self | 12.6% / – / – / self | 5.4% / – / – / self | 3.5% / – / – / self | 33.0% / – / – / self | 47.1% / – / – / self |
| Net Profit Margin | peer | 24.4% / – / – / self | 4.9% / – / – / self | 2.9% / – / – / self | 3.1% / – / – / self | 27.6% / – / – / self | 41.2% / – / – / self |
| EBITDA Margin | peer | – | 17.4% / – / – / self | 9.1% / – / – / self | 10.9% / – / – / self | 35.8% / – / – / self | 64.4% / – / – / self |
| Return on Equity (ROE) | hybrid | 8.7% / – / – / self | 12.1% / – / – / self | 20.4% / – / – / self | 3.6% / – / – / self | 117.9% / – / – / self | 30.3% / – / – / self |
| Return on Assets (ROA) | peer | 1.1% / – / – / self | 4.0% / – / – / self | 3.0% / – / – / self | 2.0% / – / – / self | 32.7% / – / – / self | 18.3% / – / – / self |
| Return on Invested Capital (ROIC) | hybrid | 9.3% / – / – / self | 4.5% / – / – / self | 9.3% / – / – / self | 3.9% / – / – / self | 68.3% / – / – / self | 25.9% / – / – / self |
| Operating ROIC | hybrid | 11.7% / – / – / self | 6.7% / – / – / self | 11.4% / – / – / self | 5.4% / – / – / self | 82.2% / – / – / self | 32.2% / – / – / self |
| EPS (Basic) | info | 20.63 THB / – / – / self | 3.15 THB / – / – / self | 3.10 THB / – / – / self | 1.18 USD / – / – / self | 9.01 USD / – / – / self | 18.00 USD / – / – / self |
| EPS (Diluted) | info | 20.63 THB / – / – / self | 3.15 THB / – / – / self | 3.10 THB / – / – / self | 1.08 USD / – / – / self | 8.98 USD / – / – / self | 17.95 USD / – / – / self |
| EPS Growth (YoY) | hybrid | +0.0% / – / – / self | +0.0% / – / – / self | +11.9% / – / – / self | -47.1% / – / – / self | +20.4% / – / – / self | +31.6% / – / – / self |
| Net Income Growth (YoY) | hybrid | -0.1% / – / – / self | +0.1% / – / – / self | +11.3% / – / – / self | -46.8% / – / – / self | +18.0% / – / – / self | +31.3% / – / – / self |
| Revenue Growth (YoY) | hybrid | -1.0% / – / – / self | -13.9% / – / – / self | +3.3% / – / – / self | -2.9% / – / – / self | +15.1% / – / – / self | +17.8% / – / – / self |
| EBITDA Growth (YoY) | hybrid | – | -3.7% / – / – / self | +3.4% / – / – / self | -20.0% / – / – / self | +18.5% / – / – / self | +33.5% / – / – / self |
| Profit Margin Trend | fixed | +4.0 pp / – / – / self | +0.7 pp / – / – / self | +1.2 pp / – / – / self | -11.4 pp / – / – / self | +2.3 pp / – / – / self | +6.2 pp / – / – / self |
| ROE Trend | fixed | +1.4 pp / – / – / self | -0.7 pp / – / – / self | +7.2 pp / – / – / self | -23.5 pp / – / – / self | -38.2 pp / – / – / self | -4.9 pp / – / – / self |
| Debt-to-Equity Ratio | hybrid | 0.52 / – / – / self | 0.86 / – / – / self | 3.08 / – / – / self | 0.18 / – / – / self | 0.71 / – / – / self | 0.12 / – / – / self |
| Current Ratio | hybrid | – | 1.46 / – / – / self | 0.56 / – / – / self | 1.74 / – / – / self | 1.02 / – / – / self | 1.22 / – / – / self |
| Quick Ratio | hybrid | – | 1.07 / – / – / self | 0.27 / – / – / self | 1.39 / – / – / self | 0.94 / – / – / self | 1.21 / – / – / self |
| Interest Coverage Ratio | hybrid | 3.89x / – / – / self | 5.50x / – / – / self | 3.61x / – / – / self | 16.62x / – / – / self | – | 55.39x / – / – / self |
| Dividend Payout Ratio | hybrid | 58.2% / 55.5% / 2.6512 (4.8%) / self | 61.3% / 51.3% / 9.9733 (19.4%) / self | 48.9% / 49.8% / -0.8551 (-1.7%) / self | – | 11.9% / 11.8% / 0.0941 (0.8%) / self | 19.0% / 19.0% / -0.0469 (-0.2%) / self |
| Free Cash Flow Margin | peer | 101.0% / – / – / self | 3.3% / – / – / self | 4.8% / – / – / self | 3.2% / – / – / self | 28.4% / – / – / self | 17.3% / – / – / self |
| Operating Cash Flow Margin | peer | 104.3% / – / – / self | 9.8% / – / – / self | 7.7% / – / – / self | 18.1% / – / – / self | 30.3% / – / – / self | 56.5% / – / – / self |
| Quality of Earnings | fixed | 4.28x / – / – / self | 2.02x / – / – / self | 2.61x / – / – / self | 5.81x / – / – / self | 1.10x / – / – / self | 1.37x / – / – / self |

## Cash Flow

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Operating Cash Flow (OCF) | info | 217.66B THB / – / – / self | 299.37B THB / – / – / self | 74.26B THB / – / – / self | 14.75B USD / – / – / self | 145.10B USD / – / – / self | 182.94B USD / – / – / self |
| Investing Cash Flow (ICF) | info | -154.60B THB / – / – / self | -164.16B THB / – / – / self | -37.02B THB / – / – / self | -15.48B USD / – / – / self | -17.28B USD / – / – / self | -139.50B USD / – / – / self |
| Financing Cash Flow (FCF) | info | -54.96B THB / – / – / self | -188.36B THB / – / – / self | -38.37B THB / – / – / self | 1.14B USD / – / – / self | -127.45B USD / – / – / self | -52.55B USD / – / – / self |
| Free Cash Flow (FCF) | info | 210.62B THB / – / – / self | 127.60B THB / – / – / self | 46.68B THB / – / – / self | 6.22B USD / – / – / self | 136.06B USD / – / – / self | 66.99B USD / – / – / self |
| FCF Margin | peer | 101.5% / – / – / self | 4.8% / – / – / self | 4.7% / – / – / self | 6.6% / – / – / self | 28.4% / – / – / self | 20.2% / – / – / self |
| OCF Growth (YoY) | hybrid | +179.6% / – / – / self | -19.8% / – / – / self | -2.5% / – / – / self | -1.2% / – / – / self | +30.2% / – / – / self | +34.4% / – / – / self |
| FCF Growth (YoY) | hybrid | +206.3% / – / – / self | -37.1% / – / – / self | -7.3% / – / – / self | +73.7% / – / – / self | +37.8% / – / – / self | -6.5% / – / – / self |
| CapEx | info | 7.04B THB / – / – / self | 171.77B THB / – / – / self | 27.57B THB / – / – / self | 8.53B USD / – / – / self | 9.04B USD / – / – / self | 115.95B USD / – / – / self |
| CapEx as % of Revenue | peer | 3.4% / – / – / self | 6.5% / – / – / self | 2.8% / – / – / self | 9.0% / – / – / self | 1.9% / – / – / self | 34.9% / – / – / self |
| CapEx as % of OCF | peer | 3.2% / – / – / self | 57.4% / – / – / self | 37.1% / – / – / self | 57.8% / – / – / self | 6.2% / – / – / self | 63.4% / – / – / self |
| Debt Repayment | peer | 3.09B THB (1.4% of operating cash flow) / – / – / self | 128.17B THB (44.0% of operating cash flow) / – / – / self | 77.75B THB (99.3% of operating cash flow) / – / – / self | 5.78B USD (30.9% of operating cash flow) / – / – / self | 12.40B USD (8.5% of operating cash flow) / – / – / self | 7.85B USD (4.0% of operating cash flow) / – / – / self |
| Dividends Paid | hybrid | 29.62B THB (14.0% of free cash flow) / – / – / self | 88.43B THB (89.9% of free cash flow) / – / – / self | 14.70B THB (29.8% of free cash flow) / – / – / self | 0.00 USD / – / – / self | 15.72B USD (11.6% of free cash flow) / – / – / self | 27.03B USD (45.1% of free cash flow) / – / – / self |
| Stock Issuance/Repurchase | peer | -2.55B THB (-0.4% of market cap) / – / – / self | 362.40M THB (0.0% of market cap) / – / – / self | -3.34B THB (-0.7% of market cap) / – / – / self | 0.00 USD (0.0% of market cap) / – / – / self | -86.39B USD (-1.7% of market cap) / – / – / self | -19.08B USD (-0.5% of market cap) / – / – / self |
| Net Change in Cash | peer | 1.39B THB (0.7% of revenue) / – / – / self | 26.33B THB (0.9% of revenue) / – / – / self | -4.26B THB (-0.4% of revenue) / – / – / self | -500.00M USD (-0.5% of revenue) / – / – / self | 371.00M USD (0.1% of revenue) / – / – / self | -8.41B USD (-2.4% of revenue) / – / – / self |
| Operating Cash Flow Coverage | hybrid | 0.72 / – / – / self | 0.28 / – / – / self | 0.17 / – / – / self | 1.14 / – / – / self | 1.81 / – / – / self | 3.42 / – / – / self |
| FCF Coverage | hybrid | 0.69 / – / – / self | 0.10 / – / – / self | 0.11 / – / – / self | 0.20 / – / – / self | 1.70 / – / – / self | 1.05 / – / – / self |
| Cash Conversion Cycle | peer | – | 2 days / – / – / self | -27 days / – / – / self | 13 days / – / – / self | -67 days / – / – / self | -52 days / – / – / self |
| Days Sales Outstanding (DSO) | peer | 35 days / – / – / self | 3 days / – / – / self | 2 days / – / – / self | 18 days / – / – / self | 33 days / – / – / self | 89 days / – / – / self |
| Days Inventory Outstanding (DIO) | peer | – | 32 days / – / – / self | 35 days / – / – / self | 58 days / – / – / self | 22 days / – / – / self | 5 days / – / – / self |
| Days Payable Outstanding (DPO) | peer | – | 33 days / – / – / self | 64 days / – / – / self | 63 days / – / – / self | 122 days / – / – / self | 146 days / – / – / self |

## Growth

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Revenue Growth (YoY) | hybrid | -1.0% / – / – / self | -13.9% / – / – / self | +3.3% / – / – / self | -2.9% / – / – / self | +15.1% / – / – / self | +17.8% / – / – / self |
| Revenue Growth (QoQ) | hybrid | -10.1% / – / – / self | -5.6% / – / – / self | -1.6% / – / – / self | -0.7% / – / – / self | +4.6% / – / – / self | +2.5% / – / – / self |
| EPS Growth (YoY) | hybrid | +0.0% / – / – / self | +0.0% / – / – / self | +11.9% / – / – / self | -47.1% / – / – / self | +20.4% / – / – / self | +31.6% / – / – / self |
| EPS Growth (QoQ) | hybrid | -3.9% / – / – / self | -22.7% / – / – / self | -18.1% / – / – / self | -31.3% / – / – / self | – | +2.3% / – / – / self |
| Net Income Growth (YoY) | hybrid | -0.1% / – / – / self | +0.1% / – / – / self | +11.3% / – / – / self | -46.8% / – / – / self | +18.0% / – / – / self | +31.3% / – / – / self |
| Net Income Growth (QoQ) | hybrid | -4.0% / – / – / self | -22.8% / – / – / self | -18.0% / – / – / self | -29.4% / – / – / self | +3.1% / – / – / self | +2.4% / – / – / self |
| EBITDA Growth (YoY) | hybrid | – | -3.7% / – / – / self | +3.4% / – / – / self | -20.0% / – / – / self | +18.5% / – / – / self | +33.5% / – / – / self |
| EBITDA Growth (QoQ) | hybrid | – | -10.5% / – / – / self | -11.7% / – / – / self | -4.3% / – / – / self | +0.2% / – / – / self | +4.8% / – / – / self |
| Operating Income Growth (YoY) | hybrid | -0.9% / – / – / self | -24.2% / – / – / self | +5.4% / – / – / self | -37.5% / – / – / self | +18.8% / – / – / self | +20.8% / – / – / self |
| Gross Profit Growth (YoY) | hybrid | – | -18.6% / – / – / self | +4.0% / – / – / self | -2.0% / – / – / self | +19.7% / – / – / self | +16.3% / – / – / self |
| Free Cash Flow Growth (YoY) | hybrid | +206.3% / – / – / self | -37.1% / – / – / self | -7.3% / – / – / self | +73.7% / – / – / self | +37.8% / – / – / self | -6.5% / – / – / self |
| Free Cash Flow Growth (QoQ) | hybrid | -185.5% / – / – / self | +5233.1% / – / – / self | +60.1% / – / – / self | +239.3% / – / – / self | -19.0% / – / – / self | -5.1% / – / – / self |
| Total Assets Growth (YoY) | peer | +5.0% / – / – / self | -4.9% / – / – / self | +4.1% / – / – / self | +12.9% / – / – / self | +12.6% / – / – / self | +22.5% / – / – / self |
| Book Value Growth (YoY) | hybrid | +2.2% / – / – / self | -1.9% / – / – / self | +8.9% / – / – / self | +12.7% / – / – / self | +52.0% / – / – / self | +28.8% / – / – / self |
| Dividend Growth (YoY) | hybrid | +66.7% / – / – / self | +1.3% / – / – / self | +35.0% / – / – / self | – | +1.9% / – / – / self | +9.8% / – / – / self |
| Average Revenue Growth (3-Year) | hybrid | +5.0% / – / – / self | -7.4% / – / – / self | +6.1% / – / – / self | +5.6% / – / – / self | +7.8% / – / – / self | +16.1% / – / – / self |
| Average EPS Growth (3-Year) | hybrid | +12.1% / – / – / self | +1.0% / – / – / self | +31.4% / – / – / self | -26.9% / – / – / self | +14.1% / – / – / self | +23.0% / – / – / self |
| Average Net Income Growth (3-Year) | hybrid | +11.8% / – / – / self | +1.1% / – / – / self | +29.2% / – / – / self | -26.7% / – / – / self | +11.4% / – / – / self | +22.9% / – / – / self |
| Revenue CAGR (5-Year) | hybrid | +4.8% / – / – / self | -7.5% / – / – / self | +6.1% / – / – / self | +5.2% / – / – / self | +7.7% / – / – / self | +16.1% / – / – / self |
| EPS CAGR (5-Year) | hybrid | +11.8% / – / – / self | -0.5% / – / – / self | +30.7% / – / – / self | -33.2% / – / – / self | +13.6% / – / – / self | +22.9% / – / – / self |
| Operating Income CAGR (5-Year) | hybrid | +16.9% / – / – / self | -22.4% / – / – / self | +13.8% / – / – / self | -29.5% / – / – / self | +11.4% / – / – / self | +20.6% / – / – / self |
| Asset Growth Rate | peer | +0.9% / – / – / self | +2.6% / – / – / self | +2.6% / – / – / self | +6.1% / – / – / self | +5.6% / – / – / self | +2.8% / – / – / self |
| Working Capital Growth | peer | – | -26.3% / – / – / self | -2.9% / – / – / self | +25.0% / – / – / self | +122.3% / – / – / self | -22.1% / – / – / self |
| Shareholder Equity Growth | hybrid | +2.2% / – / – / self | -1.9% / – / – / self | +8.9% / – / – / self | +12.7% / – / – / self | +52.0% / – / – / self | +28.8% / – / – / self |

## Relative Value

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| P/E Ratio (TTM) | peer | 12.26x / 11.70x / 0.5616 (4.8%) / self | 12.10x / 7.51x / 4.5804 (61.0%) / self | 16.45x / 15.41x / 1.0438 (6.8%) / self | 460.30x / 460.49x / -0.1911 (-0.0%) / self | 40.18x / 39.02x / 1.1662 (3.0%) / self | 24.95x / 24.66x / 0.2832 (1.1%) / self |
| P/E Ratio (Forward) | peer | – / 10.96x / – / yahoo-estimate | – / 10.02x / – / yahoo-estimate | – / 13.48x / – / yahoo-estimate | – / 193.67x / – / yahoo-estimate | – / 33.14x / – / yahoo-estimate | – / 19.70x / – / yahoo-estimate |
| P/E Ratio (NTM) | peer | – / 11.02x / – / yahoo-estimate | – / 9.85x / – / yahoo-estimate | – / 13.58x / – / yahoo-estimate | – / 196.77x / – / yahoo-estimate | – / 36.34x / – / yahoo-estimate | – / 21.87x / – / yahoo-estimate |
| P/S Ratio (TTM) | peer | 2.87x / 3.88x / -1.0144 (-26.1%) / self | 0.36x / 0.36x / 0 (-0.0%) / self | 0.44x / 0.43x / 0.0143 (3.3%) / self | 15.99x / 15.99x / 0 (-0.0%) / self | 10.63x / 10.63x / 0 (-0.0%) / self | 10.25x / 10.25x / 0 (0.0%) / self |
| P/B Ratio | peer | 1.03x / 1.02x / 0.008 (0.8%) / self | 0.90x / 0.90x / 0 (-0.0%) / self | 3.08x / 3.30x / -0.2229 (-6.7%) / self | 18.55x / 18.55x / -0.0009 (-0.0%) / self | 45.42x / 45.42x / -0.0025 (-0.0%) / self | 7.54x / 7.54x / -0.0008 (-0.0%) / self |
| P/C Ratio | peer | 2.75x / – / – / self | 3.71x / – / – / self | 5.80x / – / – / self | 88.49x / – / – / self | 35.09x / – / – / self | 18.12x / – / – / self |
| EV/EBITDA | peer | – | 4.40x / 5.17x / -0.7683 (-14.9%) / self | 11.49x / 13.90x / -2.4064 (-17.3%) / self | 142.64x / 157.12x / -14.4759 (-9.2%) / self | 30.22x / 30.22x / 0.0001 (0.0%) / self | 16.54x / 17.93x / -1.3868 (-7.7%) / self |
| EV/Revenue | peer | 2.35x / 3.18x / -0.8313 (-26.1%) / self | 0.76x / 0.77x / -0.0005 (-0.1%) / self | 1.04x / 1.01x / 0.0338 (3.3%) / self | 15.52x / 15.52x / -0.0002 (-0.0%) / self | 10.82x / 10.82x / 0.0004 (0.0%) / self | 10.64x / 10.64x / -0.0003 (-0.0%) / self |
| EV/FCF | peer | 2.33x / – / – / self | 23.10x / – / – / self | 21.59x / – / – / self | 487.55x / – / – / self | 38.09x / – / – / self | 61.50x / – / – / self |
| EV/Invested Capital | peer | 0.61x / – / – / self | 1.13x / – / – / self | 2.29x / – / – / self | 17.80x / – / – / self | 26.96x / – / – / self | 7.64x / – / – / self |
| PEG Ratio | peer | – / 1.87 / – / yahoo-estimate | – | – / 1.72 / – / yahoo-estimate | – / 18.29 / – / yahoo-estimate | – / 3.28 / – / yahoo-estimate | – / 1.20 / – / yahoo-estimate |
| PEG Ratio (5-Year) | peer | – / 2.48 / – / yahoo-estimate | – / 0.82 / – / yahoo-estimate | – / 0.56 / – / yahoo-estimate | – / 40.78 / – / yahoo-estimate | – / 4.00 / – / yahoo-estimate | – / 1.54 / – / yahoo-estimate |
| Price-to-Tangible Book | peer | 1.09x / – / – / self | 1.16x / – / – / self | – | 18.55x / – / – / self | 55.45x / – / – / self | 10.66x / – / – / self |
| Price-to-Operating Cash Flow | peer | 2.75x / 29.17x / -26.4183 (-90.6%) / self | 3.71x / 3.71x / 0 (-0.0%) / self | 5.80x / 5.77x / 0.0278 (0.5%) / self | 88.53x / 88.53x / 0 (-0.0%) / self | 35.09x / 35.09x / 0 (-0.0%) / self | 18.12x / 18.12x / 0 (-0.0%) / self |
| Price-to-Free Cash Flow | peer | 2.84x / – / – / self | 10.97x / – / – / self | 9.21x / – / – / self | 502.55x / – / – / self | 37.42x / – / – / self | 59.20x / – / – / self |
| Enterprise Value Multiple | peer | – | 4.70x / – / – / self | 13.63x / – / – / self | 147.19x / – / – / self | 30.93x / – / – / self | 16.78x / – / – / self |
| Dividend Yield | hybrid | 4.7% / – / – / self | 7.4% / – / – / self | 3.2% / – / – / self | 0.0% / – / – / self | 0.3% / – / – / self | 0.8% / – / – / self |
| Dividend Payout Ratio | hybrid | 58.2% / 55.5% / 2.6512 (4.8%) / self | 61.3% / 51.3% / 9.9733 (19.4%) / self | 48.9% / 49.8% / -0.8551 (-1.7%) / self | – | 11.9% / 11.8% / 0.0941 (0.8%) / self | 19.0% / 19.0% / -0.0469 (-0.2%) / self |
| FCF Yield | peer | 35.2% / – / – / self | 9.1% / – / – / self | 10.9% / – / – / self | 0.2% / – / – / self | 2.7% / – / – / self | 1.7% / – / – / self |
| FCF Yield (Enterprise) | peer | 42.9% / – / – / self | 4.3% / – / – / self | 4.6% / – / – / self | 0.2% / – / – / self | 2.6% / – / – / self | 1.6% / – / – / self |
| ROE-based P/E | peer | 21.05x / – / – / self | 15.03x / – / – / self | 12.12x / – / – / self | 1915.79x / – / – / self | 5.11x / – / – / self | 12.34x / – / – / self |
| ROIC-based P/E | peer | 19.71x / – / – / self | 40.32x / – / – / self | 26.52x / – / – / self | 1761.16x / – / – / self | 8.83x / – / – / self | 14.44x / – / – / self |
| Graham Number | fixed | 347.17 THB (137% of price) / – / – / self | 69.40 THB (182% of price) / – / – / self | 33.91 THB (66% of price) / – / – / self | 21.51 USD (5% of price) / – / – / self | 39.48 USD (11% of price) / – / – / self | 166.21 USD (35% of price) / – / – / self |
| Relative PE vs Sector | peer | 1.11x / – / – / self | 1.17x / – / – / self | 1.07x / – / – / self | 17.83x / – / – / self | 3.36x / – / – / self | 0.40x / – / – / self |
