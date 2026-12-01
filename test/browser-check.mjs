// Real-browser test: open dashboard, type symbol, click Load, read what the user sees.
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { sessionCookie } from './lib/session.mjs';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PAGE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '') + '/';
const SYMBOLS = process.argv.slice(2).length ? process.argv.slice(2)
  : ['AH', 'KBANK.BK', 'KBANK', 'PTT.BK', 'TSLA', 'aapl', 'NOTAREALXX'];
const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const TOTAL = catalog.categories.reduce((a, c) => a + c.metrics.length, 0);
const TOTAL_SCORED = catalog.categories.reduce((a, c) => a + c.metrics.filter((m) => m.inHealthScore !== false).length, 0);

let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
// Signed-in session (every /api/stock route needs one); the page's fetch() sends it same-origin
await page.setCookie({ name: 'sd_session', value: await sessionCookie(PAGE_URL), domain: new URL(PAGE_URL).hostname, path: '/api', httpOnly: true, sameSite: 'Lax' });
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

  // Peer scores replace the first fixed-rule scores once /sector answers
  await page.waitForFunction(() => /peers \(|no peer group|Peers unavailable/.test(document.getElementById('metrics-coverage')?.textContent || ''), { timeout: 90000 }).catch(() => {});
  const methodText = await text('#metrics-coverage');
  ok(!/loading/.test(methodText), `${sym}: peer scores arrived (${methodText})`);
  const methods = await page.$$eval('#all-metrics-content tr.metric-row .m-method', (els) => els.map((e) => e.textContent));
  const nPeer = methods.filter((m) => m === 'peer').length;
  ok(!/peers \(/.test(methodText) || nPeer >= TOTAL_SCORED * 0.5, `${sym}: most metrics scored against peers (${nPeer} peer labels)`);
  ok(methods.filter((m) => m === 'info').length === TOTAL - TOTAL_SCORED, `${sym}: ${TOTAL - TOTAL_SCORED} info labels`);
  // All catalog metrics rendered in Overview
  const rows = await page.$$eval('#all-metrics-content tr[data-key]', (trs) => trs.map((tr) => ({
    key: tr.dataset.key, text: tr.textContent.replace(/\s+/g, ' ').trim(), na: tr.classList.contains('na')
  })));
  ok(rows.length === TOTAL, `${sym}: ${rows.length}/${TOTAL} metric rows rendered`);
  const bad = rows.filter((r) => /NaN|undefined|Infinity|\[object/.test(r.text));
  ok(bad.length === 0, `${sym}: no broken values ${bad.map((b) => b.key).join(',')}`);
  const scored = rows.filter((r) => !r.na).length;
  console.log(`       coverage: ${await text('#metrics-coverage')} (rows with score: ${scored})`);
  ok(scored >= TOTAL_SCORED * 0.75, `${sym}: at least 75% of scored metrics have a score (${scored} of ${TOTAL_SCORED})`);

  // Overview company panels (Description, Upcoming Events, Recent Events)
  await page.waitForFunction(() => !/Loading…/.test(document.getElementById('recent-events').textContent), { timeout: 60000 });
  const today = new Date().toISOString().slice(0, 10);
  const prof = await page.evaluate(() => {
    const d = document.getElementById('company-desc');
    const web = document.querySelector('#company-profile .company-facts a');
    return { len: d?.textContent.length || 0, clamped: d && d.scrollHeight > d.clientHeight + 2, web: web?.href, rel: web?.rel, target: web?.target,
      facts: [...document.querySelectorAll('#company-profile .company-facts dd')].map((x) => x.textContent.trim()) };
  });
  console.log(`       Description: ${prof.len} chars, facts ${JSON.stringify(prof.facts)}`);
  ok(prof.len > 100 && prof.clamped, `${sym}: description shown and collapsed to 3 lines`);
  ok(prof.web?.startsWith('https://') && prof.target === '_blank' && /noopener/.test(prof.rel), `${sym}: website link https, new tab`);
  await page.click('#desc-toggle');
  const expanded = await page.$eval('#company-desc', (d) => d.classList.contains('expanded') && d.scrollHeight <= d.clientHeight + 2);
  const toggleText = await page.$eval('#desc-toggle', (b) => b.textContent);
  await page.click('#desc-toggle');
  const collapsed = await page.$eval('#company-desc', (d) => !d.classList.contains('expanded'));
  ok(expanded && toggleText === 'View less' && collapsed, `${sym}: View more / View less works`);

  const up = await page.$$eval('#upcoming-events .upcoming-item', (els) => els.map((e) => ({
    type: e.dataset.type, date: e.dataset.date, status: e.dataset.status, text: e.textContent.replace(/\s+/g, ' ').trim()
  })));
  for (const x of up) console.log(`       Upcoming: ${x.text.slice(0, 150)}`);
  const earn = up.find((x) => x.type === 'earnings');
  ok(earn && earn.date >= today && ['confirmed', 'yahoo-estimate', 'estimated'].includes(earn.status), `${sym}: upcoming earnings card ${earn?.date} [${earn?.status}]`);
  ok(up.filter((x) => x.date).every((x) => x.date >= today), `${sym}: upcoming dates are in the future`);

  const rec = await page.$$eval('#recent-events .event-item', (els) => els.map((e) => ({ type: e.dataset.type, date: e.dataset.date, text: e.textContent.replace(/\s+/g, ' ').trim() })));
  console.log(`       Recent: ${rec.length} shown; first: ${rec.slice(0, 3).map((x) => `${x.date} ${x.type} ${x.text.slice(12, 80)}`).join(' | ')}`);
  ok(rec.length > 0 && rec.length <= 10, `${sym}: recent events shown (${rec.length}, max 10)`);
  ok(rec.every((x, i, a) => i === 0 || a[i - 1].date >= x.date), `${sym}: recent sorted newest first`);
  ok(rec.filter((x) => x.type === 'earnings').length >= 1, `${sym}: earnings results in timeline`);
  ok(!rec.some((x) => /NaN|undefined|null/.test(x.text)), `${sym}: no broken values in timeline`);
  const newsLinks = await page.$$eval('#recent-events .event-item[data-type="news"] a', (as) => as.map((a) => ({ href: a.href, t: a.target, rel: a.rel })));
  ok(newsLinks.every((l) => l.href.startsWith('https://') && l.t === '_blank' && /noopener/.test(l.rel)), `${sym}: ${newsLinks.length} news links https, new tab`);
  for (const f of ['earnings', 'dividend', 'news', 'all']) {
    await page.click(`#recent-events .event-filter[data-filter="${f}"]`);
    const types = await page.$$eval('#recent-events .event-item', (els) => [...new Set(els.map((e) => e.dataset.type))]);
    const allowed = f === 'all' ? ['earnings', 'dividend', 'split', 'news'] : f === 'dividend' ? ['dividend', 'split'] : [f];
    ok(types.every((t) => allowed.includes(t)), `${sym}: filter ${f} -> ${types.join(',') || '(none)'}`);
  }
  const newsAll = await page.$$eval('#recent-events .event-item[data-type="news"]', (els) => els.length);
  ok(newsAll <= 4, `${sym}: All view shows at most 4 headlines (${newsAll})`);
  await page.click('#recent-events .event-filter[data-filter="news"]');
  if (await page.$('#events-more')) {
    await page.click('#events-more');
    const more = await page.$$eval('#recent-events .event-item', (els) => els.length);
    ok(more > 10, `${sym}: Show more adds events (${more})`);
  }
  await page.click('#recent-events .event-filter[data-filter="all"]');
  await (await page.$('#tab-overview .company-panels')).screenshot({ path: `test/screenshot-overview-${sym.replace(/\W/g, '_')}.png` });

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
    const external = det ? det.links.filter((u) => !u.includes('/glossary.html')) : [];
    ok(det && /Formula/.test(det.text) && /Scored by/.test(det.text) && /Source of the rule/.test(det.text) && det.links.some((u) => u.endsWith(`/glossary.html#${key}`))
      && external.length >= 2 && external.every((u) => u.startsWith('https://')),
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
