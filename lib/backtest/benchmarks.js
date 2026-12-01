// Benchmarks under the same Contribution_Plan as the strategy. Pure.
//
//  Buy_And_Hold_Benchmark: equal weight over the scored Universe only (not the Static_Sleeve), bought on the
//    first Execution_Date and on each later contribution date, never rebalanced; entry costs charged.
//  Index_Benchmark: the whole portfolio in the market index fund (^GSPC for US, TDEX.BK for TH).
// Cash that arrives before the first Execution_Date waits and is invested on it. Both curves cover the same
// dates as the strategy.
'use strict';
const { buildCalendar, alignTo, indexOnOrBefore } = require('./prices.js');
const { schedule, timeWeightedCurve, moneyWeightedReturn } = require('./contributions.js');
const { firstIndexOnOrAfter } = require('./rebalance.js');
const { flowFor } = require('./portfolio.js');

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const INDEX_SYMBOL = { US: '^GSPC', TH: 'TDEX.BK' };
const INDEX_NOTE_TH = 'TDEX.BK is a SET50 index fund used as a proxy for the Thai market.';

// Buy-and-hold over `symbols` (equal weight) from series. Returns { equityCurve, timeWeighted, contributions, moneyWeightedReturn, ... }
// or { omitted: reason } when the portfolio cannot be built.
//   args: { config, series: {SYM: series}, symbols, startDate, endDate, firstExecution, calendar? (the strategy's dates) }
function holdCurve({ config, series, symbols, startDate, endDate, firstExecution, calendar: given }) {
  const syms = (symbols || []).filter((s) => series[s]?.dates?.length);
  if (!syms.length) return { omitted: 'no price series' };
  const calendar = Array.isArray(given) && given.length ? given : buildCalendar(syms.map((s) => series[s]));
  const startIdx = firstIndexOnOrAfter(calendar, startDate);
  if (startIdx < 0) return { omitted: 'no price on or after the first date' };
  const px = {};
  for (const s of syms) px[s] = alignTo(series[s], calendar);
  const execIdx = firstIndexOnOrAfter(calendar, firstExecution || startDate);
  const endIdx = endDate ? indexOnOrBefore(calendar, endDate) : calendar.length - 1;
  const plan = schedule(config.contribution, calendar.slice(startIdx));
  const planByDate = new Map(plan.map((p) => [p.date, p]));
  const comm = config.costs.commissionBps / 10000, slip = config.costs.slippageBps / 10000;
  const shares = {}, last = {}, contributions = [], curve = [];
  let cash = 0, started = false;
  for (let i = startIdx; i <= endIdx && i < calendar.length; i++) {
    const date = calendar[i];
    for (const s of syms) if (finite(px[s][i])) last[s] = px[s][i];
    const value = () => syms.reduce((a, s) => a + (shares[s] || 0) * (last[s] || 0), 0);
    let flow = 0;
    const item = planByDate.get(date);
    if (item) {
      let f = flowFor(item, cash + value(), config.contribution);
      if (f < 0) f = -Math.min(-f, cash);
      if (f !== 0 && finite(f)) { cash += f; flow = f; contributions.push({ date, amount: f }); }
    }
    if (i >= execIdx && cash > 1e-9) {
      const ready = syms.filter((s) => finite(px[s][i]) && px[s][i] > 0);
      if (ready.length) {
        const part = cash / ready.length;
        for (const s of ready) shares[s] = (shares[s] || 0) + part / (px[s][i] * (1 + slip) * (1 + comm));
        cash = 0; started = true;
      }
    }
    curve.push({ date, equity: cash + value(), flow });
  }
  if (!started) return { omitted: 'nothing could be bought' };
  const final = curve[curve.length - 1];
  return {
    equityCurve: curve, timeWeighted: timeWeightedCurve(curve), contributions, finalEquity: final.equity,
    moneyWeightedReturn: moneyWeightedReturn(contributions, final.equity, final.date)
  };
}

function buyAndHold({ config, series, universe, startDate, endDate, firstExecution, calendar }) {
  return JSON.parse(JSON.stringify(holdCurve({ config, series, symbols: universe, startDate, endDate, firstExecution, calendar })));
}

// Index_Benchmark; omitted with a reason when the index has no price on the first or last date of the Run.
function indexBenchmark({ config, indexSeries, market, startDate, endDate, firstExecution, calendar }) {
  const symbol = INDEX_SYMBOL[market];
  if (!indexSeries?.dates?.length) return { symbol, omitted: 'the index has no price series' };
  const dates = indexSeries.dates;
  if (dates[0] > startDate) return { symbol, omitted: `the index has no price on the first date ${startDate}` };
  if (dates[dates.length - 1] < endDate) return { symbol, omitted: `the index has no price on the last date ${endDate}` };
  const r = holdCurve({ config, series: { [symbol]: indexSeries }, symbols: [symbol], startDate, endDate, firstExecution, calendar });
  const out = r.omitted ? { symbol, omitted: r.omitted } : { symbol, ...r };
  if (market === 'TH') out.note = INDEX_NOTE_TH;
  return JSON.parse(JSON.stringify(out));
}

module.exports = { INDEX_SYMBOL, INDEX_NOTE_TH, buyAndHold, indexBenchmark };
