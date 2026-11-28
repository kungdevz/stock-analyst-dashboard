// Real-browser test: open dashboard, type symbol, click Load, read what the user sees.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PAGE_URL = 'http://localhost:3000/';
const SYMBOLS = process.argv.slice(2).length ? process.argv.slice(2)
  : ['KBANK.BK', 'KBANK', 'ADVANC.BK', 'PTT.BK', 'TSLA', 'aapl', 'NOTAREALXX'];
const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const TOTAL = catalog.categories.reduce((a, c) => a + c.metrics.length, 0);

let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 1000 });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(`console: ${m.text()}`); });

await page.goto(PAGE_URL, { waitUntil: 'networkidle0' });
const visible = (sel) => page.$eval(sel, (el) => !el.classList.contains('hidden') && el.offsetParent !== null);
const text = (sel) => page.$eval(sel, (el) => el.textContent.trim());

for (const sym of SYMBOLS) {
  errors.length = 0;
  await page.click('.tab-btn[data-tab="overview"]').catch(() => {});
  await page.$eval('#symbol-input', (el) => { el.value = ''; });
  await page.type('#symbol-input', sym);
  await page.click('#load-btn');
  await page.waitForFunction(() => document.getElementById('loading-panel').classList.contains('hidden'), { timeout: 45000 });
  await new Promise((r) => setTimeout(r, 400));

  if (sym === 'NOTAREALXX') {
    ok(await visible('#error-panel'), `${sym}: error panel -> "${await text('#error-message')}"`);
    continue;
  }

  ok(!(await visible('#error-panel')), `${sym}: no error panel`);
  ok((await text('#stock-symbol')).startsWith(sym.toUpperCase()), `${sym}: header ${await text('#stock-symbol')} / ${await text('#stock-name')}`);

  const cards = {
    price: await text('#price-value'), health: await text('#health-score-value'), grade: await text('#health-grade-value'),
    rec: await text('#health-recommendation-value'), growth: await text('#health-growth-value'), value: await text('#health-value-value'),
    analysts: await text('#analyst-consensus'), target: await text('#fair-value'), mcap: await text('#market-cap')
  };
  console.log('      ', JSON.stringify(cards));
  for (const k of ['price', 'health', 'grade', 'rec', 'growth', 'value']) ok(!/N\/A|NaN|undefined/.test(cards[k]), `${sym}: card ${k} = ${cards[k]}`);

  // All catalog metrics rendered in Overview
  const rows = await page.$$eval('#all-metrics-content tr[data-key]', (trs) => trs.map((tr) => ({
    key: tr.dataset.key, text: tr.textContent.replace(/\s+/g, ' ').trim(), na: tr.classList.contains('na')
  })));
  ok(rows.length === TOTAL, `${sym}: ${rows.length}/${TOTAL} metric rows rendered`);
  const bad = rows.filter((r) => /NaN|undefined|Infinity|\[object/.test(r.text));
  ok(bad.length === 0, `${sym}: no broken values ${bad.map((b) => b.key).join(',')}`);
  const scored = rows.filter((r) => !r.na).length;
  console.log(`       coverage: ${await text('#metrics-coverage')} (rows with score: ${scored})`);
  ok(scored >= TOTAL * 0.75, `${sym}: at least 75% of metrics scored (${scored})`);

  // Calculation legend + click-to-expand metric detail
  ok(await page.$('#all-metrics-content details.calc-legend[open]') != null, `${sym}: scoring legend shown`);
  const rel = await page.$eval('#all-metrics-content tr.metric-row[data-key="relativePeVsSector"]', (el) => el.textContent.replace(/\s+/g, ' ').trim());
  console.log(`       Relative PE row: ${rel}`);
  ok(!/N\/A/.test(rel), `${sym}: Relative PE vs Sector has a value`);
  for (const key of ['roicBasedPe', 'returnOnInvestedCapital', 'relativePeVsSector']) {
    await page.click(`#all-metrics-content tr.metric-row[data-key="${key}"]`);
    const det = await page.$eval(`#all-metrics-content tr.metric-row[data-key="${key}"] + tr.m-detail`, (el) => ({
      text: el.textContent.replace(/\s+/g, ' ').trim(),
      links: [...el.querySelectorAll('a')].map((a) => a.href)
    })).catch(() => null);
    ok(det && /Formula/.test(det.text) && det.links.length >= 2 && det.links.every((u) => u.startsWith('https://')),
      `${sym}: ${key} detail: ${det ? det.text.slice(0, 230) : 'missing'} | ${det?.links.length} links`);
  }
  if (sym === 'KBANK.BK') {
    await page.$eval('#all-metrics-content tr.metric-row[data-key="returnOnInvestedCapital"]', (el) => el.scrollIntoView({ block: 'center' }));
    await (await page.$('#all-metrics-content section[data-category="profitability"]')).screenshot({ path: 'test/screenshot-calc-detail.png' });
  }
  // collapse again
  await page.click(`#all-metrics-content tr.metric-row[data-key="roicBasedPe"]`);
  ok(!(await page.$('#all-metrics-content tr.metric-row[data-key="roicBasedPe"] + tr.m-detail')), `${sym}: detail collapses`);

  // Category chart drew one bar per category
  const bars = await page.evaluate(() => window.dashboard?.chart?.data?.datasets?.[0]?.data?.length || 0);
  ok(bars === catalog.categories.length, `${sym}: chart has ${bars} category bars`);

  // Health tab: history chart + sector rank (wait for peers)
  await page.click('.tab-btn[data-tab="health"]');
  const hist = await page.evaluate(() => {
    const c = window.dashboard?.historyChart;
    return c ? { sets: c.data.datasets.length, points: c.data.labels.length, w: c.width } : null;
  });
  ok(hist && hist.sets === 5 && hist.points >= 30 && hist.w > 300, `${sym}: Health Checks chart ${JSON.stringify(hist)}`);
  await page.waitForFunction(() => !document.querySelector('#sector-rank-content .rank-row.loading'), { timeout: 240000 });
  const ranks = await page.$$eval('#sector-rank-content .rank-row', (rows) => rows.map((r) => ({
    t: r.querySelector('.rank-title').textContent.trim(),
    sub: r.querySelector('.rank-sub').textContent.trim(),
    marker: r.querySelector('.rank-marker')?.textContent.trim(),
    labels: [...r.querySelectorAll('.rank-labels span')].map((s) => s.textContent.trim())
  })));
  for (const rk of ranks) console.log(`       ${rk.t.padEnd(22)} ${String(rk.marker).padEnd(5)} [${rk.labels.join(' .. ')}]  ${rk.sub}`);
  ok(ranks.length === 5 && ranks.every((r) => r.marker && r.labels.length === 2 && /#\d+ of \d+/.test(r.sub)), `${sym}: 5 sector rank bars`);
  const peerRows = await page.$$eval('#sector-peers-content tbody tr', (trs) => trs.length);
  ok(peerRows >= 5, `${sym}: ${peerRows} sector peers listed`);
  await (await page.$('#tab-health')).screenshot({ path: `test/screenshot-health-${sym.replace(/\W/g, '_')}.png` });

  // Tabs show their categories
  for (const [tab, n] of [['financials', 2], ['valuation', 1], ['growth', 2]]) {
    await page.click(`.tab-btn[data-tab="${tab}"]`);
    const shown = await page.$$eval(`#tab-${tab} .metric-category`, (els) => els.filter((e) => e.offsetParent !== null).length);
    ok(shown === n, `${sym}: ${tab} tab shows ${shown} categories`);
  }
  await page.click('.tab-btn[data-tab="overview"]');

  ok(errors.length === 0, `${sym}: no JS errors ${errors.length ? JSON.stringify(errors) : ''}`);
  await page.screenshot({ path: `test/screenshot-${sym.replace(/\W/g, '_')}.png`, fullPage: true });
}

await browser.close();
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
