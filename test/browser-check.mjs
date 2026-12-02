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

const CAT_IDS = catalog.categories.map((c) => c.id);
const ALL_DEFS = catalog.categories.flatMap((c) => c.metrics);
const defOf = (key) => ALL_DEFS.find((m) => m.key === key);
const catIdOf = (key) => catalog.categories.find((c) => c.metrics.some((m) => m.key === key))?.id;
const EXPECTED_TABS = ['overview', ...CAT_IDS.map((id) => `cat-${id}`), 'health', 'history'];
const EXPECTED_TAB_TEXTS = ['Overview', ...catalog.categories.map((c) => c.name), 'Health', 'History'];
// Rows of every category tab (hidden tabs included; textContent and dataset still work)
const ROWS = '[id^="tab-cat-"] tr.metric-row';

let fail = 0;
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}`); if (!c) fail++; };
ok(JSON.stringify(CAT_IDS) === JSON.stringify(['price-momentum', 'profitability', 'cash-flow', 'growth', 'relative-value']), `catalog category ids ${CAT_IDS.join(',')}`);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const page = await browser.newPage();
// Signed-in session (every /api/stock route needs one); the page's fetch() sends it same-origin
await page.setCookie({ name: 'sd_session', value: await sessionCookie(PAGE_URL), domain: new URL(PAGE_URL).hostname, path: '/api', httpOnly: true, sameSite: 'Lax' });
await page.setViewport({ width: 1400, height: 1000 });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(`console: ${m.text()}`); });

await page.goto(PAGE_URL, { waitUntil: 'networkidle0' });
// Glossary: every catalog row has the "What it means · how to read it" cell, with unique anchors
{
  const gp = await browser.newPage();
  await gp.setViewport({ width: 1400, height: 1000 });
  await gp.goto(new URL('glossary.html', PAGE_URL).href, { waitUntil: 'networkidle0' });
  const g = await gp.evaluate(() => ({
    heads: [...document.querySelectorAll('table.glossary-metrics')].map((t) => t.querySelectorAll('thead th')[2]?.textContent.trim()),
    cells: document.querySelectorAll('table.glossary-metrics tbody tr td.g-doc').length,
    rows: document.querySelectorAll('table.glossary-metrics tbody tr').length,
    emptyCells: [...document.querySelectorAll('td.g-doc')].filter((td) => !td.querySelector('.g-about')?.textContent.trim() || !td.querySelector('.g-read')?.textContent.trim()).length,
    ids: [...document.querySelectorAll('table.glossary-metrics tbody tr')].map((r) => r.id),
    intros: document.querySelectorAll('section.glossary-section p.g-intro').length,
    cats: [...document.querySelectorAll('section[id^="cat-"]')].map((s) => s.id)
  }));
  ok(g.rows === TOTAL && g.cells === TOTAL && g.emptyCells === 0, `glossary: ${g.cells}/${g.rows} rows have about+read (catalog ${TOTAL})`);
  ok(g.heads.length === CAT_IDS.length && g.heads.every((h) => /What it means/.test(h)), 'glossary: "What it means · how to read it" column in every category table');
  ok(g.ids.every((id) => id && !id.startsWith('-')) && g.intros === CAT_IDS.length && JSON.stringify(g.cats) === JSON.stringify(CAT_IDS.map((i) => `cat-${i}`)), 'glossary: key anchors, #cat-<id> anchors and one intro per category');
  await gp.close();
}

const visible = (sel) => page.$eval(sel, (el) => !el.classList.contains('hidden') && el.offsetParent !== null);
const text = (sel) => page.$eval(sel, (el) => el.textContent.trim());
const activeTab = () => page.$$eval('.tab-content', (els) => els.filter((e) => e.classList.contains('active') && e.offsetParent !== null).map((e) => e.id));
const openTab = async (id) => { await page.click(`.tab-btn[data-tab="${id}"]`); };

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
  // Tab order and labels (Requirement 5)
  const tabBtns = await page.$$eval('.tab-btn', (bs) => bs.map((b) => ({ tab: b.dataset.tab, text: b.textContent.trim() })));
  ok(JSON.stringify(tabBtns.map((b) => b.tab)) === JSON.stringify(EXPECTED_TABS), `${sym}: tab order ${tabBtns.map((b) => b.tab).join(',')}`);
  ok(JSON.stringify(tabBtns.map((b) => b.text)) === JSON.stringify(EXPECTED_TAB_TEXTS), `${sym}: tab labels ${tabBtns.map((b) => b.text).join(' | ')}`);
  // Each category tab holds exactly one table with exactly its catalog rows
  for (const c of catalog.categories) {
    const sel = `#tab-cat-${c.id}`;
    const nCat = await page.$$eval(`${sel} .metric-category`, (els) => els.length);
    const cat = await page.$eval(`${sel} .metric-category`, (el) => el.dataset.category).catch(() => null);
    const keys = await page.$$eval(`${sel} tr.metric-row`, (trs) => trs.map((t) => t.dataset.key));
    const want = c.metrics.map((m) => m.key);
    ok(nCat === 1 && cat === c.id, `${sym}: ${c.id} tab has one .metric-category (data-category=${cat})`);
    ok(keys.length === want.length && new Set(keys).size === keys.length && want.every((k) => keys.includes(k)), `${sym}: ${c.id} tab rows = catalog keys (${keys.length}/${want.length})`);
  }
  // Overview is a summary: no metric tables, coverage text, one link per category
  ok(await page.$$eval('#tab-overview .metric-category, #tab-overview tr.metric-row', (e) => e.length) === 0, `${sym}: Overview has no metric tables`);
  ok(/scored|peers|no peer group|Peers unavailable/.test(await text('#metrics-coverage')), `${sym}: Overview coverage summary "${await text('#metrics-coverage')}"`);
  ok(await page.$('#tab-overview details.calc-legend') != null, `${sym}: Overview has the (collapsed) scoring legend`);
  const links = await page.$$eval('#category-links a', (as) => as.map((a) => ({ href: a.getAttribute('href'), tab: a.dataset.tab || null, text: a.textContent.replace(/\s+/g, ' ').trim() })));
  ok(links.length === CAT_IDS.length, `${sym}: ${links.length} category links: ${links.map((l) => l.text).join(' / ')}`);
  for (let i = 0; i < CAT_IDS.length; i++) {
    await openTab('overview');
    const handles = await page.$$('#category-links a');
    if (!handles[i]) { ok(false, `${sym}: category link ${i} missing`); continue; }
    await handles[i].click();
    ok((await activeTab()).join() === `tab-cat-${CAT_IDS[i]}`, `${sym}: category link ${i} opens #tab-cat-${CAT_IDS[i]}`);
  }
  await openTab('overview');
  // Clicking a chart bar opens that category's tab
  for (let i = 0; i < CAT_IDS.length; i++) {
    await openTab('overview');
    const fired = await page.evaluate((idx) => {
      const ch = window.dashboard?.chart;
      if (!ch?.options?.onClick) return false;
      ch.options.onClick({ native: null, type: 'click' }, [{ index: idx, datasetIndex: 0 }], ch);
      return true;
    }, i);
    ok(fired && (await activeTab()).join() === `tab-cat-${CAT_IDS[i]}`, `${sym}: chart bar ${i} opens #tab-cat-${CAT_IDS[i]}`);
  }
  await openTab('overview');

  const methods = await page.$$eval(`${ROWS} .m-method`, (els) => els.map((e) => e.textContent));
  const nPeer = methods.filter((m) => m === 'peer' || m === 'hybrid').length;
  ok(!/peers \(/.test(methodText) || nPeer >= TOTAL_SCORED * 0.5, `${sym}: most metrics scored against peers (${nPeer} peer labels)`);
  ok(methods.filter((m) => m === 'info').length === TOTAL - TOTAL_SCORED, `${sym}: ${TOTAL - TOTAL_SCORED} info labels`);
  // All catalog metrics rendered in Overview
  const rows = await page.$$eval(`${ROWS}`, (trs) => trs.map((tr) => ({
    key: tr.dataset.key, text: tr.textContent.replace(/\s+/g, ' ').trim(), na: tr.classList.contains('na')
  })));
  ok(rows.length === TOTAL, `${sym}: ${rows.length}/${TOTAL} metric rows rendered`);
  // Score_Mode label shown on every metric row (Requirement 16.10)
  const modeOf = (key) => catalog.categories.flatMap((c) => c.metrics).find((m) => m.key === key)?.scoreMode || 'peer';
  const modeLabels = await page.$$eval(ROWS, (trs) => trs.map((tr) => ({
    key: tr.dataset.key, label: tr.querySelector('.m-mode')?.textContent.trim() || ''
  })));
  const badModes = modeLabels.filter((r) => !r.label.includes(modeOf(r.key)));
  ok(modeLabels.length === TOTAL && badModes.length === 0, `${sym}: Score_Mode label shown on ${modeLabels.length}/${TOTAL} rows ${badModes.slice(0, 5).map((b) => `${b.key}=${b.label}`).join(',')}`);
  // A hybrid metric's detail states the score is the worse of the peer and fixed scores (Requirement 16.8)
  {
    const hyKeys = await page.$$eval(ROWS, (trs) => trs
      .filter((tr) => tr.querySelector('.m-method')?.textContent === 'hybrid').map((tr) => tr.dataset.key));
    if (hyKeys.length) {
      const sel = `#tab-cat-${catIdOf(hyKeys[0])} tr.metric-row[data-key="${hyKeys[0]}"]`;
      await openTab(`cat-${catIdOf(hyKeys[0])}`);
      await page.click(sel);
      const det = await page.$eval(`${sel} + tr.m-detail`, (el) => el.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
      ok(/worse (\(lower\) )?of the peer/i.test(det) && /fixed/i.test(det), `${sym}: hybrid ${hyKeys[0]} detail says worse of peer and fixed scores`);
      await page.click(sel);
    } else console.log(`       no hybrid-method metric for ${sym} (fewer than 5 peers)`);
  }
  const bad = rows.filter((r) => /NaN|undefined|Infinity|\[object/.test(r.text));
  ok(bad.length === 0, `${sym}: no broken values ${bad.map((b) => b.key).join(',')}`);
  const scored = rows.filter((r) => !r.na).length;
  console.log(`       coverage: ${await text('#metrics-coverage')} (rows with score: ${scored})`);
  // Peer-only metrics (8) show "Not scored" when there are fewer than 5 peers; they are not counted against the threshold
  const peerOnlyKeys = new Set(ALL_DEFS.filter((m) => m.peerOnly).map((m) => m.key));
  const scoredNeedingRow = TOTAL_SCORED - peerOnlyKeys.size;
  const scoredNonPeerOnly = rows.filter((r) => !r.na && !peerOnlyKeys.has(r.key)).length;
  ok(scoredNonPeerOnly >= scoredNeedingRow * 0.75, `${sym}: at least 75% of scored non-peer-only metrics have a score (${scoredNonPeerOnly} of ${scoredNeedingRow})`);
  const unscoredPeerOnly = rows.filter((r) => peerOnlyKeys.has(r.key) && r.na);
  ok(unscoredPeerOnly.every((r) => /Not scored|N\/A/.test(r.text)), `${sym}: unscored peer-only rows read "Not scored" (${unscoredPeerOnly.length})`);

  // Overview company panels (Description, Upcoming Events, Recent Events)
  await openTab('overview');   // the hybrid check above left a category tab open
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
  // The legend sits collapsed in each category tab (and on the Overview)
  ok(await page.$$eval('[id^="tab-cat-"] details.calc-legend', (e) => e.length) === CAT_IDS.length, `${sym}: scoring legend present in every category tab`);
  const rowSel = (key) => `#tab-cat-${catIdOf(key)} tr.metric-row[data-key="${key}"]`;
  await openTab(`cat-${catIdOf('relativePeVsSector')}`);
  ok(catIdOf('relativePeVsSector') === 'relative-value', `${sym}: relativePeVsSector is in the relative-value category`);
  const rel = await page.$eval(rowSel('relativePeVsSector'), (el) => el.textContent.replace(/\s+/g, ' ').trim());
  console.log(`       Relative PE row: ${rel}`);
  ok(!/N\/A/.test(rel), `${sym}: Relative PE vs Sector has a value`);
  for (const key of ['roicBasedPe', 'returnOnInvestedCapital', 'relativePeVsSector']) {
    await openTab(`cat-${catIdOf(key)}`);
    await page.click(rowSel(key));
    const det = await page.$eval(`${rowSel(key)} + tr.m-detail`, (el) => ({
      text: el.textContent.replace(/\s+/g, ' ').trim(),
      links: [...el.querySelectorAll('a')].map((a) => a.href)
    })).catch(() => null);
    const external = det ? det.links.filter((u) => !u.includes('/glossary.html')) : [];
    ok(det && /What it means/.test(det.text) && /How to read it/.test(det.text), `${sym}: ${key} detail has What it means and How to read it`);
    ok(det && /Formula/.test(det.text) && /Scored by/.test(det.text) && /Source of the rule/.test(det.text) && det.links.some((u) => u.endsWith(`/glossary.html#${key}`))
      && external.length >= 2 && external.every((u) => u.startsWith('https://')),
      `${sym}: ${key} detail: ${det ? det.text.slice(0, 230) : 'missing'} | ${det?.links.length} links`);
  }
  if (sym === 'KBANK.BK') {
    await openTab('cat-profitability');
    await page.$eval(rowSel('returnOnInvestedCapital'), (el) => el.scrollIntoView({ block: 'center' }));
    await (await page.$('#tab-cat-profitability section[data-category="profitability"]')).screenshot({ path: 'test/screenshot-calc-detail.png' });
  }
  // Size-free Cash Flow rows: detail shows the dollar amount and the ratio (display = "<amount> (<ratio>% of <base>)")
  for (const key of ['stockIssuanceRepurchase', 'netChangeInCash', 'debtRepayment', 'dividendsPaid']) {
    const sel = rowSel(key);
    await openTab('cat-cash-flow');
    ok(catIdOf(key) === 'cash-flow', `${sym}: ${key} is in the cash-flow category`);
    const def = defOf(key);
    ok(def && def.inHealthScore !== false && !def.infoNote, `${sym}: ${key} is scored in the catalog`);
    const row = await page.$eval(sel, (el) => ({ display: el.querySelector('.m-value').textContent.trim(), period: el.querySelector('.m-period').textContent.trim() }));
    // Center the row first: after a tall detail closes the row can sit under the sticky tab bar
    await page.$eval(sel, (el) => el.scrollIntoView({ block: 'center' }));
    await page.click(sel);
    const detail = await page.$eval(`${sel} + tr.m-detail`, (el) => el.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
    const hasValue = row.display && !/^N\/A$/.test(row.display);
    if (hasValue && / of /.test(row.display)) {
      ok(detail.includes(row.display) && /\d[^()]*\(-?[\d.,]+% of [^)]+\)/.test(detail), `${sym}: ${key} detail shows amount and ratio (${row.display})`);
    } else {
      // Base not usable (or no data): amount still shown, reason carried in the period label
      ok(detail.length > 0 && (!hasValue || (detail.includes(row.display) && row.period.length > 0)), `${sym}: ${key} detail shows amount and reason (${row.display} / ${row.period})`);
    }
    await page.click(sel);
  }
  // collapse again
  await openTab(`cat-${catIdOf('roicBasedPe')}`);
  await page.click(rowSel('roicBasedPe'));
  ok(!(await page.$(`${rowSel('roicBasedPe')} + tr.m-detail`)), `${sym}: detail collapses`);

  // Category chart drew one bar per category
  const bars = await page.evaluate(() => window.dashboard?.chart?.data?.datasets?.[0]?.data?.length || 0);
  ok(bars === catalog.categories.length, `${sym}: chart has ${bars} category bars`);

  // Event check panel (Requirement 11)
  {
    await openTab('overview');
    ok(await visible('#event-check'), `${sym}: #event-check visible`);
    const lines = await page.$eval('#event-check-body', (el) => el.textContent);
    ok(/1 day: [+−]\d/.test(lines) && /5 days: [+−]\d/.test(lines), `${sym}: event check 1-day and 5-day lines (${lines.slice(0, 120)})`);
    ok((await text('#event-check-verdict')).length > 5, `${sym}: event verdict "${await text('#event-check-verdict')}"`);
    ok(/Not investment advice/.test(await text('#event-check')), `${sym}: event check disclaimer`);
    const setThr = async (v) => {
      await page.$eval('#event-threshold', (el, val) => { el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
      return page.evaluate(() => ({
        text: document.querySelector('#event-check-verdict .event-verdict-text')?.textContent || '',
        cls: document.getElementById('event-check-verdict').className,
        c: window.dashboard.eventCheckResult.check
      }));
    };
    const low = await setThr(1);
    const high = await setThr(6);
    const maxMove = Math.max(Math.abs(low.c.move1d ?? 0), Math.abs(low.c.move5d ?? 0));
    const expectNone = (t) => maxMove < t;
    ok((low.text === 'No unusual move') === expectNone(1), `${sym}: threshold 1 verdict matches multiples (max ${maxMove.toFixed(2)}×): ${low.text}`);
    ok((high.text === 'No unusual move') === expectNone(6), `${sym}: threshold 6 verdict matches multiples: ${high.text}`);
    if (maxMove >= 1 && maxMove < 6) ok(low.text !== high.text, `${sym}: verdict differs between threshold 1 and 6 without reload`);
    ok(await page.evaluate(() => localStorage.getItem('eventThreshold')) === '6', `${sym}: threshold saved in localStorage`);
    await setThr(2.5);
    ok(await page.evaluate(() => localStorage.getItem('eventThreshold')) === '2.5', `${sym}: threshold reset to 2.5`);
    // News/events block: either linked items (new tab, noopener) or the empty message
    await page.waitForFunction(() => !/Loading/.test(document.getElementById('event-check-news')?.textContent || ''), { timeout: 30000 }).catch(() => {});
    const news = await page.evaluate(() => ({
      empty: /No news or events in the last 5 trading days/.test(document.getElementById('event-check-news').textContent),
      links: [...document.querySelectorAll('#event-check-news a')].map((a) => ({ t: a.target, r: a.rel }))
    }));
    ok(news.empty || (news.links.length > 0 && news.links.every((l) => l.t === '_blank' && /noopener/.test(l.r))), `${sym}: event news (${news.links.length} links, empty=${news.empty})`);
  }

  // Health tab: history chart + sector rank (wait for peers)
  await page.click('.tab-btn[data-tab="health"]');
  const hist = await page.evaluate(() => {
    const c = window.dashboard?.historyChart;
    return c ? { sets: c.data.datasets.length, points: c.data.labels.length, w: c.width } : null;
  });
  ok(hist && hist.sets === 6 && hist.points >= 30 && hist.w > 300, `${sym}: Health Checks chart (5 score lines + close) ${JSON.stringify(hist)}`);
  // Close price overlay: off by default, the pill shows it on a left axis, the choice is kept across reloads
  {
    const closeState = () => page.evaluate(() => {
      const c = window.dashboard.historyChart;
      const i = c.data.datasets.findIndex((d) => d.isClose);
      const pill = document.querySelector('#history-legend .legend-pill-close');
      return {
        i, scoreSets: c.data.datasets.filter((d) => !d.isClose).length, label: c.data.datasets[i]?.label,
        visible: i >= 0 && c.isDatasetVisible(i), axis: c.options.scales.y1?.display === true,
        len: c.data.datasets[i]?.data.length, points: c.data.labels.length,
        finite: (c.data.datasets[i]?.data || []).filter((v) => Number.isFinite(v)).length,
        zeros: (c.data.datasets[i]?.data || []).filter((v) => v === 0).length,
        pillOff: pill?.classList.contains('off'), stored: localStorage.getItem('healthShowClose')
      };
    });
    await page.evaluate(() => localStorage.removeItem('healthShowClose'));
    await page.evaluate(() => window.dashboard.renderHistory(window.dashboard.lastHistoryPoints, window.dashboard.currentStockData));
    let st = await closeState();
    ok(st.scoreSets === 5 && st.i === 5 && /^Close/.test(st.label), `${sym}: Health chart keeps 5 score lines and adds "${st.label}"`);
    ok(!st.visible && !st.axis && st.pillOff, `${sym}: close price is hidden by default (left axis hidden too)`);
    ok(st.len === st.points && st.finite >= st.points * 0.9 && st.zeros === 0, `${sym}: one close per score point, gaps not zeros (${st.finite}/${st.points} finite)`);
    await page.$eval('#history-legend .legend-pill-close', (el) => el.scrollIntoView({ block: 'center' }));
    await page.click('#history-legend .legend-pill-close');
    st = await closeState();
    ok(st.visible && st.axis && !st.pillOff && st.stored === '1', `${sym}: Close price pill shows the line and the left axis and saves the choice`);
    await page.evaluate(() => window.dashboard.renderHistory(window.dashboard.lastHistoryPoints, window.dashboard.currentStockData));
    st = await closeState();
    ok(st.visible && st.axis && !st.pillOff, `${sym}: the saved choice is kept when the chart is drawn again`);
    await page.click('#history-legend .legend-pill-close');
    st = await closeState();
    ok(!st.visible && !st.axis && st.pillOff && st.stored === '0', `${sym}: clicking again hides the line and the left axis`);
    await page.evaluate(() => localStorage.removeItem('healthShowClose'));
  }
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

  await openTab('overview');

  ok(errors.length === 0, `${sym}: no JS errors ${errors.length ? JSON.stringify(errors) : ''}`);
  await page.screenshot({ path: `test/screenshot-${sym.replace(/\W/g, '_')}.png`, fullPage: true });
}

// ---------------------------------------------------------------- History tab (Requirements 12.1-12.7)
{
  const HS = SYMBOLS.find((s) => s !== 'NOTAREALXX');
  errors.length = 0;
  await page.click('.tab-btn[data-tab="overview"]').catch(() => {});
  await page.$eval('#symbol-input', (el) => { el.value = ''; });
  await page.type('#symbol-input', HS);
  await page.click('#load-btn');
  await page.waitForFunction(() => document.getElementById('loading-panel').classList.contains('hidden'), { timeout: 45000 });

  // Test control: 'real' passes through to the server; 'error' answers 500; 'fixture' answers with FIXTURE
  let mode = 'real';
  let FIXTURE = null;
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (mode === 'real' || !/\/api\/stock\/[^/]+\/history(\?|$)/.test(req.url())) return req.continue();
    if (mode === 'error') return req.respond({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'History backend exploded' }) });
    return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(FIXTURE) });
  });
  // Re-open the History tab; forget the loaded history so it fetches again
  const openHistory = async () => {
    await page.click('.tab-btn[data-tab="overview"]');
    await page.evaluate(() => { window.dashboard.history = null; });
    await page.click('.tab-btn[data-tab="history"]');
    await page.waitForFunction(() => {
      const hidden = (id) => document.getElementById(id).classList.contains('hidden');
      return !hidden('history-tab-error') || !hidden('history-tab-body');
    }, { timeout: 60000 });
  };

  // 1. Real endpoint: categories, 10-year Price Momentum, picker, note
  await openHistory();
  ok(!(await visible('#history-tab-error')), `${HS} history: no error with the real endpoint`);
  const real = await page.evaluate(() => {
    const d = window.dashboard, h = d.history.body, pc = d.histPriceChart;
    return {
      nPeriods: h.periods.length, nSeries: h.priceSeries.length, hasCat: !!d.histCatChart, catSets: d.histCatChart?.data.datasets.length || 0,
      labels: pc ? pc.data.labels.length : 0, first: pc?.data.labels[0], last: pc?.data.labels.at(-1),
      note: document.getElementById('history-tab-note').textContent.trim()
    };
  });
  console.log(`       History: ${real.nPeriods} saved periods, ${real.nSeries} daily prices ${real.first}..${real.last}`);
  const years = real.first ? (Date.parse(real.last) - Date.parse(real.first)) / 31557600000 : 0;
  ok(real.labels > 2000 && years >= 9.5, `${HS} history: Price Momentum chart covers 10 years (${real.labels} days, ${years.toFixed(1)} years)`);
  const priceBox = await page.$eval('#hist-price-chart', (c) => c.getBoundingClientRect().width);
  ok(priceBox > 300, `${HS} history: price chart drawn (${Math.round(priceBox)}px wide)`);
  ok(/builds up from the first capture/i.test(real.note), `${HS} history: first-capture note shown (${real.note.slice(0, 60)}...)`);
  if (real.nPeriods) ok(real.hasCat && real.catSets === catalog.categories.length, `${HS} history: category chart has ${real.catSets}/${catalog.categories.length} lines`);
  else ok(/No saved periods/.test(await text('#hist-category-legend')), `${HS} history: category area says no saved periods yet`);
  ok(await page.$('#history-kind') != null && await page.$('#history-picker') != null, `${HS} history: period selector and metric picker present`);
  await (await page.$('#tab-history')).screenshot({ path: 'test/screenshot-history.png' });
  const fixtureBase = await page.evaluate(() => { const b = window.dashboard.history.body; return { symbol: b.symbol, currency: b.currency, priceSeries: b.priceSeries }; });

  // 2. Endpoint error: message and Retry
  mode = 'error';
  await openHistory();
  ok(await visible('#history-tab-error') && !(await visible('#history-tab-body')), `${HS} history: error shown, body hidden`);
  ok(/History backend exploded/.test(await text('#history-tab-error-message')), `${HS} history: error message "${await text('#history-tab-error-message')}"`);
  ok(/retry/i.test(await text('#history-retry-btn')) && await visible('#history-retry-btn'), `${HS} history: Retry button shown`);

  // 3. Retry succeeds with a fixture that has a missing value
  const cats = catalog.categories.map((c) => c.name);
  const scores = (n) => Object.fromEntries(cats.map((c, i) => [c, n + i * 0.1]));
  const mk = (period, fiscalLabel, periodEnd, full) => ({
    period, kind: 'quarterly', fiscalLabel, periodEnd, price: 100, valueSource: {}, methods: {}, scores: {},
    raw: full ? { TotalRevenue: 2e9, NetIncome: 3e8, DilutedEPS: 1.25 } : {},
    metrics: full ? { netProfitMargin: { value: 15, display: '15.0%' }, returnOnEquity: { value: 12, display: '12.0%' }, pbRatio: { value: 2, display: '2.00' } } : {},
    categoryScores: full ? scores(3) : Object.fromEntries(cats.map((c) => [c, null]))
  });
  FIXTURE = { ...fixtureBase, periods: [mk('2025-Q1', 'FY2025 Q1', '2025-03-31', true), mk('2025-Q2', 'FY2025 Q2', '2025-06-30', false), mk('2025-Q3', 'FY2025 Q3', '2025-09-30', true)] };
  mode = 'fixture';
  await page.click('#history-retry-btn');
  await page.waitForFunction(() => !document.getElementById('history-tab-body').classList.contains('hidden'), { timeout: 30000 });
  ok(!(await visible('#history-tab-error')), `${HS} history: Retry loads the history and clears the error`);

  // 4. Default table, gap, category lines
  const defaultIds = ['health', 'raw:TotalRevenue', 'raw:NetIncome', 'raw:EPS', 'm:netProfitMargin', 'm:returnOnEquity', 'm:fcfMargin', 'm:debtToEquity', 'm:peRatioTTM', 'm:dividendYield'];
  const rowIds = await page.$$eval('#history-table tr[data-row]', (trs) => trs.map((t) => t.dataset.row));
  ok(defaultIds.every((id) => rowIds.includes(id)) && rowIds.length === defaultIds.length, `${HS} history: default table rows ${rowIds.join(',')}`);
  const cells = await page.$$eval('#history-table tr[data-row="raw:TotalRevenue"] td', (tds) => tds.slice(1).map((t) => ({ gap: t.classList.contains('gap'), t: t.textContent.trim() })));
  ok(cells.length === 3 && !cells[0].gap && cells[1].gap && !cells[2].gap, `${HS} history: missing revenue is a gap, not a number (${JSON.stringify(cells.map((c) => c.t))})`);
  ok(cells[1].t !== '0' && !/^0(\.0+)?$/.test(cells[1].t), `${HS} history: gap is not shown as zero`);
  ok(await page.$$eval('#history-table td.gap', (e) => e.length) >= 10, `${HS} history: td.gap cells for every row of the empty period`);
  const catData = await page.evaluate(() => window.dashboard.histCatChart.data.datasets.map((d) => d.data));
  ok(catData.length === cats.length && catData.every((d) => d.length === 3 && d[1] === null && d[0] != null && d[2] != null), `${HS} history: category lines have a null gap in the empty period`);
  ok(await page.evaluate(() => window.dashboard.histCatChart.data.datasets.every((d) => d.spanGaps === false)), `${HS} history: category lines do not bridge gaps`);

  // 5. Picker adds and removes a metric
  const extra = 'm:pbRatio';
  await page.click('#history-picker summary');
  await page.type('#history-picker-filter', 'P/B Ratio');
  const listed = await page.$$eval('#history-picker-list input', (i) => i.map((x) => x.dataset.key));
  ok(listed.includes(extra) && listed.length < 20, `${HS} history: picker filter lists ${listed.length} metrics including ${extra}`);
  await page.click(`#history-picker-list input[data-key="${extra}"]`);
  ok(await page.$(`#history-table tr[data-row="${extra}"]`) != null, `${HS} history: picked metric added to the table`);
  await page.click(`#history-table button[data-remove="${extra}"]`);
  ok(await page.$(`#history-table tr[data-row="${extra}"]`) == null, `${HS} history: metric removed from the table`);
  await page.$eval('#history-picker-filter', (el) => { el.value = ''; el.dispatchEvent(new Event('input')); });
  const pickerAll = await page.$$eval('#history-picker-list input', (i) => i.length);
  const allKeys = new Set(catalog.categories.flatMap((c) => c.metrics.map((m) => m.key)));
  ok(pickerAll >= allKeys.size, `${HS} history: picker offers all ${allKeys.size} catalog metrics (${pickerAll} options incl. fixed rows)`);

  // 6. Period selector switches to annual: no annual periods in the fixture, table says so
  await page.select('#history-kind', 'annual');
  ok(/No saved periods/.test(await text('#history-table')), `${HS} history: annual view with no annual periods says so`);

  mode = 'real';
  const jsErrors = errors.filter((e) => !/500|Error loading history/.test(e));
  ok(jsErrors.length === 0, `${HS} history: no JS errors ${jsErrors.length ? JSON.stringify(jsErrors) : ''}`);
}

await browser.close();
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
