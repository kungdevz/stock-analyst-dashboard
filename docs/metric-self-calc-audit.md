# Metric self-calculation audit

Generated 2026-12-02 18:08 UTC from live Yahoo data for KBANK.BK, PTT.BK, CPALL.BK, TSLA, AAPL, MSFT.

**Own_Value** = calculated by this project from daily prices, income statement, balance sheet and cash flow (plus FX for USD thresholds). **Yahoo_Value** = Yahoo's precomputed figure (key statistics, analyst data). **Difference** = Own_Value − Yahoo_Value (percent of Yahoo_Value in brackets). **Value_Source** = `self` (own value), `yahoo-fallback` (no own value, Yahoo value shown) or `yahoo-estimate` (analyst metric). Each cell reads: Own_Value / Yahoo_Value / difference / Value_Source. "–" means no value. Relative PE vs Sector uses the sector peers from `/api/stock/:symbol/sector`; it is live-only and is never scored for a past date.

## Catalog

97 catalog rows: 95 scored, 2 info-only.

| Scoring method | Rows |
|---|---|
| peer | 53 |
| fixed | 8 |
| hybrid | 34 |
| info | 2 |

## Metric counts per Value_Source

A row counts for a Value_Source when at least one audited stock has it.

| Value_Source | Rows |
|---|---|
| self | 93 |
| yahoo-fallback | 1 |
| yahoo-estimate | 4 |

## Metric counts per audited stock

| Stock | self | yahoo-fallback | yahoo-estimate | no value | with value |
|---|---|---|---|---|---|
| KBANK.BK | 73 | 1 | 4 | 19 | 78 |
| PTT.BK | 86 | 1 | 3 | 7 | 90 |
| CPALL.BK | 85 | 1 | 4 | 7 | 90 |
| TSLA | 91 | 0 | 4 | 2 | 95 |
| AAPL | 91 | 0 | 4 | 2 | 95 |
| MSFT | 93 | 0 | 4 | 0 | 97 |

## Price Momentum

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Price Change (1-Day) | info | -1.2% / – / – / self | +0.0% / – / – / self | -0.5% / – / – / self | +0.1% / – / – / self | +0.0% / – / – / self | -0.2% / – / – / self |
| Price Change (5-Day) | info | -0.4% / – / – / self | +2.1% / – / – / self | +0.5% / – / – / self | +10.5% / – / – / self | -0.8% / – / – / self | -4.3% / – / – / self |
| Price Change (1-Month) | peer | +3.3% / – / – / self | -7.1% / – / – / self | +16.0% / – / – / self | +5.3% / – / – / self | +3.8% / – / – / self | -6.4% / – / – / self |
| Price Change (3-Month) | peer | +0.8% / – / – / self | -6.5% / – / – / self | +9.7% / – / – / self | +19.1% / – / – / self | +8.1% / – / – / self | -4.4% / – / – / self |
| Price Change (YTD) | peer | +28.5% / – / – / self | +19.1% / – / – / self | +16.7% / – / – / self | -5.5% / – / – / self | +29.2% / – / – / self | -1.8% / – / – / self |
| Price Change (1-Year) | peer | +32.3% / – / – / self | +21.9% / – / – / self | +15.3% / – / – / self | -1.0% / – / – / self | +22.8% / – / – / self | -3.1% / – / – / self |
| Relative Strength (1-Year) | peer | +12.2 pp / – / – / self | +1.8 pp / – / – / self | -4.7 pp / – / – / self | -9.7 pp / – / – / self | +14.1 pp / – / – / self | -11.8 pp / – / – / self |
| Moving Average (50-Day) | fixed | 244.40 THB (+2.3%) / – / – / self | 40.03 THB (-4.8%) / – / – / self | 45.71 THB (+11.0%) / – / – / self | 380.74 USD (+11.6%) / – / – / self | 344.31 USD (+2.0%) / – / – / self | 518.33 USD (-8.4%) / – / – / self |
| Moving Average (200-Day) | fixed | 220.91 THB (+13.2%) / – / – / self | 37.73 THB (+1.0%) / – / – / self | 46.49 THB (+9.2%) / – / – / self | 381.10 USD (+11.5%) / – / – / self | 306.19 USD (+14.7%) / – / – / self | 446.51 USD (+6.3%) / – / – / self |
| RSI (14-Day) | fixed | 57.4 / – / – / self | 44.6 / – / – / self | 74.9 / – / – / self | 62.8 / – / – / self | 52.4 / – / – / self | 33.9 / – / – / self |
| MACD Line | fixed | 1.83 (signal 1.82) / – / – / self | -0.73 (signal -0.86) / – / – / self | 1.55 (signal 1.49) / – / – / self | 8.62 (signal 3.67) / – / – / self | 2.68 (signal 3.04) / – / – / self | -11.78 (signal -7.98) / – / – / self |
| Volume Change | peer | +8.4% / – / – / self | -40.5% / – / – / self | +17.2% / – / – / self | -64.8% / – / – / self | -78.2% / – / – / self | -69.2% / – / – / self |

## Profitability & Balance Sheet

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
| EPS (Basic) | peer | – | – | – | 1.18 USD / – / – / self | 9.01 USD / – / – / self | 18.00 USD / – / – / self |
| EPS (Diluted) | peer | – | – | – | 1.08 USD / – / – / self | 8.98 USD / – / – / self | 17.95 USD / – / – / self |
| Profit Margin Trend | fixed | +4.0 pp / – / – / self | +0.7 pp / – / – / self | +1.2 pp / – / – / self | -11.4 pp / – / – / self | +2.3 pp / – / – / self | +6.2 pp / – / – / self |
| ROE Trend | fixed | +1.4 pp / – / – / self | -0.7 pp / – / – / self | +7.2 pp / – / – / self | -23.5 pp / – / – / self | -38.2 pp / – / – / self | -4.9 pp / – / – / self |
| Debt-to-Equity Ratio | hybrid | 0.52 / – / – / self | 0.86 / – / – / self | 3.08 / – / – / self | 0.18 / – / – / self | 0.71 / – / – / self | 0.12 / – / – / self |
| Current Ratio | hybrid | – | 1.46 / – / – / self | 0.56 / – / – / self | 1.74 / – / – / self | 1.02 / – / – / self | 1.22 / – / – / self |
| Quick Ratio | hybrid | – | 1.07 / – / – / self | 0.27 / – / – / self | 1.39 / – / – / self | 0.94 / – / – / self | 1.21 / – / – / self |
| Interest Coverage Ratio | hybrid | 3.89x / – / – / self | 5.50x / – / – / self | 3.61x / – / – / self | 16.62x / – / – / self | – | 55.39x / – / – / self |

## Cash Flow

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Operating Cash Flow (OCF) | peer | 217.66B THB / – / – / self | 299.37B THB / – / – / self | 74.26B THB / – / – / self | 14.75B USD / – / – / self | 145.10B USD / – / – / self | 182.94B USD / – / – / self |
| Investing Cash Flow (ICF) | peer | -154.60B THB / – / – / self | -164.16B THB / – / – / self | -37.02B THB / – / – / self | -15.48B USD / – / – / self | -17.28B USD / – / – / self | -139.50B USD / – / – / self |
| Financing Cash Flow (CFF) | peer | -54.96B THB / – / – / self | -188.36B THB / – / – / self | -38.37B THB / – / – / self | 1.14B USD / – / – / self | -127.45B USD / – / – / self | -52.55B USD / – / – / self |
| Free Cash Flow (FCF) | peer | 210.62B THB / – / – / self | 127.60B THB / – / – / self | 46.68B THB / – / – / self | 6.22B USD / – / – / self | 136.06B USD / – / – / self | 66.99B USD / – / – / self |
| FCF Margin | peer | 101.5% / – / – / self | 4.8% / – / – / self | 4.7% / – / – / self | 6.6% / – / – / self | 28.4% / – / – / self | 20.2% / – / – / self |
| OCF Growth (YoY) | hybrid | +179.6% / – / – / self | -19.8% / – / – / self | -2.5% / – / – / self | -1.2% / – / – / self | +30.2% / – / – / self | +34.4% / – / – / self |
| CapEx | peer | 7.04B THB / – / – / self | 171.77B THB / – / – / self | 27.57B THB / – / – / self | 8.53B USD / – / – / self | 9.04B USD / – / – / self | 115.95B USD / – / – / self |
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
| Operating Cash Flow Margin | peer | 104.3% / – / – / self | 9.8% / – / – / self | 7.7% / – / – / self | 18.1% / – / – / self | 30.3% / – / – / self | 56.5% / – / – / self |
| Quality of Earnings | fixed | 4.28x / – / – / self | 2.02x / – / – / self | 2.61x / – / – / self | 5.81x / – / – / self | 1.10x / – / – / self | 1.37x / – / – / self |

## Growth

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| Revenue Growth (YoY) | hybrid | -1.0% / – / – / self | -13.9% / – / – / self | +3.3% / – / – / self | -2.9% / – / – / self | +15.1% / – / – / self | +17.8% / – / – / self |
| Revenue Growth (QoQ) | hybrid | -10.1% / – / – / self | -5.6% / – / – / self | -1.6% / – / – / self | -0.7% / – / – / self | +4.6% / – / – / self | +2.5% / – / – / self |
| EPS Growth (YoY) | hybrid | – | – | – | -47.1% / – / – / self | +20.4% / – / – / self | +31.6% / – / – / self |
| EPS Growth (QoQ) | hybrid | – | – | – | -31.3% / – / – / self | – | +2.3% / – / – / self |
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
| Average EPS Growth (3-Year) | hybrid | – | – | – | -26.9% / – / – / self | +14.1% / – / – / self | +23.0% / – / – / self |
| Average Net Income Growth (3-Year) | hybrid | +11.8% / – / – / self | +1.1% / – / – / self | +29.2% / – / – / self | -26.7% / – / – / self | +11.4% / – / – / self | +22.9% / – / – / self |
| Revenue CAGR (5-Year) | hybrid | +4.8% / – / – / self | -7.5% / – / – / self | +6.1% / – / – / self | +5.2% / – / – / self | +7.7% / – / – / self | +16.1% / – / – / self |
| EPS CAGR (5-Year) | hybrid | – | – | – | -33.2% / – / – / self | +13.6% / – / – / self | +22.9% / – / – / self |
| Operating Income CAGR (5-Year) | hybrid | +16.9% / – / – / self | -22.4% / – / – / self | +13.8% / – / – / self | -29.5% / – / – / self | +11.4% / – / – / self | +20.6% / – / – / self |
| Total Assets Growth (QoQ) | peer | +0.9% / – / – / self | +2.6% / – / – / self | +2.6% / – / – / self | +6.1% / – / – / self | +5.6% / – / – / self | +2.8% / – / – / self |
| Working Capital Growth | peer | – | -26.3% / – / – / self | -2.9% / – / – / self | +25.0% / – / – / self | +122.3% / – / – / self | -22.1% / – / – / self |
| Shareholder Equity Growth | hybrid | +2.2% / – / – / self | -1.9% / – / – / self | +8.9% / – / – / self | +12.7% / – / – / self | +52.0% / – / – / self | +28.8% / – / – / self |

## Relative Value

| Metric | Scoring | KBANK.BK | PTT.BK | CPALL.BK | TSLA | AAPL | MSFT |
|---|---|---|---|---|---|---|---|
| P/E Ratio (TTM) | peer | – / 11.61x / – / yahoo-fallback | – / 7.47x / – / yahoo-fallback | – / 15.33x / – / yahoo-fallback | 467.07x / 457.05x / 10.0191 (2.2%) / self | 40.29x / 39.43x / 0.8591 (2.2%) / self | 24.78x / 25.39x / -0.6095 (-2.4%) / self |
| P/E Ratio (Forward) | peer | – / 10.83x / – / yahoo-estimate | – / 10.02x / – / yahoo-estimate | – / 13.41x / – / yahoo-estimate | – / 196.44x / – / yahoo-estimate | – / 33.23x / – / yahoo-estimate | – / 19.57x / – / yahoo-estimate |
| P/E Ratio (NTM) | peer | – / 10.88x / – / yahoo-estimate | – / 9.85x / – / yahoo-estimate | – / 13.51x / – / yahoo-estimate | – / 199.53x / – / yahoo-estimate | – / 36.42x / – / yahoo-estimate | – / 21.71x / – / yahoo-estimate |
| P/S Ratio (TTM) | peer | 2.84x / 3.84x / -1.0024 (-26.1%) / self | 0.36x / 0.36x / 0 (-0.0%) / self | 0.44x / 0.43x / 0.0142 (3.3%) / self | 16.22x / 16.22x / 0 (-0.0%) / self | 10.66x / 10.66x / 0 (0.0%) / self | 10.18x / 10.18x / 0 (-0.0%) / self |
| P/B Ratio | peer | 1.02x / 1.01x / 0.0079 (0.8%) / self | 0.90x / 0.90x / 0 (-0.0%) / self | 3.06x / 3.29x / -0.2218 (-6.7%) / self | 18.82x / 18.82x / -0.0009 (-0.0%) / self | 45.55x / 45.55x / -0.0026 (-0.0%) / self | 7.49x / 7.49x / -0.0008 (-0.0%) / self |
| P/C Ratio | peer | 2.72x / – / – / self | 3.71x / – / – / self | 5.77x / – / – / self | 89.79x / – / – / self | 35.19x / – / – / self | 18.00x / – / – / self |
| EV/EBITDA | peer | – | 4.41x / 5.18x / -0.7703 (-14.9%) / self | 11.47x / 13.87x / -2.4015 (-17.3%) / self | 146.40x / 161.26x / -14.8582 (-9.2%) / self | 29.98x / 29.98x / 0 (-0.0%) / self | 16.15x / 17.50x / -1.3539 (-7.7%) / self |
| EV/Revenue | peer | 2.31x / 3.12x / -0.8153 (-26.1%) / self | 0.77x / 0.77x / 0.0004 (0.1%) / self | 1.04x / 1.01x / 0.0336 (3.3%) / self | 15.93x / 15.93x / 0.0003 (0.0%) / self | 10.74x / 10.74x / 0.0002 (0.0%) / self | 10.39x / 10.39x / 0.0001 (0.0%) / self |
| EV/FCF | peer | 2.28x / – / – / self | 23.16x / – / – / self | 21.55x / – / – / self | 500.42x / – / – / self | 37.79x / – / – / self | 60.05x / – / – / self |
| EV/Invested Capital | peer | 0.60x / – / – / self | 1.13x / – / – / self | 2.29x / – / – / self | 18.27x / – / – / self | 26.75x / – / – / self | 7.46x / – / – / self |
| PEG Ratio | peer | – / 1.77 / – / yahoo-estimate | – | – / 1.61 / – / yahoo-estimate | – / 18.56 / – / yahoo-estimate | – / 3.29 / – / yahoo-estimate | – / 1.19 / – / yahoo-estimate |
| PEG Ratio (5-Year) | peer | – / 2.48 / – / yahoo-estimate | – / 0.82 / – / yahoo-estimate | – / 0.56 / – / yahoo-estimate | – / 40.78 / – / yahoo-estimate | – / 4.00 / – / yahoo-estimate | – / 1.54 / – / yahoo-estimate |
| Price-to-Tangible Book | peer | 1.07x / – / – / self | 1.16x / – / – / self | – | 18.82x / – / – / self | 55.60x / – / – / self | 10.58x / – / – / self |
| Price-to-Operating Cash Flow | peer | 2.72x / 28.82x / -26.1051 (-90.6%) / self | 3.71x / 3.71x / 0 (-0.0%) / self | 5.77x / 5.75x / 0.0277 (0.5%) / self | 89.80x / 89.80x / 0 (-0.0%) / self | 35.19x / 35.19x / 0 (-0.0%) / self | 18.00x / 18.00x / 0 (-0.0%) / self |
| Price-to-Free Cash Flow | peer | 2.81x / – / – / self | 10.97x / – / – / self | 9.16x / – / – / self | 509.75x / – / – / self | 37.52x / – / – / self | 58.80x / – / – / self |
| Enterprise Value Multiple | peer | – | 4.71x / – / – / self | 13.60x / – / – / self | 151.07x / – / – / self | 30.68x / – / – / self | 16.39x / – / – / self |
| Dividend Yield | hybrid | 4.7% / – / – / self | 7.3% / – / – / self | 3.2% / – / – / self | 0.0% / – / – / self | 0.3% / – / – / self | 0.8% / – / – / self |
| Dividend Payout Ratio | hybrid | 58.2% / 55.5% / 2.6512 (4.8%) / self | 61.3% / 51.3% / 9.9733 (19.4%) / self | 48.9% / 49.8% / -0.8551 (-1.7%) / self | – | 11.9% / 11.8% / 0.0941 (0.8%) / self | 19.0% / 19.0% / -0.0469 (-0.2%) / self |
| FCF Yield | peer | 35.6% / – / – / self | 9.1% / – / – / self | 10.9% / – / – / self | 0.2% / – / – / self | 2.7% / – / – / self | 1.7% / – / – / self |
| FCF Yield (Enterprise) | peer | 43.8% / – / – / self | 4.3% / – / – / self | 4.6% / – / – / self | 0.2% / – / – / self | 2.6% / – / – / self | 1.7% / – / – / self |
| ROE-based P/E | peer | 19.93x / – / – / self | 9.28x / – / – / self | 11.29x / – / – / self | 1943.93x / – / – / self | 5.13x / – / – / self | 12.26x / – / – / self |
| ROIC-based P/E | peer | 18.66x / – / – / self | 24.90x / – / – / self | 24.72x / – / – / self | 1787.04x / – / – / self | 8.85x / – / – / self | 14.34x / – / – / self |
| Graham Number | fixed | 346.44 THB (139% of price) / – / – / self | 69.61 THB (183% of price) / – / – / self | 33.91 THB (67% of price) / – / – / self | 21.74 USD (5% of price) / – / – / self | 39.32 USD (11% of price) / – / – / self | 163.26 USD (34% of price) / – / – / self |
| Relative PE vs Sector | peer | 1.09x / – / – / self | 1.20x / – / – / self | 0.99x / – / – / self | 18.14x / – / – / self | 3.46x / – / – / self | 0.40x / – / – / self |
