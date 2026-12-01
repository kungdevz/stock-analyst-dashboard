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
  freeCashFlowMargin: { f: 'Free cash flow ÷ total revenue × 100', inputs: ['A:FreeCashFlow', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  operatingCashFlowMargin: { f: 'Operating cash flow ÷ total revenue × 100', inputs: ['A:OperatingCashFlow', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  qualityOfEarnings: { f: 'Operating cash flow ÷ net income (ratio; above 1 means profits are backed by cash)', inputs: ['A:OperatingCashFlow', 'A:NetIncome'], src: ['CF', 'IS'] },

  // ---------------- Cash Flow
  operatingCashFlow: { f: 'Net cash from operating activities (latest FY)', inputs: ['A:OperatingCashFlow'], src: ['CF'] },
  investingCashFlow: { f: 'Net cash from investing activities (negative = spending)', inputs: ['A:InvestingCashFlow'], src: ['CF'] },
  financingCashFlow: { f: 'Net cash from financing activities', inputs: ['A:FinancingCashFlow'], src: ['CF'] },
  freeCashFlow: { f: 'Operating cash flow + capital expenditure (capex is negative)', inputs: ['A:FreeCashFlow', 'A:OperatingCashFlow', 'A:CapitalExpenditure'], src: ['CF'] },
  fcfMargin: { f: 'Free cash flow ÷ total revenue × 100', inputs: ['A:FreeCashFlow', 'A:TotalRevenue'], src: ['CF', 'IS'] },
  ocfGrowthYoY: { f: '(Operating cash flow this FY − last FY) ÷ |last FY| × 100', inputs: ['A:OperatingCashFlow', 'A1:OperatingCashFlow'], src: ['CF'] },
  fcfGrowthYoY: { f: '(Free cash flow this FY − last FY) ÷ |last FY| × 100', inputs: ['A:FreeCashFlow', 'A1:FreeCashFlow'], src: ['CF'] },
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

