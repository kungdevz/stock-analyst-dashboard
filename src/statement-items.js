// The statement line items Yahoo is asked for, in the fixed order the capture uses (lib/api.js TS_TYPES).
// The Admin page's Stock panel shows one row per item in this order. test/admin-stock-check.mjs checks that this
// list equals TS_TYPES, so the two cannot drift apart.
export const STATEMENT_ITEMS = [
  // income statement
  'TotalRevenue', 'CostOfRevenue', 'GrossProfit', 'OperatingIncome', 'NetIncome', 'NetIncomeCommonStockholders',
  'EBITDA', 'EBIT', 'InterestExpense', 'BasicEPS', 'DilutedEPS', 'PretaxIncome', 'TaxProvision', 'TaxRateForCalcs',
  // balance sheet
  'TotalAssets', 'StockholdersEquity', 'CommonStockEquity', 'TotalDebt', 'CurrentAssets', 'CurrentLiabilities',
  'Inventory', 'AccountsReceivable', 'AccountsPayable', 'InvestedCapital', 'WorkingCapital', 'TangibleBookValue',
  'OrdinarySharesNumber',
  // cash flow
  'OperatingCashFlow', 'InvestingCashFlow', 'FinancingCashFlow', 'FreeCashFlow', 'CapitalExpenditure',
  'RepaymentOfDebt', 'CashDividendsPaid', 'IssuanceOfCapitalStock', 'RepurchaseOfCapitalStock', 'ChangesInCash',
  'CashAndCashEquivalents'
];
const ACRONYMS = new Set(['EBITDA', 'EBIT', 'EPS']);
// 'TotalRevenue' -> 'Total revenue', 'BasicEPS' -> 'Basic EPS', 'EBITDA' -> 'EBITDA'
export function itemLabel(key) {
  const k = String(key);
  if (ACRONYMS.has(k)) return k;
  const words = k.replace(/EPS$/, ' EPS').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().split(/\s+/);
  return words.map((w, i) => (w === 'EPS' ? w : i === 0 ? w : w.toLowerCase())).join(' ');
}
