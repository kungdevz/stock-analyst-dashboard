// Market of a symbol: Thai when it ends in .BK, United States when it has no exchange suffix,
// 'OTHER' for any other suffix, null for an empty symbol. Shared by the backtest and the Admin console.
function marketOf(symbol) {
  const s = String(symbol || '').trim().toUpperCase();
  if (!s) return null;
  if (/\.BK$/.test(s)) return 'TH';
  if (/\.[A-Z]{1,3}$/.test(s)) return 'OTHER';
  return 'US';
}

module.exports = { marketOf };
