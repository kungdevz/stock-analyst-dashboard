// Backtest page in Chrome (Requirement 16): run flow, signal-only view, refused hides the figures and chart,
// gaps are not zeros, 401 view, Retry, saved-run open and delete, rule builder, no page errors.
// Needs DynamoDB Local, the AWS Emulator (signed-in session, test/lib/session.mjs) and Chrome.
// Starts its own `node server.js` on a spare port (never 3000) with throwaway backtest and cache tables, so the
// user's saved runs are not touched. Runs are seeded from the offline engine fixtures; the browser's POST /runs is
// answered by the test (no Yahoo call), everything else (list, open, delete, 401) goes to the real server.
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import { dataFor, baseConfig } from './backtest-fixtures.mjs';
import { sessionCookie } from './lib/session.mjs';
const require = createRequire(import.meta.url);
const { createStore } = require('../lib/store.js');
const { runBacktest } = require('../lib/backtest/index.js');
const { validate, withDefaults } = require('../lib/backtest/config.js');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const endpoint = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const PORT = Number(process.env.PORT) || 3100 + Math.floor(Math.random() * 800);
const BASE = `http://localhost:${PORT}`; // always the test server started below, never the dev server on 3000
const suffix = crypto.randomBytes(3).toString('hex');
const tables = { cache: `bt-ui-${suffix}-cache`, backtests: `bt-ui-${suffix}-backtests` };
const quiet = { log() {}, error() {}, info() {}, warn() {} };
let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PATH = '/api/backtest/runs';

// ---- seed four runs from the offline fixtures
const store = createStore({ endpoint, tables, logger: quiet });
const good = runBacktest({ ...baseConfig(8), seed: 5 }, dataFor(8));
// signalRun is the deliberately old run: saved before Catalog_Version existed, so it has no catalogVersion
const signalRun = (() => { const r = structuredClone(good); delete r.strategy; r.mode = 'signal'; delete r.catalogVersion; return r; })();
const refusedRun = runBacktest({ ...baseConfig(3), to: '2018-09-01' }, dataFor(3));
const NULLED = [10, 11, 12, 13];
const gapRun = (() => {
  const r = structuredClone(good);
  for (const i of NULLED) { r.strategy.equityCurves.strategy[i].equity = null; r.strategy.allocationSeries[i].stocks = null; }
  r.strategy.segments.all.sharpe = null;
  r.strategy.segments.inSample.maxDrawdown = null;
  r.strategy.trades[0].exitPrice = null;
  return r;
})();
let server;
let browser;
let seeded = false;
try {
  assert.equal(good.verdict.level !== 'refused', true, 'fixture run must not be refused');
  assert.equal(refusedRun.verdict.level, 'refused', 'fixture run must be refused');
  await store.ensureTables();
  const ids = {};
  {
    for (const [name, r] of [['good', good], ['signal', signalRun], ['refused', refusedRun], ['gap', gapRun]]) ids[name] = (await store.backtests.put(r)).runId;
    seeded = true;
    server = spawn(process.execPath, ['server.js'], {
      env: { ...process.env, PORT: String(PORT), CACHE_TABLE: tables.cache, BACKTESTS_TABLE: tables.backtests, NODE_NO_WARNINGS: '1' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let log = '';
    server.stdout.on('data', (d) => { log += d; });
    server.stderr.on('data', (d) => { log += d; });
    for (let i = 0; i < 150 && !log.includes('running on'); i++) await sleep(100);
    ok(log.includes('running on'), `the test server started on a spare port (${PORT}, not 3000)`);
  }

  const cookie = await sessionCookie(BASE);
  const host = new URL(BASE).hostname;
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const errors = [];
  const watch = (p) => {
    p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  };
  const page = await browser.newPage();
  watch(page);
  await page.setCookie({ name: 'sd_session', value: cookie, domain: host, path: '/api', httpOnly: true, sameSite: 'Lax' });
  await page.setViewport({ width: 1400, height: 1000 });
  // The test answers POST /runs; every other request goes to the real server
  const posts = [];
  let postMode = () => ({ status: 200, body: { runId: ids.good, verdict: good.verdict } });
  // The readiness check (POST /check) is answered by the test too; "ready" unless a check sets another answer
  const checks = [];
  const READY = { status: 200, body: { readiness: { level: 'ready', reasons: [] }, coverage: { usableDecisionDates: 14, perSymbol: [] } } };
  let checkMode = () => READY;
  let meMode = null; // when set, GET /api/me is answered by the test (the watchlist)
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const p = new URL(req.url()).pathname;
    const answer = (a) => req.respond({ status: a.status, contentType: 'application/json', body: JSON.stringify(a.body) });
    if (req.method() === 'POST' && p === PATH) {
      posts.push(JSON.parse(req.postData() || 'null'));
      return answer(postMode(posts.length));
    }
    if (req.method() === 'POST' && p === '/api/backtest/check') {
      checks.push(JSON.parse(req.postData() || 'null'));
      return answer(checkMode(checks.length));
    }
    if (req.method() === 'GET' && p === '/api/me' && meMode) return answer(meMode());
    req.continue();
  });
  const dialogs = [];
  let dialogAnswer = true;
  page.on('dialog', async (d) => { dialogs.push(d.message()); if (dialogAnswer) await d.accept(); else await d.dismiss(); });
  const visible = (sel) => page.$eval(sel, (el) => !el.classList.contains('hidden') && el.offsetParent !== null).catch(() => false);
  const exists = async (sel) => (await page.$(sel)) !== null;
  const textOf = (sel) => page.$eval(sel, (el) => el.textContent.trim());
  const waitResult = (id) => page.waitForFunction((rid) => document.querySelector('#bt-verdict .health-note')?.textContent.includes(rid), { timeout: 15000 }, id);
  // Waits for the n-th POST /runs and for the page to be idle again (a shown result may already carry the same runId)
  const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(50); } };
  const idle = () => page.waitForFunction(() => !document.getElementById('bt-run').disabled && !document.getElementById('bt-check').disabled, { timeout: 15000 });
  const ranTo = async (n) => { await until(() => posts.length >= n); await idle(); };
  const openSaved = async (id) => { await page.click(`tr[data-run-id="${id}"] .run-open`); await waitResult(id); };

  // ---- the dashboard header links to the page, and the server serves it
  const dash = await browser.newPage();
  watch(dash);
  await dash.setCookie({ name: 'sd_session', value: cookie, domain: host, path: '/api', httpOnly: true, sameSite: 'Lax' });
  await dash.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  ok(await dash.$eval('#backtest-link', (a) => a.getAttribute('href') === 'backtest.html' && /Backtest/.test(a.textContent)), 'the dashboard header has a "Backtest" link to backtest.html');
  await dash.close();

  await page.goto(`${BASE}/backtest.html`, { waitUntil: 'networkidle0' });
  ok(await visible('#bt-form'), 'the page shows the settings form when signed in');
  await page.waitForSelector('#bt-saved tbody tr');

  // ---- form defaults and the rule builder
  const form = await page.evaluate(() => ({
    market: document.getElementById('f-market').value, trigger: document.getElementById('f-trigger').value,
    entryTerms: document.querySelectorAll('#rule-entry .rule-term').length, exitTerms: document.querySelectorAll('#rule-exit .rule-term').length,
    entry: [document.querySelector('#rule-entry .rule-field').value, document.querySelector('#rule-entry .rule-op').value, document.querySelector('#rule-entry .rule-v1').value],
    exit: [document.querySelector('#rule-exit .rule-field').value, document.querySelector('#rule-exit .rule-op').value, document.querySelector('#rule-exit .rule-v1').value],
    controls: ['f-trigger', 'f-mode', 'f-weighting', 'f-cash', 'f-cap', 'f-plan', 'sleeve-add', 'f-signal', 'bt-run'].every((id) => !!document.getElementById(id)),
    fieldCount: document.querySelectorAll('#rule-entry .rule-field option').length
  }));
  ok(form.market === 'US' && form.trigger === 'periodic' && form.entryTerms === 1 && form.exitTerms === 1, 'the form starts with the spec defaults (US, periodic, one entry term, one exit term)');
  ok(form.entry.join(' ') === 'health >= 3.5' && form.exit.join(' ') === 'health < 3', 'the default rules are health >= 3.5 (entry) and health < 3 (exit)');
  ok(form.controls && form.fieldCount > 100, `the form has the trigger, mode, weighting, cash, plan, sleeve and signal-only controls; the field list has ${form.fieldCount} entries from the catalog`);

  // ---- layout and help (Requirement 29): Basic visible, Advanced collapsed, hints, ⓘ toggles, guide
  const layout = await page.evaluate(() => ({
    advOpen: document.getElementById('bt-advanced').open, guideOpen: document.getElementById('bt-guide').open,
    badge: document.getElementById('bt-adv-changed').classList.contains('hidden'),
    hints: document.querySelectorAll('.bt-help-line').length, infos: document.querySelectorAll('button.bt-info[aria-expanded="false"]').length,
    advIds: ['f-band', 'f-comm', 'f-oos', 'f-seed', 'f-weighting', 'f-cash', 'sleeve-add', 'f-wf'].every((id) => document.getElementById(id).closest('#bt-advanced')),
    basicIds: ['f-market', 'f-universe', 'f-from', 'f-to', 'rule-entry', 'rule-exit', 'f-trigger', 'f-every', 'f-plan', 'f-capital'].every((id) => !document.getElementById(id).closest('#bt-advanced')),
    described: document.getElementById('f-universe').getAttribute('aria-describedby'),
    template: document.getElementById('f-template').value, templates: document.querySelectorAll('#f-template option:not([hidden])').length
  }));
  ok(layout.advOpen === false && layout.badge, 'Advanced settings are collapsed on load and show no "changed" badge');
  ok(layout.advIds && layout.basicIds, 'expert settings are inside Advanced; stocks, dates, rules, schedule and money plan are in the basic part');
  ok(layout.hints >= 35 && layout.infos === layout.hints, `every setting has a hint and an ⓘ toggle (${layout.hints})`);
  ok(layout.described === 'hint-f-universe err-f-universe', 'an input is described by its hint and its error line');
  ok(layout.template === 'custom' && layout.templates === 5, 'the template picker offers five templates and starts on Custom');
  ok(!(await visible('#more-f-universe')), 'the longer explanation starts hidden');
  await page.click('#hint-f-universe .bt-info');
  ok(await visible('#more-f-universe') && (await page.$eval('#hint-f-universe .bt-info', (b) => b.getAttribute('aria-expanded'))) === 'true', 'ⓘ opens the longer explanation and sets aria-expanded');
  await page.focus('#hint-f-universe .bt-info');
  await page.keyboard.press('Enter');
  ok(!(await visible('#more-f-universe')), 'ⓘ works from the keyboard and closes the explanation again');
  await page.click('#bt-guide > summary');
  ok(await page.$eval('#bt-guide', (d) => d.open) && /npm run capture/.test(await textOf('#bt-guide-body')), 'the "How a backtest works" guide opens and explains the data it needs');
  await page.click('#bt-guide > summary');

  // ---- run flow with the untouched form: the body is the default Run_Config
  await page.click('#bt-run');
  await waitResult(ids.good);
  const first = posts[0];
  ok(posts.length === 1 && !('signalOnly' in first), 'Run sends one POST /api/backtest/runs without signalOnly');
  ok(checks.length === 1 && JSON.stringify(checks[0]) === JSON.stringify(first), 'Run first checks the data with the same Run_Config (POST /check), then runs when it is ready');
  assert.deepEqual(withDefaults(first), withDefaults({}));
  ok(true, 'the untouched form sends exactly the engine defaults (same Run_Config as withDefaults({}))');
  ok(validate({ ...first, universe: ['S0'] }).valid, 'the default body is a valid Run_Config');
  ok(!(await visible('#bt-error')) && !(await visible('#bt-signin')), 'no error or sign-in panel after a successful run');
  ok(await page.$eval('#bt-run', (b) => !b.disabled), 'the Run button is enabled again after the run');

  // ---- result order (Disclaimer, Verdict, Coverage, signal, figures, equity, allocation, trades, non-PIT, trials)
  const order = ['bt-disclaimer', 'bt-verdict', 'bt-coverage', 'bt-signal', 'bt-figures', 'bt-equity', 'bt-allocation', 'bt-trades', 'bt-nonpit', 'bt-trials'];
  const present = await page.$$eval('#bt-result > *', (els) => els.map((e) => e.id));
  ok(JSON.stringify(present) === JSON.stringify(order), `the result sections are in the required order: ${present.join(' > ')}`);
  const sizes = await page.evaluate(() => ({ d: getComputedStyle(document.getElementById('bt-disclaimer')).fontSize, f: getComputedStyle(document.querySelector('#bt-figures .bt-figs td')).fontSize }));
  ok(sizes.d === sizes.f, `the Disclaimer is the same size as the figures (${sizes.d})`);
  ok(/cannot promise profit/.test(await textOf('#bt-disclaimer')), 'the Disclaimer_Text is shown at the top');
  const sides = await page.evaluate(() => {
    const a = document.querySelector('#bt-sides [data-segment="inSample"]').getBoundingClientRect();
    const b = document.querySelector('#bt-sides [data-segment="outOfSample"]').getBoundingClientRect();
    return { sameRow: Math.abs(a.top - b.top) < 2, left: a.left < b.left, apart: b.left >= a.right - 1 };
  });
  ok(sides.sameRow && sides.left && sides.apart, 'in-sample and out-of-sample figures are side by side');
  const eq = await page.evaluate(() => {
    const c = window.Chart.getChart(document.getElementById('bt-equity-chart'));
    return { labels: c.data.datasets.map((d) => d.label), spanGaps: c.data.datasets.map((d) => d.spanGaps), n: c.data.datasets[0].data.length };
  });
  ok(eq.labels.join() === 'Strategy,Buy-and-hold,Index' && eq.n > 100, `the equity chart has the strategy and both benchmarks (${eq.labels.join(', ')}; ${eq.n} points)`);
  ok(eq.spanGaps.every((s) => s === false), 'the equity chart sets spanGaps: false');
  const al = await page.evaluate(() => {
    const c = window.Chart.getChart(document.getElementById('bt-alloc-chart'));
    return { labels: c.data.datasets.map((d) => d.label), fill: c.data.datasets.map((d) => d.fill), stacked: c.options.scales.y.stacked };
  });
  ok(al.labels.join() === 'Stocks,Static sleeve,Cash' && al.fill.every(Boolean) && al.stacked === true, 'the allocation view is a stacked area of stocks, static sleeve and cash');
  ok((await page.$$('#bt-sleeves tbody tr')).length === 4, 'the per-sleeve contribution is shown');
  ok((await page.$$('#bt-trades tbody tr')).length === good.strategy.trades.length, `the trades table lists ${good.strategy.trades.length} trades`);
  ok((await page.$$('#bt-nonpit li')).length === good.nonPointInTime.length, 'the Non_Point_In_Time_List is shown in full');
  ok(/Trial_Count: \d+/.test(await textOf('#bt-trials')), 'the Trial_Count is shown');
  ok(!/NaN|undefined|Infinity/.test(await textOf('#bt-result')), 'no NaN, undefined or Infinity in the result');

  // ---- saved runs: all four listed, newest first
  const listed = await page.$$eval('#bt-saved tbody tr', (rows) => rows.map((r) => r.dataset.runId));
  ok(listed.length === 4 && listed[0] === ids.gap && listed.includes(ids.good), 'the saved-runs list shows the four runs, newest first');

  // ---- signal-only: toggle sends signalOnly; the signal-mode result has no strategy figures
  postMode = () => ({ status: 200, body: { runId: ids.signal, verdict: signalRun.verdict } });
  await page.click('#f-signal');
  await page.click('#bt-run');
  await waitResult(ids.signal);
  ok(posts.length === 2 && posts[1].signalOnly === true, 'the signal-only toggle sends signalOnly: true');
  ok(await exists('#bt-signal') && await exists('#bt-signal-only-note'), 'signal-only view: the signal summary and a signal-only note are shown');
  ok(!(await exists('#bt-figures')) && !(await exists('#bt-equity')) && !(await exists('#bt-trades')) && !(await exists('canvas')), 'signal-only view: no strategy figures, equity curve, allocation or trades');
  ok(await exists('#bt-disclaimer') && await exists('#bt-coverage') && await exists('#bt-nonpit') && await exists('#bt-trials'), 'signal-only view still shows the Disclaimer, Coverage, Non_Point_In_Time_List and Trial_Count');
  await page.click('#f-signal');

  // ---- refused: no return, drawdown or chart
  await openSaved(ids.refused);
  ok((await page.$eval('#bt-verdict .bt-verdict', (el) => el.dataset.level)) === 'refused' && /Refused: not enough data/.test(await textOf('#bt-verdict .bt-verdict')), 'refused run: the Verdict says refused in plain words');
  const reasonText = await textOf('#bt-verdict ul');
  ok(!/usableDecisionDates|medianUsableSymbols/.test(reasonText) && /rebalance date|stock/.test(reasonText), `refused run: the reasons are plain English: ${reasonText}`);
  ok(await exists('#bt-hint'), 'refused run: a "What to do" hint is shown');
  ok(!(await exists('canvas')) && !(await exists('#bt-figures')) && !(await exists('[data-figure]')) && !(await exists('#bt-trades')), 'refused run: no chart, no figures table, no trades');
  const refusedText = await textOf('#bt-result');
  ok(!/Total return|Max drawdown|CAGR|Sharpe/i.test(refusedText), 'refused run: no return or drawdown wording');
  ok(await exists('#bt-disclaimer') && await exists('#bt-coverage') && (await page.$$('#bt-verdict li')).length > 0, 'refused run: Disclaimer, Coverage and the reasons are shown');
  ok(await exists('#bt-signal-withheld') && !(await exists('#bt-signal')), 'refused run: the signal summary is withheld with an explanatory note');
  const refusedRow = await page.$eval(`tr[data-run-id="${ids.refused}"]`, (tr) => tr.textContent);
  ok(/refused/i.test(refusedRow) && !/%/.test(refusedRow), 'refused run: its saved-runs row shows no return');

  // ---- gaps, not zeros
  await openSaved(ids.gap);
  const gaps = await page.evaluate((nulled) => {
    const eqc = window.Chart.getChart(document.getElementById('bt-equity-chart'));
    const alc = window.Chart.getChart(document.getElementById('bt-alloc-chart'));
    const s = eqc.data.datasets[0].data, st = alc.data.datasets[0].data;
    const cellText = (fig, seg) => { const c = document.querySelector(`[data-segment="${seg}"] tr[data-figure="${fig}"] td:last-child`); return { text: c.textContent.trim(), gap: c.classList.contains('gap') }; };
    const trade = document.querySelector('#bt-trades tbody tr td:nth-child(5)');
    return {
      equityNulls: s.filter((v) => v === null).length, equityZeroAtGap: nulled.some((i) => s[i] === 0), equityGapAt: nulled.every((i) => s[i] === null),
      allocNulls: st.filter((v) => v === null).length, allocGapAt: nulled.every((i) => st[i] === null), allocZeroAtGap: nulled.some((i) => st[i] === 0),
      spanGaps: [...eqc.data.datasets, ...alc.data.datasets].every((d) => d.spanGaps === false),
      sharpe: cellText('sharpe', 'all'), dd: cellText('maxDrawdown', 'inSample'), okCell: cellText('sharpe', 'outOfSample'),
      tradeText: trade.textContent.trim(), tradeGap: trade.classList.contains('gap')
    };
  }, NULLED);
  ok(gaps.equityNulls === NULLED.length && gaps.equityGapAt && !gaps.equityZeroAtGap, 'missing equity points are null (a gap) in the chart, not zero');
  ok(gaps.allocGapAt && !gaps.allocZeroAtGap && gaps.allocNulls >= NULLED.length, 'missing allocation values are null (a gap) in the stacked area, not zero');
  ok(gaps.spanGaps, 'every chart sets spanGaps: false');
  ok(gaps.sharpe.gap && gaps.sharpe.text === '—' && gaps.dd.gap && gaps.dd.text === '—', 'missing figures show as a dash gap, not 0');
  ok(!gaps.okCell.gap && gaps.okCell.text !== '—', 'a present figure is shown as a number');
  ok(gaps.tradeGap && gaps.tradeText === '—', 'a missing trade price shows as a gap');

  // ---- rule builder and the other controls produce a valid Run_Config
  postMode = () => ({ status: 200, body: { runId: ids.good, verdict: good.verdict } });
  await page.type('#f-universe', 's0, s1, s2');
  await page.select('#f-trigger', 'signal');
  ok(!(await visible('.bt-periodic')), 'a signal-driven trigger hides the periodic interval');
  await page.click('#bt-advanced > summary'); // the sizing, cash and sleeve settings are under Advanced
  await page.select('#f-weighting', 'fixed');
  await page.type('#f-fixed', 'S0=0.2, S1=0.1');
  await page.select('#f-plan', 'dca');
  ok(await visible('.bt-contrib'), 'a DCA plan shows the amount and cadence');
  await page.$eval('#f-cash', (e) => { e.value = '0.1'; });
  await page.$eval('#f-cap', (e) => { e.value = '0.5'; });
  await page.click('#sleeve-add');
  await page.type('#sleeve-rows .sleeve-sym', 's9');
  await page.type('#sleeve-rows .sleeve-w', '0.1');
  // entry: all of [health >= 3.5, Price Momentum category between 2 and 5, at least 2 of [score x2]]
  await page.click('#rule-entry .rule-add-term');
  await page.$eval('#rule-entry .rule-term:nth-of-type(2) .rule-field', (s) => { s.value = 'category:price-momentum'; });
  await page.select('#rule-entry .rule-term:nth-of-type(2) .rule-op', 'between');
  await page.$eval('#rule-entry .rule-term:nth-of-type(2) .rule-v1', (e) => { e.value = '2'; });
  await page.$eval('#rule-entry .rule-term:nth-of-type(2) .rule-v2', (e) => { e.value = '5'; });
  await page.click('#rule-entry > .rule-group > .rule-head .rule-add-group');
  await page.select('#rule-entry .rule-group .rule-group .rule-mode', 'atLeast');
  await page.$eval('#rule-entry .rule-group .rule-group .rule-n', (e) => { e.value = '2'; });
  await page.click('#rule-entry .rule-group .rule-group .rule-add-group');
  const deepest = await page.$$eval('#rule-entry .rule-group', (gs) => gs.map((g) => ({ level: g.dataset.level, canAdd: !!g.querySelector(':scope > .rule-head .rule-add-group') })));
  ok(deepest.length === 3 && deepest[2].level === '3' && !deepest[2].canAdd, 'the rule builder allows three levels of groups and no more');
  await page.click('#bt-run');
  await page.waitForFunction(() => !document.getElementById('bt-run').disabled);
  const body = posts[posts.length - 1];
  const st = body.strategy;
  ok(Array.isArray(st.entry.all) && st.entry.all.length === 3 && st.entry.all[0].field === 'health', 'the entry rule is an all-of group of the terms and the nested group');
  ok(st.entry.all[1].field === 'category:price-momentum' && st.entry.all[1].op === 'between' && st.entry.all[1].value.join() === '2,5', 'a between term sends [low, high]');
  ok(st.entry.all[2].atLeast === 2 && st.entry.all[2].of.length === 2 && st.entry.all[2].of[1].all.length === 1, 'an at-least-N-of group sends atLeast and of (with a nested group)');
  ok(JSON.stringify(st.exit) === JSON.stringify({ field: 'health', op: '<', value: 3 }), 'the untouched exit rule stays the default single term');
  ok(st.rebalance.type === 'signal' && st.weighting.method === 'fixed' && st.weighting.fixed.S0 === 0.2 && st.weighting.fixed.S1 === 0.1, 'the signal trigger and the fixed weights are sent');
  ok(st.cash.target === 0.1 && st.cash.deploymentCap === 0.5 && JSON.stringify(st.staticSleeve) === '{"S9":0.1}', 'the cash reserve controls and the static sleeve are sent');
  ok(body.contribution.plan === 'dca' && body.universe.join() === 'S0,S1,S2', 'the contribution plan and the symbol list are sent');
  const verdict = validate(body);
  ok(verdict.valid, `the builder output is a valid Run_Config for the engine${verdict.valid ? '' : ': ' + JSON.stringify(verdict.errors)}`);

  // ---- API errors: a 400 goes next to the setting it names, an unknown setting and a 500 go to the panel with Retry
  const before = posts.length;
  postMode = (n) => (n === before + 1
    ? { status: 400, body: { error: 'Invalid Run_Config', errors: [{ setting: 'entry', message: 'bad rule' }] } }
    : n === before + 2 ? { status: 400, body: { error: 'Invalid Run_Config', errors: [{ setting: 'mystery', message: 'odd value' }] } }
      : n === before + 3 ? { status: 500, body: { error: 'boom' } } : { status: 200, body: { runId: ids.good, verdict: good.verdict } });
  await page.click('#bt-run');
  await page.waitForFunction(() => !document.getElementById('err-rule-entry').classList.contains('hidden'));
  ok(/bad rule/.test(await textOf('#err-rule-entry')) && !(await visible('#bt-error')), 'a server 400 is shown next to the setting it names (the buy rule), not in the error panel');
  ok(/1 setting needs fixing/.test(await textOf('#bt-form-errors')), 'the Run button area says how many settings need fixing');
  await page.click('#bt-run');
  await page.waitForSelector('#bt-error:not(.hidden)');
  ok((await textOf('#bt-error-message')) === 'Invalid Run_Config' && /mystery: odd value/.test(await textOf('#bt-error-list')), 'a 400 for a setting with no form field falls back to the error panel');
  await page.click('#bt-run');
  await page.waitForFunction(() => document.getElementById('bt-error-message').textContent === 'boom');
  ok(await visible('#bt-error') && await visible('#bt-retry'), 'a 500 shows the error message and a Retry button');
  await page.click('#bt-retry');
  await ranTo(before + 4);
  ok(posts.length === before + 4 && JSON.stringify(posts[before + 2]) === JSON.stringify(posts[before + 3]), 'Retry sends the same Run_Config again');
  ok(!(await visible('#bt-error')), 'Retry succeeds, shows the result and hides the error');

  // ---- templates: Custom resets everything, Momentum fills the rules, edits show "Custom (edited)"
  await page.select('#f-template', 'custom');
  const reset = await page.evaluate(() => ({
    universe: document.getElementById('f-universe').value, weighting: document.getElementById('f-weighting').value,
    trigger: document.getElementById('f-trigger').value, sleeves: document.querySelectorAll('#sleeve-rows .sleeve-row').length,
    entryTerms: document.querySelectorAll('#rule-entry .rule-term').length, plan: document.getElementById('f-plan').value,
    badge: document.getElementById('bt-adv-changed').classList.contains('hidden')
  }));
  ok(reset.universe === '' && reset.weighting === 'equal' && reset.trigger === 'periodic' && reset.sleeves === 0 && reset.entryTerms === 1 && reset.plan === 'lump' && reset.badge, 'choosing Custom resets the form to the defaults');
  await page.select('#f-template', 'momentum');
  const mom = await page.evaluate(() => ({
    entry: document.querySelector('#rule-entry .rule-field').value, exit: document.querySelector('#rule-exit .rule-field').value,
    weighting: document.getElementById('f-weighting').value, every: document.getElementById('f-every').value,
    desc: document.getElementById('bt-template-desc').textContent, badge: !document.getElementById('bt-adv-changed').classList.contains('hidden')
  }));
  ok(mom.entry === 'sleeve:momentum' && mom.exit === 'sleeve:momentum' && mom.weighting === 'score' && mom.every === '1', 'Momentum rotation fills the buy and sell rules, score weighting and a monthly schedule');
  ok(/rising/.test(mom.desc) && mom.badge, 'the template description is shown, and the Advanced badge shows the changed weighting');
  await page.$eval('#f-capital', (e) => { e.value = '5000'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  ok((await page.$eval('#f-template', (s) => s.options[s.selectedIndex].textContent)) === 'Custom (edited)', 'editing a setting after a template shows "Custom (edited)"');
  meMode = () => ({ status: 200, body: { email: 'x', displayName: '', watchlist: ['S0', 'S1', 'PTT.BK'], isAdmin: false } });
  await page.select('#f-template', 'watchlist-dca');
  await page.waitForFunction(() => document.getElementById('f-universe').value !== '');
  ok((await page.$eval('#f-universe', (e) => e.value)) === 'S0, S1' && /2 stocks from your watchlist \(1 from the other market left out\)/.test(await textOf('#bt-watchlist-note')), 'the DCA template fills the stocks from the watchlist of the chosen market');
  const nPosts = posts.length;
  await page.click('#bt-run');
  await ranTo(nPosts + 1);
  const dca = posts[posts.length - 1];
  ok(posts.length === nPosts + 1 && dca.universe.join() === 'S0,S1' && dca.contribution.plan === 'dca' && dca.contribution.amount === 1000 && dca.contribution.every.n === 1 && validate(dca).valid, 'the DCA template sends a valid Run_Config with the watchlist and 1,000 a month');
  meMode = () => ({ status: 200, body: { email: 'x', displayName: '', watchlist: [], isAdmin: false } });
  await page.click('#bt-use-watchlist');
  await page.waitForFunction(() => /empty/.test(document.getElementById('bt-watchlist-note').textContent));
  ok(/Star stocks on the dashboard/.test(await textOf('#bt-watchlist-note')), 'an empty watchlist says to star stocks on the dashboard');
  meMode = null;
  await page.select('#f-template', 'event-dip');
  const ev = await page.evaluate(() => ({
    fields: [...document.querySelectorAll('#rule-entry .rule-field')].map((e) => e.value), v1: [...document.querySelectorAll('#rule-entry .rule-v1')].map((e) => e.value),
    trigger: document.getElementById('f-trigger').value, group: !!document.querySelector('#rule-entry .rule-field optgroup[label="Event check"]')
  }));
  ok(ev.fields.join() === 'event:move5d,health' && ev.v1[0] === '-2.5' && ev.trigger === 'signal' && ev.group, 'the event-dip template fills the event rule term (in the Event check group) and selects the signal trigger');
  await page.select('#f-template', 'custom');

  // ---- inline errors block Run: nothing is sent until they are fixed
  const setVal = (sel, v) => page.$eval(sel, (e, x) => { e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  let p0 = posts.length, c0 = checks.length;
  await setVal('#f-from', '2025-01-01');
  await setVal('#f-to', '2024-01-01');
  await page.click('#bt-run');
  ok(await visible('#err-f-to') && (await textOf('#err-f-to')) === 'The end date must be after the start date.', 'an end date before the start date is shown next to the end date in plain words');
  const focusState = await page.evaluate(() => ({ inv: document.getElementById('f-to').getAttribute('aria-invalid'), active: document.activeElement.id || document.activeElement.tagName }));
  ok(focusState.inv === 'true' && focusState.active === 'f-to', `the bad field is marked aria-invalid and gets the focus (${focusState.active})`);
  ok(posts.length === p0 && checks.length === c0, 'with an error, Run sends nothing (no check, no run)');
  await setVal('#f-to', '');
  ok(!(await visible('#err-f-to')) && !(await page.$eval('#f-to', (e) => e.hasAttribute('aria-invalid'))), 'fixing the field clears its error at once');
  await setVal('#f-from', '');
  await setVal('#rule-exit .rule-v1', '');
  await page.click('#bt-run');
  ok(await visible('#err-rule-exit') && /Sell rule: In the condition, enter a number/.test(await textOf('#err-rule-exit')) && (await exists('#rule-exit .rule-term.bt-invalid')), 'an empty rule value is marked on its condition with a plain message');
  ok(posts.length === p0 && checks.length === c0, 'an empty rule value blocks the run');
  await setVal('#rule-exit .rule-v1', '3');
  ok(!(await exists('#rule-exit .bt-invalid')) && !(await visible('#err-rule-exit')), 'fixing the rule value clears the mark');
  await setVal('#f-universe', 'S0, S1');
  await page.select('#f-weighting', 'fixed');
  await setVal('#f-fixed', 'S0=0.7, S1=0.5');
  await page.$eval('#bt-advanced', (d) => { d.open = false; });
  await page.click('#bt-run');
  ok(await visible('#err-f-fixed') && /add up to 1\.2; the total must be 1 or less/.test(await textOf('#err-f-fixed')), 'fixed weights above 1 give the total in the message');
  ok(await page.$eval('#bt-advanced', (d) => d.open), 'an error inside Advanced opens the Advanced section');
  ok(posts.length === p0 && checks.length === c0, 'fixed weights above 1 block the run');
  await page.select('#f-template', 'custom');

  // ---- readiness: blocked does not run, thin offers Run anyway, Check data never runs, a failed check has Retry
  const BLOCKED = {
    status: 200, body: {
      readiness: { level: 'blocked', reasons: [{ name: 'usableDecisionDates', value: 0, limit: 4, message: 'Only 0 rebalance dates could be scored; at least 4 are needed for a result.' }], hint: 'No saved financial statements were found for these stocks. Add the stocks to your watchlist and run npm run capture.' },
      coverage: { usableDecisionDates: 0, perSymbol: [{ symbol: 'S0', priceFrom: '2020-01-02', priceTo: '2026-01-02', fy: 0, quarters: 0, usableCount: 0, excludedReason: 'no saved financial statements for this stock (run npm run capture)' }] }
    }
  };
  checkMode = () => BLOCKED;
  p0 = posts.length; c0 = checks.length;
  await page.click('#bt-run');
  await page.waitForFunction(() => document.getElementById('bt-readiness-level')?.dataset.level === 'blocked' && !document.getElementById('bt-run').disabled);
  ok((await page.$eval('#bt-readiness-level', (e) => e.dataset.level)) === 'blocked' && /would be refused/.test(await textOf('#bt-readiness-level')), 'a blocked check says the run would be refused');
  ok(/npm run capture/.test(await textOf('#bt-readiness-hint')) && (await page.$$('#bt-readiness-table tbody tr')).length === 1, 'the data check shows what to do and the saved data per stock');
  ok(checks.length === c0 + 1 && posts.length === p0 && !(await exists('#bt-run-anyway')), 'a blocked check does not run and offers no Run anyway');
  checkMode = () => ({ status: 200, body: { readiness: { level: 'thin', reasons: [{ name: 'spanYears', message: 'The test covers 2.1 years; 3 or more years are needed to see a full market cycle.' }], hint: 'You can run it anyway.' }, coverage: { usableDecisionDates: 8, perSymbol: [] } } });
  await page.click('#bt-run');
  await page.waitForFunction(() => document.getElementById('bt-readiness-level')?.dataset.level === 'thin' && !document.getElementById('bt-run').disabled);
  ok(posts.length === p0 && await exists('#bt-run-anyway') && /Low confidence/.test(await textOf('#bt-readiness-level')), 'a thin check warns about Low confidence and waits');
  await page.click('#bt-run-anyway');
  await ranTo(p0 + 1);
  ok(posts.length === p0 + 1, 'Run anyway starts the run');
  checkMode = () => READY;
  c0 = checks.length; p0 = posts.length;
  await page.click('#bt-check');
  await page.waitForFunction((n) => document.getElementById('bt-readiness-level')?.dataset.level === 'ready' && !document.getElementById('bt-check').disabled, {}, c0);
  ok(checks.length === c0 + 1 && posts.length === p0, 'Check data checks without running, even when the data is ready');
  checkMode = (n) => (n === c0 + 2 ? { status: 500, body: { error: 'check failed' } } : READY);
  await page.click('#bt-check');
  await page.waitForFunction(() => document.getElementById('bt-error-message').textContent === 'check failed');
  ok(await visible('#bt-retry'), 'a failed check shows the error with Retry');
  await page.click('#bt-retry');
  await page.waitForFunction((n) => !document.getElementById('bt-check').disabled && document.getElementById('bt-error').classList.contains('hidden'), {}, c0);
  ok(checks.length === c0 + 3 && posts.length === p0, 'Retry repeats the check');

  // ---- saved runs: delete asks first, then removes the run
  postMode = () => ({ status: 200, body: { runId: ids.good, verdict: good.verdict } });
  dialogAnswer = false;
  await page.click(`tr[data-run-id="${ids.gap}"] .run-delete`);
  await sleep(300);
  ok(dialogs.length === 1 && (await exists(`tr[data-run-id="${ids.gap}"]`)), 'Delete asks for confirmation and keeps the run when cancelled');
  dialogAnswer = true;
  await page.click(`tr[data-run-id="${ids.gap}"] .run-delete`);
  await page.waitForFunction((id) => !document.querySelector(`tr[data-run-id="${id}"]`), {}, ids.gap);
  const status = await page.evaluate(async (id) => (await fetch(`api/backtest/runs/${id}`)).status, ids.gap);
  ok(status === 404 && (await page.$$('#bt-saved tbody tr')).length === 3, 'a confirmed Delete removes the run from the list and from the server');
  await openSaved(ids.good);
  ok((await textOf('#bt-verdict .health-note')).includes(ids.good), 'Open shows the saved run');
  ok(good.catalogVersion && !(await exists('#bt-verdict #bt-catalog-note')), 'a run with the current catalogVersion shows no earlier-catalog note');
  await openSaved(ids.signal);
  ok((await textOf('#bt-verdict #bt-catalog-note')) === 'Scored with an earlier metric catalog; not comparable with runs scored today.', 'a run without catalogVersion shows the earlier-catalog note in the Verdict section');
  await openSaved(ids.good);
  ok(errors.length === 0, `no page errors on the signed-in page${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
  await page.close();

  // ---- 401: a visitor without a session
  const ctx = await browser.createBrowserContext();
  const anon = await ctx.newPage();
  const anonErrors = [];
  anon.on('pageerror', (e) => anonErrors.push(e.message));
  anon.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) anonErrors.push(m.text()); });
  const statuses = [];
  anon.on('response', (r) => { if (r.url().includes('/api/backtest')) statuses.push(r.status()); });
  await anon.goto(`${BASE}/backtest.html`, { waitUntil: 'networkidle0' });
  const v401 = await anon.evaluate(() => {
    const vis = (id) => { const e = document.getElementById(id); return !e.classList.contains('hidden') && e.offsetParent !== null; };
    return { signin: vis('bt-signin'), content: vis('bt-content'), form: vis('bt-form'), error: vis('bt-error'), msg: document.getElementById('bt-signin-message').textContent, href: document.getElementById('bt-signin-link').getAttribute('href') };
  });
  ok(statuses.includes(401), 'without a session the Backtest_API answers 401 to the page');
  ok(v401.signin && /sign in/i.test(v401.msg) && v401.href === './', '401: the page shows a sign-in message and a link to the dashboard');
  ok(!v401.content && !v401.form && !v401.error, '401: the form and results are hidden');
  ok(anonErrors.length === 0, `no page errors on the 401 view${anonErrors.length ? ': ' + anonErrors.join(' | ') : ''}`);
  await ctx.close();
} catch (e) {
  console.log(`FAIL unexpected error: ${e.stack || e.message}`);
  fail++;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
  if (seeded) await store._dropTables().catch(() => {});
}
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
