// Admin page in Chrome (Requirements 1.5-1.7, 2.3, 3-9, 13.1, 15.2).
// Needs DynamoDB Local, the AWS Emulator (Cognito, SQS) and Chrome. Starts its own `node server.js` on a spare
// port (default 3101, never 3000) with test/lib/admin-capture-stub.cjs preloaded. The signed-in session endpoint
// is real (a throwaway admin and the shared suite user as the non-admin); the /api/admin/* data routes are answered
// by the test from fixtures, so every state (empty, 502, running, stale, hostile text) is reproducible offline.
// Page contract this check expects (task 5.2): sections #admin-system, #admin-capture, #admin-jobs, #admin-tracked,
// #admin-users; a link to index.html; buttons labelled "Start capture now" and "Clear resume point".
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { sessionCookie } from './lib/session.mjs';
const require = createRequire(import.meta.url);
const awsLocal = require('../lib/aws-local.js');

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = Number(process.env.ADMIN_UI_PORT) || 3101;
if (PORT === 3000) throw new Error('admin-ui-check never uses port 3000');
const BASE = `http://localhost:${PORT}`;
const env = JSON.parse(fs.readFileSync('env.auth.local.json', 'utf8'));
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const cog = new C.CognitoIdentityProviderClient(sdk);
const sqs = new SQSClient(sdk);
const realFetch = globalThis.fetch;
const tag = crypto.randomBytes(3).toString('hex');
const ADMIN_EMAIL = `admin-ui-${tag}@example.com`;
let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- throwaway admin session (same flow as test/admin-api-check.mjs) ----
async function nextCode(email, trigger) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, MaxNumberOfMessages: 10, WaitTimeSeconds: 2, VisibilityTimeout: 0 }));
    for (const m of r.Messages || []) {
      const msg = JSON.parse(m.Body);
      if ((msg.email || '').toLowerCase() === email && msg.triggerSource === trigger) {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, ReceiptHandle: m.ReceiptHandle }));
        return msg.code;
      }
    }
  }
  throw new Error(`no ${trigger} code for ${email}`);
}
async function postJar(p, body, jar) {
  const headers = { 'Content-Type': 'application/json', Origin: BASE };
  const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  if (cookie) headers.Cookie = cookie;
  const r = await realFetch(BASE + p, { method: 'POST', headers, body: JSON.stringify(body) });
  for (const sc of r.headers.getSetCookie()) {
    const [pair] = sc.split(';');
    const i = pair.indexOf('=');
    jar[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function adminSession() {
  await cog.send(new C.AdminCreateUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL, DesiredDeliveryMediums: ['EMAIL'],
    UserAttributes: [{ Name: 'email', Value: ADMIN_EMAIL }, { Name: 'email_verified', Value: 'true' }] }));
  await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
  await cog.send(new C.AdminAddUserToGroupCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL, GroupName: 'admin' }));
  const temp = await nextCode(ADMIN_EMAIL, 'CustomEmailSender_AdminCreateUser');
  const jar = {};
  const pw = `Admin-${tag}-${crypto.randomBytes(6).toString('base64url')}!9a`;
  let r = await postJar('/api/auth/signin', { email: ADMIN_EMAIL, password: temp }, jar);
  if (r.body?.next !== 'new-password') throw new Error(`admin first sign-in: ${r.status}`);
  r = await postJar('/api/auth/new-password', { newPassword: pw }, jar);
  if (r.body?.next !== 'otp') throw new Error(`admin new password: ${r.status}`);
  r = await postJar('/api/auth/otp', { code: await nextCode(ADMIN_EMAIL, 'CustomEmailSender_Authentication') }, jar);
  if (r.status !== 200 || !jar.sd_session) throw new Error(`admin otp: ${r.status}`);
  return jar.sd_session;
}

// ---- fixtures for the data routes (mutable: each step sets the state it needs) ----
const HOSTILE = '<img src=x onerror="window.__xss=1">boom';
const now = Date.now();
const res = (symbol, market, exchange, status, o = {}) => ({ symbol, market, exchange, status, ms: status === 'not-reached' ? null : 5100, periodsFound: 0, added: 0, revised: 0, rescored: 0, unchanged: 0, note: '', ...o });
const RESULTS = [
  res('KBANK.BK', 'TH', 'SET', 'ok', { periodsFound: 9, added: 1, revised: 1, rescored: 2, unchanged: 5 }),
  res('BBL.BK', 'TH', 'SET', 'ok', { periodsFound: 9, unchanged: 9, note: 'nothing new' }),
  res('AMD', 'US', 'NASDAQ', 'failed', { note: 'Yahoo returned 429 Too Many Requests' }),
  res('NVDA', 'US', 'NASDAQ', 'ok', { periodsFound: 9, added: 9, note: 'first capture' }),
  res('SAP.DE', 'OTHER', 'XETRA', 'ok', { periodsFound: 4, unchanged: 4 }),
  res('ADI', 'US', 'NASDAQ', 'not-reached', { note: 'time budget used; resumes here' })
];
// run(0): a full server run with per-stock results; run(1): a one-stock re-capture; the rest are records saved before the results list existed.
const run = (i) => ({ startedAt: now - (i + 1) * 3600000, endedAt: now - (i + 1) * 3600000 + 120000, done: 38 - i, failed: i === 0 ? 2 : 0, written: 50 + i,
  resumePointRemains: i === 0, source: i < 2 ? 'server' : 'cli', startedBy: i < 2 ? 'ops@example.com' : null,
  ...(i === 1 ? { symbol: 'KBANK.BK' } : {}), ...(i === 0 ? { results: RESULTS } : i === 1 ? { results: [RESULTS[0]] } : {}),
  failures: i === 0 ? [{ symbol: 'XOM', error: 'Symbol not found: XOM.BK' }, { symbol: 'BAD', error: HOSTILE }] : [] });
const fx = {
  system: { health: { dynamodb: { status: 'ok', ms: 12, host: 'localhost', port: 8000, local: true }, cognito: { status: 'ok', ms: 140 }, yahoo: { status: 'failed', ms: 3000, error: 'timeout' } },
    tables: ['cache', 'snapshots', 'sessions', 'users', 'periods', 'backtests'].map((n, i) => ({ name: `tbl-${n}`, itemCount: 100 + i, error: null })),
    catalogVersion: 'cat123abc456', serverStartedAt: '2025-11-29T02:00:00.000Z', nodeVersion: 'v22.11.0' },
  capture: { lastRun: run(0), resume: { symbol: 'KBANK', index: 11, savedAt: now - 1000 }, progress: null, runs: Array.from({ length: 20 }, (_, i) => run(i)),
    periods: [{ symbol: 'KBANK', market: 'TH', fiscalYearCount: 6, quarterCount: 18, latestPeriod: '2025-Q3' }, { symbol: 'EMPTYSYM', market: 'US', fiscalYearCount: 0, quarterCount: 0, latestPeriod: null }] },
  tracked: { symbols: [
    { symbol: 'KBANK.BK', market: 'TH', exchange: 'SET', source: 'watchlist (3 users)', fiscalYearCount: 6, quarterCount: 18, latestPeriod: '2025-Q3', lastCapture: '2025-11-20T08:00:00.000Z', lastResult: 'ok' },
    { symbol: 'NEVERSYM', market: 'US', exchange: null, source: 'peer of KBANK.BK', fiscalYearCount: 0, quarterCount: 0, latestPeriod: null, lastCapture: null, lastResult: null }], total: 2 },
  log: { events: [] },
  stocks: {},
  recapture: { status: 200, body: { ms: 5100, added: 1, revised: 1, rescored: 2, unchanged: 6, changes: [] } },
  jobs: { capture: { running: false, stale: false, startedAt: null, progress: null }, backtest: { running: false, startedAt: null, progress: null } },
  captureStatus: 200,
  runStatus: 202
};
const TRACKED_DEFAULT = structuredClone(fx.tracked);
const counts = {}; // `${method} ${path}` -> number of requests that reached the interceptor
const log = [];    // every /api/admin request path seen by the interceptor, in order

async function open(browser, cookie, label) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  page.on('dialog', async (d) => { page.__dialogs.push(d.message()); await (page.__accept ? d.accept() : d.dismiss()); });
  page.__dialogs = []; page.__accept = false; page.__errors = errors; page.__label = label;
  await page.setViewport({ width: 1400, height: 1000 });
  if (cookie) await page.setCookie({ name: 'sd_session', value: cookie, domain: 'localhost', path: '/api', httpOnly: true, sameSite: 'Lax' });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (!u.pathname.startsWith('/api/admin/') || u.pathname.startsWith('/api/admin/users')) { req.continue(); return; }
    const key = `${req.method()} ${u.pathname}`;
    counts[key] = (counts[key] || 0) + 1;
    const generic = u.pathname.replace(/^(\/api\/admin\/stocks\/)[^/]+/, '$1:symbol');
    if (generic !== u.pathname) counts[`${req.method()} ${generic}`] = (counts[`${req.method()} ${generic}`] || 0) + 1;
    log.push(key);
    const json = (status, body) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (key === 'GET /api/admin/system') return json(200, fx.system);
    if (key === 'GET /api/admin/capture') return fx.captureStatus === 200 ? json(200, fx.capture) : json(fx.captureStatus, { error: 'Capture records are unavailable (cache read failed)' });
    if (key === 'GET /api/admin/tracked') return json(200, fx.tracked);
    if (key === 'GET /api/admin/jobs') return json(200, fx.jobs);
    if (key === 'GET /api/admin/capture/log') return json(200, fx.log);
    const stockM = u.pathname.match(/^\/api\/admin\/stocks\/([^/]+)(\/capture)?$/);
    if (stockM) {
      const sym = decodeURIComponent(stockM[1]).toUpperCase();
      if (stockM[2] && req.method() === 'POST') return json(fx.recapture.status, fx.recapture.body);
      if (!stockM[2] && req.method() === 'GET') return fx.stocks[sym] ? json(200, fx.stocks[sym]) : json(404, { error: 'Unknown symbol' });
    }
    if (key === 'POST /api/admin/capture/run') return fx.onRun ? json(...fx.onRun()) : json(202, { runId: 'r1' });
    if (key === 'POST /api/admin/capture/resume/clear') { fx.capture.resume = null; return json(200, { ok: true }); }
    return json(404, { error: 'Not found' });
  });
  return page;
}
const text = (page, sel) => page.$eval(sel, (e) => e.innerText).catch(() => null);
const bodyText = (page) => page.evaluate(() => document.body.innerText);
// A hash-only change is a same-document navigation and would not refetch the fixtures, so reload after it.
const goto = async (page, url) => {
  await page.goto(url, { waitUntil: 'networkidle0', timeout: 15000 }).catch(() => {});
  if (url.includes('#') || page.url() !== url) await page.reload({ waitUntil: 'networkidle0', timeout: 15000 }).catch(() => {});
  await sleep(400);
};
const clickByText = (page, label) => page.evaluate((l) => { const b = [...document.querySelectorAll('button, a')].find((x) => x.textContent.trim().toLowerCase() === l.toLowerCase()); if (b) b.click(); return Boolean(b); }, label);
const btnDisabled = (page, label) => page.evaluate((l) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().toLowerCase() === l.toLowerCase()); return b ? b.disabled : null; }, label);
const adminCalls = () => log.length;
// Left menu helpers (task 10.2 contract: nav#admin-menu with a[href="#system|capture|jobs|tracked|users"]).
const SECTION_IDS = ['admin-system', 'admin-capture', 'admin-jobs', 'admin-tracked', 'admin-users'];
const show = async (page, name) => { await page.evaluate((n) => document.querySelector(`#admin-menu a[href="#${n}"]`)?.click(), name); await sleep(350); };
const visibleSections = (page) => page.evaluate((ids) => ids.filter((id) => { const e = document.getElementById(id); return e && !e.classList.contains('hidden') && e.getClientRects().length > 0; }), SECTION_IDS);
const currentLinks = (page) => page.evaluate(() => [...document.querySelectorAll('#admin-menu a[aria-current="page"]')].map((a) => a.getAttribute('href')));
const setSearch = (page, sel, v) => page.evaluate((s, val) => { const i = document.querySelector(s); if (!i) return false; i.value = val; i.dispatchEvent(new Event('input', { bubbles: true })); return true; }, sel, v);
const rowCount = (page, c) => page.$$eval(`${c} tbody tr`, (r) => r.length).catch(() => -1);
const rangeText = (page, c) => page.$eval(`${c} .tc-range`, (e) => e.textContent.trim()).catch(() => null);
const clickSel = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); if (e) e.click(); return Boolean(e); }, sel);
const sortAttr = (page, c, n) => page.$eval(`${c} th:nth-child(${n})`, (e) => e.getAttribute('aria-sort')).catch(() => null);
const firstCell = (page, c) => page.$eval(`${c} tbody tr td`, (e) => e.textContent.trim()).catch(() => null);
const lastRowCells = (page, c) => page.evaluate((s) => { const r = [...document.querySelectorAll(`${s} tbody tr`)].pop(); return r ? [...r.children].map((x) => x.textContent.trim()) : null; }, c);
const trackedRows = (n) => Array.from({ length: n }, (_, i) => {
  const k = String(i + 1).padStart(3, '0');
  return { symbol: `SYM${k}`, market: i < 20 ? 'TH' : 'US', exchange: i < 20 ? 'SET' : 'NASDAQ', source: i === 59 ? HOSTILE : (i % 2 ? 'peer of KBANK' : 'watchlist (1 users)'),
    fiscalYearCount: 4, quarterCount: 5, latestPeriod: '2025-Q3', lastResult: 'ok',
    lastCapture: (i + 1) % 10 === 0 ? null : new Date(Date.UTC(2025, 0, 1 + i)).toISOString() };
});

let server; let browser; let adminCookie = null;
try {
  server = spawn(process.execPath, ['--require', path.resolve('test/lib/admin-capture-stub.cjs'), 'server.js'],
    { env: { ...process.env, PORT: String(PORT), NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let slog = '';
  server.stdout.on('data', (d) => { slog += d; });
  server.stderr.on('data', (d) => { slog += d; });
  for (let i = 0; i < 160 && !slog.includes('running on'); i++) await sleep(100);
  ok(slog.includes('running on'), `the test server started on spare port ${PORT}`);

  const userCookie = await sessionCookie(BASE);
  adminCookie = await adminSession();
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true });

  // ---- served at all (Requirement 1.7)
  const head = await realFetch(`${BASE}/admin.html`);
  ok(head.status === 200, 'GET /admin.html is served', String(head.status));
  const js = await realFetch(`${BASE}/src/admin.js`);
  ok(js.status === 200, 'GET /src/admin.js is served', String(js.status));

  // ---- signed out (1.6)
  {
    const p = await open(browser, null, 'signed-out');
    await goto(p, `${BASE}/admin.html`);
    const url = p.url();
    const hasSignIn = await p.evaluate(() => /sign in|log in/i.test(document.body.innerText) || Boolean(document.querySelector('a[href*="index.html"]')));
    ok(/index\.html|\/$/.test(new URL(url).pathname) || hasSignIn, 'signed out: sign-in screen or redirect to the Dashboard', url);
    ok(!log.some((k) => k.includes('/api/admin/')), 'signed out: no Admin_API data request');
    await p.close();
  }

  // ---- non-admin (1.5)
  {
    log.length = 0;
    const p = await open(browser, userCookie, 'non-admin');
    await goto(p, `${BASE}/admin.html`);
    ok(/administrators only/i.test(await bodyText(p)), 'non-admin: shows "Administrators only"');
    ok(log.length === 0, 'non-admin: no /api/admin/* request other than the session check', log.join());
    ok(!(await p.$('#admin-system')) || !(await text(p, '#admin-system'))?.trim(), 'non-admin: no admin data on the page');
    await p.close();
  }

  // ---- admin: full page (2.3, 3, 4, 7, 9)
  log.length = 0;
  const page = await open(browser, adminCookie, 'admin');
  await goto(page, `${BASE}/admin.html`);
  for (const id of ['admin-system', 'admin-capture', 'admin-jobs', 'admin-tracked', 'admin-users']) ok(Boolean(await page.$(`#${id}`)), `admin: section #${id} exists`);
  ok(await page.evaluate(() => [...document.querySelectorAll('a')].some((a) => /index\.html|^\/$/.test(a.getAttribute('href') || ''))), 'admin: link back to the Dashboard');
  const sys = (await text(page, '#admin-system')) || '';
  ok(/dynamodb/i.test(sys) && /cognito/i.test(sys) && /yahoo/i.test(sys), 'system: a row per health check');
  ok(/timeout/.test(sys) && /localhost/.test(sys) && /8000/.test(sys), 'system: failed check shows its error, DynamoDB shows host and port');
  ok(['tbl-cache', 'tbl-snapshots', 'tbl-sessions', 'tbl-users', 'tbl-periods', 'tbl-backtests'].every((n) => sys.includes(n)), 'system: table list with the six tables');
  ok(sys.includes('cat123abc456') && sys.includes('v22.11.0') && /2025/.test(sys), 'system: catalog version, node version and start time');

  await show(page, 'capture');
  const cap = (await text(page, '#admin-capture')) || '';
  ok(/KBANK/.test(cap) && /11/.test(cap), 'capture: resume point symbol and position');
  ok(/done/i.test(cap) && /failed/i.test(cap) && /duration|2\s?m|120/i.test(cap), 'capture: last run shows done, failed and duration');
  ok(/XOM/.test(cap) && /Symbol not found: XOM\.BK/.test(cap), 'capture: failed symbols listed with their error text');
  const histRows = await page.$$eval('#admin-capture table', (ts) => ts.map((t) => t.querySelectorAll('tbody tr').length));
  ok(histRows.includes(20), 'capture: the run history table has 20 rows', JSON.stringify(histRows));
  const periodRow = await page.evaluate(() => { const r = [...document.querySelectorAll('#admin-capture tr')].find((x) => x.textContent.includes('EMPTYSYM')); return r ? [...r.children].map((c) => c.textContent.trim()) : null; });
  ok(periodRow && periodRow.filter((c) => c === '0').length === 2 && periodRow.some((c) => /^[-–—]$/.test(c)), 'capture: a symbol with no periods shows 0, 0 and a dash', JSON.stringify(periodRow));
  const kb = await page.evaluate(() => { const r = [...document.querySelectorAll('#admin-capture tr')].find((x) => x.textContent.includes('2025-Q3')); return r ? r.textContent : null; });
  ok(kb && /6/.test(kb) && /18/.test(kb), 'capture: saved-period columns show fiscal years, quarters and latest period');

  await show(page, 'tracked');
  const tr = (await text(page, '#admin-tracked')) || '';
  ok(/watchlist \(3 users\)/.test(tr) && /peer of KBANK/.test(tr), 'tracked: source column');
  const neverRow = await page.evaluate(() => { const r = [...document.querySelectorAll('#admin-tracked tr')].find((x) => x.textContent.includes('NEVERSYM')); return r ? [...r.children].map((c) => c.textContent.trim()) : null; });
  ok(neverRow && neverRow.some((c) => /^[-–—]$/.test(c)), 'tracked: a never-captured symbol shows a dash', JSON.stringify(neverRow));
  ok(/\b2\b/.test(tr), 'tracked: total number of symbols shown');

  // ---- hostile text stays text (13.1, Property 16)
  await show(page, 'capture');
  ok(cap.includes(HOSTILE), 'a fixture error text with markup renders as literal text');
  ok((await page.$('#admin-capture img')) === null && (await page.evaluate(() => window.__xss)) === undefined, 'that text created no img element and ran no script');

  ok(page.__errors.length === 0, 'no page errors on the admin view', page.__errors.join(' | '));

  // ================= Task 10.1: left menu (Requirement 16) =================
  // DOM contract for task 10.2:
  //  nav#admin-menu > a[href="#system|#capture|#jobs|#tracked|#users"] in that order, labels System, Data capture, Jobs,
  //  Tracked list, Users; current link has aria-current="page" (others none); hidden sections carry class "hidden".
  {
    await goto(page, `${BASE}/admin.html`);
    const links = await page.$$eval('#admin-menu a', (as) => as.map((a) => [a.textContent.trim(), a.getAttribute('href')]));
    ok(JSON.stringify(links) === JSON.stringify([['System', '#system'], ['Data capture', '#capture'], ['Jobs', '#jobs'], ['Tracked list', '#tracked'], ['Users', '#users']]),
      'menu: five links in order System, Data capture, Jobs, Tracked list, Users', JSON.stringify(links));
    ok(JSON.stringify(await visibleSections(page)) === '["admin-system"]', 'menu: with no fragment only System is shown', JSON.stringify(await visibleSections(page)));
    ok(JSON.stringify(await currentLinks(page)) === '["#system"]', 'menu: System is marked aria-current="page"');
    const names = ['system', 'capture', 'jobs', 'tracked', 'users'];
    for (const n of names) {
      await show(page, n);
      const vis = await visibleSections(page);
      ok(JSON.stringify(vis) === JSON.stringify([`admin-${n}`]), `menu: selecting ${n} shows only #admin-${n}`, JSON.stringify(vis));
      ok(JSON.stringify(await currentLinks(page)) === JSON.stringify([`#${n}`]), `menu: ${n} link is the only aria-current="page"`);
      ok(new URL(page.url()).hash === `#${n}`, `menu: selecting ${n} sets the fragment`, page.url());
    }
    await goto(page, `${BASE}/admin.html#jobs`);
    ok(JSON.stringify(await visibleSections(page)) === '["admin-jobs"]', 'menu: loading with #jobs shows Jobs');
    await page.reload({ waitUntil: 'networkidle0' }); await sleep(400);
    ok(JSON.stringify(await visibleSections(page)) === '["admin-jobs"]', 'menu: a reload keeps the section from the fragment');
    await show(page, 'tracked');
    await page.evaluate(() => history.back()); await sleep(500);
    ok(JSON.stringify(await visibleSections(page)) === '["admin-jobs"]' && JSON.stringify(await currentLinks(page)) === '["#jobs"]', 'menu: Back returns to the previous section');
    await page.evaluate(() => history.forward()); await sleep(500);
    ok(JSON.stringify(await visibleSections(page)) === '["admin-tracked"]', 'menu: Forward returns to the next section');
    await goto(page, `${BASE}/admin.html#nonsense`);
    ok(JSON.stringify(await visibleSections(page)) === '["admin-system"]' && JSON.stringify(await currentLinks(page)) === '["#system"]', 'menu: an unknown fragment shows System');
    await page.focus('#admin-menu a[href="#tracked"]').catch(() => {});
    await page.keyboard.press('Enter'); await sleep(400);
    ok(JSON.stringify(await visibleSections(page)) === '["admin-tracked"]', 'menu: Enter on a focused link opens its section');
    // layout: left column at desktop width, tab row at 768 px
    const geo = () => page.evaluate(() => {
      const nav = document.querySelector('#admin-menu');
      if (!nav) return { missing: true, sameRow: false, stacked: false, navRight: 0, navBottom: 0, secLeft: 0, secTop: 0, overflowX: '' };
      const as = [...nav.querySelectorAll('a')].map((a) => a.getBoundingClientRect());
      const sec = [...document.querySelectorAll('main section')].find((s) => s.getClientRects().length > 0)?.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      return { sameRow: as.every((r) => Math.abs(r.top - as[0].top) < 3), stacked: as.every((r, i) => i === 0 || r.top > as[i - 1].top), navRight: n.right, navBottom: n.bottom, secLeft: sec?.left, secTop: sec?.top, overflowX: getComputedStyle(nav).overflowX };
    });
    let g = await geo();
    ok(g.stacked && g.navRight <= g.secLeft + 1, 'menu: at 1400 px it is a column to the left of the section', JSON.stringify(g));
    await page.setViewport({ width: 768, height: 1000 }); await sleep(300);
    g = await geo();
    ok(g.sameRow && g.navBottom <= g.secTop + 1 && /auto|scroll/.test(g.overflowX), 'menu: at 768 px it is a horizontal scrollable tab row above the section', JSON.stringify(g));
    await page.setViewport({ width: 1400, height: 1000 }); await sleep(300);

    // ================= Task 10.1: table control (Requirement 17) =================
    // DOM contract for task 10.2 (per table, container id #tracked-table, #runs-table, #periods-table, #failures-table,
    // #system-tables): .tc-search (input), thead th > button, aria-sort on the th, .tc-pager with button.tc-prev,
    // button.tc-next, select.tc-size (10/25/50/100), .tc-range text "Rows X–Y of N"; empty result text "No matching rows".
    await show(page, 'capture');
    for (const c of ['#runs-table', '#periods-table', '#failures-table']) {
      ok(Boolean(await page.$(`${c} .tc-search`)) && Boolean(await page.$(`${c} th button`)) && Boolean(await page.$(`${c} .tc-pager .tc-prev`)) && Boolean(await page.$(`${c} .tc-pager .tc-next`)) && Boolean(await page.$(`${c} .tc-pager select.tc-size`)),
        `table ${c}: search box, sortable headers and pager exist`);
    }
    ok((await rangeText(page, '#runs-table')) === 'Rows 1–20 of 20', 'runs table: "Rows 1–20 of 20"', await rangeText(page, '#runs-table'));
    ok(await setSearch(page, '#failures-table .tc-search', 'xom') && (await rowCount(page, '#failures-table')) === 1, 'failures table: search "xom" (any case) keeps the one XOM row', String(await rowCount(page, '#failures-table')));
    await setSearch(page, '#failures-table .tc-search', '');
    await show(page, 'system');
    ok(Boolean(await page.$('#system-tables th button')) && !(await page.$('#system-tables .tc-search')) && !(await page.$('#system-tables .tc-pager')), 'system table: sortable but no search box and no pager');
    await clickSel(page, '#system-tables th:nth-child(2) button'); await clickSel(page, '#system-tables th:nth-child(2) button'); await sleep(200);
    ok((await sortAttr(page, '#system-tables', 2)) === 'descending' && /tbl-backtests/.test((await page.$eval('#system-tables tbody tr', (e) => e.textContent).catch(() => '')) || ''),
      'system table: item-count column sorts numerically, descending on the second click', await sortAttr(page, '#system-tables', 2));

    // 60-row tracked list
    fx.tracked = { symbols: trackedRows(60), total: 60 };
    await goto(page, `${BASE}/admin.html#tracked`);
    const T = '#tracked-table';
    ok((await rowCount(page, T)) === 25 && (await rangeText(page, T)) === 'Rows 1–25 of 60', 'tracked: 25 rows per page by default, "Rows 1–25 of 60"', `${await rowCount(page, T)} ${await rangeText(page, T)}`);
    const sizes = await page.$$eval(`${T} select.tc-size option`, (o) => o.map((x) => x.value)).catch(() => []);
    ok(JSON.stringify(sizes) === '["10","25","50","100"]', 'tracked: page-size choices 10, 25, 50, 100', JSON.stringify(sizes));
    await clickSel(page, `${T} .tc-next`); await sleep(150);
    ok((await rangeText(page, T)) === 'Rows 26–50 of 60' && (await firstCell(page, T)) === 'SYM026', 'tracked: Next shows "Rows 26–50 of 60"', await rangeText(page, T));
    await clickSel(page, `${T} .tc-next`); await sleep(150);
    ok((await rangeText(page, T)) === 'Rows 51–60 of 60' && (await rowCount(page, T)) === 10, 'tracked: last page "Rows 51–60 of 60" with 10 rows', await rangeText(page, T));
    ok(await page.$eval(`${T} .tc-next`, (b) => b.disabled).catch(() => false), 'tracked: Next is disabled on the last page');
    await clickSel(page, `${T} .tc-prev`); await sleep(150);
    ok((await rangeText(page, T)) === 'Rows 26–50 of 60', 'tracked: Previous goes back a page');
    await clickSel(page, `${T} .tc-prev`); await sleep(150);
    ok(await page.$eval(`${T} .tc-prev`, (b) => b.disabled).catch(() => false), 'tracked: Previous is disabled on page 1');
    for (const [size, rows, range] of [['10', 10, 'Rows 1–10 of 60'], ['50', 50, 'Rows 1–50 of 60'], ['100', 60, 'Rows 1–60 of 60']]) {
      await page.select(`${T} select.tc-size`, size).catch(() => {}); await sleep(150);
      ok((await rowCount(page, T)) === rows && (await rangeText(page, T)) === range, `tracked: page size ${size} shows ${rows} rows and "${range}"`, `${await rowCount(page, T)} ${await rangeText(page, T)}`);
    }
    await page.select(`${T} select.tc-size`, '25').catch(() => {}); await sleep(150);

    // search narrows, ignores case and returns to page 1
    await clickSel(page, `${T} .tc-next`); await sleep(150);
    await setSearch(page, `${T} .tc-search`, 'sym05'); await sleep(200);
    ok((await rowCount(page, T)) === 10 && (await rangeText(page, T)) === 'Rows 1–10 of 10', 'tracked: search "sym05" matches 10 rows, back on page 1 with N after the filter', `${await rowCount(page, T)} ${await rangeText(page, T)}`);
    await setSearch(page, `${T} .tc-search`, 'peer of'); await sleep(200);
    ok((await rangeText(page, T)) === 'Rows 1–25 of 29', 'tracked: search matches any shown cell (source column, 29 peers: odd rows except the hostile one)', await rangeText(page, T));
    await setSearch(page, `${T} .tc-search`, 'zzzz-nothing'); await sleep(200);
    ok(/No matching rows/.test((await text(page, '#admin-tracked')) || ''), 'tracked: no match says "No matching rows"');
    await setSearch(page, `${T} .tc-search`, ''); await sleep(200);
    ok((await rangeText(page, T)) === 'Rows 1–25 of 60', 'tracked: clearing the search restores all 60 rows');

    // sorting: text, date, empty last in both directions, aria-sort
    await page.select(`${T} select.tc-size`, '100').catch(() => {}); await sleep(150);
    await clickSel(page, `${T} th:nth-child(1) button`); await sleep(150);
    ok((await sortAttr(page, T, 1)) === 'ascending' && (await firstCell(page, T)) === 'SYM001', 'tracked: first click on Symbol sorts ascending (aria-sort)', await sortAttr(page, T, 1));
    await clickSel(page, `${T} th:nth-child(1) button`); await sleep(150);
    ok((await sortAttr(page, T, 1)) === 'descending' && (await firstCell(page, T)) === 'SYM060', 'tracked: second click sorts descending');
    await clickSel(page, `${T} th:nth-child(8) button`); await sleep(150);
    let last = await lastRowCells(page, T);
    ok((await sortAttr(page, T, 8)) === 'ascending' && !(await sortAttr(page, T, 1))?.match(/ascending|descending/) && (await firstCell(page, T)) === 'SYM001' && last && /^[-–—]$/.test(last[7]), 'tracked: date column ascending, empty last, other headers lose aria-sort', JSON.stringify(last));
    await clickSel(page, `${T} th:nth-child(8) button`); await sleep(150);
    last = await lastRowCells(page, T);
    ok((await sortAttr(page, T, 8)) === 'descending' && (await firstCell(page, T)) === 'SYM059' && last && /^[-–—]$/.test(last[7]), 'tracked: date column descending, empty still last', JSON.stringify(last));

    // hostile text in a cell is literal
    await setSearch(page, `${T} .tc-search`, 'onerror'); await sleep(200);
    ok((await rowCount(page, T)) === 1 && ((await text(page, T)) || '').includes(HOSTILE), 'tracked: search finds the hostile text and shows it literally');
    ok((await page.$('#admin-tracked img')) === null && (await page.evaluate(() => window.__xss)) === undefined, 'tracked: hostile cell text created no img and ran no script');

    // state is kept across a section switch
    await setSearch(page, `${T} .tc-search`, 'SYM0'); await sleep(200);
    await page.select(`${T} select.tc-size`, '10').catch(() => {}); await sleep(150);
    await clickSel(page, `${T} .tc-next`); await sleep(150);
    const before = { range: await rangeText(page, T), sort: await sortAttr(page, T, 8), first: await firstCell(page, T) };
    await show(page, 'jobs'); await show(page, 'tracked');
    const afterSwitch = { range: await rangeText(page, T), sort: await sortAttr(page, T, 8), first: await firstCell(page, T) };
    ok(JSON.stringify(before) === JSON.stringify(afterSwitch) && before.range === 'Rows 11–20 of 60', 'tracked: search, sort and page survive switching sections', `${JSON.stringify(before)} vs ${JSON.stringify(afterSwitch)}`);
    ok((await page.$eval(`${T} .tc-search`, (i) => i.value).catch(() => null)) === 'SYM0' && (await page.$eval(`${T} select.tc-size`, (s) => s.value).catch(() => null)) === '10', 'tracked: the search box and page size still show their values after the switch');

    // state is kept across an automatic refresh: re-sort the runs table, let the capture status reload, check it again
    fx.tracked = structuredClone(TRACKED_DEFAULT);
    await show(page, 'capture');
    await clickSel(page, '#runs-table th:nth-child(1) button'); await sleep(150);
    ok((await sortAttr(page, '#runs-table', 1)) === 'ascending', 'runs table: a header click sets aria-sort="ascending"', String(await sortAttr(page, '#runs-table', 1)));
    await setSearch(page, '#failures-table .tc-search', 'XOM'); await sleep(150);
  }

  // ================= Task 18.1: live view, run detail, tracked list, stock panel and re-capture (Requirements 18-23) =================
  // DOM contract for tasks 18.2-18.7:
  //  Jobs: #admin-jobs holds the jobs table, then .live-line (.live-stock, [role=progressbar], .live-step, .live-timing, .live-counts) only
  //   while a capture reports step fields, then the activity log table #log-table (Time, Stock, Market, Step, Detail).
  //  Data capture: #runs-table columns Started, Source, By, Stocks, Markets, OK, Failed, Written, Duration, Resume; a row click opens #run-detail
  //   with #run-detail-table (#, Stock, Market, Status, Time, Periods found, Added, Revised, Re-scored, Unchanged, Note) and chips
  //   button.tc-chip[data-group=status|market]; #periods-table gets a Market column.
  //  Tracked: #tracked-table with chips (data-group=market), #tracked-count, rows tr[data-symbol]; a row click sets #tracked/SYMBOL.
  //  Stock panel: #stock-panel (.stock-header, button#stock-close, button[data-kind=annual|quarterly], [role=tab], input#stock-search,
  //   table.stock-grid, table.stock-summary, button#stock-recapture, #recapture-summary, #recapture-table).
  {
    const catalog = await (await realFetch(`${BASE}/data/metrics-catalog.json`)).json();
    const metricCount = catalog.categories.reduce((n, c) => n + c.metrics.length, 0);
    const ROE = catalog.categories.flatMap((c) => c.metrics).find((m) => m.key === 'returnOnEquity');
    const ROE_CAT = catalog.categories.find((c) => c.id === ROE.category).name;
    const p2 = await open(browser, adminCookie, 'task-18');
    const page_reload = async (p) => { await p.reload({ waitUntil: 'networkidle0', timeout: 15000 }).catch(() => {}); await sleep(500); };
    const heads = (sel) => p2.$$eval(`${sel} thead th`, (t) => t.map((x) => x.textContent.trim())).catch(() => []);
    const chipLabels = (sel, group) => p2.$$eval(`${sel} button.tc-chip[data-group="${group}"]`, (b) => b.map((x) => x.textContent.trim())).catch(() => []);
    const clickChip = (sel, label) => p2.evaluate((s, l) => { const b = [...document.querySelectorAll(`${s} button.tc-chip`)].find((x) => x.textContent.trim() === l); if (b) b.click(); return Boolean(b); }, sel, label);
    const cells = (sel) => p2.$$eval(`${sel} tbody tr`, (rows) => rows.map((r) => [...r.children].map((c) => c.textContent.trim()))).catch(() => []);
    const vis = (sel) => p2.evaluate((s) => { const e = document.querySelector(s); return Boolean(e) && !e.classList.contains('hidden') && e.getClientRects().length > 0; }, sel);

    // ---- Jobs live line (18.6-18.8): fixture Step_Record
    const stepProgress = { index: 12, total: 40, symbol: 'KBANK.BK', step: 'scoring', stepStartedAt: Date.now() - 4000, market: 'TH', exchange: 'SET', periodIndex: 3, periodTotal: 9, periodName: 'FY2024', okCount: 11, failedCount: 0, writtenCount: 87, budgetLeftMs: 148000, heartbeatAt: Date.now() - 1000 };
    fx.jobs.capture = { running: true, stale: false, source: 'server', startedAt: now - 92000, progress: stepProgress };
    fx.log = { events: [
      { at: now - 1000, symbol: 'KBANK.BK', market: 'TH', step: 'Scoring', detail: 'FY2024 (3 of 9)' },
      { at: now - 3000, symbol: 'AMD', market: 'US', step: 'Failed', detail: HOSTILE },
      { at: now - 5000, symbol: 'SAP.DE', market: 'OTHER', step: 'Wrote', detail: '2 periods (1 added, 1 re-scored), 7 unchanged' }
    ] };
    const logBefore = counts['GET /api/admin/capture/log'] || 0;
    await goto(p2, `${BASE}/admin.html#jobs`);
    const live = (await text(p2, '#admin-jobs')) || '';
    ok(/KBANK\.BK · TH \(SET\)\s+12 of 40/.test(live), 'live line: symbol, market and exchange, and the position "12 of 40"', live.slice(0, 300));
    ok(/Scoring periods 3 of 9 \(FY2024\)/.test(live), 'live line: step with period position and period name');
    ok(/Step time \d+ s/.test(live) && /Heartbeat \d+ s ago/.test(live) && /Time budget left 2 m 28 s/.test(live), 'live line: step time, heartbeat age and time budget left', live);
    ok(/11 ok · 0 failed · 87 periods written/.test(live), 'live line: ok, failed and written counts');
    const bar = await p2.$eval('#admin-jobs [role="progressbar"]', (b) => ({ now: b.getAttribute('aria-valuenow'), width: b.firstElementChild ? b.firstElementChild.style.width : b.style.width })).catch(() => null);
    ok(bar && bar.now === '30' && bar.width === '30%', 'progress bar: filled to the stock position (12 of 40 = 30%)', JSON.stringify(bar));
    // fallback: no step fields
    fx.jobs.capture = { running: true, stale: false, source: 'server', startedAt: now - 92000, progress: { index: 12, total: 40, symbol: 'KBANK.BK' } };
    await goto(p2, `${BASE}/admin.html#jobs`);
    ok(/symbol 12 of 40/i.test((await text(p2, '#admin-jobs')) || '') && !(await p2.$('#admin-jobs .live-step')), 'live line: without step fields it falls back to "symbol 12 of 40" with no step line');
    // activity log table, search, literal text, and the 3 s poll while running
    fx.jobs.capture = { running: true, stale: false, source: 'server', startedAt: now - 92000, progress: stepProgress };
    await goto(p2, `${BASE}/admin.html#jobs`);
    ok(JSON.stringify(await heads('#log-table')) === JSON.stringify(['Time', 'Stock', 'Market', 'Step', 'Detail']), 'activity log: columns Time, Stock, Market, Step, Detail', JSON.stringify(await heads('#log-table')));
    let lg = await cells('#log-table');
    ok(lg.length === 3 && lg[0][1] === 'KBANK.BK' && lg[0][3] === 'Scoring', 'activity log: three events, newest first', JSON.stringify(lg[0]));
    ok(lg.some((r) => r[1] === 'SAP.DE' && r[2] === 'Other'), 'activity log: market OTHER is shown as "Other"');
    ok(Boolean(await p2.$('#log-table .tc-search')) && (await setSearch(p2, '#log-table .tc-search', 'amd')) && (await rowCount(p2, '#log-table')) === 1, 'activity log: search "amd" keeps the one AMD event');
    await setSearch(p2, '#log-table .tc-search', '');
    ok(((await text(p2, '#log-table')) || '').includes(HOSTILE) && (await p2.$('#log-table img')) === null && (await p2.evaluate(() => window.__xss)) === undefined, 'activity log: hostile detail text stays literal');
    const t0 = Date.now();
    const l0 = counts['GET /api/admin/capture/log'] || 0;
    await sleep(7000);
    const polls = (counts['GET /api/admin/capture/log'] || 0) - l0;
    ok(polls >= 2 && polls <= Math.ceil((Date.now() - t0) / 3000) + 2, `activity log: polled about every 3 s while a capture runs (${polls} polls in 7 s)`);
    ok((counts['GET /api/admin/capture/log'] || 0) > logBefore, 'activity log: the log route was requested');
    fx.jobs.capture = { running: false, stale: false, startedAt: null, progress: null };

    // ---- Run history columns and Run_Detail (19.7-19.10, 21.4, 23.9)
    await goto(p2, `${BASE}/admin.html#capture`);
    ok(JSON.stringify(await heads('#runs-table')) === JSON.stringify(['Started', 'Source', 'By', 'Stocks', 'Markets', 'OK', 'Failed', 'Written', 'Duration', 'Resume']), 'run history: columns Started, Source, By, Stocks, Markets, OK, Failed, Written, Duration, Resume', JSON.stringify(await heads('#runs-table')));
    const rr = await cells('#runs-table');
    ok(rr[0][1] === 'server' && rr[0][2] === 'ops@example.com' && rr[0][3] === '6' && rr[0][4] === 'TH 2 · US 3 · Other 1' && rr[0][9] === 'ADI', 'run history: a full server run shows source, By, Stocks, Markets and the Resume stock', JSON.stringify(rr[0]));
    ok(rr[1][1] === 'server (one stock)' && rr[1][3] === '1' && rr[1][4] === 'TH 1', 'run history: a re-capture shows "server (one stock)"', JSON.stringify(rr[1]));
    ok(rr[2][3] === '—' && rr[2][4] === '—', 'run history: a record without results shows dashes for Stocks and Markets', JSON.stringify(rr[2]));
    await p2.evaluate(() => document.querySelectorAll('#runs-table tbody tr')[0].click()); await sleep(300);
    ok(await vis('#run-detail'), 'run detail: selecting a run opens the Run_Detail');
    ok(JSON.stringify(await heads('#run-detail-table')) === JSON.stringify(['#', 'Stock', 'Market', 'Status', 'Time', 'Periods found', 'Added', 'Revised', 'Re-scored', 'Unchanged', 'Note']), 'run detail: columns # to Note', JSON.stringify(await heads('#run-detail-table')));
    ok(JSON.stringify(await chipLabels('#run-detail', 'status')) === JSON.stringify(['All', 'OK', 'Failed', 'Not reached', 'Wrote something']) && JSON.stringify(await chipLabels('#run-detail', 'market')) === JSON.stringify(['All markets', 'TH', 'US', 'Other']), 'run detail: status chips and market chips', JSON.stringify([await chipLabels('#run-detail', 'status'), await chipLabels('#run-detail', 'market')]));
    ok((await rowCount(p2, '#run-detail-table')) === 6 && Boolean(await p2.$('#run-detail-table')) && Boolean(await p2.$('#run-detail .tc-search')) && Boolean(await p2.$('#run-detail th button')), 'run detail: six stocks, with search and sortable headers');
    const names = async () => (await cells('#run-detail-table')).map((r) => r[1]).join();
    await clickChip('#run-detail', 'Failed'); ok((await names()) === 'AMD', 'run detail: chip Failed', await names());
    await clickChip('#run-detail', 'Not reached'); ok((await names()) === 'ADI', 'run detail: chip Not reached', await names());
    await clickChip('#run-detail', 'Wrote something'); ok((await names()) === 'KBANK.BK,NVDA', 'run detail: chip Wrote something (added, revised or re-scored)', await names());
    await clickChip('#run-detail', 'OK'); await clickChip('#run-detail', 'TH'); ok((await names()) === 'KBANK.BK,BBL.BK', 'run detail: chip OK combined with market TH', await names());
    await clickChip('#run-detail', 'US'); ok((await names()) === 'NVDA', 'run detail: chip OK combined with market US', await names());
    await clickChip('#run-detail', 'All'); await clickChip('#run-detail', 'All markets');
    const detail = await cells('#run-detail-table');
    ok(detail[2][3].includes('failed') && detail[2][10].includes('Yahoo returned 429') && detail[4][2] === 'Other' && detail[5][3].includes('not reached') && detail[5][4] === '—', 'run detail: status text, "Other" market, not-reached time shown as a dash', JSON.stringify(detail[2]));
    await p2.evaluate(() => document.querySelectorAll('#runs-table tbody tr')[2].click()); await sleep(300);
    ok(/No per-stock results for this run/.test((await text(p2, '#run-detail')) || ''), 'run detail: a record saved before results existed says "No per-stock results for this run"');
    ok(JSON.stringify(await heads('#periods-table')) === JSON.stringify(['Symbol', 'Market', 'Fiscal years', 'Quarters', 'Latest period']), 'saved periods: Market column after Symbol', JSON.stringify(await heads('#periods-table')));

    // ---- Tracked list (21.3-21.8)
    const big = [];
    for (let i = 0; i < 63; i++) big.push({ symbol: `TH${i}.BK`, market: 'TH', exchange: 'SET', source: 'watchlist (1 users)', fiscalYearCount: 4, quarterCount: 5, latestPeriod: '2025-Q3', lastCapture: '2026-12-03T10:14:00.000Z', lastResult: i === 0 ? 'failed' : 'ok' });
    for (let i = 0; i < 108; i++) big.push({ symbol: `US${i}`, market: 'US', exchange: i === 5 ? null : 'NASDAQ', source: 'peer of TH0.BK', fiscalYearCount: i === 7 ? 0 : 4, quarterCount: 5, latestPeriod: i === 7 ? null : '2025-Q3', lastCapture: i === 6 ? null : '2026-12-02T19:07:00.000Z', lastResult: i === 6 ? null : 'ok' });
    fx.tracked = { symbols: big, total: big.length };
    await goto(p2, `${BASE}/admin.html#tracked`);
    ok(JSON.stringify(await heads('#tracked-table')) === JSON.stringify(['Symbol', 'Market', 'Exchange', 'Source', 'Fiscal years', 'Quarters', 'Latest period', 'Last capture', 'Last result']), 'tracked: columns Symbol, Market, Exchange, Source, Fiscal years, Quarters, Latest period, Last capture, Last result', JSON.stringify(await heads('#tracked-table')));
    ok(JSON.stringify(await chipLabels('#admin-tracked', 'market')) === JSON.stringify(['All', 'TH', 'US', 'Other']), 'tracked: market chips All, TH, US, Other');
    const countLine = () => text(p2, '#tracked-count');
    ok((await countLine()) === '171 tracked · TH 63 · US 108', 'tracked: count line "171 tracked · TH 63 · US 108"', await countLine());
    await clickChip('#admin-tracked', 'US'); await sleep(150);
    ok((await countLine()) === '108 tracked · US 108' && (await rangeText(p2, '#tracked-table')) === 'Rows 1–25 of 108', 'tracked: the US chip changes the count line and the table', `${await countLine()} ${await rangeText(p2, '#tracked-table')}`);
    await clickChip('#admin-tracked', 'All'); await setSearch(p2, '#tracked-table .tc-search', 'th1'); await sleep(200);
    ok((await countLine()) === '11 tracked · TH 11', 'tracked: the count line follows the search text', await countLine());
    await clickChip('#admin-tracked', 'US'); await sleep(150);
    ok((await countLine()) === '0 tracked' && /No matching rows/.test((await text(p2, '#admin-tracked')) || ''), 'tracked: chip and search together (no US symbol contains "th1")', await countLine());
    await clickChip('#admin-tracked', 'Other'); await setSearch(p2, '#tracked-table .tc-search', ''); await sleep(150);
    ok((await countLine()) === '0 tracked', 'tracked: the Other chip with no other-market stocks gives "0 tracked"', await countLine());
    await clickChip('#admin-tracked', 'All'); await setSearch(p2, '#tracked-table .tc-search', 'US5'); await sleep(200);
    const us5 = (await cells('#tracked-table')).find((r) => r[0] === 'US5');
    ok(us5 && us5[2] === '—' && us5[1] === 'US', 'tracked: an unknown exchange shows a dash', JSON.stringify(us5));
    await setSearch(p2, '#tracked-table .tc-search', 'US6'); await sleep(200);
    const us6 = (await cells('#tracked-table')).find((r) => r[0] === 'US6');
    ok(us6 && us6[7] === '—' && us6[8] === '—', 'tracked: never captured shows dashes for Last capture and Last result', JSON.stringify(us6));
    await setSearch(p2, '#tracked-table .tc-search', 'TH0.BK'); await sleep(200);
    const th0 = (await cells('#tracked-table')).find((r) => r[0] === 'TH0.BK');
    ok(th0 && th0[8].includes('failed') && th0[2] === 'SET', 'tracked: the Last result column shows the status of the newest run', JSON.stringify(th0));
    await setSearch(p2, '#tracked-table .tc-search', '');

    // ---- Stock panel (22.1-22.13)
    const FX_PERIODS = [
      { period: 'FY2022', kind: 'annual', periodEnd: '2022-12-31', fiscalLabel: 'FY2022', price: 142.5, capturedAt: '2025-01-15T09:02:00.000Z', revisedAt: null, scoredAt: '2026-01-14T06:40:00.000Z',
        raw: { TotalRevenue: 128.9e9, Inventory: 2.1e9, TaxProvision: 0 }, metrics: { returnOnEquity: { value: 0.098, display: '9.8%', period: 'FY', source: 'self' } }, scores: { returnOnEquity: 3 }, methods: { returnOnEquity: 'hybrid', epsDiluted: 'peer' } },
      { period: 'FY2023', kind: 'annual', periodEnd: '2023-12-31', fiscalLabel: 'FY2023', price: 138, capturedAt: '2025-01-15T09:02:00.000Z', revisedAt: '2025-11-02T06:10:00.000Z', scoredAt: null,
        raw: { TotalRevenue: 135.0e9, Inventory: 2.3e9 }, metrics: {}, scores: {}, methods: {} },
      { period: 'FY2024', kind: 'annual', periodEnd: '2024-12-31', fiscalLabel: 'FY2024', price: 151.75, capturedAt: '2025-11-02T06:10:00.000Z', revisedAt: '2025-11-02T06:10:00.000Z', scoredAt: '2026-01-14T06:40:00.000Z',
        raw: { TotalRevenue: 141.6e9, Inventory: 2.4e9 }, metrics: {}, scores: {}, methods: {} },
      { period: 'FY2025', kind: 'annual', periodEnd: '2025-09-30', fiscalLabel: 'FY2025', price: 149, capturedAt: '2026-01-14T06:40:00.000Z', revisedAt: null, scoredAt: null,
        raw: { TotalRevenue: 145.2e9 }, metrics: {}, scores: {}, methods: {} },
      { period: '2025-Q3', kind: 'quarterly', periodEnd: '2025-09-30', fiscalLabel: 'Q3 2025', price: 149, capturedAt: '2026-01-14T06:40:00.000Z', revisedAt: null, scoredAt: null,
        raw: { TotalRevenue: 36.0e9 }, metrics: {}, scores: {}, methods: {} }
    ];
    fx.stocks['KBANK.BK'] = { symbol: 'KBANK.BK', market: 'TH', exchange: 'SET', currency: 'THB', tracked: { source: 'watchlist (3 users)' }, periods: FX_PERIODS };
    fx.tracked = structuredClone(TRACKED_DEFAULT);
    await goto(p2, `${BASE}/admin.html#tracked`);
    ok(!(await vis('#stock-panel')), 'stock panel: closed while the tracked list is open');
    await p2.evaluate(() => document.querySelector('#tracked-table tbody tr[data-symbol="KBANK.BK"]')?.click()); await sleep(500);
    ok(new URL(p2.url()).hash === '#tracked/KBANK.BK' && (await vis('#stock-panel')), 'stock panel: selecting a tracked row opens it and sets #tracked/KBANK.BK', p2.url());
    const header = (await text(p2, '#stock-panel .stock-header')) || '';
    ok(/KBANK\.BK · TH · SET · values in THB · watchlist \(3 users\) · 5 saved periods/.test(header), 'stock panel: header with symbol, market, exchange, currency, source and saved period count', header);
    const gridHead = () => p2.$$eval('#stock-panel table.stock-grid thead th', (t) => t.map((x) => x.textContent.trim()));
    const grid = () => cells('#stock-panel table.stock-grid');
    ok(JSON.stringify(await gridHead()) === JSON.stringify(['Line item', 'Reported', 'FY2022', 'FY2023', 'FY2024', 'FY2025']), 'stock panel: Annual is the default view with one column per annual period', JSON.stringify(await gridHead()));
    ok((await p2.$$eval('#stock-panel [role="tab"]', (t) => t.map((x) => x.textContent.trim()))).join() === 'Statement items,Metrics,Scores', 'stock panel: three tabs');
    let g = await grid();
    const items = g.length;
    const rev = g.find((r) => r[0] === 'Total revenue');
    const inv = g.find((r) => r[0] === 'Inventory');
    const tax = g.find((r) => r[0] === 'Tax provision');
    ok(items === 38 && rev && rev.slice(1).join('|') === '4 of 4|128.9B|135.0B|141.6B|145.2B', 'statement items: one row per statement item (38), "Reported 4 of 4" and compact values', JSON.stringify(rev));
    ok(inv && inv.slice(1).join('|') === '3 of 4|2.1B|2.3B|2.4B|missing', 'statement items: a line item Yahoo did not report shows "missing" and "3 of 4"', JSON.stringify(inv));
    ok(tax && tax[2] === '0' && tax.slice(3).every((c) => c === 'missing'), 'statement items: a reported zero shows 0, an unreported value shows "missing"', JSON.stringify(tax));
    const missing = await p2.$$eval('#stock-panel table.stock-grid td.missing', (c) => c.map((x) => x.textContent.trim()));
    ok(missing.length > 0 && missing.every((c) => c === 'missing'), 'statement items: every missing cell reads "missing" and never 0', JSON.stringify(missing.slice(0, 5)));
    const strip = (await text(p2, '#stock-panel table.stock-summary')) || '';
    ok(/Period end/.test(strip) && /2022-12-31/.test(strip) && /142\.50 THB/.test(strip) && /Captured/.test(strip) && /Revised/.test(strip) && /Re-scored/.test(strip) && /Saved/.test(strip), 'summary strip: period end, close price with currency, captured, revised, re-scored and saved rows', strip.slice(0, 400));
    ok(/3 items · 1 metrics · 1 scores/.test(strip) && /2025-11-02 \d\d:\d\d/.test(strip), 'summary strip: saved counts and timestamps', strip);
    // search filters the rows of the active tab
    ok(await setSearch(p2, '#stock-search', 'inventory'), 'stock panel: the search box exists');
    await sleep(150);
    g = await grid();
    ok(g.length === 1 && g[0][0] === 'Inventory', 'stock panel: search "inventory" keeps the Inventory row', JSON.stringify(g.map((r) => r[0])));
    await setSearch(p2, '#stock-search', '2.4b'); await sleep(150);
    ok((await grid()).map((r) => r[0]).join() === 'Inventory', 'stock panel: search matches any text shown in the row (a value)');
    await setSearch(p2, '#stock-search', '');
    // toggle
    await clickSel(p2, '#stock-panel button[data-kind="quarterly"]'); await sleep(200);
    ok(JSON.stringify(await gridHead()) === JSON.stringify(['Line item', 'Reported', '2025-Q3']) && (await p2.$eval('#stock-panel button[data-kind="quarterly"]', (b) => b.getAttribute('aria-pressed'))) === 'true', 'stock panel: the Quarterly toggle shows only quarterly periods', JSON.stringify(await gridHead()));
    await clickSel(p2, '#stock-panel button[data-kind="annual"]'); await sleep(200);
    // metrics tab
    await p2.evaluate(() => [...document.querySelectorAll('#stock-panel [role="tab"]')].find((t) => t.textContent.trim() === 'Metrics').click()); await sleep(250);
    ok(JSON.stringify(await gridHead()) === JSON.stringify(['Metric', 'Category', 'FY2022', 'FY2023', 'FY2024', 'FY2025']), 'metrics tab: columns Metric, Category and one per period', JSON.stringify(await gridHead()));
    g = await grid();
    const roe = g.find((r) => r[0] === ROE.name);
    ok(g.length === metricCount && roe && roe[1] === ROE_CAT && roe[2] === '9.8% · FY' && roe.slice(3).every((c) => c === 'missing'), `metrics tab: one row per catalog metric (${metricCount}), category, "value · basis" or "missing"`, JSON.stringify(roe));
    // scores tab
    await p2.evaluate(() => [...document.querySelectorAll('#stock-panel [role="tab"]')].find((t) => t.textContent.trim() === 'Scores').click()); await sleep(250);
    g = await grid();
    const roeScore = g.find((r) => r[0] === `${ROE.name} score`);
    const eps = g.find((r) => r[0] === 'EPS (Diluted) score');
    ok(roeScore && roeScore[1] === '3 · hybrid', 'scores tab: the saved score and its method', JSON.stringify(roeScore));
    ok(eps && eps.slice(1).every((c) => c === 'not scored · no value'), 'scores tab: "not scored · <reason>" when no score is saved', JSON.stringify(eps));
    // routing: reload, back, close, invalid and unknown symbols
    await page_reload(p2);
    ok(await vis('#stock-panel') && new URL(p2.url()).hash === '#tracked/KBANK.BK', 'stock panel: a reload on #tracked/KBANK.BK shows the panel');
    await clickSel(p2, '#stock-close'); await sleep(300);
    ok(new URL(p2.url()).hash === '#tracked' && !(await vis('#stock-panel')) && (await vis('#tracked-table')), 'stock panel: Close returns to the tracked list and sets #tracked', p2.url());
    await p2.evaluate(() => history.back()); await sleep(400);
    ok(await vis('#stock-panel'), 'stock panel: Back after Close shows the panel again');
    await p2.evaluate(() => history.forward()); await sleep(400);
    ok(!(await vis('#stock-panel')), 'stock panel: Forward shows the list again');
    for (const bad of ['bad!sym', 'GHOST']) {
      await goto(p2, `${BASE}/admin.html#tracked/${encodeURIComponent(bad)}`);
      const msg = (await text(p2, '#stock-panel')) || '';
      ok(/invalid or unknown/i.test(msg) && Boolean(await p2.$('#stock-close')) && !(await p2.$('#stock-panel table.stock-grid')), `stock panel: "${bad}" shows the invalid or unknown message with a Close button`, msg.slice(0, 120));
    }
    ok(!log.some((k) => /stocks\/bad/i.test(k)), 'stock panel: a symbol that fails the Symbol_Rule is not even requested');

    // ---- Re-capture (23.1, 23.9, 23.11-23.14)
    const entry = (period, section, item, change, before, after) => ({ period, section, item, change, before, after });
    const changes = [
      entry('2025-Q4', 'raw', 'TotalRevenue', 'added', null, 36e9), entry('2025-Q4', 'raw', 'Inventory', 'added', null, 2e9), entry('2025-Q4', 'raw', 'NetIncome', 'added', null, 5e9),
      entry('FY2024', 'raw', 'TotalRevenue', 'revised', 141.2e9, 141.6e9), entry('FY2024', 'raw', HOSTILE, 'revised', 1, 2),
      ...Array.from({ length: 27 }, (_, i) => entry('FY2024', 'scores', 'returnOnEquity', 're-scored', i, i + 1))
    ];
    fx.recapture = { status: 200, body: { ms: 5100, added: 1, revised: 1, rescored: 2, unchanged: 6, changes } };
    await goto(p2, `${BASE}/admin.html#tracked/KBANK.BK`);
    ok(Boolean(await p2.$('#stock-recapture')) && /Re-capture this stock/.test((await text(p2, '#stock-recapture')) || ''), 're-capture: the "Re-capture this stock" button is shown');
    ok((await btnDisabled(p2, 'Re-capture this stock')) === false, 're-capture: the button is enabled when no capture runs');
    const gets0 = counts['GET /api/admin/stocks/:symbol'] || 0;
    await clickSel(p2, '#stock-recapture'); await sleep(700);
    ok((counts['POST /api/admin/stocks/:symbol/capture'] || 0) === 1, 're-capture: one POST /api/admin/stocks/KBANK.BK/capture');
    const summary = (await text(p2, '#recapture-summary')) || '';
    ok(summary === 'Re-captured KBANK.BK in 5.1 s · 1 period added · 1 revised · 2 re-scored · 6 unchanged', 're-capture: the summary line', summary);
    ok((await rowCount(p2, '#recapture-table')) === 25 && (await rangeText(p2, '#recapture-table')) === 'Rows 1–25 of 30', 're-capture: the Change_Entry table pages at 25 rows (an added period is one row)', `${await rowCount(p2, '#recapture-table')} ${await rangeText(p2, '#recapture-table')}`);
    ok(JSON.stringify(await heads('#recapture-table')) === JSON.stringify(['Period', 'Change', 'Item', 'Before', 'After']), 're-capture: columns Period, Change, Item, Before, After');
    const ch = await cells('#recapture-table');
    ok(ch[0].join('|') === '2025-Q4|added|—|—|new period (3 items)' && ch[1].join('|') === 'FY2024|revised|Total revenue|141.2B|141.6B', 're-capture: an added period is one row, a revised value shows before and after', JSON.stringify(ch.slice(0, 2)));
    ok(((await text(p2, '#recapture-table')) || '').includes(HOSTILE) && (await p2.$('#recapture-table img')) === null && (await p2.evaluate(() => window.__xss)) === undefined, 're-capture: hostile item text stays literal');
    ok((counts['GET /api/admin/stocks/:symbol'] || 0) > gets0, 're-capture: the saved data is reloaded after the response');
    fx.recapture = { status: 200, body: { ms: 1200, added: 0, revised: 0, rescored: 0, unchanged: 9, changes: [] } };
    await clickSel(p2, '#stock-recapture'); await sleep(600);
    ok(((await text(p2, '#recapture-summary')) || '') === 'No changes' && !(await p2.$('#recapture-table tbody tr')), 're-capture: no changes shows "No changes"', await text(p2, '#recapture-summary'));
    fx.recapture = { status: 409, body: { error: 'A capture is already running' } };
    await clickSel(p2, '#stock-recapture'); await sleep(600);
    ok(/A capture is already running/.test((await text(p2, '#recapture-summary')) || ''), 're-capture: a 409 shows its message', await text(p2, '#recapture-summary'));
    // busy while any capture runs
    fx.jobs.capture = { running: true, stale: false, source: 'cli', startedAt: now - 5000, progress: { index: 1, total: 4, symbol: 'AAA' } };
    await goto(p2, `${BASE}/admin.html#tracked/KBANK.BK`); await sleep(400);
    ok((await btnDisabled(p2, 'Re-capture this stock')) === true && /A capture is already running/.test((await p2.$eval('#stock-recapture', (b) => b.title + ' ' + (b.parentElement?.innerText || ''))) || ''), 're-capture: the button is disabled with "A capture is already running" while any capture runs');
    fx.jobs.capture = { running: false, stale: false, startedAt: null, progress: null };
    await sleep(3500);
    await goto(p2, `${BASE}/admin.html#tracked/KBANK.BK`);
    ok((await btnDisabled(p2, 'Re-capture this stock')) === false, 're-capture: the button is enabled again when the capture ends');
    // Lambda: the system response says so, the button is hidden
    fx.system.runtime = 'lambda';
    await goto(p2, `${BASE}/admin.html#tracked/KBANK.BK`); await sleep(300);
    ok(await vis('#stock-panel') && !(await p2.$('#stock-recapture')), 're-capture: the button is hidden when the runtime is lambda');
    delete fx.system.runtime;
    ok(p2.__errors.length === 0, 'no page errors across the task 18 views', p2.__errors.join(' | '));
    fx.tracked = structuredClone(TRACKED_DEFAULT);
    fx.recapture = { status: 200, body: { ms: 5100, added: 1, revised: 1, rescored: 2, unchanged: 6, changes: [] } };
    await p2.close();
  }
  // ---- clear resume point: confirm first (6.1, 6.4)
  const before = counts['POST /api/admin/capture/resume/clear'] || 0;
  page.__accept = false;
  const clicked = await clickByText(page, 'Clear resume point');
  await sleep(500);
  ok(clicked && page.__dialogs.length === 1, 'clear resume point: asks for confirmation', String(page.__dialogs.length));
  ok((counts['POST /api/admin/capture/resume/clear'] || 0) === before, 'declining the confirmation sends no request');
  page.__accept = true;
  await clickByText(page, 'Clear resume point');
  await sleep(900);
  ok((counts['POST /api/admin/capture/resume/clear'] || 0) === before + 1, 'confirming sends the clear request once');
  ok(/cleared|confirm/i.test((await text(page, '#admin-capture')) || '') && /Resume point: none/.test((await text(page, '#admin-capture')) || ''), 'after clearing: a message shows and the capture status is refreshed');

  // ---- start capture: disabled while starting/running, 3 s polling, reload on end (5.5, 5.6, 5.9, 8.2, 8.7)
  {
    const startedAt = Date.now();
    fx.onRun = () => {
      fx.jobs.capture = { running: true, stale: false, source: 'server', startedAt, progress: { index: 12, total: 40, symbol: 'KBANK' } };
      fx.capture.progress = { startedAt, index: 12, total: 40, symbol: 'KBANK', source: 'server', heartbeatAt: Date.now() };
      return [202, { runId: 'r1' }];
    };
    const jobsBefore = counts['GET /api/admin/jobs'] || 0;
    const capBefore = counts['GET /api/admin/capture'] || 0;
    await clickByText(page, 'Start capture now');
    await sleep(700);
    ok((counts['POST /api/admin/capture/run'] || 0) === 1, 'start capture: one POST /api/admin/capture/run');
    ok((await btnDisabled(page, 'Start capture now')) === true, 'start capture: the button is disabled while the capture runs');
    await show(page, 'jobs');
    ok(/symbol 12 of 40/i.test(await bodyText(page)), 'jobs/capture: shows "symbol 12 of 40"');
    ok(/server/i.test((await text(page, '#admin-jobs')) || ''), 'jobs: shows the capture source');
    const t0 = Date.now();
    await sleep(7000);
    const polls = (counts['GET /api/admin/jobs'] || 0) - jobsBefore;
    const dt = (Date.now() - t0) / 1000;
    ok(polls >= Math.floor(dt / 3) - 0 && polls <= Math.ceil(dt / 3) + 2 && polls >= 2, `jobs polls about every 3 s while running (${polls} polls in ${dt.toFixed(1)} s)`);
    const capPolls = (counts['GET /api/admin/capture'] || 0) - capBefore;
    ok(capPolls >= 1, 'the capture status is polled while the page\'s own capture runs', String(capPolls));
    // the run ends: capture status is reloaded once with the result counts
    fx.jobs.capture = { running: false, stale: false, startedAt: null, progress: null };
    fx.capture.progress = null;
    fx.capture.lastRun = { ...run(0), done: 41, failed: 0, failures: [], source: 'server', startedBy: ADMIN_EMAIL };
    await sleep(4500);
    await show(page, 'capture');
    ok((await btnDisabled(page, 'Start capture now')) === false, 'when the capture ends the button is enabled again');
    ok((await sortAttr(page, '#runs-table', 1)) === 'ascending' && (await page.$eval('#failures-table .tc-search', (i) => i.value).catch(() => null)) === 'XOM',
      'runs-table sort and failures-table search survive the automatic refresh after the capture ends');
    ok(/\b41\b/.test((await text(page, '#admin-capture')) || ''), 'when the capture ends the new result counts are shown');
    const capAfter = counts['GET /api/admin/capture'] || 0;
    await sleep(4000);
    ok((counts['GET /api/admin/capture'] || 0) === capAfter, 'the capture status is no longer polled after the run ends');
    fx.onRun = null;
  }

  // ---- idle Jobs polling is 30 s (8.7)
  {
    const j0 = counts['GET /api/admin/jobs'] || 0;
    await sleep(8000);
    ok((counts['GET /api/admin/jobs'] || 0) - j0 <= 1, 'jobs: idle polling is slower than 3 s (30 s)');
  }

  // ---- stale and CLI (8.6)
  fx.jobs.capture = { running: false, stale: true, source: 'cli', startedAt: now - 600000, progress: { index: 4, total: 40, symbol: 'KBANK' } };
  await goto(page, `${BASE}/admin.html#jobs`);
  ok(/stale \(no heartbeat for more than 3 minutes\)/.test(await bodyText(page)), 'jobs: a stale capture is labelled "stale (no heartbeat for more than 3 minutes)"');
  fx.jobs.capture = { running: false, stale: false, startedAt: null, progress: null };
  fx.jobs.backtest = { running: true, startedAt: now - 30000, progress: null };
  await goto(page, `${BASE}/admin.html#jobs`);
  ok(/backtest/i.test((await text(page, '#admin-jobs')) || '') && /running/i.test((await text(page, '#admin-jobs')) || ''), 'jobs: a running backtest is shown with its state');
  fx.jobs.backtest = { running: false, startedAt: null, progress: null };

  // ---- empty records: "no capture has run yet" (3.5)
  Object.assign(fx.capture, { lastRun: null, resume: null, progress: null, runs: [], periods: [] });
  await goto(page, `${BASE}/admin.html#capture`);
  ok(/no capture has run yet/i.test((await text(page, '#admin-capture')) || ''), 'capture: "no capture has run yet" when there are no records');

  // ---- 502 shows its message in the capture section only (3.6)
  fx.captureStatus = 502;
  await goto(page, `${BASE}/admin.html#capture`);
  ok(/Capture records are unavailable/.test((await text(page, '#admin-capture')) || ''), 'capture: a 502 shows its message in the capture section');
  await show(page, 'system');
  ok(!/Capture records are unavailable/.test((await text(page, '#admin-system')) || '') && /cat123abc456/.test((await text(page, '#admin-system')) || ''), 'a 502 in capture leaves the system section intact');
  fx.captureStatus = 200;

  ok(page.__errors.length === 0, 'no page errors across the admin states', page.__errors.join(' | '));
  await page.close();
} catch (e) {
  console.log(`FAIL unexpected error: ${e.stack || e.message}`);
  fail++;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.kill();
  if (adminCookie) await cog.send(new C.AdminDeleteUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN_EMAIL })).catch(() => {});
}
console.log(fail ? `\n${fail} FAILED` : '\nAll admin UI checks passed');
process.exit(fail ? 1 : 0);
