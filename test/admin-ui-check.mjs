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
const run = (i) => ({ startedAt: now - (i + 1) * 3600000, endedAt: now - (i + 1) * 3600000 + 120000, done: 38 - i, failed: i === 0 ? 2 : 0, written: 50 + i,
  resumePointRemains: false, source: 'cli', startedBy: null, failures: i === 0 ? [{ symbol: 'XOM', error: 'Symbol not found: XOM.BK' }, { symbol: 'BAD', error: HOSTILE }] : [] });
const fx = {
  system: { health: { dynamodb: { status: 'ok', ms: 12, host: 'localhost', port: 8000, local: true }, cognito: { status: 'ok', ms: 140 }, yahoo: { status: 'failed', ms: 3000, error: 'timeout' } },
    tables: ['cache', 'snapshots', 'sessions', 'users', 'periods', 'backtests'].map((n, i) => ({ name: `tbl-${n}`, itemCount: 100 + i, error: null })),
    catalogVersion: 'cat123abc456', serverStartedAt: '2025-11-29T02:00:00.000Z', nodeVersion: 'v22.11.0' },
  capture: { lastRun: run(0), resume: { symbol: 'KBANK', index: 11, savedAt: now - 1000 }, progress: null, runs: Array.from({ length: 20 }, (_, i) => run(i)),
    periods: [{ symbol: 'KBANK', fiscalYearCount: 6, quarterCount: 18, latestPeriod: '2025-Q3' }, { symbol: 'EMPTYSYM', fiscalYearCount: 0, quarterCount: 0, latestPeriod: null }] },
  tracked: { symbols: [{ symbol: 'KBANK', source: 'watchlist (3 users)', lastCapture: '2025-11-20T08:00:00.000Z' }, { symbol: 'NEVERSYM', source: 'peer of KBANK', lastCapture: null }], total: 2 },
  jobs: { capture: { running: false, stale: false, startedAt: null, progress: null }, backtest: { running: false, startedAt: null, progress: null } },
  captureStatus: 200,
  runStatus: 202
};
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
    log.push(key);
    const json = (status, body) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (key === 'GET /api/admin/system') return json(200, fx.system);
    if (key === 'GET /api/admin/capture') return fx.captureStatus === 200 ? json(200, fx.capture) : json(fx.captureStatus, { error: 'Capture records are unavailable (cache read failed)' });
    if (key === 'GET /api/admin/tracked') return json(200, fx.tracked);
    if (key === 'GET /api/admin/jobs') return json(200, fx.jobs);
    if (key === 'POST /api/admin/capture/run') return fx.onRun ? json(...fx.onRun()) : json(202, { runId: 'r1' });
    if (key === 'POST /api/admin/capture/resume/clear') { fx.capture.resume = null; return json(200, { ok: true }); }
    return json(404, { error: 'Not found' });
  });
  return page;
}
const text = (page, sel) => page.$eval(sel, (e) => e.innerText).catch(() => null);
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const goto = async (page, url) => { await page.goto(url, { waitUntil: 'networkidle0', timeout: 15000 }).catch(() => {}); await sleep(400); };
const clickByText = (page, label) => page.evaluate((l) => { const b = [...document.querySelectorAll('button, a')].find((x) => x.textContent.trim().toLowerCase() === l.toLowerCase()); if (b) b.click(); return Boolean(b); }, label);
const btnDisabled = (page, label) => page.evaluate((l) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().toLowerCase() === l.toLowerCase()); return b ? b.disabled : null; }, label);
const adminCalls = () => log.length;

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

  const tr = (await text(page, '#admin-tracked')) || '';
  ok(/watchlist \(3 users\)/.test(tr) && /peer of KBANK/.test(tr), 'tracked: source column');
  const neverRow = await page.evaluate(() => { const r = [...document.querySelectorAll('#admin-tracked tr')].find((x) => x.textContent.includes('NEVERSYM')); return r ? [...r.children].map((c) => c.textContent.trim()) : null; });
  ok(neverRow && neverRow.some((c) => /^[-–—]$/.test(c)), 'tracked: a never-captured symbol shows a dash', JSON.stringify(neverRow));
  ok(/\b2\b/.test(tr), 'tracked: total number of symbols shown');

  // ---- hostile text stays text (13.1, Property 16)
  ok(cap.includes(HOSTILE), 'a fixture error text with markup renders as literal text');
  ok((await page.$('#admin-capture img')) === null && (await page.evaluate(() => window.__xss)) === undefined, 'that text created no img element and ran no script');

  ok(page.__errors.length === 0, 'no page errors on the admin view', page.__errors.join(' | '));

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
  ok(/cleared|confirm/i.test((await text(page, '#admin-capture')) || '') && !/KBANK.*11/s.test((await text(page, '#admin-capture')).split('Resume')[1] || ''), 'after clearing: a message shows and the capture status is refreshed');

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
    ok((await btnDisabled(page, 'Start capture now')) === false, 'when the capture ends the button is enabled again');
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
  await goto(page, `${BASE}/admin.html`);
  ok(/stale \(no heartbeat for more than 3 minutes\)/.test(await bodyText(page)), 'jobs: a stale capture is labelled "stale (no heartbeat for more than 3 minutes)"');
  fx.jobs.capture = { running: false, stale: false, startedAt: null, progress: null };
  fx.jobs.backtest = { running: true, startedAt: now - 30000, progress: null };
  await goto(page, `${BASE}/admin.html`);
  ok(/backtest/i.test((await text(page, '#admin-jobs')) || '') && /running/i.test((await text(page, '#admin-jobs')) || ''), 'jobs: a running backtest is shown with its state');
  fx.jobs.backtest = { running: false, startedAt: null, progress: null };

  // ---- empty records: "no capture has run yet" (3.5)
  Object.assign(fx.capture, { lastRun: null, resume: null, progress: null, runs: [], periods: [] });
  await goto(page, `${BASE}/admin.html`);
  ok(/no capture has run yet/i.test((await text(page, '#admin-capture')) || ''), 'capture: "no capture has run yet" when there are no records');

  // ---- 502 shows its message in the capture section only (3.6)
  fx.captureStatus = 502;
  await goto(page, `${BASE}/admin.html`);
  ok(/Capture records are unavailable/.test((await text(page, '#admin-capture')) || ''), 'capture: a 502 shows its message in the capture section');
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
