// Backtest page: settings form, result view and saved runs. Reads everything from /api/backtest/*
// (Express only, behind the sign-in guard). The page computes nothing: every figure comes from the saved result.
// Before a run, the form is checked in the browser (src/backtest-validate.js) and the data is checked by
// POST /api/backtest/check (readiness); the server stays the final authority (Requirement 29).
import { checkForm, SETTING_FIELD, marketOf } from './backtest-validate.js';
import { HELP, GUIDE_HTML } from './backtest-help.js';
import { TEMPLATES } from './backtest-templates.js';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const GAP = '—';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const pct = (v) => (isNum(v) ? `${(v * 100).toFixed(2)}%` : GAP);
const dec = (v, d = 2) => (isNum(v) ? v.toFixed(d) : GAP);
const money = (v) => (isNum(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : GAP);
const price = (v) => (isNum(v) ? v.toFixed(2) : GAP);
const text = (v) => (v === null || v === undefined || v === '' ? GAP : String(v));
// A missing value is a visible gap, never a zero.
const cell = (v, fmt) => (isNum(v) ? `<td>${esc(fmt(v))}</td>` : `<td class="gap" data-gap="true">${GAP}</td>`);
const textCell = (v) => (v === null || v === undefined || v === '' ? `<td class="gap" data-gap="true">${GAP}</td>` : `<td>${esc(v)}</td>`);

// ---- API ----
async function api(method, path, body) {
  try {
    const r = await fetch(`api/backtest${path}`, {
      method, credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    try { data = await r.json(); } catch { /* empty body */ }
    return { status: r.status, ok: r.ok, data: data || {} };
  } catch (e) {
    return { status: 0, ok: false, data: { error: `Could not reach the server: ${e.message}` } };
  }
}

// ---- error and sign-in views ----
let retryAction = null;
function clearProblems() {
  $('bt-signin').classList.add('hidden');
  $('bt-error').classList.add('hidden');
  retryAction = null;
}
// Returns true when the response was a failure that has been shown.
function showFailure(res, retry) {
  if (res.ok) return false;
  clearProblems();
  if (res.status === 401) {
    $('bt-signin').classList.remove('hidden');
    $('bt-content').classList.add('hidden');
    return true;
  }
  $('bt-error-message').textContent = res.data?.error || `Request failed (${res.status})`;
  const list = $('bt-error-list');
  list.innerHTML = (res.data?.errors || []).map((e) => `<li>${esc(e.setting ? `${e.setting}: ` : '')}${esc(e.message || e)}</li>`).join('');
  retryAction = retry;
  $('bt-error').classList.remove('hidden');
  return true;
}

// ---- rule builder ----
let FIELD_OPTIONS = '<option value="health">Overall health score</option>';
const OPS = ['>=', '>', '<=', '<', '==', 'between'];
let KNOWN; // catalog keys for the browser checks; undefined when the catalog did not load (the server still checks)
async function loadFieldOptions() {
  const sleeves = '<option value="sleeve:value">Value sleeve score</option><option value="sleeve:quality">Quality sleeve score</option><option value="sleeve:momentum">Momentum sleeve score</option>';
  let html = `<optgroup label="Scores"><option value="health">Overall health score</option>${sleeves}</optgroup>`;
  html += '<optgroup label="Event check"><option value="event:move1d">1-day unusual move (× normal move)</option><option value="event:move5d">5-day unusual move (× normal move)</option><option value="event:excess5d">5-day move vs market (%)</option><option value="event:volumeSpike">Volume spike (× 30-day average)</option></optgroup>';
  try {
    const cat = await (await fetch('data/metrics-catalog.json')).json();
    KNOWN = { categoryIds: new Set(cat.categories.map((c) => c.id)), metricKeys: new Set(cat.categories.flatMap((c) => c.metrics.map((m) => m.key))) };
    html += `<optgroup label="Category scores">${cat.categories.map((c) => `<option value="category:${esc(c.id)}">${esc(c.name)} (category score)</option>`).join('')}</optgroup>`;
    html += `<optgroup label="Metric scores (1 to 5)">${cat.categories.flatMap((c) => c.metrics.map((m) => `<option value="score:${esc(m.key)}">${esc(m.name)} (score)</option>`)).join('')}</optgroup>`;
    html += `<optgroup label="Metric values">${cat.categories.flatMap((c) => c.metrics.map((m) => `<option value="value:${esc(m.key)}">${esc(m.name)} (value)</option>`)).join('')}</optgroup>`;
  } catch { /* the catalog is optional; health and sleeve fields still work */ }
  FIELD_OPTIONS = html;
}
function termEl(t = { field: 'health', op: '>=', value: 3.5 }) {
  const el = document.createElement('div');
  el.className = 'rule-term';
  el.innerHTML = `<select class="rule-field" aria-label="Field">${FIELD_OPTIONS}</select>
    <select class="rule-op" aria-label="Operator">${OPS.map((o) => `<option value="${o}">${o}</option>`).join('')}</select>
    <input type="number" class="rule-v1" step="any" aria-label="Threshold">
    <input type="number" class="rule-v2" step="any" aria-label="Upper threshold">
    <button type="button" class="btn-secondary bt-small rule-remove">Remove</button>`;
  el.querySelector('.rule-field').value = t.field;
  el.querySelector('.rule-op').value = t.op;
  const between = t.op === 'between' && Array.isArray(t.value);
  el.querySelector('.rule-v1').value = between ? t.value[0] : t.value;
  if (between) el.querySelector('.rule-v2').value = t.value[1];
  const sync = () => el.querySelector('.rule-v2').classList.toggle('hidden', el.querySelector('.rule-op').value !== 'between');
  el.querySelector('.rule-op').addEventListener('change', sync);
  sync();
  return el;
}
// level 1 is the root; the engine allows at most 3 levels of groups
function groupEl(level, mode = 'all', n = 2) {
  const el = document.createElement('div');
  el.className = 'rule-group';
  el.dataset.level = String(level);
  el.innerHTML = `<div class="rule-head">
      <select class="rule-mode" aria-label="Combine"><option value="all">All of</option><option value="any">Any of</option><option value="atLeast">At least N of</option></select>
      <input type="number" class="rule-n" min="1" step="1" value="${n}" aria-label="N">
      <button type="button" class="btn-secondary bt-small rule-add-term">Add term</button>
      ${level < 3 ? '<button type="button" class="btn-secondary bt-small rule-add-group">Add group</button>' : ''}
      ${level > 1 ? '<button type="button" class="btn-secondary bt-small rule-remove">Remove group</button>' : ''}
    </div><div class="rule-children"></div>`;
  el.querySelector('.rule-mode').value = mode;
  const sync = () => el.querySelector('.rule-n').classList.toggle('hidden', el.querySelector('.rule-mode').value !== 'atLeast');
  el.querySelector('.rule-mode').addEventListener('change', sync);
  sync();
  return el;
}
// Builds any Signal_Rule (a term, or all/any/atLeast-of groups) into the builder.
function ruleChildren(rule) { return rule.all || rule.any || rule.of || []; }
function ruleMode(rule) { return rule.all ? 'all' : rule.any ? 'any' : 'atLeast'; }
function fillGroup(groupNode, items, level) {
  const kids = groupNode.querySelector(':scope > .rule-children');
  for (const r of items) {
    if ('field' in r || 'op' in r) kids.append(termEl(r));
    else {
      const g = groupEl(level + 1, ruleMode(r), r.atLeast ?? 2);
      fillGroup(g, ruleChildren(r), level + 1);
      kids.append(g);
    }
  }
}
function mountRule(container, rule) {
  container.innerHTML = '';
  const isTerm = 'field' in rule || 'op' in rule;
  const root = isTerm ? groupEl(1) : groupEl(1, ruleMode(rule), rule.atLeast ?? 2);
  fillGroup(root, isTerm ? [rule] : ruleChildren(rule), 1);
  container.append(root);
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const group = b.closest('.rule-group');
  if (b.classList.contains('rule-add-term') && group) group.querySelector(':scope > .rule-children').append(termEl());
  else if (b.classList.contains('rule-add-group') && group) {
    const g = groupEl(Number(group.dataset.level) + 1);
    g.querySelector('.rule-children').append(termEl());
    group.querySelector(':scope > .rule-children').append(g);
  } else if (b.classList.contains('rule-remove')) (b.closest('.rule-term') || b.closest('.rule-group'))?.remove();
});
const numOrNull = (v) => (v === '' ? null : Number(v));
function readTerm(el) {
  const op = el.querySelector('.rule-op').value;
  const v1 = numOrNull(el.querySelector('.rule-v1').value);
  return { field: el.querySelector('.rule-field').value, op, value: op === 'between' ? [v1, numOrNull(el.querySelector('.rule-v2').value)] : v1 };
}
function readGroup(el) {
  const items = [...el.querySelector(':scope > .rule-children').children].map((c) => (c.classList.contains('rule-term') ? readTerm(c) : readGroup(c)));
  const mode = el.querySelector('.rule-mode').value;
  if (mode === 'atLeast') return { atLeast: Number(el.querySelector('.rule-n').value), of: items };
  return { [mode]: items };
}
function readRule(container) {
  const root = container.querySelector('.rule-group');
  const rule = readGroup(root);
  // A lone term under "all of" is the plain term (the engine default has this shape)
  return rule.all && rule.all.length === 1 && !rule.all[0].all && !rule.all[0].any && !rule.all[0].of ? rule.all[0] : rule;
}

// ---- static sleeve editor ----
function sleeveRow(sym = '', w = '') {
  const el = document.createElement('div');
  el.className = 'sleeve-row';
  el.innerHTML = `<input type="text" class="sleeve-sym" placeholder="Symbol" aria-label="Sleeve symbol" value="${esc(sym)}">
    <input type="number" class="sleeve-w" min="0" max="1" step="any" placeholder="Weight 0 to 1" aria-label="Sleeve weight" value="${esc(w)}">
    <button type="button" class="btn-secondary bt-small sleeve-remove">Remove</button>`;
  return el;
}

// ---- form <-> Run_Config ----
const val = (id) => $(id).value.trim();
const num = (id) => (val(id) === '' ? undefined : Number(val(id)));
const symbols = (s) => s.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
function fixedWeights() {
  const out = {};
  for (const part of val('f-fixed').split(/[,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const [sym, w] = part.split('=').map((x) => x.trim());
    out[sym.toUpperCase()] = w === undefined || w === '' ? null : Number(w);
  }
  return out;
}
function buildConfig() {
  const sleeve = {};
  for (const row of $('sleeve-rows').children) {
    const sym = row.querySelector('.sleeve-sym').value.trim().toUpperCase();
    if (sym) sleeve[sym] = row.querySelector('.sleeve-w').value === '' ? null : Number(row.querySelector('.sleeve-w').value);
  }
  const trigger = val('f-trigger') === 'signal' ? { type: 'signal' } : { type: 'periodic', unit: val('f-unit'), every: num('f-every') };
  const weighting = { method: val('f-weighting'), fixed: val('f-weighting') === 'fixed' ? fixedWeights() : {}, volWindow: num('f-volwin') };
  const strategy = {
    entry: readRule($('rule-entry')), exit: readRule($('rule-exit')), rebalance: trigger,
    noTradeBand: num('f-band'), maxPositions: num('f-maxpos'), maxWeight: num('f-maxw'), executionLag: num('f-lag'),
    minHoldingDays: num('f-minhold'), cooldownDays: num('f-cooldown'), weighting,
    cash: { target: num('f-cash'), deploymentCap: num('f-cap') }, staticSleeve: sleeve
  };
  if (val('f-mode')) strategy.rebalanceMode = val('f-mode');
  const cfg = {
    market: val('f-market'), strategy,
    costs: { commissionBps: num('f-comm'), slippageBps: num('f-slip') },
    split: { outOfSampleShare: num('f-oos') },
    minScoreCoverage: num('f-cov'),
    contribution: { plan: val('f-plan'), startingCapital: num('f-capital'), amount: num('f-amount'), every: { unit: val('f-cunit'), n: num('f-cn') }, allowSell: $('f-allowsell').checked },
    riskFree: num('f-rf'), walkForward: $('f-wf').checked, seed: num('f-seed'), horizonDays: num('f-horizon'), groups: num('f-groups')
  };
  const universe = symbols(val('f-universe'));
  if (universe.length) cfg.universe = universe;
  if (val('f-from')) cfg.from = val('f-from');
  if (val('f-to')) cfg.to = val('f-to');
  if ($('f-signal').checked) cfg.signalOnly = true;
  return cfg;
}
function syncForm() {
  const periodic = val('f-trigger') === 'periodic';
  document.querySelectorAll('.bt-periodic').forEach((e) => e.classList.toggle('hidden', !periodic));
  const w = val('f-weighting');
  document.querySelectorAll('.bt-fixed').forEach((e) => e.classList.toggle('hidden', w !== 'fixed'));
  document.querySelectorAll('.bt-vol').forEach((e) => e.classList.toggle('hidden', w !== 'inverse-vol'));
  const plan = val('f-plan');
  document.querySelectorAll('.bt-contrib').forEach((e) => e.classList.toggle('hidden', plan === 'lump'));
  document.querySelectorAll('.bt-va').forEach((e) => e.classList.toggle('hidden', plan !== 'va'));
}

// ---- result view ----
let charts = [];
function destroyCharts() { charts.forEach((c) => c.destroy()); charts = []; }
const FIGURES = [
  ['Total return (time-weighted)', 'timeWeightedReturn', pct], ['Money-weighted return (XIRR)', 'moneyWeightedReturn', pct],
  ['Annual return (CAGR)', 'annualReturn', pct], ['Annual volatility', 'annualVol', pct], ['Max drawdown', 'maxDrawdown', pct],
  ['Sharpe', 'sharpe', dec], ['Sortino', 'sortino', dec], ['Calmar', 'calmar', dec],
  ['Beta vs index', 'beta', dec], ['Alpha vs index (annual)', 'alpha', pct], ['Tracking error', 'trackingError', pct], ['Information ratio', 'informationRatio', dec],
  ['Trades (completed)', 'trades', (v) => String(v)], ['Open trades', 'openTrades', (v) => String(v)], ['Hit rate', 'hitRate', pct],
  ['Average net return per trade', 'avgNetReturn', pct], ['Average holding (days)', 'avgHoldingDays', (v) => dec(v, 0)],
  ['Final equity', 'finalEquity', money], ['Excess vs buy-and-hold', 'exReturnVsBuyHold', pct], ['Excess vs index', 'exReturnVsIndex', pct]
];
function segmentHtml(label, seg, key) {
  if (!seg || seg.empty) return `<div class="bt-segment" data-segment="${key}"><h3>${esc(label)}</h3><p class="health-note">n/a${seg?.reason ? ` (${esc(seg.reason)})` : ''}</p></div>`;
  const rows = FIGURES.map(([name, k, fmt]) => `<tr data-figure="${k}"><td>${esc(name)}</td>${cell(seg[k], fmt)}</tr>`).join('');
  const c = seg.confidenceInterval;
  const ci = c && isNum(c.low) && isNum(c.high) ? `${pct(c.low)} to ${pct(c.high)} (${Math.round((c.level ?? 0.95) * 100)}%, ${c.periods} periods)`
    : seg.confidenceIntervalReason ? `n/a (${seg.confidenceIntervalReason})` : GAP;
  return `<div class="bt-segment" data-segment="${key}"><h3>${esc(label)}</h3><table class="bt-figs bt-fig-size"><tbody>${rows}
    <tr><td>Confidence interval (mean period return)</td><td${ci === GAP ? ' class="gap" data-gap="true"' : ''}>${esc(ci)}</td></tr></tbody></table></div>`;
}
const VERDICT_LABELS = { ok: 'OK', 'low-confidence': 'Low confidence: illustrative, not evidence', refused: 'Refused: not enough data for a result' };
function verdictLabel(level) { return VERDICT_LABELS[level] || text(level); }
const SKIPPED_TEXT = {
  'universe too small for a cross-section': 'it compares groups of stocks, so it needs at least 5 stocks; this run has fewer.',
  'no Decision_Date with a usable score': 'no rebalance date had a score for enough stocks.'
};
function skippedText(s) { return SKIPPED_TEXT[s] || text(s); }
function listHtml(items) { return `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`; }
function coverageHtml(cov) {
  if (!cov) return '';
  const w = cov.window || {};
  const rows = (cov.perSymbol || []).map((s) => `<tr><td>${esc(s.symbol)}</td>${textCell(s.priceFrom)}${textCell(s.priceTo)}${cell(s.fy, String)}${cell(s.quarters, String)}${textCell(s.firstUsable)}${textCell(s.lastUsable)}${cell(s.usableCount, String)}${textCell(s.excludedReason)}</tr>`).join('');
  const scored = cov.usableDecisionDates ?? 0;
  const windowText = w.firstDate ? `Rebalance dates with at least ${esc(text(w.minSymbols))} scored ${w.minSymbols === 1 ? 'stock' : 'stocks'}: ${esc(text(w.firstDate))} to ${esc(text(w.lastDate))}.` : 'No rebalance date had enough scored stocks.';
  return `<section class="health-card" id="bt-coverage"><h2 class="health-card-title">Data used</h2>
    <p class="bt-fig-size">Rebalance dates scored: ${esc(text(scored))}. ${windowText}</p>
    <p class="health-note">A rebalance date counts when the stock has enough financial data for a score on that date and a price on the next trading day.</p>
    ${cov.warmup ? `<p class="health-note">Price warm-up: the first ${esc(text(cov.warmup.excludedTradingDays))} trading days are used to start the price indicators, so scoring can start on ${esc(text(cov.warmup.firstEligibleDate))}.</p>` : ''}
    <div class="history-table-wrap"><table class="history-table"><thead><tr><th>Stock</th><th>Prices from</th><th>Prices to</th><th>Fiscal years saved</th><th>Quarters saved</th><th>First scored date</th><th>Last scored date</th><th>Dates scored</th><th>Why not scored</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
}
function signalHtml(sig) {
  if (!sig || sig.skipped) return `<section class="health-card" id="bt-signal"><h2 class="health-card-title">Signal summary</h2><p class="bt-fig-size">Signal summary not available: ${esc(skippedText(sig?.skipped))}</p></section>`;
  const s = sig.summary || {};
  const sleeves = Object.entries(s.sleeves || {}).map(([n, ic]) => `<tr><td>${esc(n)} average IC</td>${cell(ic, (v) => dec(v, 3))}</tr>`).join('');
  const comps = (sig.components || []).map((c) => `<tr><td>${esc(c.name)}</td>${cell(c.averageIC, (v) => dec(v, 3))}${cell(c.signalHitRate, pct)}${cell(c.topMinusBottom, pct)}</tr>`).join('');
  return `<section class="health-card" id="bt-signal"><h2 class="health-card-title">Signal summary</h2>
    <p class="health-note">Does a higher score go with a higher later return? Average IC is the rank correlation between score and the next ${esc(text(sig.horizonDays))} trading days' return, from -1 to 1; above 0 means higher-scored stocks did better. Top minus bottom is the return of the highest-score group minus the lowest. Signal hit rate is the share of dates on which the top group beat the bottom group.</p>
    <table class="bt-figs bt-fig-size"><tbody><tr><td>Average IC</td>${cell(s.averageIC, (v) => dec(v, 3))}</tr>
    <tr><td>Top minus bottom spread</td>${cell(s.topMinusBottom, pct)}</tr><tr><td>Signal hit rate</td>${cell(s.signalHitRate, pct)}</tr>${sleeves}</tbody></table>
    ${sig.note ? `<p class="health-note">${esc(sig.note)}</p>` : ''}
    <details><summary>By component</summary><table class="history-table"><thead><tr><th>Component</th><th>Average IC</th><th>Hit rate</th><th>Top minus bottom</th></tr></thead><tbody>${comps}</tbody></table></details></section>`;
}
function tradesHtml(trades) {
  const MAX = 500;
  const rows = trades.slice(0, MAX).map((t) => `<tr><td>${esc(t.symbol)}</td>${textCell(t.entryDate)}${cell(t.entryPrice, price)}${textCell(t.exitDate)}${cell(t.exitPrice, price)}${cell(t.grossReturn, pct)}${cell(t.cost, pct)}${cell(t.netReturn, pct)}${textCell(t.open ? `open${t.note ? `: ${t.note}` : ''}` : t.note)}</tr>`).join('');
  return `<section class="health-card" id="bt-trades"><h2 class="health-card-title">Trades (${trades.length})</h2>
    <div class="history-table-wrap"><table class="history-table"><thead><tr><th>Symbol</th><th>Entry</th><th>Entry price</th><th>Exit</th><th>Exit price</th><th>Gross</th><th>Cost</th><th>Net</th><th>Note</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${trades.length > MAX ? `<p class="health-note">Showing the first ${MAX} of ${trades.length} trades.</p>` : ''}</section>`;
}
function strategyHtml(st) {
  const seg = st.segments || {};
  const bm = st.benchmarks || {};
  const bmRow = (label, b) => (b?.all && !b.all.empty ? `<tr><td>${esc(label)}</td>${cell(b.all.timeWeightedReturn, pct)}${cell(b.all.maxDrawdown, pct)}</tr>` : `<tr><td>${esc(label)}</td><td class="gap" data-gap="true">${GAP}</td><td class="gap" data-gap="true">${GAP}</td></tr>`);
  const c = st.costs;
  const sc = st.sleeveContribution || {};
  return `<section class="health-card" id="bt-figures"><h2 class="health-card-title">Figures</h2>
    <div class="bt-segments" id="bt-sides">${segmentHtml('In-sample', seg.inSample, 'inSample')}${segmentHtml('Out-of-sample', seg.outOfSample, 'outOfSample')}</div>
    <div class="bt-segments">${segmentHtml('Whole run', seg.all, 'all')}
      <div class="bt-segment"><h3>Benchmarks (whole run)</h3><table class="bt-figs bt-fig-size"><thead><tr><td></td><td>Total return</td><td>Max drawdown</td></tr></thead><tbody>
        ${bmRow('Buy-and-hold', bm.buyHold)}${bmRow(`Index${bm.index?.symbol ? ` (${bm.index.symbol})` : ''}`, bm.index)}</tbody></table>
        ${bm.index?.omitted ? `<p class="health-note">Index benchmark omitted: ${esc(bm.index.omitted)}</p>` : ''}
        ${c ? `<p class="health-note">Costs paid: ${esc(money(c.paid))} (${esc(pct(c.paidPctOfStart))} of start). Final equity at 0x / 1x / 2x costs: ${esc(money(c.finalEquity0x))} / ${esc(money(c.finalEquity1x))} / ${esc(money(c.finalEquity2x))}.</p>` : ''}
        ${st.walkForward ? `<p class="health-note">${st.walkForward.refused ? `Walk-forward refused: ${esc(st.walkForward.refused)}` : `Walk-forward stitched test return: ${esc(pct(st.walkForward.stitchedReturn))}`}</p>` : ''}
      </div></div></section>
    <section class="health-card" id="bt-equity"><h2 class="health-card-title">Equity curve: strategy, buy-and-hold, index</h2>
      <div class="history-chart-container"><canvas id="bt-equity-chart"></canvas></div>
      ${st.equityCurves?.index ? '' : `<p class="health-note">Index benchmark omitted${bm.index?.omitted ? `: ${esc(bm.index.omitted)}` : ''}.</p>`}</section>
    <section class="health-card" id="bt-allocation"><h2 class="health-card-title">Allocation over time</h2>
      <div class="history-chart-container"><canvas id="bt-alloc-chart"></canvas></div>
      <table class="bt-figs bt-fig-size" id="bt-sleeves"><thead><tr><td>Sleeve contribution to total return</td><td>Share of contributions</td></tr></thead><tbody>
        <tr><td>Stocks</td>${cell(sc.stocks, pct)}</tr><tr><td>Static sleeve</td>${cell(sc.staticSleeve, pct)}</tr><tr><td>Cash</td>${cell(sc.cash, pct)}</tr>
        <tr><td>Total</td>${cell(sc.totalReturn, pct)}</tr></tbody></table></section>
    ${tradesHtml(st.trades || [])}`;
}
function drawCharts(st) {
  const Chart = window.Chart;
  if (!Chart) { for (const id of ['bt-equity-chart', 'bt-alloc-chart']) { const c = $(id); if (c) c.parentElement.innerHTML = '<p class="health-note">The chart library did not load.</p>'; } return; }
  const curves = st.equityCurves || {};
  const series = [['Strategy', curves.strategy, '#22c55e'], ['Buy-and-hold', curves.buyHold, '#60a5fa'], ['Index', curves.index, '#eab308']].filter((s) => Array.isArray(s[1]));
  const dates = [...new Set(series.flatMap((s) => s[1].map((r) => r.date)))].sort();
  const lineOf = (rows) => { const m = new Map(rows.map((r) => [r.date, r.equity])); return dates.map((d) => (m.has(d) && isNum(m.get(d)) ? m.get(d) : null)); };
  const axes = { x: { ticks: { color: '#94a3b8', maxTicksLimit: 10 } }, y: { ticks: { color: '#94a3b8' } } };
  const legend = { labels: { color: '#e2e8f0' } };
  charts.push(new Chart($('bt-equity-chart').getContext('2d'), {
    type: 'line',
    data: { labels: dates, datasets: series.map(([label, rows, color]) => ({ label, data: lineOf(rows), borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, spanGaps: false })) },
    options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend }, scales: axes }
  }));
  const alloc = Array.isArray(st.allocationSeries) ? st.allocationSeries : [];
  const pick = (k) => alloc.map((r) => (isNum(r[k]) ? r[k] * 100 : null));
  const areas = [['Stocks', 'stocks', '#22c55e'], ['Static sleeve', 'staticSleeve', '#60a5fa'], ['Cash', 'cash', '#94a3b8']];
  charts.push(new Chart($('bt-alloc-chart').getContext('2d'), {
    type: 'line',
    data: { labels: alloc.map((r) => r.date), datasets: areas.map(([label, k, color]) => ({ label, data: pick(k), borderColor: color, backgroundColor: `${color}99`, fill: true, pointRadius: 0, borderWidth: 1, spanGaps: false })) },
    options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend }, scales: { x: axes.x, y: { stacked: true, min: 0, max: 100, ticks: { color: '#94a3b8', callback: (v) => `${v}%` } } } }
  }));
}
// Catalog_Version of today's metric catalog, taken from GET /runs (and the check answer); null until known.
let currentCatalogVersion = null;
const CATALOG_NOTE = 'Scored with an earlier metric catalog; not comparable with runs scored today.';
function resultHtml(r) {
  const v = r.verdict || {};
  const refused = v.level === 'refused';
  const signalMode = r.mode === 'signal';
  const parts = [];
  parts.push(`<div id="bt-disclaimer" class="bt-disclaimer bt-fig-size" role="note"><strong>Disclaimer.</strong> ${esc(r.disclaimer || '')}${(r.notes || []).length ? listHtml(r.notes) : ''}</div>`);
  parts.push(`<section class="health-card" id="bt-verdict"><h2 class="health-card-title">Verdict</h2>
    <p class="bt-fig-size"><span class="bt-verdict ${esc(v.level)}" data-level="${esc(v.level)}">${esc(verdictLabel(v.level))}</span>${refused ? ' No performance figure is shown.' : ''}</p>
    ${(v.reasons || []).length ? `<ul>${v.reasons.map((x) => `<li data-reason="${esc(x.name)}">${esc(x.message || `${x.name}: ${text(x.value)} (limit ${text(x.limit)})`)}</li>`).join('')}</ul>` : ''}
    ${v.hint ? `<p class="bt-hint" id="bt-hint"><strong>What to do:</strong> ${esc(v.hint)}</p>` : ''}
    ${!r.catalogVersion || (currentCatalogVersion && r.catalogVersion !== currentCatalogVersion) ? `<p class="bt-hint" id="bt-catalog-note" role="note">${esc(CATALOG_NOTE)}</p>` : ''}
    <p class="health-note">Run ${esc(text(r.runId))}${r.createdAt ? `, saved ${esc(r.createdAt)}` : ''}${signalMode ? ', signal-only run' : ''}.</p></section>`);
  parts.push(coverageHtml(r.coverage));
  if (!refused) {
    parts.push(signalHtml(r.signal));
    if (r.strategy && !signalMode) parts.push(strategyHtml(r.strategy));
    else parts.push('<p class="health-note" id="bt-signal-only-note">Signal-only run: no strategy figures, equity curve or trades were produced.</p>');
  } else {
    // Requirement 11.2: a refused run carries no return or benchmark-comparison figure. The signal summary is
    // built from forward returns and group-minus-benchmark returns, so it is withheld too; say so.
    parts.push('<p class="health-note" id="bt-signal-withheld">Signal summary withheld: a refused run shows no return or benchmark-comparison figure, and the signal summary is built from forward returns.</p>');
  }
  parts.push(`<section class="health-card" id="bt-nonpit"><h2 class="health-card-title">Not point-in-time</h2>${listHtml(r.nonPointInTime || [])}</section>`);
  parts.push(`<section class="health-card" id="bt-trials"><h2 class="health-card-title">Trial count</h2><p class="bt-fig-size">Trial_Count: ${esc(text(r.trialCount ?? 1))}</p></section>`);
  return parts.join('');
}
function renderResult(r) {
  destroyCharts();
  const el = $('bt-result');
  el.innerHTML = resultHtml(r);
  el.classList.remove('hidden');
  if (r.verdict?.level !== 'refused' && r.strategy && r.mode !== 'signal') drawCharts(r.strategy);
  el.scrollIntoView?.({ block: 'start' });
}

// ---- saved runs ----
function renderSaved(runs) {
  const table = $('bt-saved');
  $('bt-saved-empty').classList.toggle('hidden', runs.length > 0);
  if (!runs.length) { table.innerHTML = ''; return; }
  const rows = runs.map((r) => {
    const refused = r.verdict?.level === 'refused';
    const total = refused || r.mode === 'signal' ? null : r.headline?.totalReturn;
    return `<tr data-run-id="${esc(r.runId)}"><td>${esc(text(r.createdAt))}</td><td>${esc(text(r.mode))}</td><td>${esc(text(r.market))}</td><td>${esc(text(r.universeSize))}</td>
      <td>${esc(text(r.dateRange?.from))} to ${esc(text(r.dateRange?.to))}</td><td data-level="${esc(text(r.verdict?.level))}">${esc(verdictLabel(r.verdict?.level))}</td>${cell(total, pct)}
      <td class="bt-saved-actions"><button type="button" class="btn-secondary bt-small run-open">Open</button><button type="button" class="btn-secondary bt-small run-delete">Delete</button></td></tr>`;
  }).join('');
  table.innerHTML = `<thead><tr><th>Saved</th><th>Mode</th><th>Market</th><th>Symbols</th><th>Range</th><th>Verdict</th><th>Total return</th><th></th></tr></thead><tbody>${rows}</tbody>`;
}
async function loadSaved() {
  const res = await api('GET', '/runs');
  if (showFailure(res, loadSaved)) return false;
  if (res.data.catalogVersion) currentCatalogVersion = res.data.catalogVersion;
  renderSaved(res.data.runs || []);
  return true;
}
async function openRun(id) {
  const res = await api('GET', `/runs/${encodeURIComponent(id)}`);
  if (showFailure(res, () => openRun(id))) return;
  clearProblems();
  renderResult(res.data);
}
async function deleteRun(id) {
  if (!window.confirm('Delete this saved run?')) return;
  const res = await api('DELETE', `/runs/${encodeURIComponent(id)}`);
  if (showFailure(res, () => deleteRun(id))) return;
  clearProblems();
  await loadSaved();
}
// ---- help text: a hint under each setting, an ⓘ toggle for more, and the guide ----
function renderHelp() {
  $('bt-guide-body').innerHTML = GUIDE_HTML;
  for (const box of document.querySelectorAll('.bt-field[data-field]')) {
    const id = box.dataset.field;
    const h = HELP[id];
    if (!h) continue;
    const hint = document.createElement('p');
    hint.className = 'bt-help-line';
    hint.id = `hint-${id}`;
    hint.innerHTML = `<span>${esc(h.hint)}</span> <button type="button" class="bt-info" aria-expanded="false" aria-controls="more-${id}" aria-label="More about this setting">ⓘ</button>`;
    const more = document.createElement('p');
    more.className = 'bt-help-more hidden';
    more.id = `more-${id}`;
    more.textContent = h.more;
    const err = document.createElement('p');
    err.className = 'bt-field-error hidden';
    err.id = `err-${id}`;
    if (box.tagName === 'FIELDSET') { box.querySelector('legend').after(hint, more); box.append(err); } else box.append(hint, more, err);
    const input = $(id);
    if (input && /^(INPUT|SELECT)$/.test(input.tagName)) input.setAttribute('aria-describedby', `hint-${id} err-${id}`);
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('button.bt-info');
  if (!b) return;
  const more = $(b.getAttribute('aria-controls'));
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  more.classList.toggle('hidden', !open);
});

// ---- inline errors: marked next to the setting, Run is blocked until they are fixed ----
let validated = false; // after the first failed check, the form is re-checked on every edit
function clearFieldErrors() {
  document.querySelectorAll('.bt-field-error').forEach((e) => { e.textContent = ''; e.classList.add('hidden'); });
  document.querySelectorAll('#bt-form [aria-invalid="true"]').forEach((e) => e.removeAttribute('aria-invalid'));
  document.querySelectorAll('#bt-form .bt-invalid').forEach((e) => e.classList.remove('bt-invalid'));
  $('bt-form-errors').textContent = '';
}
// The builder element of a rule problem. path [] is the rule itself: its lone term, or the top group.
function ruleNodeAt(container, path) {
  const root = container.querySelector('.rule-group');
  if (!root) return null;
  const kids = root.querySelector(':scope > .rule-children').children;
  if (!path || !path.length) return kids.length === 1 && kids[0].classList.contains('rule-term') ? kids[0] : root;
  let node = root;
  for (const i of path) node = node?.querySelector(':scope > .rule-children')?.children[i];
  return node || root;
}
function focusTarget(p) {
  if (p.field === 'rule-entry' || p.field === 'rule-exit') {
    const n = ruleNodeAt($(p.field), p.path);
    return n?.classList.contains('rule-term') ? n.querySelector('.rule-v1') : n?.querySelector('select, input');
  }
  if (p.field === 'sleeve-rows') return $('sleeve-rows').querySelector('input') || $('sleeve-add');
  return $(p.field);
}
// focus: true when Run or Check was pressed (focus the first bad field, open Advanced if needed); false while typing
function showFieldErrors(problems, { focus = true } = {}) {
  clearFieldErrors();
  if (!problems.length) return;
  const byField = new Map();
  for (const p of problems) { if (!byField.has(p.field)) byField.set(p.field, []); byField.get(p.field).push(p); }
  const hiddenMessages = [];
  for (const [field, list] of byField) {
    const err = $(`err-${field}`);
    const box = err?.closest('.bt-field');
    if (box && box.closest('.hidden')) hiddenMessages.push(...list.map((p) => p.message)); // a setting the current choices hide
    if (err) { err.innerHTML = list.map((p) => esc(p.message)).join('<br>'); err.classList.remove('hidden'); }
    const target = $(field);
    if (target && /^(INPUT|SELECT)$/.test(target.tagName)) target.setAttribute('aria-invalid', 'true');
    for (const p of list) {
      if (!p.path) continue;
      const n = ruleNodeAt($(field), p.path);
      if (!n) continue;
      n.classList.add('bt-invalid');
      if (n.classList.contains('rule-term')) n.querySelectorAll('input:not(.hidden), select').forEach((x) => x.setAttribute('aria-invalid', 'true'));
    }
  }
  const n = byField.size;
  $('bt-form-errors').textContent = `${n === 1 ? '1 setting needs' : `${n} settings need`} fixing (marked in red).${hiddenMessages.length ? ` ${hiddenMessages.join(' ')}` : ''}`;
  if (!focus) return;
  if (problems.some((p) => $(p.field)?.closest('#bt-advanced'))) $('bt-advanced').open = true;
  focusTarget(problems[0])?.focus();
}
// A 400 from the server: errors go next to their setting; anything unmapped goes to the error panel.
function showServerErrors(res, retry) {
  if (res.status !== 400 || !Array.isArray(res.data?.errors) || !res.data.errors.length) return showFailure(res, retry);
  const mapped = [], unmapped = [];
  for (const e of res.data.errors) {
    const field = SETTING_FIELD[e.setting];
    if (field && $(`err-${field}`)) mapped.push({ field, message: e.message || String(e) });
    else unmapped.push(e);
  }
  clearProblems();
  validated = true;
  showFieldErrors(mapped);
  if (unmapped.length) showFailure({ ...res, data: { ...res.data, errors: unmapped } }, retry);
  return true;
}
function checkedConfig() {
  const cfg = buildConfig();
  const problems = checkForm(cfg, KNOWN);
  if (problems.length) { validated = true; showFieldErrors(problems); return null; }
  clearFieldErrors();
  return cfg;
}

// ---- templates, "Custom (edited)" and the Advanced badge ----
const DEFAULT_ENTRY = { field: 'health', op: '>=', value: 3.5 };
const DEFAULT_EXIT = { field: 'health', op: '<', value: 3.0 };
let INITIAL = {};
let ADVANCED_IDS = [];
let applying = false;
const fieldValue = (el) => (el.type === 'checkbox' ? el.checked : el.value);
function snapshotForm() {
  const s = {};
  for (const el of $('bt-form').querySelectorAll('input[id^="f-"], select[id^="f-"]')) s[el.id] = fieldValue(el);
  return s;
}
function renderTemplates() {
  $('f-template').innerHTML = TEMPLATES.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('') + '<option value="edited" hidden>Custom (edited)</option>';
  $('f-template').value = 'custom';
  $('bt-template-desc').textContent = TEMPLATES[0].description;
}
function resetForm() {
  for (const [id, v] of Object.entries(INITIAL)) { if (id === 'f-template') continue; const el = $(id); if (el.type === 'checkbox') el.checked = v; else el.value = v; }
  mountRule($('rule-entry'), DEFAULT_ENTRY);
  mountRule($('rule-exit'), DEFAULT_EXIT);
  $('sleeve-rows').innerHTML = '';
}
function applyConfig(c) {
  const s = c.strategy || {};
  if (s.entry) mountRule($('rule-entry'), s.entry);
  if (s.exit) mountRule($('rule-exit'), s.exit);
  if (s.rebalance) {
    $('f-trigger').value = s.rebalance.type;
    if (s.rebalance.type === 'periodic') { $('f-unit').value = s.rebalance.unit; $('f-every').value = String(s.rebalance.every); }
  }
  if (s.weighting?.method) $('f-weighting').value = s.weighting.method;
  const k = c.contribution;
  if (k) {
    if (k.plan) $('f-plan').value = k.plan;
    if (k.startingCapital != null) $('f-capital').value = String(k.startingCapital);
    if (k.amount != null) $('f-amount').value = String(k.amount);
    if (k.every) { $('f-cunit').value = k.every.unit; $('f-cn').value = String(k.every.n); }
  }
  syncForm();
}
async function applyTemplate(id) {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) return;
  applying = true;
  try {
    resetForm();
    applyConfig(t.config);
    $('f-template').value = id;
    $('bt-template-desc').textContent = t.description;
    $('bt-watchlist-note').textContent = '';
    if (t.useWatchlist) await useWatchlist();
  } finally { applying = false; }
  refreshAfterEdit();
}
function markEdited() {
  if (applying || $('f-template').value === 'edited') return;
  $('f-template').value = 'edited';
  $('bt-template-desc').textContent = 'You changed some settings. Choose a template again to start over from it.';
}
function syncAdvancedBadge() {
  const changed = ADVANCED_IDS.some((id) => fieldValue($(id)) !== INITIAL[id]) || $('sleeve-rows').children.length > 0;
  $('bt-adv-changed').classList.toggle('hidden', !changed);
}
function refreshAfterEdit() {
  syncAdvancedBadge();
  if (validated) {
    const problems = checkForm(buildConfig(), KNOWN);
    if (problems.length) showFieldErrors(problems, { focus: false }); else clearFieldErrors();
  }
}
async function useWatchlist() {
  const note = $('bt-watchlist-note');
  note.textContent = 'Loading your watchlist…';
  let r;
  try { r = await fetch('api/me', { credentials: 'same-origin' }); } catch (e) { note.textContent = `Could not reach the server: ${e.message}`; return; }
  if (r.status === 401) { showFailure({ status: 401, ok: false, data: {} }); return; }
  if (!r.ok) { note.textContent = 'Your watchlist could not be loaded. Type the stocks instead.'; return; }
  const me = await r.json().catch(() => ({}));
  const market = $('f-market').value;
  const all = Array.isArray(me.watchlist) ? me.watchlist : [];
  const list = all.filter((s) => marketOf(s) === market);
  if (!list.length) {
    note.textContent = all.length
      ? `Your watchlist has no ${market === 'TH' ? 'Thai' : 'US'} stocks. Change the market, or star more stocks on the dashboard.`
      : 'Your watchlist is empty. Star stocks on the dashboard first, then run npm run capture to save their statements.';
    return;
  }
  $('f-universe').value = list.join(', ');
  const left = all.length - list.length;
  note.textContent = `${list.length} stock${list.length > 1 ? 's' : ''} from your watchlist${left ? ` (${left} from the other market left out)` : ''}.`;
}

// ---- readiness check: what data is saved and what the run would give, before a run ----
const READINESS_LABELS = {
  ready: 'Ready: the saved data looks enough for a result.',
  thin: 'Thin data: the run would be marked Low confidence.',
  blocked: 'Not enough data: this run would be refused.'
};
function readinessHtml(body) {
  const r = body.readiness || {};
  const per = body.coverage?.perSymbol || [];
  const rows = per.map((s) => `<tr><td>${esc(s.symbol)}</td>${textCell(s.priceFrom)}${textCell(s.priceTo)}<td>${esc(s.fy)}</td><td>${esc(s.quarters)}</td><td>${esc(s.usableCount)}</td>${textCell(s.excludedReason)}</tr>`).join('');
  return `<h2 class="health-card-title">Data check</h2>
    <p><span class="bt-readiness-level ${esc(r.level)}" id="bt-readiness-level" data-level="${esc(r.level)}">${esc(READINESS_LABELS[r.level] || text(r.level))}</span></p>
    ${r.reasons?.length ? `<ul id="bt-readiness-reasons">${r.reasons.map((x) => `<li>${esc(x.message)}</li>`).join('')}</ul>` : ''}
    ${r.hint ? `<p class="bt-hint" id="bt-readiness-hint">What to do: ${esc(r.hint)}</p>` : ''}
    <p class="health-note">Rebalance dates that can be scored: ${esc(body.coverage?.usableDecisionDates ?? 0)}. The number of trades is only known after a run. This check saves nothing and is not counted as a trial.</p>
    ${r.level === 'thin' ? '<p><button type="button" id="bt-run-anyway" class="btn-primary">Run anyway</button></p>' : ''}
    ${per.length ? `<div class="history-table-wrap"><table class="history-table" id="bt-readiness-table"><thead><tr><th>Stock</th><th>Prices from</th><th>Prices to</th><th>Fiscal years saved</th><th>Quarters saved</th><th>Dates scored</th><th>Why not scored</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}`;
}
function setBusy(on, status = '') {
  $('bt-run').disabled = on;
  $('bt-check').disabled = on;
  $('bt-status').textContent = status;
}
// autoRun: Run pressed (a ready check starts the run); otherwise "Check data" (never runs).
async function checkData(cfg, { autoRun }) {
  setBusy(true, 'Checking your data…');
  let res;
  try { res = await api('POST', '/check', cfg); } finally { setBusy(false); }
  if (!res.ok) { showServerErrors(res, () => checkData(cfg, { autoRun })); return; }
  clearProblems();
  if (res.data.catalogVersion) currentCatalogVersion = res.data.catalogVersion;
  const level = res.data.readiness?.level;
  const panel = $('bt-readiness');
  panel.innerHTML = readinessHtml(res.data);
  panel.dataset.level = level || '';
  panel.classList.remove('hidden');
  if (level === 'thin') $('bt-run-anyway').addEventListener('click', () => startRun(cfg));
  if (autoRun && level === 'ready') await startRun(cfg);
}
async function startRun(config) {
  setBusy(true, 'Running…');
  try {
    const res = await api('POST', '/runs', config);
    if (!res.ok) { showServerErrors(res, () => startRun(config)); return; }
    clearProblems();
    const listed = await loadSaved();
    await openRun(res.data.runId);
    // openRun clears the error panel, which would hide a failed list refresh: try the list once more so a
    // failure is shown again with its Retry button.
    if (!listed) await loadSaved();
  } finally {
    setBusy(false);
  }
}

// ---- wiring ----
$('bt-saved').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  const id = b?.closest('tr')?.dataset.runId;
  if (!id) return;
  if (b.classList.contains('run-open')) openRun(id);
  else if (b.classList.contains('run-delete')) deleteRun(id);
});
$('sleeve-add').addEventListener('click', () => $('sleeve-rows').append(sleeveRow()));
$('sleeve-rows').addEventListener('click', (e) => { if (e.target.closest('.sleeve-remove')) e.target.closest('.sleeve-row').remove(); });
$('bt-retry').addEventListener('click', () => { const fn = retryAction; if (fn) { clearProblems(); fn(); } });
for (const id of ['f-trigger', 'f-weighting', 'f-plan']) $(id).addEventListener('change', syncForm);
$('f-template').addEventListener('change', () => { if ($('f-template').value !== 'edited') applyTemplate($('f-template').value); });
const onEdit = (e) => {
  if (applying || e.target.id === 'f-template' || e.target.id === 'f-signal') return;
  markEdited();
  refreshAfterEdit();
};
$('bt-form').addEventListener('input', onEdit);
$('bt-form').addEventListener('change', onEdit);
// Builder buttons change the form without an input event; re-check once the click has been handled
$('bt-form').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b && /\b(rule-add-term|rule-add-group|rule-remove|sleeve-add|sleeve-remove)\b/.test(b.className)) { markEdited(); setTimeout(refreshAfterEdit, 0); }
});
$('bt-use-watchlist').addEventListener('click', async () => { markEdited(); await useWatchlist(); refreshAfterEdit(); });
$('bt-check').addEventListener('click', () => { clearProblems(); const cfg = checkedConfig(); if (cfg) checkData(cfg, { autoRun: false }); });
$('bt-form').addEventListener('submit', (e) => { e.preventDefault(); clearProblems(); const cfg = checkedConfig(); if (cfg) checkData(cfg, { autoRun: true }); });

renderHelp();
renderTemplates();
await loadFieldOptions();
mountRule($('rule-entry'), DEFAULT_ENTRY);
mountRule($('rule-exit'), DEFAULT_EXIT);
syncForm();
INITIAL = snapshotForm();
ADVANCED_IDS = [...$('bt-advanced').querySelectorAll('input[id^="f-"], select[id^="f-"]')].map((e) => e.id);
syncAdvancedBadge();
await loadSaved();
