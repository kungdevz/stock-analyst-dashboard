// Contribution_Plan: how money enters the portfolio. Pure functions over dated cash flows.
//
// Plans (config.contribution = { plan, startingCapital, amount, every: {unit, n}, allowSell }):
//   lump  startingCapital invested at the first Execution_Date.
//   dca   `amount` contributed on the first date and then every period.
//   va    target equity path grows by `amount` each period (target_k = amount * (k + 1));
//         each period the portfolio moves toward it, topping up only unless allowSell.
// The cadence is independent of the Rebalance_Trigger. Each flow lands in cash.
'use strict';
const { stepDates } = require('./rebalance.js');

// Contribution dates: the first date, then every `every` of days/months.
function contributionDates(tradingDates, every) {
  return stepDates(tradingDates, { unit: every?.unit, every: every?.n }, 0);
}

// Dated cash flows known in advance: [{ date, amount }]. Value averaging flows depend on the
// portfolio value, so its schedule lists targets and the flow comes from valueAveragingFlow.
function schedule(plan, tradingDates) {
  const dates = contributionDates(tradingDates, plan.every);
  if (!dates.length) return [];
  if (plan.plan === 'lump') return plan.startingCapital > 0 ? [{ date: dates[0], amount: plan.startingCapital }] : [];
  if (plan.plan === 'dca') return dates.map((date) => ({ date, amount: plan.amount }));
  if (plan.plan === 'va') return dates.map((date, k) => ({ date, target: plan.amount * (k + 1) }));
  return [];
}

// Flow for one value-averaging period: target minus current equity. Top-up only unless allowSell.
function valueAveragingFlow(target, equity, allowSell = false) {
  const gap = target - equity;
  return allowSell ? gap : Math.max(0, gap);
}

// Time_Weighted_Return unit-value curve. series: [{ equity, flow }] where equity is the value at the
// close including that day's flow. Returns daily returns and a unit curve starting at 1, so deposits
// cannot mask a drawdown.
function timeWeightedCurve(series) {
  const returns = [];
  const unit = [1];
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1].equity;
    const r = prev > 0 ? (series[i].equity - (series[i].flow || 0)) / prev - 1 : 0;
    returns.push(r);
    unit.push(unit[i - 1] * (1 + r));
  }
  return { returns, unit };
}

const DAY_MS = 86400000;
const years = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY_MS / 365;

// Money_Weighted_Return: XIRR of dated flows, where contributions are negative (money out of the
// investor's pocket) and the final value is positive. Returns an annual rate, or null when no
// rate exists (no sign change). Bisection on the net present value.
function xirr(flows) {
  const f = (flows || []).filter((x) => Number.isFinite(x.amount) && x.amount !== 0);
  if (f.length < 2 || !f.some((x) => x.amount < 0) || !f.some((x) => x.amount > 0)) return null;
  const t0 = f.reduce((m, x) => (x.date < m ? x.date : m), f[0].date);
  const npv = (r) => f.reduce((s, x) => s + x.amount / Math.pow(1 + r, years(t0, x.date)), 0);
  let lo = -0.999999, hi = 1;
  while (npv(hi) > 0 && hi < 1e6) hi *= 2;
  let flo = npv(lo), fhi = npv(hi);
  if (!(Number.isFinite(flo) && Number.isFinite(fhi)) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (fm === 0) return mid;
    if (flo * fm < 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
    if (hi - lo < 1e-12) break;
  }
  return (lo + hi) / 2;
}

// XIRR for a run: contributions (positive amounts in) become negative flows, final value positive.
function moneyWeightedReturn(contributions, finalValue, finalDate) {
  const flows = contributions.filter((c) => c.amount !== 0).map((c) => ({ date: c.date, amount: -c.amount }));
  flows.push({ date: finalDate, amount: finalValue });
  return xirr(flows);
}

module.exports = { contributionDates, schedule, valueAveragingFlow, timeWeightedCurve, xirr, moneyWeightedReturn };
