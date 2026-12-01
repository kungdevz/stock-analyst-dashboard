// Portfolio simulation, day by day. Pure.
//
// Money: contributions land in cash on their own cadence. Decisions are made on Decision_Dates from that
// date's Point_In_Time_Score; trades happen only on the Execution_Date (calendar index + execution lag) at
// the close, with slippage against the trader and commission on the traded value. A symbol with no price on
// the Execution_Date is skipped with a reason. Fractional shares. Cash earns the Risk_Free_Rate.
'use strict';
const { buildCalendar, alignTo, executionDate } = require('./prices.js');
const { schedule, valueAveragingFlow, timeWeightedCurve, moneyWeightedReturn } = require('./contributions.js');
const { firstIndexOnOrAfter, createSignalGuard } = require('./rebalance.js');
const { select, weightsFor } = require('./strategy.js');
const { planTrades, trailingVol } = require('./sizing.js');

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const DAY_MS = 86400000;
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY_MS;

// Cash flow of one contribution item given the current equity (value averaging depends on it).
function flowFor(item, equity, contribution) {
  if (contribution.plan === 'va') return valueAveragingFlow(item.target, equity, !!contribution.allowSell);
  return item.amount;
}

// Costs: { commissionBps, slippageBps }.
function buyFill(close, costs) { return close * (1 + costs.slippageBps / 10000); }
function sellFill(close, costs) { return close * (1 - costs.slippageBps / 10000); }

function simulate({ config, series, scores, decisionDates, costScale = 1 }) {
  const st = config.strategy;
  const costs = { commissionBps: config.costs.commissionBps * costScale, slippageBps: config.costs.slippageBps * costScale };
  const comm = costs.commissionBps / 10000;
  const staticSleeve = st.staticSleeve || {};
  const symbols = Object.keys(series);
  const calendar = buildCalendar(Object.values(series));
  const startIdx = decisionDates && decisionDates.length ? firstIndexOnOrAfter(calendar, decisionDates[0]) : -1;
  const empty = { equityCurve: [], trades: [], contributions: [], allocationSeries: [], notes: [], skipped: [], decisions: [], turnoverPerYear: [] };
  if (startIdx < 0) return JSON.parse(JSON.stringify({ ...empty, finalEquity: null, reason: 'no Decision_Date on the price calendar' }));
  const px = {};
  for (const s of symbols) px[s] = alignTo(series[s], calendar);
  const decisionSet = new Set(decisionDates);
  const plan = schedule(config.contribution, calendar.slice(startIdx));
  const planByDate = new Map(plan.map((p) => [p.date, p]));
  const guard = st.rebalance?.type === 'signal' ? createSignalGuard({ minHoldingDays: st.minHoldingDays, cooldownDays: st.cooldownDays }) : null;

  let cash = 0;
  const shares = {}, last = {}, lots = {}, trades = [], notes = [], skipped = [], decisions = [], contributions = [], incomplete = [];
  const pending = new Map(); // execution calendar index -> { selection, decisionDate }
  const curve = [], alloc = [], tradedByYear = {};
  let paid = 0, prevDate = null, prevStocks = 0, prevStatic = 0, prevCash = 0;
  const pnl = { stocks: 0, staticSleeve: 0, cash: 0 };
  let totalContributed = 0;

  const valueOf = (group) => symbols.reduce((a, s) => a + (group(s) ? (shares[s] || 0) * (last[s] || 0) : 0), 0);
  const isStatic = (s) => s in staticSleeve;
  const stocksValue = () => valueOf((s) => !isStatic(s));
  const staticValue = () => valueOf((s) => isStatic(s));

  for (let i = startIdx; i < calendar.length; i++) {
    const date = calendar[i];
    for (const s of symbols) if (finite(px[s][i])) last[s] = px[s][i];
    if (prevDate !== null && cash > 0 && config.riskFree > 0) cash *= Math.pow(1 + config.riskFree, daysBetween(prevDate, date) / 365);
    let netIntoStocks = 0, netIntoStatic = 0, spentTotal = 0, receivedTotal = 0, flow = 0;

    // 1. contribution lands in cash
    const item = planByDate.get(date);
    if (item) {
      const equityBefore = cash + stocksValue() + staticValue();
      let f = flowFor(item, equityBefore, config.contribution);
      if (f < 0) f = -Math.min(-f, cash);
      if (f !== 0 && finite(f)) { cash += f; flow = f; contributions.push({ date, amount: f }); totalContributed += f; }
    }

    // 2. execute the orders decided `executionLag` trading days ago
    const order = pending.get(i);
    if (order) {
      const E = cash + stocksValue() + staticValue();
      const heldNow = Object.keys(shares).filter((s) => shares[s] > 1e-12);
      const vols = {};
      if (st.weighting.method === 'inverse-vol') for (const t of order.selection.targets) vols[t.symbol] = trailingVol(px[t.symbol] || [], i, st.weighting.volWindow);
      const w = weightsFor(order.selection, st, vols);
      w.notes.forEach((n) => notes.push({ date, note: n }));
      const target = { ...w.weights };
      for (const [s, sw] of Object.entries(staticSleeve)) if (sw > 0) target[s] = sw;
      const current = {};
      for (const s of heldNow) current[s] = E > 0 ? ((shares[s] * (last[s] || 0)) / E) : 0;
      const { deltas, notes: pn } = planTrades(current, target, { mode: st.rebalanceMode, band: st.noTradeBand, cashTarget: st.cash.target, deploymentCap: st.cash.deploymentCap });
      pn.forEach((n) => notes.push({ date, note: n }));
      const traded = (s, d) => {
        const price = px[s]?.[i];
        if (!finite(price) || price <= 0) { skipped.push({ date, symbol: s, reason: 'no price on the Execution_Date' }); return false; }
        const year = date.slice(0, 4);
        const stockSide = !isStatic(s);
        if (d < 0) {
          const full = target[s] === undefined || target[s] <= 1e-12;
          const sh = full ? shares[s] : Math.min(shares[s], (-d * E) / price);
          const proceeds = sh * sellFill(price, costs) * (1 - comm);
          const cost = sh * price - proceeds;
          shares[s] -= sh; if (full || shares[s] < 1e-12) shares[s] = 0;
          cash += proceeds; paid += cost; receivedTotal += proceeds;
          if (stockSide) netIntoStocks -= proceeds; else netIntoStatic -= proceeds;
          tradedByYear[year] = (tradedByYear[year] || 0) + sh * price;
          const lot = lots[s];
          if (lot) {
            lot.grossSell += sh * price; lot.costSell += cost; lot.exitPrice = sellFill(price, costs);
            if (shares[s] === 0) {
              const spent = lot.grossBuy + lot.costBuy;
              trades.push({ symbol: s, entryDate: lot.entryDate, entryPrice: lot.entryPrice, exitDate: date, exitPrice: lot.exitPrice,
                grossReturn: lot.grossSell / lot.grossBuy - 1, cost: lot.costBuy + lot.costSell, netReturn: (lot.grossSell - lot.costSell) / spent - 1 });
              delete lots[s];
            }
          }
        } else {
          const spend = Math.min(d * E, cash);
          if (!(spend > 1e-9)) return true;
          const sh = spend / (buyFill(price, costs) * (1 + comm));
          shares[s] = (shares[s] || 0) + sh;
          cash -= spend; paid += spend - sh * price; spentTotal += spend;
          if (stockSide) netIntoStocks += spend; else netIntoStatic += spend;
          tradedByYear[year] = (tradedByYear[year] || 0) + sh * price;
          if (stockSide) {
            const lot = lots[s] || (lots[s] = { entryDate: date, entryPrice: buyFill(price, costs), grossBuy: 0, costBuy: 0, grossSell: 0, costSell: 0, exitPrice: null });
            lot.grossBuy += sh * price; lot.costBuy += spend - sh * price;
          }
        }
        return true;
      };
      // sells first so their proceeds fund the buys
      const order2 = Object.keys(deltas).sort((a, b) => (deltas[a] < 0 ? 0 : 1) - (deltas[b] < 0 ? 0 : 1) || (a < b ? -1 : 1));
      for (const s of order2) traded(s, deltas[s]);
      decisions.push({ decisionDate: order.decisionDate, executionDate: date, buys: order.selection.buys, sells: order.selection.sells, keeps: order.selection.keeps });
    }

    // 3. decide (executes `executionLag` trading days later)
    if (decisionSet.has(date) && scores[date]) {
      const heldRule = Object.keys(shares).filter((s) => shares[s] > 1e-12 && !isStatic(s));
      const selection = select({ scores: scores[date], held: heldRule, config: st, date, guard, idx: i });
      selection.notes.forEach((n) => notes.push(n));
      selection.incomplete.forEach((n) => incomplete.push({ date, ...n }));
      const exec = executionDate(calendar, date, st.executionLag);
      if (exec) pending.set(calendar.indexOf(exec), { selection, decisionDate: date });
      else notes.push({ date, note: 'no Execution_Date: the price calendar ends first' });
    }

    // 4. mark to market
    const sv = stocksValue(), tv = staticValue();
    const equity = cash + sv + tv;
    curve.push({ date, equity, flow });
    alloc.push(equity > 0 ? { date, stocks: sv / equity, staticSleeve: tv / equity, cash: Math.max(0, 1 - sv / equity - tv / equity) } : { date, stocks: 0, staticSleeve: 0, cash: 1 });
    pnl.stocks += sv - prevStocks - netIntoStocks;
    pnl.staticSleeve += tv - prevStatic - netIntoStatic;
    pnl.cash += cash - prevCash - flow + spentTotal - receivedTotal;
    prevStocks = sv; prevStatic = tv; prevCash = cash; prevDate = date;
  }

  const lastDate = calendar[calendar.length - 1];
  const openTrades = Object.entries(lots).map(([s, lot]) => {
    const value = (shares[s] || 0) * (last[s] || 0);
    const spent = lot.grossBuy + lot.costBuy;
    return { symbol: s, entryDate: lot.entryDate, entryPrice: lot.entryPrice, exitDate: lastDate, exitPrice: last[s] ?? null,
      grossReturn: (lot.grossSell + value) / lot.grossBuy - 1, cost: lot.costBuy + lot.costSell, netReturn: (lot.grossSell - lot.costSell + value) / spent - 1,
      open: true, note: 'open at the end of the Run, marked at the last close' };
  });
  const finalEquity = curve[curve.length - 1].equity;
  const twr = timeWeightedCurve(curve);
  const byYear = {};
  for (const c of curve) { const y = c.date.slice(0, 4); (byYear[y] = byYear[y] || []).push(c.equity); }
  const turnoverPerYear = Object.keys(byYear).sort().map((y) => {
    const avg = byYear[y].reduce((a, b) => a + b, 0) / byYear[y].length;
    return { year: Number(y), turnover: avg > 0 ? (tradedByYear[y] || 0) / avg : 0 };
  });
  const firstFlow = contributions.find((c) => c.amount > 0);
  const sleeveContribution = totalContributed > 0
    ? { stocks: pnl.stocks / totalContributed, staticSleeve: pnl.staticSleeve / totalContributed, cash: pnl.cash / totalContributed, totalReturn: (finalEquity - totalContributed) / totalContributed }
    : { stocks: null, staticSleeve: null, cash: null, totalReturn: null };
  return JSON.parse(JSON.stringify({
    startDate: curve[0].date, endDate: lastDate, finalEquity,
    equityCurve: curve, timeWeighted: twr, contributions, totalContributed,
    moneyWeightedReturn: moneyWeightedReturn(contributions, finalEquity, lastDate),
    trades: [...trades, ...openTrades], allocationSeries: alloc, sleeveContribution,
    costs: { paid, paidPctOfStart: firstFlow ? paid / firstFlow.amount : null },
    turnoverPerYear, decisions, notes, skipped, incomplete,
    dividendsMissing: symbols.filter((s) => series[s]?.dividendsMissing)
  }));
}

// Final equity at zero cost, the configured cost and twice the configured cost (Requirement 7.4).
function costLadder(args) {
  const at = (k) => simulate({ ...args, costScale: k }).finalEquity;
  return { finalEquity0x: at(0), finalEquity1x: at(1), finalEquity2x: at(2) };
}

module.exports = { flowFor, simulate, costLadder };
