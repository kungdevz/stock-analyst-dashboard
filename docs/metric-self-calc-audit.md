# Metric self-calculation audit

Generated 2026-11-28 21:34 UTC from live Yahoo data for KBANK.BK, PTT.BK, CPALL.BK, TSLA, AAPL, MSFT.

**Self** = calculated by this project from raw data only: daily prices, income statement, balance sheet, cash flow (plus FX for USD thresholds). No Yahoo key statistics, no analyst estimates. **Live** = what the dashboard shows now (may use Yahoo's precomputed TTM values).

## Summary (104 catalog rows)

| Status | Rows |
|---|---|
| Self-calculated, matches live | 78 |
| Self-calculable, differs from live (live uses Yahoo TTM/precomputed value) | 21 |
| Needs analyst estimates (cannot self-calculate) | 4 |
| Self-calculable from peer statements (needs peer data) | 1 |

Metrics with a value, per stock:

| Stock | Live | Self (raw data only) |
|---|---|---|
| KBANK.BK | 90 | 84 |
| PTT.BK | 103 | 99 |
| CPALL.BK | 103 | 98 |
| TSLA | 101 | 96 |
| AAPL | 102 | 97 |
| MSFT | 104 | 99 |

## Price Momentum

| Metric | Status | Raw data needed | Min. history | KBANK.BK live / self | PTT.BK live / self | CPALL.BK live / self | TSLA live / self | AAPL live / self | MSFT live / self |
|---|---|---|---|---|---|---|---|---|---|
| Price Change (1-Day) | A | Prices | 2 days | +1.2% / +1.2% | +1.6% / +1.6% | +0.0% / +0.0% | +5.2% / +5.2% | +0.8% / +0.8% | +0.6% / +0.6% |
| Price Change (5-Day) | A | Prices | 6 days | -1.2% / -1.2% | +0.5% / +0.5% | +1.7% / +1.7% | +6.8% / +6.8% | +2.7% / +2.7% | -1.1% / -1.1% |
| Price Change (1-Month) | A | Prices | 22 days | -1.6% / -1.6% | -11.0% / -11.0% | +13.6% / +13.6% | -1.0% / -1.0% | +4.3% / +4.3% | -7.2% / -7.2% |
| Price Change (3-Month) | A | Prices | 64 days | -0.8% / -0.8% | -6.6% / -6.6% | +8.6% / +8.6% | +14.7% / +14.7% | +12.1% / +12.1% | -4.0% / -4.0% |
| Price Change (YTD) | A | Prices | since 31 Dec | +26.5% / +26.5% | +17.5% / +17.5% | +15.5% / +15.5% | -11.1% / -11.1% | +31.9% / +31.9% | +1.9% / +1.9% |
| Price Change (1-Year) | A | Prices | 1 year | +31.6% / +31.6% | +23.3% / +23.3% | +15.5% / +15.5% | -6.2% / -6.2% | +29.2% / +29.2% | +1.5% / +1.5% |
| Relative Strength (1-Year) | A | Prices + index prices | 1 year | +11.3 pp / +11.3 pp | +3.0 pp / +3.0 pp | -4.7 pp / -4.7 pp | -13.3 pp / -13.3 pp | +22.1 pp / +22.1 pp | -5.6 pp / -5.6 pp |
| Moving Average (50-Day) | A | Prices | 50 days | 244.32 THB (+0.7%) / 244.32 THB (+0.7%) | 40.20 THB (-6.5%) / 40.20 THB (-6.5%) | 45.48 THB (+10.5%) / 45.48 THB (+10.5%) | 377.84 USD (+5.9%) / 377.84 USD (+5.9%) | 343.48 USD (+4.4%) / 343.48 USD (+4.4%) | 519.45 USD (-5.1%) / 519.45 USD (-5.1%) |
| Moving Average (200-Day) | A | Prices | 200 days | 220.24 THB (+11.7%) / 220.24 THB (+11.7%) | 37.69 THB (-0.2%) / 37.69 THB (-0.2%) | 46.42 THB (+8.3%) / 46.42 THB (+8.3%) | 381.00 USD (+5.0%) / 381.00 USD (+5.0%) | 304.82 USD (+17.6%) / 304.82 USD (+17.6%) | 445.33 USD (+10.7%) / 445.33 USD (+10.7%) |
| RSI (14-Day) | A | Prices | 15 days | 49.3 / 49.3 | 38.1 / 38.1 | 71.5 / 71.5 | 56.4 / 56.4 | 60.2 / 60.2 | 40.4 / 40.4 |
| MACD Line | A | Prices | 35 days | 1.21 (signal 1.87) / 1.21 (signal 1.87) | -0.91 (signal -0.91) / -0.91 (signal -0.91) | 1.56 (signal 1.45) / 1.56 (signal 1.45) | 1.45 (signal 0.79) / 1.45 (signal 0.79) | 3.36 (signal 3.15) / 3.36 (signal 3.15) | -8.92 (signal -5.21) / -8.92 (signal -5.21) |
| Volume Change | B | Prices + volume | 31 days | -6.6% / -6.9% | -47.9% / -48.5% | -42.8% / -43.8% | -29.9% / -29.9% | -52.8% / -52.8% | -53.8% / -53.8% |

## Profitability

| Metric | Status | Raw data needed | Min. history | KBANK.BK live / self | PTT.BK live / self | CPALL.BK live / self | TSLA live / self | AAPL live / self | MSFT live / self |
|---|---|---|---|---|---|---|---|---|---|
| Gross Margin | A | Income stmt | 1 FY | – / – | 10.3% / 10.3% | 22.7% / 22.7% | 18.0% / 18.0% | 48.8% / 48.8% | 67.9% / 67.9% |
| Operating Margin | A | Income stmt | 1 FY | 46.2% / – | 5.1% / 5.1% | 5.3% / 5.3% | 5.1% / 5.1% | 33.0% / 33.0% | 46.8% / 46.8% |
| Net Profit Margin | A | Income stmt | 1 FY | 23.9% / 23.9% | 3.4% / 3.4% | 2.8% / 2.8% | 4.0% / 4.0% | 27.6% / 27.6% | 40.3% / 40.3% |
| EBITDA Margin | A | Income stmt | 1 FY | – / – | 14.9% / 14.9% | 9.2% / 9.2% | 12.4% / 12.4% | 35.8% / 35.8% | 62.5% / 62.5% |
| Return on Equity (ROE) | A | Income stmt + balance sheet | 1 FY | 8.5% / 8.5% | 8.0% / 8.0% | 20.4% / 20.4% | 4.6% / 4.6% | 117.9% / 117.9% | 30.2% / 30.2% |
| Return on Assets (ROA) | A | Income stmt + balance sheet | 1 FY | 1.1% / 1.1% | 2.8% / 2.8% | 2.9% / 2.9% | 2.8% / 2.8% | 32.7% / 32.7% | 17.6% / 17.6% |
| Return on Invested Capital (ROIC) | A | Income stmt + balance sheet | 1 FY | 9.3% / 9.3% | 4.5% / 4.5% | 9.3% / 9.3% | 3.9% / 3.9% | 68.3% / 68.3% | 25.9% / 25.9% |
| Operating ROIC | A | Income stmt + balance sheet | 1 FY | 11.7% / 11.7% | 6.7% / 6.7% | 11.4% / 11.4% | 5.4% / 5.4% | 82.2% / 82.2% | 32.2% / 32.2% |
| EPS (Basic) | A | Income stmt (+ FX) | 1 FY | 20.63 THB / 20.63 THB | 3.15 THB / 3.15 THB | 3.10 THB / 3.10 THB | 1.18 USD / 1.18 USD | 9.01 USD / 9.01 USD | 18.00 USD / 18.00 USD |
| EPS (Diluted) | A | Income stmt (+ FX) | 1 FY | 20.63 THB / 20.63 THB | 3.15 THB / 3.15 THB | 3.10 THB / 3.10 THB | 1.08 USD / 1.08 USD | 8.98 USD / 8.98 USD | 17.95 USD / 17.95 USD |
| EPS Growth (YoY) | A | Income stmt | 2 FY | +0.0% / +0.0% | +0.0% / +0.0% | +11.9% / +11.9% | -47.1% / -47.1% | +20.4% / +20.4% | +31.6% / +31.6% |
| Net Income Growth (YoY) | A | Income stmt | 2 FY | -0.1% / -0.1% | +0.1% / +0.1% | +11.3% / +11.3% | -46.8% / -46.8% | +18.0% / +18.0% | +31.3% / +31.3% |
| Revenue Growth (YoY) | A | Income stmt | 2 FY | -1.0% / -1.0% | -13.9% / -13.9% | +3.3% / +3.3% | -2.9% / -2.9% | +15.1% / +15.1% | +17.8% / +17.8% |
| EBITDA Growth (YoY) | A | Income stmt | 2 FY | – / – | -3.7% / -3.7% | +3.4% / +3.4% | -20.0% / -20.0% | +18.5% / +18.5% | +33.5% / +33.5% |
| Profit Margin Trend | A | Income stmt | 6 FY (5-year trend) | +4.0 pp / +4.0 pp | +0.7 pp / +0.7 pp | +1.2 pp / +1.2 pp | -11.4 pp / -11.4 pp | +2.3 pp / +2.3 pp | +6.2 pp / +6.2 pp |
| ROE Trend | A | Income stmt + balance sheet | 6 FY (5-year trend) | +1.4 pp / +1.4 pp | -0.7 pp / -0.7 pp | +7.2 pp / +7.2 pp | -23.5 pp / -23.5 pp | -38.2 pp / -38.2 pp | -4.9 pp / -4.9 pp |
| Debt-to-Equity Ratio | A | Balance sheet | 1 FY | 0.38 / 0.38 | 0.87 / 0.87 | 3.20 / 3.20 | 0.18 / 0.18 | 0.71 / 0.71 | 0.13 / 0.13 |
| Current Ratio | A | Balance sheet | 1 Q | – / – | 1.46 / 1.46 | 0.56 / 0.56 | 1.74 / 1.74 | 1.02 / 1.02 | 1.22 / 1.22 |
| Quick Ratio | A | Balance sheet | 1 Q | – / – | 1.07 / 1.07 | 0.27 / 0.27 | 1.39 / 1.39 | 0.94 / 0.94 | 1.21 / 1.21 |
| Interest Coverage Ratio | A | Income stmt | 1 FY | 3.89x / 3.89x | 5.50x / 5.50x | 3.61x / 3.61x | 16.62x / 16.62x | – / – | 55.39x / 55.39x |
| Dividend Payout Ratio | B | Cash flow + income stmt | 1 FY | 55.5% / 59.8% | 51.3% / 92.4% | 49.8% / 43.0% | – / – | 11.8% / 11.9% | 19.0% / 19.8% |
| Free Cash Flow Margin | A | Cash flow + income stmt | 1 FY | 101.5% / 101.5% | 4.8% / 4.8% | 4.7% / 4.7% | 6.6% / 6.6% | 28.4% / 28.4% | 20.2% / 20.2% |
| Operating Cash Flow Margin | A | Cash flow + income stmt | 1 FY | 104.9% / 104.9% | 11.2% / 11.2% | 7.5% / 7.5% | 15.6% / 15.6% | 30.3% / 30.3% | 55.1% / 55.1% |
| Quality of Earnings | A | Cash flow + income stmt | 1 FY | 4.39x / 4.39x | 3.32x / 3.32x | 2.63x / 2.63x | 3.89x / 3.89x | 1.10x / 1.10x | 1.37x / 1.37x |

## Cash Flow

| Metric | Status | Raw data needed | Min. history | KBANK.BK live / self | PTT.BK live / self | CPALL.BK live / self | TSLA live / self | AAPL live / self | MSFT live / self |
|---|---|---|---|---|---|---|---|---|---|
| Operating Cash Flow (OCF) | A | Cash flow (+ FX) | 1 FY | 217.66B THB / 217.66B THB | 299.37B THB / 299.37B THB | 74.26B THB / 74.26B THB | 14.75B USD / 14.75B USD | 145.10B USD / 145.10B USD | 182.94B USD / 182.94B USD |
| Investing Cash Flow (ICF) | A | Cash flow (+ FX) | 1 FY | -154.60B THB / -154.60B THB | -164.16B THB / -164.16B THB | -37.02B THB / -37.02B THB | -15.48B USD / -15.48B USD | -17.28B USD / -17.28B USD | -139.50B USD / -139.50B USD |
| Financing Cash Flow (FCF) | A | Cash flow (+ FX) | 1 FY | -54.96B THB / -54.96B THB | -188.36B THB / -188.36B THB | -38.37B THB / -38.37B THB | 1.14B USD / 1.14B USD | -127.45B USD / -127.45B USD | -52.55B USD / -52.55B USD |
| Free Cash Flow (FCF) | A | Cash flow (+ FX) | 1 FY | 210.62B THB / 210.62B THB | 127.60B THB / 127.60B THB | 46.68B THB / 46.68B THB | 6.22B USD / 6.22B USD | 136.06B USD / 136.06B USD | 66.99B USD / 66.99B USD |
| FCF Margin | A | Cash flow + income stmt | 1 FY | 101.5% / 101.5% | 4.8% / 4.8% | 4.7% / 4.7% | 6.6% / 6.6% | 28.4% / 28.4% | 20.2% / 20.2% |
| OCF Growth (YoY) | A | Cash flow | 2 FY | +179.6% / +179.6% | -19.8% / -19.8% | -2.5% / -2.5% | -1.2% / -1.2% | +30.2% / +30.2% | +34.4% / +34.4% |
| FCF Growth (YoY) | A | Cash flow | 2 FY | +206.3% / +206.3% | -37.1% / -37.1% | -7.3% / -7.3% | +73.7% / +73.7% | +37.8% / +37.8% | -6.5% / -6.5% |
| CapEx | A | Cash flow (+ FX) | 1 FY | 7.04B THB / 7.04B THB | 171.77B THB / 171.77B THB | 27.57B THB / 27.57B THB | 8.53B USD / 8.53B USD | 9.04B USD / 9.04B USD | 115.95B USD / 115.95B USD |
| CapEx as % of Revenue | A | Cash flow + income stmt | 1 FY | 3.4% / 3.4% | 6.5% / 6.5% | 2.8% / 2.8% | 9.0% / 9.0% | 1.9% / 1.9% | 34.9% / 34.9% |
| CapEx as % of OCF | A | Cash flow | 1 FY | 3.2% / 3.2% | 57.4% / 57.4% | 37.1% / 37.1% | 57.8% / 57.8% | 6.2% / 6.2% | 63.4% / 63.4% |
| Debt Repayment | A | Cash flow (+ FX) | 1 FY | 3.69B THB / 3.69B THB | 201.68B THB / 201.68B THB | 70.83B THB / 70.83B THB | 5.65B USD / 5.65B USD | 12.40B USD / 12.40B USD | 3.00B USD / 3.00B USD |
| Dividends Paid | A | Cash flow (+ FX) | 1 FY | 29.62B THB / 29.62B THB | 83.29B THB / 83.29B THB | 12.13B THB / 12.13B THB | 0.00 USD / 0.00 USD | 15.72B USD / 15.72B USD | 26.45B USD / 26.45B USD |
| Stock Issuance/Repurchase | A | Cash flow (+ FX) | 1 FY | -2.55B THB / -2.55B THB | -7.26B THB / -7.26B THB | -3.34B THB / -3.34B THB | 0.00 USD / 0.00 USD | -86.39B USD / -86.39B USD | -20.26B USD / -20.26B USD |
| Net Change in Cash | A | Cash flow (+ FX) | 1 FY | 8.10B THB / 8.10B THB | -53.24B THB / -53.24B THB | -1.13B THB / -1.13B THB | 408.00M USD / 408.00M USD | 371.00M USD / 371.00M USD | -9.11B USD / -9.11B USD |
| Operating Cash Flow Coverage | A | Cash flow + balance sheet | 1 FY | 0.98 / 0.98 | 0.30 / 0.30 | 0.17 / 0.17 | 1.00 / 1.00 | 1.81 / 1.81 | 3.22 / 3.22 |
| FCF Coverage | A | Cash flow + balance sheet | 1 FY | 0.95 / 0.95 | 0.13 / 0.13 | 0.11 / 0.11 | 0.42 / 0.42 | 1.70 / 1.70 | 1.18 / 1.18 |
| Cash Conversion Cycle | A | Balance sheet + income stmt | 1 FY | – / – | 2 days / 2 days | -27 days / -27 days | 13 days / 13 days | -67 days / -67 days | -52 days / -52 days |
| Days Sales Outstanding (DSO) | A | Balance sheet + income stmt | 1 FY | 35 days / 35 days | 3 days / 3 days | 2 days / 2 days | 18 days / 18 days | 33 days / 33 days | 89 days / 89 days |
| Days Inventory Outstanding (DIO) | A | Balance sheet + income stmt | 1 FY | – / – | 32 days / 32 days | 35 days / 35 days | 58 days / 58 days | 22 days / 22 days | 5 days / 5 days |
| Days Payable Outstanding (DPO) | A | Balance sheet + income stmt | 1 FY | – / – | 33 days / 33 days | 64 days / 64 days | 63 days / 63 days | 122 days / 122 days | 146 days / 146 days |

## Growth

| Metric | Status | Raw data needed | Min. history | KBANK.BK live / self | PTT.BK live / self | CPALL.BK live / self | TSLA live / self | AAPL live / self | MSFT live / self |
|---|---|---|---|---|---|---|---|---|---|
| Revenue Growth (YoY) | A | Income stmt | 2 FY | -1.0% / -1.0% | -13.9% / -13.9% | +3.3% / +3.3% | -2.9% / -2.9% | +15.1% / +15.1% | +17.8% / +17.8% |
| Revenue Growth (QoQ) | A | Income stmt | 2 Q | -10.1% / -10.1% | -5.6% / -5.6% | -1.6% / -1.6% | -0.7% / -0.7% | +4.6% / +4.6% | +2.5% / +2.5% |
| EPS Growth (YoY) | A | Income stmt | 2 FY | +0.0% / +0.0% | +0.0% / +0.0% | +11.9% / +11.9% | -47.1% / -47.1% | +20.4% / +20.4% | +31.6% / +31.6% |
| EPS Growth (QoQ) | A | Income stmt | 2 Q | -3.9% / -3.9% | -22.7% / -22.7% | -18.1% / -18.1% | -31.3% / -31.3% | – / – | +2.3% / +2.3% |
| Net Income Growth (YoY) | A | Income stmt | 2 FY | -0.1% / -0.1% | +0.1% / +0.1% | +11.3% / +11.3% | -46.8% / -46.8% | +18.0% / +18.0% | +31.3% / +31.3% |
| Net Income Growth (QoQ) | A | Income stmt | 2 Q | -4.0% / -4.0% | -22.8% / -22.8% | -18.0% / -18.0% | -29.4% / -29.4% | +3.1% / +3.1% | +2.4% / +2.4% |
| EBITDA Growth (YoY) | A | Income stmt | 2 FY | – / – | -3.7% / -3.7% | +3.4% / +3.4% | -20.0% / -20.0% | +18.5% / +18.5% | +33.5% / +33.5% |
| EBITDA Growth (QoQ) | A | Income stmt | 2 Q | – / – | -10.5% / -10.5% | -11.7% / -11.7% | -4.3% / -4.3% | +0.2% / +0.2% | +4.8% / +4.8% |
| Operating Income Growth (YoY) | A | Income stmt | 2 FY | -0.9% / -0.9% | -24.2% / -24.2% | +5.4% / +5.4% | -37.5% / -37.5% | +18.8% / +18.8% | +20.8% / +20.8% |
| Gross Profit Growth (YoY) | A | Income stmt | 2 FY | – / – | -18.6% / -18.6% | +4.0% / +4.0% | -2.0% / -2.0% | +19.7% / +19.7% | +16.3% / +16.3% |
| Free Cash Flow Growth (YoY) | A | Cash flow | 2 FY | +206.3% / +206.3% | -37.1% / -37.1% | -7.3% / -7.3% | +73.7% / +73.7% | +37.8% / +37.8% | -6.5% / -6.5% |
| Free Cash Flow Growth (QoQ) | A | Cash flow | 2 Q | -185.5% / -185.5% | +5233.1% / +5233.1% | +60.1% / +60.1% | +239.3% / +239.3% | -19.0% / -19.0% | -5.1% / -5.1% |
| Total Assets Growth (YoY) | A | Balance sheet | 2 FY | +5.0% / +5.0% | -4.9% / -4.9% | +4.1% / +4.1% | +12.9% / +12.9% | +12.6% / +12.6% | +22.5% / +22.5% |
| Book Value Growth (YoY) | A | Balance sheet | 2 FY | +2.2% / +2.2% | -1.9% / -1.9% | +8.9% / +8.9% | +12.7% / +12.7% | +52.0% / +52.0% | +28.8% / +28.8% |
| Dividend Growth (YoY) | A | Cash flow | 2 FY | +66.7% / +66.7% | +1.3% / +1.3% | +35.0% / +35.0% | – / – | +1.9% / +1.9% | +9.8% / +9.8% |
| Average Revenue Growth (3-Year) | A | Income stmt | 4 FY | +5.0% / +5.0% | -7.4% / -7.4% | +6.1% / +6.1% | +5.6% / +5.6% | +7.8% / +7.8% | +16.1% / +16.1% |
| Average EPS Growth (3-Year) | A | Income stmt | 4 FY | +12.1% / +12.1% | +1.0% / +1.0% | +31.4% / +31.4% | -26.9% / -26.9% | +14.1% / +14.1% | +23.0% / +23.0% |
| Average Net Income Growth (3-Year) | A | Income stmt | 4 FY | +11.8% / +11.8% | +1.1% / +1.1% | +29.2% / +29.2% | -26.7% / -26.7% | +11.4% / +11.4% | +22.9% / +22.9% |
| Revenue CAGR (5-Year) | A | Income stmt | 6 FY | +4.8% / +4.8% | -7.5% / -7.5% | +6.1% / +6.1% | +5.2% / +5.2% | +7.7% / +7.7% | +16.1% / +16.1% |
| EPS CAGR (5-Year) | A | Income stmt | 6 FY | +11.8% / +11.8% | -0.5% / -0.5% | +30.7% / +30.7% | -33.2% / -33.2% | +13.6% / +13.6% | +22.9% / +22.9% |
| Operating Income CAGR (5-Year) | A | Income stmt | 6 FY | +16.9% / +16.9% | -22.4% / -22.4% | +13.8% / +13.8% | -29.5% / -29.5% | +11.4% / +11.4% | +20.6% / +20.6% |
| Asset Growth Rate | A | Balance sheet | 2 Q | +0.9% / +0.9% | +2.6% / +2.6% | +2.6% / +2.6% | +6.1% / +6.1% | +5.6% / +5.6% | +2.8% / +2.8% |
| Working Capital Growth | A | Balance sheet | 2 FY | – / – | -26.3% / -26.3% | -2.9% / -2.9% | +25.0% / +25.0% | +122.3% / +122.3% | -22.1% / -22.1% |
| Shareholder Equity Growth | A | Balance sheet | 2 FY | +2.2% / +2.2% | -1.9% / -1.9% | +8.9% / +8.9% | +12.7% / +12.7% | +52.0% / +52.0% | +28.8% / +28.8% |

## Relative Value

| Metric | Status | Raw data needed | Min. history | KBANK.BK live / self | PTT.BK live / self | CPALL.BK live / self | TSLA live / self | AAPL live / self | MSFT live / self |
|---|---|---|---|---|---|---|---|---|---|
| P/E Ratio (TTM) | B | Price + income stmt | 4 Q for true TTM | 11.38x / 11.92x | 7.42x / 11.94x | 15.18x / 16.21x | 416.67x / 370.37x | 39.62x / 39.93x | 25.58x / 27.46x |
| P/E Ratio (Forward) | C | Analyst EPS estimates | — | 10.66x / – | 9.89x / – | 13.29x / – | 184.86x / – | 33.91x / – | 20.34x / – |
| P/E Ratio (NTM) | C | Analyst EPS estimates | — | 10.72x / – | 9.70x / – | 13.39x / – | 188.19x / – | 37.22x / – | 22.63x / – |
| P/S Ratio (TTM) | B | Price + shares + income stmt | 4 Q for true TTM | 3.78x / 2.81x | 0.36x / 0.40x | 0.42x / 0.45x | 15.27x / 15.82x | 10.88x / 10.88x | 10.56x / 11.03x |
| P/B Ratio | B | Price + shares + balance sheet | 1 Q | 0.99x / 1.00x | 0.89x / 0.94x | 3.25x / 3.24x | 17.71x / 18.27x | 46.49x / 46.48x | 7.78x / 8.28x |
| P/C Ratio | B | Price + shares + cash flow | 1 FY | 2.68x / 2.68x | 3.56x / 3.56x | 6.03x / 6.03x | 107.22x / 101.74x | 35.91x / 35.91x | 20.01x / 20.01x |
| EV/EBITDA | B | Price + shares + debt + cash + income stmt | 1 FY | – / – | 5.15x / 4.30x | 13.81x / 9.14x | 151.81x / 127.39x | 30.60x / 30.64x | 18.13x / 17.82x |
| EV/Revenue | B | Price + shares + debt + cash + income stmt | 1 FY | 3.06x / 2.02x | 0.76x / 0.64x | 1.00x / 0.84x | 14.99x / 15.80x | 10.96x / 10.97x | 10.77x / 11.14x |
| EV/FCF | B | Price + shares + debt + cash + cash flow | 1 FY | 2.24x / 1.99x | 17.74x / 13.35x | 22.68x / 17.93x | 249.63x / 240.93x | 38.57x / 38.62x | 55.67x / 55.19x |
| EV/Invested Capital | B | Price + shares + debt + cash + balance sheet | 1 FY | 0.59x / 0.52x | 1.12x / 0.85x | 2.28x / 1.80x | 17.20x / 16.60x | 27.30x / 27.34x | 7.73x / 7.66x |
| PEG Ratio | C | Analyst EPS growth estimate | — | 1.73 / – | – / – | 1.60 / – | 16.55 / – | 3.24 / – | 1.22 / – |
| PEG Ratio (5-Year) | C | Analyst 5-year growth estimate | — | 2.41 / – | 0.80 / – | 0.56 / – | 38.00 / – | 3.94 / – | 1.56 / – |
| Price-to-Tangible Book | B | Price + shares + balance sheet | 1 Q | 1.06x / 1.06x | 1.15x / 1.15x | – / – | 17.71x / 16.80x | 56.75x / 56.75x | 10.99x / 10.99x |
| Price-to-Operating Cash Flow | B | Price + shares + cash flow | 4 Q for true TTM | 28.36x / 2.68x | 3.66x / 3.56x | 5.69x / 6.03x | 84.51x / 101.74x | 35.91x / 35.91x | 18.69x / 20.01x |
| Price-to-Free Cash Flow | B | Price + shares + cash flow | 1 FY | 2.77x / 2.77x | 8.35x / 8.35x | 9.59x / 9.59x | 254.20x / 241.22x | 38.30x / 38.30x | 54.64x / 54.65x |
| Enterprise Value Multiple | B | Price + shares + debt + cash + income stmt | 1 FY | – / – | 6.34x / 4.77x | 13.81x / 10.91x | 135.89x / 131.16x | 30.60x / 30.64x | 18.24x / 18.08x |
| Dividend Yield | B | Price + shares + cash flow | 1 FY | 4.9% / 5.1% | 7.4% / 7.8% | 3.3% / 2.7% | 0.0% / 0.0% | 0.3% / 0.3% | 0.8% / 0.7% |
| Dividend Payout Ratio | B | Cash flow + income stmt | 1 FY | 55.5% / 59.8% | 51.3% / 92.4% | 49.8% / 43.0% | – / – | 11.8% / 11.9% | 19.0% / 19.8% |
| FCF Yield | B | Price + shares + cash flow | 1 FY | 36.1% / 36.1% | 12.0% / 12.0% | 10.4% / 10.4% | 0.4% / 0.4% | 2.6% / 2.6% | 1.8% / 1.8% |
| FCF Yield (Enterprise) | B | Price + shares + debt + cash + cash flow | 1 FY | 44.6% / 50.3% | 5.6% / 7.5% | 4.4% / 5.6% | 0.4% / 0.4% | 2.6% / 2.6% | 1.8% / 1.8% |
| ROE-based P/E | B | Price + income stmt + balance sheet | 1 FY | 20.01x / 20.97x | 13.91x / 22.39x | 11.15x / 11.91x | 1353.07x / 1202.73x | 5.04x / 5.08x | 12.69x / 13.62x |
| ROIC-based P/E | B | Price + income stmt + balance sheet | 1 FY | 18.29x / 19.16x | 24.72x / 39.79x | 24.47x / 26.13x | 1594.21x / 1417.07x | 8.71x / 8.77x | 14.80x / 15.89x |
| Graham Number | B | Price + income stmt + balance sheet | 1 FY | 347.17 THB (141% of price) / 337.42 THB (137% of price) | 69.40 THB (185% of price) / 53.11 THB (141% of price) | 33.91 THB (67% of price) / 32.88 THB (65% of price) | 22.09 USD (6% of price) / 23.07 USD (6% of price) | 39.63 USD (11% of price) / 39.48 USD (11% of price) | 165.73 USD (34% of price) / 155.09 USD (31% of price) |
| Relative PE vs Sector | P | Price + income stmt of every sector peer | 1 FY each | 1.09x / – | 1.19x / – | 1.02x / – | 19.75x / – | 1.58x / – | 1.02x / – |

Status codes: **A** Self-calculated, matches live · **B** Self-calculable, differs from live (live uses Yahoo TTM/precomputed value) · **Y** Only from Yahoo statistics today · **C** Needs analyst estimates (cannot self-calculate) · **P** Self-calculable from peer statements (needs peer data) · **N** No data for these stocks
