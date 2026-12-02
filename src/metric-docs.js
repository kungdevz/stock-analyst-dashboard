// How each catalog metric is calculated (must match src/metrics.js), which raw
// Yahoo fields it uses, and where a person can check those numbers.
//
// inputs: raw values shown next to the formula so they can be compared with the source page
//   'A:Field'  latest fiscal year from the annual statements   'A1:Field' prior fiscal year
//   'Q:Field'  latest quarter                                  'Q1:Field' prior quarter
//   'S:module.field' Yahoo key statistics (quoteSummary)
// src: which source pages to link  P=price history  IDX=market index  IS=income statement
//   BS=balance sheet  CF=cash flow  KS=key statistics  AN=analyst estimates

import { ttm } from './metrics.js';

const LABELS = {
  TotalRevenue: 'Total revenue', CostOfRevenue: 'Cost of revenue', GrossProfit: 'Gross profit',
  OperatingIncome: 'Operating income', NetIncome: 'Net income', EBITDA: 'EBITDA', EBIT: 'EBIT',
  InterestExpense: 'Interest expense', BasicEPS: 'Basic EPS', DilutedEPS: 'Diluted EPS',
  PretaxIncome: 'Pretax income', TaxProvision: 'Tax provision', TaxRateForCalcs: 'Tax rate for calcs',
  TotalAssets: 'Total assets', StockholdersEquity: "Stockholders' equity", CommonStockEquity: 'Common stock equity',
  TotalDebt: 'Total debt', CurrentAssets: 'Current assets', CurrentLiabilities: 'Current liabilities',
  Inventory: 'Inventory', AccountsReceivable: 'Accounts receivable', AccountsPayable: 'Accounts payable',
  InvestedCapital: 'Invested capital', WorkingCapital: 'Working capital', TangibleBookValue: 'Tangible book value',
  OrdinarySharesNumber: 'Ordinary shares', OperatingCashFlow: 'Operating cash flow', InvestingCashFlow: 'Investing cash flow',
  FinancingCashFlow: 'Financing cash flow', FreeCashFlow: 'Free cash flow', CapitalExpenditure: 'Capital expenditure',
  RepaymentOfDebt: 'Repayment of debt', CashDividendsPaid: 'Cash dividends paid', IssuanceOfCapitalStock: 'Issuance of capital stock',
  RepurchaseOfCapitalStock: 'Repurchase of capital stock', ChangesInCash: 'Changes in cash', CashAndCashEquivalents: 'Cash and equivalents',
  'price.regularMarketPrice': 'Price', 'price.regularMarketPreviousClose': 'Previous close',
  'summaryDetail.trailingPE': 'Trailing P/E', 'summaryDetail.forwardPE': 'Forward P/E',
  'summaryDetail.priceToSalesTrailing12Months': 'Price/Sales (TTM)', 'summaryDetail.marketCap': 'Market cap',
  'summaryDetail.dividendYield': 'Forward dividend yield', 'summaryDetail.payoutRatio': 'Payout ratio',
  'summaryDetail.dividendRate': 'Forward annual dividend', 'summaryDetail.regularMarketVolume': 'Volume',
  'summaryDetail.averageVolume': 'Average volume (3m)',
  'defaultKeyStatistics.priceToBook': 'Price/Book', 'defaultKeyStatistics.bookValue': 'Book value per share',
  'defaultKeyStatistics.trailingEps': 'Trailing EPS', 'defaultKeyStatistics.enterpriseValue': 'Enterprise value',
  'defaultKeyStatistics.enterpriseToEbitda': 'EV/EBITDA', 'defaultKeyStatistics.enterpriseToRevenue': 'EV/Revenue',
  'defaultKeyStatistics.pegRatio': 'PEG (5y expected)', 'defaultKeyStatistics.sharesOutstanding': 'Shares outstanding',
  'financialData.operatingCashflow': 'Operating cash flow (TTM)', 'financialData.grossMargins': 'Gross margin (TTM)',
  'financialData.operatingMargins': 'Operating margin (TTM)', 'financialData.profitMargins': 'Profit margin (TTM)',
  'financialData.returnOnEquity': 'ROE (TTM)', 'financialData.returnOnAssets': 'ROA (TTM)',
  'financialData.currentRatio': 'Current ratio (MRQ)', 'financialData.quickRatio': 'Quick ratio (MRQ)'
};

const MOM = ['P'];
const D = {
  // ---------------- Price Momentum
  priceChange1Day: { f: '(Price − previous close) ÷ previous close × 100', inputs: ['S:price.regularMarketPrice', 'S:price.regularMarketPreviousClose'], src: MOM },
  priceChange5Day: { f: '(Price − close 5 trading days ago) ÷ that close × 100', src: MOM },
  priceChange1Month: { f: '(Price − close 21 trading days ago) ÷ that close × 100', src: MOM },
  priceChange3Month: { f: '(Price − close 63 trading days ago) ÷ that close × 100', src: MOM },
  priceChangeYTD: { f: '(Price − last close of the previous calendar year) ÷ that close × 100', src: MOM },
  priceChange1Year: { f: '(Price − close 365 days ago) ÷ that close × 100', src: MOM },
  relativeStrength1Year: { f: 'Stock 1-year % change − market 1-year % change (S&P 500 for US stocks; TDEX SET50 ETF for Thai stocks, because Yahoo has no daily SET index history)', src: ['P', 'IDX'] },
  movingAverage50Day: { f: 'SMA50 = average of the last 50 daily closes. Scored on the gap (Price ÷ SMA50 − 1) × 100', score: 'Catalog words mapped to gaps: below −5% Poor · −1% Weak · +1% Fair · +5% Good · +10% Great', src: MOM },
  movingAverage200Day: { f: 'SMA200 = average of the last 200 daily closes. Scored on the gap (Price ÷ SMA200 − 1) × 100', score: 'Catalog words mapped to gaps: −5% Poor · −1% Weak · +1% Fair · +5% Good · +10% Great', src: MOM },
  rsi14Day: { f: "Wilder RSI = 100 − 100 ÷ (1 + average gain ÷ average loss), 14-day smoothing of daily close changes", score: 'Scored at the midpoints of the catalog bands: 35 Poor · 45 Weak · 55 Fair · 65 Good · 75 Great', src: MOM },
  macdLine: { f: 'MACD = EMA12 − EMA26 of daily closes; signal = EMA9 of MACD. Scored on MACD as % of price', score: 'MACD % of price: −2% Poor · −0.5% Weak · 0 Fair · +0.5% Good · +2% Great', src: MOM },
  volumeChange: { f: '(Latest session volume − average of the previous 30 sessions) ÷ that average × 100', inputs: ['S:summaryDetail.regularMarketVolume', 'S:summaryDetail.averageVolume'], src: MOM },

  // ---------------- Profitability
  grossMargin: { f: 'Gross profit ÷ total revenue × 100 (latest fiscal year; falls back to Yahoo TTM gross margin)', inputs: ['A:GrossProfit', 'A:TotalRevenue', 'S:financialData.grossMargins'], src: ['IS', 'KS'] },
  operatingMargin: { f: 'Operating income ÷ total revenue × 100 (falls back to Yahoo TTM operating margin, e.g. banks)', inputs: ['A:OperatingIncome', 'A:TotalRevenue', 'S:financialData.operatingMargins'], src: ['IS', 'KS'] },
  netProfitMargin: { f: 'Net income ÷ total revenue × 100', inputs: ['A:NetIncome', 'A:TotalRevenue'], src: ['IS'] },
  ebitdaMargin: { f: 'EBITDA ÷ total revenue × 100', inputs: ['A:EBITDA', 'A:TotalRevenue'], src: ['IS'] },
  returnOnEquity: { f: "TTM net income ÷ stockholders' equity in the latest quarter × 100 (latest fiscal year when fewer than 4 consecutive quarters)", inputs: ['T:NetIncome', 'Q:StockholdersEquity'], src: ['IS', 'BS'] },
  returnOnAssets: { f: 'Net income ÷ total assets at fiscal year end × 100', inputs: ['A:NetIncome', 'A:TotalAssets'], src: ['IS', 'BS'] },
  returnOnInvestedCapital: { f: 'NOPAT ÷ invested capital × 100, where NOPAT = operating income × (1 − tax rate). Operating income falls back to EBIT, then pretax income + interest expense (banks). Tax rate = Yahoo "tax rate for calcs", else tax provision ÷ pretax income, else 21%', inputs: ['A:OperatingIncome', 'A:EBIT', 'A:PretaxIncome', 'A:InterestExpense', 'A:TaxRateForCalcs', 'A:InvestedCapital'], src: ['IS', 'BS'] },
  operatingROIC: { f: 'Operating income (or EBIT) ÷ invested capital × 100, before tax', inputs: ['A:OperatingIncome', 'A:EBIT', 'A:InvestedCapital'], src: ['IS', 'BS'] },
  epsBasic: { f: 'Basic EPS from the income statement (shown for information, not scored)', inputs: ['A:BasicEPS'], src: ['IS'] },
  epsDiluted: { f: 'Diluted EPS from the income statement (shown for information, not scored)', inputs: ['A:DilutedEPS'], src: ['IS'] },
  epsGrowthYoY: { f: '(Diluted EPS this FY − last FY) ÷ |last FY| × 100', inputs: ['A:DilutedEPS', 'A1:DilutedEPS'], src: ['IS'] },
  netIncomeGrowthYoY: { f: '(Net income this FY − last FY) ÷ |last FY| × 100', inputs: ['A:NetIncome', 'A1:NetIncome'], src: ['IS'] },
  revenueGrowthYoY: { f: '(Revenue this FY − last FY) ÷ |last FY| × 100', inputs: ['A:TotalRevenue', 'A1:TotalRevenue'], src: ['IS'] },
  ebitdaGrowthYoY: { f: '(EBITDA this FY − last FY) ÷ |last FY| × 100', inputs: ['A:EBITDA', 'A1:EBITDA'], src: ['IS'] },
  profitMarginTrend: { f: 'Net margin in the latest FY − net margin in the earliest FY Yahoo provides (percentage points)', score: 'Catalog words mapped to pp change: −3 Poor (declining) · −0.5 Weak · 0 Fair (stable) · +1 Good (improving) · +3 Great', src: ['IS'] },
  roeTrend: { f: 'ROE in the latest FY − ROE in the earliest FY Yahoo provides (percentage points)', score: 'Catalog words mapped to pp change: −3 Poor · −0.5 Weak · 0 Fair · +1 Good · +3 Great', src: ['IS', 'BS'] },
  debtToEquity: { f: "Total debt ÷ stockholders' equity, both from the latest quarter balance sheet (ratio, not %)", inputs: ['Q:TotalDebt', 'Q:StockholdersEquity'], src: ['BS'] },
  currentRatio: { f: 'Current assets ÷ current liabilities (latest quarter balance sheet)', inputs: ['Q:CurrentAssets', 'Q:CurrentLiabilities', 'S:financialData.currentRatio'], src: ['BS', 'KS'] },
  quickRatio: { f: '(Current assets − inventory) ÷ current liabilities (latest quarter)', inputs: ['Q:CurrentAssets', 'Q:Inventory', 'Q:CurrentLiabilities', 'S:financialData.quickRatio'], src: ['BS', 'KS'] },
  interestCoverage: { f: 'EBIT ÷ interest expense (EBIT falls back to operating income, then pretax income + interest expense)', inputs: ['A:EBIT', 'A:InterestExpense'], src: ['IS'] },
  dividendPayoutRatio: { f: 'Yahoo TTM payout ratio × 100; if missing, cash dividends paid ÷ net income × 100. N/A when no dividend is paid', inputs: ['S:summaryDetail.payoutRatio', 'A:CashDividendsPaid', 'A:NetIncome'], src: ['KS', 'CF'] },
  operatingCashFlowMargin: { f: 'Operating cash flow ÷ total revenue × 100', inputs: ['A:OperatingCashFlow', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  qualityOfEarnings: { f: 'Operating cash flow ÷ net income (ratio; above 1 means profits are backed by cash)', inputs: ['A:OperatingCashFlow', 'A:NetIncome'], src: ['CF', 'IS'] },

  // ---------------- Cash Flow
  operatingCashFlow: { f: 'Net cash from operating activities (latest FY)', inputs: ['A:OperatingCashFlow'], src: ['CF'] },
  investingCashFlow: { f: 'Net cash from investing activities (negative = spending)', inputs: ['A:InvestingCashFlow'], src: ['CF'] },
  financingCashFlow: { f: 'Net cash from financing activities', inputs: ['A:FinancingCashFlow'], src: ['CF'] },
  freeCashFlow: { f: 'Operating cash flow + capital expenditure (capex is negative)', inputs: ['A:FreeCashFlow', 'A:OperatingCashFlow', 'A:CapitalExpenditure'], src: ['CF'] },
  fcfMargin: { f: 'Free cash flow ÷ total revenue × 100', inputs: ['A:FreeCashFlow', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  ocfGrowthYoY: { f: '(Operating cash flow this FY − last FY) ÷ |last FY| × 100', inputs: ['A:OperatingCashFlow', 'A1:OperatingCashFlow'], src: ['CF'] },
  capex: { f: '|Capital expenditure|', inputs: ['A:CapitalExpenditure'], src: ['CF'] },
  capexRevenueRatio: { f: '|Capital expenditure| ÷ total revenue × 100', inputs: ['A:CapitalExpenditure', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  capexOcfRatio: { f: '|Capital expenditure| ÷ operating cash flow × 100 (needs positive OCF)', inputs: ['A:CapitalExpenditure', 'A:OperatingCashFlow'], src: ['CF'] },
  debtRepayment: { f: '|Repayment of debt| (0 if none reported)', score: 'Scored as |repayment of debt| ÷ operating cash flow × 100. Higher is better. Not scored when operating cash flow is zero or negative.', inputs: ['A:RepaymentOfDebt', 'A:OperatingCashFlow'], src: ['CF'] },
  dividendsPaid: { f: '|Cash dividends paid| (0 if the company pays none)', score: 'Scored as |dividends paid| ÷ free cash flow × 100 (dividend cover). Lower is better. Not scored when no dividend is paid or free cash flow is zero or negative.', inputs: ['A:CashDividendsPaid', 'A:FreeCashFlow'], src: ['CF'] },
  stockIssuanceRepurchase: { f: 'Issuance of capital stock + repurchase of capital stock (repurchases are negative, so negative = net buyback)', score: 'Scored as net issuance ÷ market cap × 100. Lower is better (negative = net buyback).', inputs: ['A:IssuanceOfCapitalStock', 'A:RepurchaseOfCapitalStock', 'S:summaryDetail.marketCap'], src: ['CF', 'KS'] },
  netChangeInCash: { f: 'Net increase/(decrease) in cash for the fiscal year', score: 'Scored as net change in cash ÷ revenue × 100. Higher is better.', inputs: ['A:ChangesInCash', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  ocfCoverage: { f: 'Operating cash flow ÷ total debt', inputs: ['A:OperatingCashFlow', 'A:TotalDebt'], src: ['CF', 'BS'] },
  fcfCoverage: { f: 'Free cash flow ÷ total debt', inputs: ['A:FreeCashFlow', 'A:TotalDebt'], src: ['CF', 'BS'] },
  cashConversionCycle: { f: 'DIO + DSO − DPO (days)', inputs: ['A:Inventory', 'A:AccountsReceivable', 'A:AccountsPayable', 'A:CostOfRevenue', 'A:TotalRevenue'], src: ['BS', 'IS'] },
  daysSalesOutstanding: { f: 'Accounts receivable ÷ total revenue × 365', inputs: ['A:AccountsReceivable', 'A:TotalRevenue'], src: ['BS', 'IS'] },
  daysInventoryOutstanding: { f: 'Inventory ÷ cost of revenue × 365', inputs: ['A:Inventory', 'A:CostOfRevenue'], src: ['BS', 'IS'] },
  daysPayableOutstanding: { f: 'Accounts payable ÷ cost of revenue × 365', inputs: ['A:AccountsPayable', 'A:CostOfRevenue'], src: ['BS', 'IS'] },

  // ---------------- Growth
  revenueGrowthQoQ: { f: '(Revenue latest quarter − previous quarter) ÷ |previous quarter| × 100', inputs: ['Q:TotalRevenue', 'Q1:TotalRevenue'], src: ['IS'] },
  epsGrowthQoQ: { f: '(Diluted EPS latest quarter − previous quarter) ÷ |previous quarter| × 100', inputs: ['Q:DilutedEPS', 'Q1:DilutedEPS'], src: ['IS'] },
  netIncomeGrowthQoQ: { f: '(Net income latest quarter − previous quarter) ÷ |previous quarter| × 100', inputs: ['Q:NetIncome', 'Q1:NetIncome'], src: ['IS'] },
  ebitdaGrowthQoQ: { f: '(EBITDA latest quarter − previous quarter) ÷ |previous quarter| × 100', inputs: ['Q:EBITDA', 'Q1:EBITDA'], src: ['IS'] },
  operatingIncomeGrowthYoY: { f: '(Operating income this FY − last FY) ÷ |last FY| × 100 (EBIT fallback)', inputs: ['A:OperatingIncome', 'A1:OperatingIncome'], src: ['IS'] },
  grossProfitGrowthYoY: { f: '(Gross profit this FY − last FY) ÷ |last FY| × 100', inputs: ['A:GrossProfit', 'A1:GrossProfit'], src: ['IS'] },
  freeCashFlowGrowthYoY: { f: '(Free cash flow this FY − last FY) ÷ |last FY| × 100', inputs: ['A:FreeCashFlow', 'A1:FreeCashFlow'], src: ['CF'] },
  freeCashFlowGrowthQoQ: { f: '(Free cash flow latest quarter − previous quarter) ÷ |previous quarter| × 100', inputs: ['Q:FreeCashFlow', 'Q1:FreeCashFlow'], src: ['CF'] },
  totalAssetsGrowthYoY: { f: '(Total assets this FY end − last FY end) ÷ last FY end × 100', inputs: ['A:TotalAssets', 'A1:TotalAssets'], src: ['BS'] },
  bookValueGrowthYoY: { f: '(Common stock equity this FY − last FY) ÷ last FY × 100', inputs: ['A:CommonStockEquity', 'A1:CommonStockEquity'], src: ['BS'] },
  dividendGrowthYoY: { f: '(|Cash dividends paid| this FY − last FY) ÷ last FY × 100', inputs: ['A:CashDividendsPaid', 'A1:CashDividendsPaid'], src: ['CF'] },
  averageRevenueGrowth3Year: { f: 'Average of the year-over-year revenue growth rates across the fiscal years Yahoo provides (4 FYs = 3 growth rates)', src: ['IS'] },
  averageEpsGrowth3Year: { f: 'Average of the yearly diluted EPS growth rates across the available fiscal years', src: ['IS'] },
  averageNetIncomeGrowth3Year: { f: 'Average of the yearly net income growth rates across the available fiscal years', src: ['IS'] },
  revenueCAGR5Year: { f: '(Last FY revenue ÷ first FY revenue)^(1 ÷ years) − 1. The catalog asks for 5 years, but Yahoo provides only 4 fiscal years, so the span is 3 years (labelled in the row)', src: ['IS'] },
  epsCAGR5Year: { f: '(Last FY EPS ÷ first FY EPS)^(1 ÷ years) − 1 over the available span (needs positive start and end)', src: ['IS'] },
  operatingIncomeCAGR5Year: { f: '(Last FY operating income ÷ first FY)^(1 ÷ years) − 1 over the available span', src: ['IS'] },
  assetGrowthRate: { f: '(Total assets latest quarter − previous quarter) ÷ previous quarter × 100', inputs: ['Q:TotalAssets', 'Q1:TotalAssets'], src: ['BS'] },
  workingCapitalGrowth: { f: '(Working capital this FY − last FY) ÷ |last FY| × 100', inputs: ['A:WorkingCapital', 'A1:WorkingCapital'], src: ['BS'] },
  shareholderEquityGrowth: { f: "(Stockholders' equity this FY − last FY) ÷ last FY × 100", inputs: ['A:StockholdersEquity', 'A1:StockholdersEquity'], src: ['BS'] },

  // ---------------- Relative Value
  peRatioTTM: { f: 'Price ÷ trailing 12-month EPS (Yahoo trailing P/E; history points use price ÷ latest published FY diluted EPS)', inputs: ['S:summaryDetail.trailingPE', 'S:price.regularMarketPrice', 'S:defaultKeyStatistics.trailingEps'], src: ['KS'] },
  peRatioForward: { f: 'Price ÷ consensus EPS estimate for the next fiscal year (Yahoo forward P/E)', inputs: ['S:summaryDetail.forwardPE'], src: ['KS', 'AN'] },
  peRatioNTM: { f: 'Price ÷ next-12-month EPS, where NTM EPS = f × current-FY estimate + (1 − f) × next-FY estimate and f = share of the current fiscal year still remaining', src: ['AN'] },
  psRatioTTM: { f: 'Market cap ÷ trailing 12-month revenue (Yahoo); history points use market cap ÷ FY revenue', inputs: ['S:summaryDetail.priceToSalesTrailing12Months'], src: ['KS'] },
  pbRatio: { f: 'Price ÷ book value per share (Yahoo); fallback market cap ÷ equity', inputs: ['S:defaultKeyStatistics.priceToBook', 'S:defaultKeyStatistics.bookValue'], src: ['KS', 'BS'] },
  pcRatio: { f: 'Price ÷ (FY operating cash flow ÷ shares outstanding)', inputs: ['S:price.regularMarketPrice', 'A:OperatingCashFlow', 'S:defaultKeyStatistics.sharesOutstanding'], src: ['CF', 'KS'] },
  evToEbitda: { f: 'Enterprise value ÷ EBITDA (Yahoo TTM EV/EBITDA)', inputs: ['S:defaultKeyStatistics.enterpriseToEbitda', 'S:defaultKeyStatistics.enterpriseValue'], src: ['KS'] },
  evToRevenue: { f: 'Enterprise value ÷ revenue (Yahoo TTM EV/Revenue)', inputs: ['S:defaultKeyStatistics.enterpriseToRevenue'], src: ['KS'] },
  evToFcf: { f: 'Enterprise value ÷ FY free cash flow (needs positive FCF). EV = Yahoo enterprise value; fallback market cap + total debt − cash', inputs: ['S:defaultKeyStatistics.enterpriseValue', 'A:FreeCashFlow'], src: ['KS', 'CF'] },
  evToInvestedCapital: { f: 'Enterprise value ÷ invested capital', inputs: ['S:defaultKeyStatistics.enterpriseValue', 'A:InvestedCapital'], src: ['KS', 'BS'] },
  pegRatio: { f: 'Trailing P/E ÷ (next-year EPS growth estimate × 100). Needs positive P/E and growth', inputs: ['S:summaryDetail.trailingPE'], src: ['KS', 'AN'] },
  pegRatio5Year: { f: "Yahoo's PEG ratio: P/E ÷ expected 5-year EPS growth rate", inputs: ['S:defaultKeyStatistics.pegRatio'], src: ['KS'] },
  priceToTangibleBook: { f: 'Market cap ÷ tangible book value (latest balance sheet)', inputs: ['S:summaryDetail.marketCap', 'Q:TangibleBookValue'], src: ['KS', 'BS'] },
  priceToOperatingCashFlow: { f: 'Market cap ÷ trailing 12-month operating cash flow (Yahoo); fallback FY OCF', inputs: ['S:summaryDetail.marketCap', 'S:financialData.operatingCashflow'], src: ['KS', 'CF'] },
  priceToFreeCashFlow: { f: 'Market cap ÷ FY free cash flow (needs positive FCF)', inputs: ['S:summaryDetail.marketCap', 'A:FreeCashFlow'], src: ['KS', 'CF'] },
  evMultiple: { f: 'Enterprise value ÷ (EBITDA − interest expense)', inputs: ['S:defaultKeyStatistics.enterpriseValue', 'A:EBITDA', 'A:InterestExpense'], src: ['KS', 'IS'] },
  dividendYield: { f: 'Forward annual dividend ÷ price × 100 (Yahoo); history points use FY dividends paid ÷ market cap', inputs: ['S:summaryDetail.dividendYield', 'S:summaryDetail.dividendRate'], src: ['KS'] },
  fcfYield: { f: 'FY free cash flow ÷ market cap × 100', inputs: ['A:FreeCashFlow', 'S:summaryDetail.marketCap'], src: ['CF', 'KS'] },
  fcfYieldEnterprise: { f: 'FY free cash flow ÷ enterprise value × 100', inputs: ['A:FreeCashFlow', 'S:defaultKeyStatistics.enterpriseValue'], src: ['CF', 'KS'] },
  roeBasedPe: { f: 'P/E × (15% ÷ ROE). Normalises P/E to a 15% ROE benchmark: a company with twice the ROE deserves twice the P/E, so a lower result means cheaper for its profitability', src: ['KS', 'IS', 'BS'] },
  roicBasedPe: { f: 'P/E × (15% ÷ ROIC). Same idea as ROE-based P/E using return on invested capital (see the ROIC row for how ROIC is calculated)', src: ['KS', 'IS', 'BS'] },
  grahamNumber: { f: '√(22.5 × EPS × book value per share). 22.5 = Graham\'s max P/E 15 × max P/B 1.5', score: 'Scored as Graham number ÷ price × 100, matching the catalog thresholds 50 Poor … 100 Fair … 150 Great (100 = price equals Graham value)', inputs: ['S:defaultKeyStatistics.trailingEps', 'S:defaultKeyStatistics.bookValue', 'S:price.regularMarketPrice'], src: ['KS'] },
  relativePeVsSector: { f: 'Trailing P/E ÷ median trailing P/E of the 12 largest companies in the same Yahoo sector and market (SET or US), excluding this stock and peers with negative earnings. Below 1 = cheaper than the sector. Peer list and P/Es come from the Yahoo sector screener; the Health tab lists the same peers', inputs: ['S:summaryDetail.trailingPE'], src: ['KS', 'PEERS'] }
};

// Plain-words explanations: about = what the metric means, read = how to read it.
// Merged into D below so getMetricDoc returns them with the formula.
const T = {
  // ---------------- Price Momentum
  priceChange1Day: { about: 'How much the share price moved since the previous close.', read: 'This metric is shown for information and is not scored. It feeds the Event check on the Overview, where a one-day move is compared with the stock\'s own normal daily range. A single day is mostly noise or news, so read it as a prompt to check what happened, not as a trend.' },
  priceChange5Day: { about: 'How much the share price moved over the last five trading days.', read: 'This metric is shown for information and is not scored. It feeds the Event check, which flags unusually large short-term moves. Moves over a week are often driven by news, earnings or market-wide swings, so check the cause before drawing a conclusion.' },
  priceChange1Month: { about: 'The share price change over roughly the last month (21 trading days).', read: 'Higher is better, scored against peers. A rising price shows buyers have been in control, but a month is short and can reverse quickly. Compare it with the 3-month and 1-year changes to see whether the move is part of a longer trend.' },
  priceChange3Month: { about: 'The share price change over roughly the last three months (63 trading days).', read: 'Higher is better, scored against peers. It shows the medium-term direction of the price. A large gain can also mean the stock has become more expensive, so read it together with the valuation metrics.' },
  priceChangeYTD: { about: 'The share price change since the start of the calendar year.', read: 'Higher is better, scored against peers. The period grows through the year, so early in the year it covers only a few weeks and is less meaningful. Compare it with the market over the same period.' },
  priceChange1Year: { about: 'The share price change over the last 365 days.', read: 'Higher is better, scored against peers. A year is long enough to reflect a real trend, but it depends on the starting date and can be distorted by one large event. Compare it with the market and with peers.' },
  relativeStrength1Year: { about: 'The stock\'s one-year price change minus the market\'s one-year change.', read: 'Higher is better, scored against peers. A positive number means the stock beat the market, and a negative number means it lagged. For Thai stocks the market is a SET50 ETF, which is an approximation of the SET index.' },
  movingAverage50Day: { about: 'The average closing price over the last 50 trading days, a measure of the medium-term trend.', read: 'Scored on how far the price sits above or below this average. A price above it is usually read as an uptrend, and well above can mean the stock is stretched. A price below it suggests weakness. The scoring words map to gaps from below −5% (Poor) to above +10% (Great).' },
  movingAverage200Day: { about: 'The average closing price over the last 200 trading days, a measure of the long-term trend.', read: 'Scored on how far the price sits above or below this average. A price above it is commonly read as a long-term uptrend, and a price below it as a downtrend. It reacts slowly, so it confirms trends late.' },
  rsi14Day: { about: 'The Relative Strength Index compares the size of recent up days with recent down days over 14 days, on a scale of 0 to 100.', read: 'Scored with the middle as best: 50 to 60 scores highest, and values far above or below score lower. A common rule of thumb treats above 70 as overbought and below 30 as oversold. A strong stock can stay above 70 for a long time, so use it as a caution, not a sell signal.' },
  macdLine: { about: 'MACD is the gap between a fast (12-day) and a slow (26-day) moving average of the price, showing whether momentum is rising or falling.', read: 'Scored on MACD as a percentage of the price, so higher is better. Above zero means short-term momentum is stronger than long-term momentum. A positive value that is shrinking can signal fading momentum.' },
  volumeChange: { about: 'How much the latest day\'s trading volume differs from the average of the previous 30 sessions.', read: 'Higher is better, but it is scored only against peers and only when enough peers are available. High volume on a rising price suggests broad interest, while high volume on a falling price suggests selling pressure. One busy day is common around news.' },
  // ---------------- Profitability & Balance Sheet
  grossMargin: { about: 'The share of revenue left after the direct cost of producing the goods or services.', read: 'Higher is better. It shows pricing power and production efficiency. Typical levels differ a lot by industry: software and drugs often exceed 60%, while retail and manufacturing are far lower, so compare with peers.' },
  operatingMargin: { about: 'The share of revenue left as profit from running the business, before interest and tax.', read: 'Higher is better. It shows how well the company controls costs beyond production. A margin that is stable or rising over the years is a good sign. Levels depend on the industry, and banks do not report this in the usual way.' },
  netProfitMargin: { about: 'The share of revenue that ends up as net income after all costs, interest and tax.', read: 'Higher is better. Above 10% is often seen as healthy, but capital-light industries run higher and grocers or airlines run much lower. One-off gains or losses can distort a single year.' },
  ebitdaMargin: { about: 'Earnings before interest, tax, depreciation and amortisation as a share of revenue, a rough measure of operating cash profit.', read: 'Higher is better. It ignores depreciation, so it flatters companies with heavy equipment or debt-funded assets. Use it to compare firms in the same industry, and check it against operating margin.' },
  returnOnEquity: { about: 'How much profit the company earns for each unit of shareholders\' equity.', read: 'Higher is better, and 15% or more is often seen as good. High debt or small equity after buybacks can inflate it. Some sources divide by average equity over the year; this dashboard divides trailing 12-month net income by the equity at the latest quarter (or the latest fiscal year if four quarters are not available), so figures can differ from other sites.' },
  returnOnAssets: { about: 'How much profit the company earns for each unit of total assets.', read: 'Higher is better. It is lower for asset-heavy businesses and for banks, so compare within an industry. Some sources use average assets over the year; this dashboard uses net income for the latest fiscal year divided by total assets at that year end.' },
  returnOnInvestedCapital: { about: 'The after-tax operating profit earned on the money invested in the business by shareholders and lenders.', read: 'Higher is better. A value above the company\'s cost of capital, often about 8 to 10%, means it creates value. It is more reliable than ROE for comparing companies with different debt levels. For banks the inputs are approximate.' },
  operatingROIC: { about: 'Operating profit before tax divided by invested capital.', read: 'Higher is better. It is the same idea as ROIC without the tax adjustment, so it reads higher than ROIC. Use it to compare operations across companies with different tax rates.' },
  epsBasic: { about: 'Net income per average common share outstanding.', read: 'Higher is better, but the value depends on the number of shares and the currency, so it is scored only against peers and only when enough peers are available. Compare it with the same company over time, not across unrelated companies.' },
  epsDiluted: { about: 'Net income per share, counting shares that could be created by options and convertibles.', read: 'Higher is better, but the value depends on the number of shares and the currency, so it is scored only against peers and only when enough peers are available. It is the more cautious EPS figure and is lower than or equal to basic EPS.' },
  profitMarginTrend: { about: 'The change in net profit margin between the earliest and latest fiscal year available.', read: 'Rising is better. It is measured in percentage points, and a decline scores Poor while a steady margin scores Fair. With only a few years of data, one unusual year can drive the result.' },
  roeTrend: { about: 'The change in return on equity between the earliest and latest fiscal year available.', read: 'Rising is better. A rise driven by more debt or a shrinking equity base is less healthy than a rise driven by higher profit. With only a few years of data, it is a rough guide.' },
  debtToEquity: { about: 'How much debt the company carries for each unit of shareholders\' equity.', read: 'Lower is better; below 1 is often seen as comfortable and above 2 as heavy. Some sources divide total liabilities by equity; this dashboard divides total debt (borrowings) by equity, so its figure is lower than those. Utilities and banks normally run much higher ratios.' },
  currentRatio: { about: 'Current assets divided by current liabilities, a test of whether the company can pay bills due within a year.', read: 'Higher is better, and 1.5 to 2 is often seen as comfortable. Below 1 means short-term bills exceed short-term assets. Very high values can mean idle cash or slow-moving stock. Retailers and service firms often run lower.' },
  quickRatio: { about: 'Current assets excluding inventory, divided by current liabilities, a stricter test of short-term liquidity.', read: 'Higher is better; 1 or more is generally seen as healthy. It matters most for companies that hold a lot of stock. Banks and some service firms do not report these items in the usual way.' },
  interestCoverage: { about: 'How many times operating earnings (EBIT) cover the interest the company pays on its debt.', read: 'Higher is better. Below about 2 is a warning, and above 5 is comfortable. It uses the latest fiscal year, and a firm with almost no debt can show an extremely high or unavailable value.' },
  // ---------------- Cash Flow
  operatingCashFlow: { about: 'The cash the business generated from its normal operations in the latest fiscal year.', read: 'Higher is better, and it should be positive over time. The amount depends on company size and currency, so it is scored only against peers and only when enough peers are available. Compare it with net income to see whether profits turn into cash.' },
  investingCashFlow: { about: 'Net cash spent on or received from investments such as equipment, acquisitions and securities.', read: 'A negative figure usually means the company is investing in its future, which is normal for a growing firm. In this dashboard a lower figure ranks better among peers, and it is scored only against peers and only when enough peers are available. The amount depends on company size and currency, and a large one-off purchase or sale can swing it.' },
  financingCashFlow: { about: 'Net cash from borrowing, repaying debt, issuing or buying back shares and paying dividends.', read: 'A negative figure usually means the company is returning cash or paying down debt, and a positive figure means it raised money. In this dashboard a lower figure ranks better among peers, and it is scored only against peers and only when enough peers are available. The amount depends on company size and currency.' },
  freeCashFlow: { about: 'Operating cash flow minus capital spending: the cash left for shareholders and debt holders after maintaining and expanding the business.', read: 'Higher is better, and it should be positive over time. The amount depends on company size and currency, so it is scored only against peers and only when enough peers are available. A single year can be low because of a large investment.' },
  fcfMargin: { about: 'Free cash flow as a share of revenue.', read: 'Higher is better. It shows how much of each unit of sales becomes spare cash. Above 10% is generally strong, though capital-intensive industries run lower.' },
  ocfGrowthYoY: { about: 'The change in operating cash flow compared with the previous fiscal year.', read: 'Higher is better. Steady growth shows the business is generating more cash. A big jump after a weak year can be a rebound, and the percentage is unreliable when the earlier year was near zero or negative.' },
  capex: { about: 'The amount of cash spent on property, equipment and other long-term assets in the latest fiscal year.', read: 'In the catalog this is scored against peers only, with a higher figure ranked better. Spending is not good or bad by itself: it can mean growth investment or a heavy-asset business. The amount depends on company size and currency, so it is scored only when enough peers are available. Compare it with revenue and operating cash flow.' },
  capexRevenueRatio: { about: 'Capital spending as a share of revenue.', read: 'Lower is better in this dashboard, because less of each sale is tied up in equipment. Asset-heavy industries such as utilities, telecoms and energy run much higher than software or services, so compare with peers.' },
  capexOcfRatio: { about: 'The share of operating cash flow that is spent on capital investment.', read: 'Lower is better, since more cash is left over. A value above 100% means the company spends more than it earns from operations and must borrow or use savings. It is not available when operating cash flow is zero or negative.' },
  debtRepayment: { about: 'The amount of debt the company repaid in the latest fiscal year.', read: 'Scored as repayments as a share of operating cash flow, and higher is better. It shows the company is paying down borrowing from its own cash. Companies that refinance regularly can show large repayments that are matched by new borrowing, and it is not scored when operating cash flow is zero or negative.' },
  dividendsPaid: { about: 'The cash the company paid out as dividends in the latest fiscal year.', read: 'Scored as dividends as a share of free cash flow, and lower is better because it shows the dividend is well covered. Above 100% means the payout is larger than free cash flow. It is not scored when no dividend is paid or free cash flow is zero or negative.' },
  stockIssuanceRepurchase: { about: 'Net shares issued minus shares bought back, in cash terms.', read: 'Scored as a share of market cap, and lower is better. A negative value is a net buyback, which reduces the share count, while a positive value means existing holders are diluted. Buybacks at high prices are not always good value.' },
  netChangeInCash: { about: 'How much the company\'s cash balance rose or fell during the fiscal year.', read: 'Scored as a share of revenue, and higher is better. A rise is not always good, since a firm may hoard cash, and a fall can be a planned use of savings. Read it with the other cash flow lines.' },
  ocfCoverage: { about: 'Operating cash flow divided by total debt: how much of the debt a year of operating cash could repay.', read: 'Higher is better. Above 0.4 is generally comfortable and below 0.1 is thin. Debt levels vary a lot by industry, so compare with peers.' },
  fcfCoverage: { about: 'Free cash flow divided by total debt.', read: 'Higher is better. It is stricter than the operating cash flow version because it deducts capital spending. A low or negative value means debt would be hard to repay from spare cash.' },
  cashConversionCycle: { about: 'The number of days cash is tied up between paying suppliers and collecting from customers.', read: 'Lower is better; a negative value means customers pay before suppliers must be paid. It varies by industry and is not meaningful for banks and insurers. It is built from year-end balances here, while some sources use average balances.' },
  daysSalesOutstanding: { about: 'The average number of days it takes to collect payment after a sale.', read: 'Lower is better. Compare with the company\'s own payment terms and with peers. Some sources use average receivables and credit sales only; this dashboard uses year-end receivables and total revenue, so the figure can differ.' },
  daysInventoryOutstanding: { about: 'The average number of days inventory is held before it is sold.', read: 'Lower is better, since stock ties up cash and can become obsolete. Grocers turn stock over in days while manufacturers and luxury firms take months. Some sources use average inventory; this dashboard uses year-end inventory.' },
  daysPayableOutstanding: { about: 'The average number of days the company takes to pay its suppliers.', read: 'Higher is better in this dashboard, because it keeps cash in the business longer. Very high values can mean the company is stretching its suppliers. Some sources use average payables; this dashboard uses year-end payables.' },
  operatingCashFlowMargin: { about: 'Operating cash flow as a share of revenue.', read: 'Higher is better. It shows how much cash each unit of sales produces and is harder to distort than accounting profit. Compare within an industry.' },
  qualityOfEarnings: { about: 'Operating cash flow divided by net income: whether reported profit is backed by cash.', read: 'Higher is better. A value of 1 or more means profit is matched by cash. A value that stays well below 1 may mean profits are tied up in receivables or inventory. A very high value in one year can come from timing.' },
  // ---------------- Growth
  revenueGrowthYoY: { about: 'How much revenue grew compared with the previous fiscal year.', read: 'Higher is better. Growth above 10% is generally strong for a mature company. Check that profits grow with sales. Acquisitions and currency changes can inflate or hide real growth.' },
  revenueGrowthQoQ: { about: 'How much revenue grew compared with the previous quarter.', read: 'Higher is better. Quarterly figures are affected by seasons, such as holiday sales, so a drop may be normal. Use the year-over-year figure to judge the trend.' },
  epsGrowthYoY: { about: 'How much diluted earnings per share grew compared with the previous fiscal year.', read: 'Higher is better. Share buybacks can lift EPS without profit growth, and the percentage is unreliable when last year\'s EPS was near zero or negative.' },
  epsGrowthQoQ: { about: 'How much diluted earnings per share changed compared with the previous quarter.', read: 'Higher is better. It is volatile and seasonal, so treat a single quarter with caution and compare with the same quarter of earlier years where you can.' },
  netIncomeGrowthYoY: { about: 'How much net income grew compared with the previous fiscal year.', read: 'Higher is better. One-off gains, write-downs or tax changes can swing it, and the percentage is unreliable when last year\'s profit was near zero or negative.' },
  netIncomeGrowthQoQ: { about: 'How much net income changed compared with the previous quarter.', read: 'Higher is better. It is volatile and seasonal, so one quarter says little on its own. Look at the run of several quarters.' },
  ebitdaGrowthYoY: { about: 'How much EBITDA, an operating cash profit measure, grew compared with the previous fiscal year.', read: 'Higher is better. It ignores the effect of depreciation, interest and tax, so it shows growth in the core business. Acquisitions can inflate it.' },
  ebitdaGrowthQoQ: { about: 'How much EBITDA changed compared with the previous quarter.', read: 'Higher is better. Quarterly changes include seasonal effects, so compare with the year-over-year figure.' },
  operatingIncomeGrowthYoY: { about: 'How much operating income grew compared with the previous fiscal year.', read: 'Higher is better. Operating income growing faster than revenue means margins are improving. The percentage is unreliable when the earlier year was near zero or negative.' },
  grossProfitGrowthYoY: { about: 'How much gross profit grew compared with the previous fiscal year.', read: 'Higher is better. Growth in gross profit that matches or beats revenue growth shows the company is keeping its pricing power.' },
  freeCashFlowGrowthYoY: { about: 'How much free cash flow grew compared with the previous fiscal year.', read: 'Higher is better. Free cash flow is lumpy because capital spending varies by year, so one year of change can mislead. The percentage is unreliable when the earlier year was near zero or negative.' },
  freeCashFlowGrowthQoQ: { about: 'How much free cash flow changed compared with the previous quarter.', read: 'Higher is better. It is very volatile from quarter to quarter because of timing of payments and spending, so use it with caution.' },
  totalAssetsGrowthYoY: { about: 'How much total assets grew compared with the previous fiscal year end.', read: 'Higher is better in this dashboard and is scored against peers. Growing assets can mean the business is expanding, but assets bought with debt or at high prices do not guarantee profit. Compare with revenue growth.' },
  bookValueGrowthYoY: { about: 'How much common shareholders\' equity grew compared with the previous fiscal year.', read: 'Higher is better. Equity grows when profits are retained and shrinks with losses, dividends and buybacks, so a healthy dividend payer can show low growth.' },
  dividendGrowthYoY: { about: 'How much the cash paid out as dividends grew compared with the previous fiscal year.', read: 'Higher is better. Steady increases suggest confidence in future cash flow. It is not available for companies that pay no dividend, and a rise should be backed by earnings and free cash flow.' },
  averageRevenueGrowth3Year: { about: 'The average of the yearly revenue growth rates over the fiscal years available, up to three.', read: 'Higher is better. It smooths out a single unusual year. Because it is an arithmetic average, it can overstate growth when the yearly rates swing widely.' },
  averageEpsGrowth3Year: { about: 'The average of the yearly diluted EPS growth rates over the fiscal years available, up to three.', read: 'Higher is better. It smooths out a single year, but large swings from a low base can inflate the average.' },
  averageNetIncomeGrowth3Year: { about: 'The average of the yearly net income growth rates over the fiscal years available, up to three.', read: 'Higher is better. It smooths out a single year, but a rebound from a very low profit can inflate the average.' },
  revenueCAGR5Year: { about: 'The steady yearly growth rate that would take revenue from its first to its latest fiscal year available.', read: 'Higher is better. The name says 5 years, but Yahoo provides only four fiscal years, so this dashboard measures a 3-year span, shown in the row. It gives a fairer long-run rate than a single year.' },
  epsCAGR5Year: { about: 'The steady yearly growth rate of diluted EPS between the first and latest fiscal year available.', read: 'Higher is better. The span is about 3 years because only four fiscal years are available, despite the name. It cannot be computed if EPS at the start or end is zero or negative.' },
  operatingIncomeCAGR5Year: { about: 'The steady yearly growth rate of operating income between the first and latest fiscal year available.', read: 'Higher is better. The span is about 3 years because only four fiscal years are available, despite the name. It cannot be computed if the start or end value is zero or negative.' },
  assetGrowthRate: { about: 'How much total assets grew compared with the previous quarter.', read: 'Higher is better in this dashboard and is scored against peers. A quarter is a short period, so it mainly shows recent acquisitions, borrowing or cash changes. Compare it with the yearly figure.' },
  workingCapitalGrowth: { about: 'How much working capital (current assets minus current liabilities) grew compared with the previous fiscal year.', read: 'Higher is better in this dashboard and is scored against peers. More working capital gives a liquidity buffer, but too much can mean idle cash or slow stock. The percentage is unreliable when the earlier value was near zero or negative.' },
  shareholderEquityGrowth: { about: 'How much shareholders\' equity grew compared with the previous fiscal year.', read: 'Higher is better. It rises with retained profit and falls with losses, dividends and buybacks. Heavy buybacks can make it shrink even in a healthy company.' },
  // ---------------- Relative Value
  peRatioTTM: { about: 'The share price divided by the earnings per share of the last 12 months: what investors pay for each unit of profit.', read: 'Lower is better in this dashboard, since it means a cheaper price for the same earnings. A high P/E can reflect expected growth, and a very low one can reflect doubts about the business. It is not meaningful when earnings are negative, and it should be compared with peers and the sector.' },
  peRatioForward: { about: 'The share price divided by the earnings per share analysts expect for the next fiscal year.', read: 'Lower is better. It rests on analyst forecasts, which can be wrong or optimistic. A forward P/E well below the trailing P/E means earnings are expected to grow.' },
  peRatioNTM: { about: 'The share price divided by expected earnings per share over the next 12 months, blended from the current and next year estimates.', read: 'Lower is better. It depends on analyst estimates and a blend of two fiscal years, so treat it as approximate. Compare with peers.' },
  psRatioTTM: { about: 'Market value divided by revenue of the last 12 months.', read: 'Lower is better. It is useful when profits are small or negative, but it ignores margins, so a low P/S on a low-margin business is not necessarily cheap. Typical levels differ widely by industry.' },
  pbRatio: { about: 'The share price divided by book value (net assets) per share.', read: 'Lower is better. Below 1 means the market values the company at less than its accounting net assets. It suits banks and asset-heavy firms and is less useful for companies whose value is in brands or software.' },
  pcRatio: { about: 'The share price divided by operating cash flow per share.', read: 'Lower is better. Cash flow is harder to manipulate than earnings. It uses the latest fiscal year cash flow and the current share count, so it may lag recent changes.' },
  evToEbitda: { about: 'Enterprise value (market value plus debt minus cash) divided by EBITDA.', read: 'Lower is better; about 8 to 12 is common in many industries. It allows comparison across companies with different debt levels, but it ignores capital spending and is not suited to banks.' },
  evToRevenue: { about: 'Enterprise value divided by revenue.', read: 'Lower is better. It is useful for companies without profits, but it ignores margins. Typical levels differ widely by industry.' },
  evToFcf: { about: 'Enterprise value divided by the latest fiscal year free cash flow.', read: 'Lower is better. It is not available when free cash flow is zero or negative. A single year of unusually high or low free cash flow can distort it.' },
  evToInvestedCapital: { about: 'Enterprise value divided by the capital invested in the business.', read: 'Lower is better in this dashboard. A high value means the market pays a large premium over the capital used, which is justified only if returns on capital are also high, so read it with ROIC.' },
  pegRatio: { about: 'The trailing P/E divided by the expected growth rate of next year\'s earnings, in percent.', read: 'Lower is better; around 1 is often treated as fair value for the growth. It depends on analyst growth forecasts, and it is not available when the P/E or the growth rate is zero or negative.' },
  pegRatio5Year: { about: 'The P/E divided by the expected 5-year annual earnings growth rate, as published by Yahoo.', read: 'Lower is better; around 1 is often treated as fair. It relies on long-range analyst forecasts, which are uncertain. It can differ from the PEG above because the growth horizon is different.' },
  priceToTangibleBook: { about: 'Market value divided by tangible book value (net assets excluding goodwill and other intangibles).', read: 'Lower is better. It is a stricter version of price to book and is popular for banks. It is not meaningful when tangible book value is negative, which happens for companies built through acquisitions.' },
  priceToOperatingCashFlow: { about: 'Market value divided by operating cash flow of the last 12 months.', read: 'Lower is better. It ignores the capital spending needed to keep the business running, so compare it with price to free cash flow.' },
  priceToFreeCashFlow: { about: 'Market value divided by the latest fiscal year free cash flow.', read: 'Lower is better. It is not available when free cash flow is zero or negative. It is based on one fiscal year, so a lumpy year can distort it.' },
  evMultiple: { about: 'Enterprise value divided by EBITDA after subtracting interest expense.', read: 'Lower is better. This is the dashboard\'s own variation on EV/EBITDA, so do not compare it with figures published elsewhere. Compare it only with peers on this dashboard.' },
  dividendYield: { about: 'The yearly dividend as a percentage of the share price.', read: 'Higher is better in this dashboard. A very high yield can signal that the price has fallen because the dividend is at risk, so check the payout ratio and free cash flow. A company that pays no dividend shows no yield.' },
  dividendPayoutRatio: { about: 'The share of earnings paid out as dividends.', read: 'Lower is better in this dashboard, since a lower payout leaves room to keep the dividend. Above 100% means the dividend exceeds earnings. Mature utilities and real-estate trusts normally pay out more. It is not available when no dividend is paid.' },
  fcfYield: { about: 'Free cash flow of the latest fiscal year as a percentage of market value.', read: 'Higher is better. It is the inverse of price to free cash flow. A yield above the interest rate on safe bonds can be attractive, but a single strong year can overstate it.' },
  fcfYieldEnterprise: { about: 'Free cash flow of the latest fiscal year as a percentage of enterprise value.', read: 'Higher is better. It accounts for debt and cash, so it suits comparing companies with different borrowing. A single strong year can overstate it.' },
  roeBasedPe: { about: 'The P/E ratio adjusted to a standard 15% return on equity, so companies with different profitability can be compared.', read: 'Lower is better. A company that earns a higher return than 15% gets a lower adjusted P/E. It is this dashboard\'s own measure and is not available when P/E or ROE is zero or negative.' },
  roicBasedPe: { about: 'The P/E ratio adjusted to a standard 15% return on invested capital.', read: 'Lower is better. It works like the ROE-based version but uses return on invested capital, which is less affected by debt. It is this dashboard\'s own measure and is not available when P/E or ROIC is zero or negative.' },
  grahamNumber: { about: 'An estimate of fair value from the investor Benjamin Graham: the square root of 22.5 times earnings per share times book value per share.', read: 'Scored as the Graham number divided by the price, so higher is better: 100 means the price equals the estimate, and above 100 means the price is below it. It suits stable, profitable companies and works poorly for growth firms or those with little book value.' },
  relativePeVsSector: { about: 'The stock\'s P/E divided by the median P/E of the largest companies in the same sector and market.', read: 'Lower is better. Below 1 means cheaper than the sector, and above 1 means more expensive. A premium can be justified by faster growth. It depends on a short peer list, so a few unusual companies can move the median.' },
};

export const CATEGORY_INTRO = {
  'price-momentum': 'These metrics describe how the share price has moved: over days, months and the past year, against the market, and through trend and momentum indicators. They show what the market is doing now, not whether the business is sound. Short-term moves can reverse quickly, so read them together with the other categories.',
  profitability: 'These metrics show how much profit the company earns from its sales, assets and capital. This category also holds balance-sheet strength: debt and liquidity, meaning whether the company can pay its lenders and its short-term bills. Strong profits with heavy debt or thin liquidity are less safe than they look.',
  'cash-flow': 'These metrics follow the actual cash moving in and out: from operations, investing and financing, and how quickly the company collects and pays. Cash is harder to distort than accounting profit, so it shows whether reported profits are real. Spending and size-based figures differ a lot by industry, so compare with peers.',
  growth: 'These metrics measure how fast revenue, profit, cash flow and the balance sheet are growing, year over year, quarter over quarter and over several years. Steady growth across several measures is more reliable than a single strong figure. Quarterly figures are seasonal and noisy, and growth from a very low base can look larger than it is.',
  'relative-value': 'These metrics compare the price with what the company earns, owns or pays out: price multiples, yields and fair-value estimates. A lower multiple or a higher yield suggests a cheaper price, but cheap stocks can be cheap for a reason. Compare with peers and the sector, since typical levels differ by industry.'
};

for (const k of Object.keys(D)) Object.assign(D[k], T[k] || {});

export function getMetricDoc(key) {
  return D[key] || { f: 'See src/metrics.js', src: [] };
}

// Human-readable input list for the glossary: "Basic EPS (latest fiscal year)", ...
const WHEN = { A: 'latest fiscal year', A1: 'prior fiscal year', T: 'trailing 12 months', Q: 'latest quarter', Q1: 'prior quarter', S: 'Yahoo key statistics' };
export function describeInputs(inputs) {
  return (inputs || []).map((spec) => {
    const [kind, field] = spec.split(':');
    return `${LABELS[field] || field} (${WHEN[kind] || kind})`;
  });
}
export const SOURCE_NAMES = {
  P: 'Yahoo daily price history (5 years)', IDX: 'market index price history (^GSPC for US, TDEX.BK for SET)',
  IS: 'Yahoo income statement (4 fiscal years, 5 quarters)', BS: 'Yahoo balance sheet', CF: 'Yahoo cash flow statement',
  KS: 'Yahoo key statistics', AN: 'Yahoo analyst estimates', PEERS: 'Yahoo screener (largest companies in the sector)'
};

// ---- source pages a person can open to check the numbers
export function sourceLinks(symbol, srcKeys, indexSymbol) {
  const y = (p) => `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/${p}`;
  const thai = symbol.endsWith('.BK');
  const set = (p) => `https://www.set.or.th/en/market/product/stock/quote/${encodeURIComponent(symbol.replace(/\.BK$/, ''))}/${p}`;
  const L = {
    P: [['Yahoo price history', y('history/')], ...(thai ? [['SET historical trading', set('historical-trading')]] : [])],
    IDX: [[`Yahoo ${indexSymbol || 'index'} history`, `https://finance.yahoo.com/quote/${encodeURIComponent(indexSymbol || '^GSPC')}/history/`]],
    IS: [['Yahoo income statement', y('financials/')], ...(thai ? [['SET financial highlights', set('financial-statement/company-highlights')]] : [['SEC 10-K filings', `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(symbol)}&type=10-K`]])],
    BS: [['Yahoo balance sheet', y('balance-sheet/')], ...(thai ? [['SET financial highlights', set('financial-statement/company-highlights')]] : [])],
    CF: [['Yahoo cash flow', y('cash-flow/')]],
    KS: [['Yahoo statistics', y('key-statistics/')], ...(thai ? [['SET factsheet', set('factsheet')]] : [])],
    AN: [['Yahoo analyst estimates', y('analysis/')]],
    PEERS: [['Yahoo profile (sector)', y('profile/')]]
  };
  const seen = new Set();
  const out = [];
  for (const k of srcKeys || []) for (const [label, url] of L[k] || []) if (!seen.has(url)) { seen.add(url); out.push({ label, url }); }
  return out;
}

// ---- raw input values, picked with the same fiscal-year logic as computeMetrics
export function resolveInputs(full, inputs) {
  if (!inputs?.length) return [];
  const ts = full.timeseries || {};
  const datesOf = (p) => {
    for (const n of ['TotalRevenue', 'TotalAssets', 'NetIncome']) if (ts[n]?.[p]?.length) return ts[n][p].map((x) => x.date);
    return [];
  };
  const fyDates = datesOf('annual'), qDates = datesOf('quarterly');
  const finCur = full.financialCurrency || full.priceCurrency || '';
  const out = [];
  for (const spec of inputs) {
    const [kind, field] = spec.split(':');
    let value = null, when = '';
    if (kind === 'S') {
      const [mod, f] = field.split('.');
      const v = full.summary?.[mod]?.[f];
      value = typeof v?.raw === 'number' ? v.raw : null;
      when = 'Yahoo statistics';
    } else if (kind === 'T') {
      const t = ttm(ts, field);
      value = t.value;
      when = t.fellBackToFY ? 'latest fiscal year (fewer than 4 consecutive quarters)' : t.label;
    } else {
      const annual = kind.startsWith('A');
      const back = kind.endsWith('1') ? 1 : 0;
      const dates = annual ? fyDates : qDates;
      const d = dates[dates.length - 1 - back];
      const rows = ts[field]?.[annual ? 'annual' : 'quarterly'] || [];
      value = d ? rows.find((x) => x.date === d)?.value ?? null : null;
      when = d ? (annual ? `FY${d.slice(0, 4)}` : `quarter to ${d.slice(0, 7)}`) : '';
    }
    out.push({ label: LABELS[field] || field, when, value, currency: kind === 'S' ? '' : finCur });
  }
  return out;
}

