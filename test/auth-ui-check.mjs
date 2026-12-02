// Real-browser test of the sign-in screens, account panel, watchlist and user management (on admin.html, #admin-users).
// Needs a running server (BASE_URL, default http://localhost:3000), DynamoDB Local and the AWS
// Emulator after `npm run seed:auth`. Creates throwaway users and deletes them at the end.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import puppeteer from 'puppeteer-core';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
const require = createRequire(import.meta.url);
const awsLocal = require('../lib/aws-local.js');
const { createStore } = require('../lib/store.js');

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const env = JSON.parse(fs.readFileSync('env.auth.local.json', 'utf8'));
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const cog = new C.CognitoIdentityProviderClient(sdk);
const sqs = new SQSClient(sdk);
const store = createStore({ endpoint: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000', logger: { log() {}, error() {} } });
const tag = crypto.randomBytes(3).toString('hex');
const ADMIN = `ui-admin-${tag}@example.com`;
const USER = `ui-user-${tag}@example.com`;
const PW = (n) => `Ui-${tag}-${n}!Aa9`;
const SHOTS = process.env.SHOTS === '1';
let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail && !cond ? ' - ' + detail : ''}`); };

async function nextCode(email, trigger, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs;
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
  throw new Error(`no ${trigger} for ${email}`);
}
const TEMP = 'CustomEmailSender_AdminCreateUser', OTP = 'CustomEmailSender_Authentication', RESET = 'CustomEmailSender_ForgotPassword';

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
const errors = [];
async function newPage() {
  const ctx = await browser.createBrowserContext();   // separate cookie jar per "person"
  const p = await ctx.newPage();
  await p.setViewport({ width: 1400, height: 1000 });
  p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/401|404|status of 4\d\d/.test(m.text())) errors.push(`console: ${m.text()}`); });
  return p;
}
// getClientRects, not offsetParent: offsetParent is null for position:fixed panels
const visible = (p, sel) => p.$eval(sel, (el) => !el.closest('.hidden') && el.getClientRects().length > 0).catch(() => false);
const waitVisible = (p, sel, timeout = 20000) => p.waitForFunction((s) => { const el = document.querySelector(s); return el && !el.closest('.hidden') && el.getClientRects().length > 0; }, { timeout }, sel);
const text = (p, sel) => p.$eval(sel, (el) => el.textContent.trim()).catch(() => '');
async function fill(p, sel, value) { await p.$eval(sel, (el) => { el.value = ''; }); await p.type(sel, value); }
async function submit(p, formId) { await p.$eval(`#${formId} button[type=submit]`, (b) => b.click()); }
const shot = (p, name) => (SHOTS ? p.screenshot({ path: `test/screenshot-auth-${name}.png` }) : null);

async function firstSignIn(p, email, temp, newPw) {
  await p.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await waitVisible(p, '#auth-signin');
  await fill(p, '#signin-email', email); await fill(p, '#signin-password', temp);
  await submit(p, 'auth-signin');
  await waitVisible(p, '#auth-new-password');
  await fill(p, '#new-password', newPw); await fill(p, '#new-password-confirm', newPw);
  await submit(p, 'auth-new-password');
  await waitVisible(p, '#auth-otp');
  await fill(p, '#otp-code', await nextCode(email, OTP));
  await submit(p, 'auth-otp');
  await waitVisible(p, '#account-bar');
}
async function signIn(p, email, pw) {
  await p.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await waitVisible(p, '#auth-signin');
  await fill(p, '#signin-email', email); await fill(p, '#signin-password', pw);
  await submit(p, 'auth-signin');
  await waitVisible(p, '#auth-otp');
  await fill(p, '#otp-code', await nextCode(email, OTP));
  await submit(p, 'auth-otp');
  await waitVisible(p, '#account-bar');
}
async function loadSymbol(p, sym) {
  await fill(p, '#symbol-input', sym);
  await p.click('#load-btn');
  await p.waitForFunction((s) => document.getElementById('stock-symbol')?.textContent.trim() === s && !document.querySelector('.stock-overview').classList.contains('hidden'), { timeout: 60000 }, sym);
}
async function userRow(p, email) {
  await p.waitForFunction((e) => document.querySelector(`#users-body tr[data-email="${e}"]`), { timeout: 15000 }, email);
}

const created = [];
try {
  // ---- a throwaway admin, created directly in Cognito ----
  await cog.send(new C.AdminCreateUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN, DesiredDeliveryMediums: ['EMAIL'],
    UserAttributes: [{ Name: 'email', Value: ADMIN }, { Name: 'email_verified', Value: 'true' }] }));
  created.push(ADMIN);
  await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
  await cog.send(new C.AdminAddUserToGroupCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN, GroupName: 'admin' }));
  const adminTemp = await nextCode(ADMIN, TEMP);

  // ---- signed out: only the sign-in screen ----
  const a = await newPage();
  await a.goto(BASE + '/', { waitUntil: 'networkidle0' });
  ok(await visible(a, '#auth-signin'), 'signed out: sign-in form shown');
  ok(!(await visible(a, '.dashboard-header')) && !(await visible(a, '#symbol-input')), '  dashboard and search hidden');
  ok(/invitation/i.test(await text(a, '#auth-signin .auth-intro')), '  says accounts are by invitation');
  ok(!(await a.$('#auth-signup')), '  no sign-up form');
  await shot(a, 'signin');

  // wrong password
  await fill(a, '#signin-email', ADMIN); await fill(a, '#signin-password', 'Wrong-Password-1!');
  await submit(a, 'auth-signin');
  await waitVisible(a, '#auth-message');
  ok(/incorrect email or password/i.test(await text(a, '#auth-message')), 'wrong password: message shown');
  ok(await a.$eval('#signin-password', (el) => el.value === ''), '  password field cleared');

  // first sign-in: temporary password -> new password (mismatch, then weak, then good) -> OTP
  await fill(a, '#signin-email', ADMIN); await fill(a, '#signin-password', adminTemp);
  await submit(a, 'auth-signin');
  await waitVisible(a, '#auth-new-password');
  ok(true, 'temporary password: "Set a new password" screen');
  await fill(a, '#new-password', PW('a1')); await fill(a, '#new-password-confirm', PW('a2'));
  await submit(a, 'auth-new-password');
  await a.waitForFunction(() => /do not match/.test(document.getElementById('auth-message').textContent));
  ok(true, '  mismatched passwords: message, stays on the screen');
  await fill(a, '#new-password', 'weakpassword1'); await fill(a, '#new-password-confirm', 'weakpassword1');
  await submit(a, 'auth-new-password');
  await a.waitForFunction(() => /12 characters/.test(document.getElementById('auth-message').textContent));
  ok(await visible(a, '#auth-new-password'), '  weak password: policy message, stays on the screen');
  await fill(a, '#new-password', PW('admin')); await fill(a, '#new-password-confirm', PW('admin'));
  await submit(a, 'auth-new-password');
  await waitVisible(a, '#auth-otp');
  ok(true, '  good password: "Check your email" screen');
  await shot(a, 'otp');
  const code = await nextCode(ADMIN, OTP);
  await fill(a, '#otp-code', code.replace(/\d/g, (d) => String((+d + 5) % 10)));
  await submit(a, 'auth-otp');
  await a.waitForFunction(() => /incorrect code/i.test(document.getElementById('auth-message').textContent));
  ok(await visible(a, '#auth-otp'), 'wrong code: message, stays on the code screen');
  await fill(a, '#otp-code', code);
  await submit(a, 'auth-otp');
  await waitVisible(a, '#account-bar');
  ok(!(await visible(a, '#auth-screen')) && await visible(a, '#symbol-input'), 'right code: dashboard shown, sign-in screen gone');
  ok((await text(a, '#account-name')) === ADMIN, '  header shows the email');
  ok(await a.$eval('a[href="admin.html"]', (el) => !el.closest('.hidden') && el.getClientRects().length > 0 && /admin/i.test(el.textContent)).catch(() => false), '  admin sees the "Admin" link to admin.html');
  ok(!(await a.$('#users-btn')) && !(await a.$('#users-panel')), '  dashboard has no Users button and no Users panel');
  ok(await a.evaluate(() => !document.cookie.includes('sd_session')), '  session cookie is not readable by page JavaScript (HttpOnly)');

  // ---- dashboard works, watchlist star ----
  await loadSymbol(a, 'KBANK.BK');
  ok(true, 'signed in: KBANK.BK loads');
  ok((await text(a, '#watch-star')) === '☆' && await a.$eval('#watch-star', (el) => el.getAttribute('aria-pressed') === 'false'), '  star is empty');
  ok(/Star a stock/.test(await text(a, '#watchlist-items')), '  watchlist shows the empty hint');
  await a.click('#watch-star');
  await a.waitForFunction(() => document.querySelector('#watchlist-items .watch-item')?.textContent === 'KBANK.BK');
  ok((await text(a, '#watch-star')) === '★', 'star click: filled star, KBANK.BK in the watchlist');
  await loadSymbol(a, 'TSLA');
  ok((await text(a, '#watch-star')) === '☆', '  TSLA: star is empty again');
  await a.click('#watch-star');
  await a.waitForFunction(() => document.querySelectorAll('#watchlist-items .watch-item').length === 2);
  await a.reload({ waitUntil: 'networkidle0' });
  await waitVisible(a, '#account-bar');
  ok(await a.$$eval('#watchlist-items .watch-item', (els) => els.map((e) => e.textContent).join(',')) === 'KBANK.BK,TSLA', 'after reload: still signed in, watchlist KBANK.BK,TSLA kept');
  await a.click('#watchlist-items .watch-item');
  await a.waitForFunction(() => document.getElementById('stock-symbol')?.textContent.trim() === 'KBANK.BK', { timeout: 60000 });
  ok((await text(a, '#watch-star')) === '★', 'clicking a watchlist item loads it, star filled');
  await a.click('#watch-star');
  await a.waitForFunction(() => document.querySelectorAll('#watchlist-items .watch-item').length === 1);
  ok((await text(a, '#watchlist-items')) === 'TSLA', 'star click again removes KBANK.BK');
  await shot(a, 'dashboard');

  // ---- account panel: display name ----
  await a.click('#account-btn');
  await waitVisible(a, '#account-panel');
  ok((await text(a, '#account-email')).includes(ADMIN) && /administrator/.test(await text(a, '#account-email')), 'Account panel shows the email and administrator');
  await fill(a, '#profile-name', 'Kung <b>Admin</b>');
  await a.$eval('#profile-form button[type=submit]', (b) => b.click());
  await a.waitForFunction(() => document.getElementById('profile-msg').textContent.length > 0);
  ok(/no < or >/.test(await text(a, '#profile-msg')), '  name with < > is refused by the server');
  await fill(a, '#profile-name', 'Kung Admin');
  await a.$eval('#profile-form button[type=submit]', (b) => b.click());
  await a.waitForFunction(() => document.getElementById('account-name').textContent === 'Kung Admin');
  ok(true, '  saved name shows in the header');
  await a.keyboard.press('Escape');
  ok(!(await visible(a, '#account-panel')), '  Escape closes the panel');

  // ---- Users page: invite, resend ----
  await a.click('a[href="admin.html"]');
  await a.waitForFunction(() => location.pathname.endsWith('/admin.html'), { timeout: 15000 });
  await a.evaluate(() => { location.hash = '#users'; });   // the admin page opens on System
  await waitVisible(a, '#admin-users');
  await userRow(a, ADMIN);
  ok((await a.$eval(`#users-body tr[data-email="${ADMIN}"]`, (tr) => tr.textContent)).includes('You'), 'Admin page (#admin-users) lists the admin as "You" with no actions');
  await fill(a, '#invite-email', 'not-an-email');
  await a.$eval('#invite-form button[type=submit]', (b) => b.click());
  await a.waitForFunction(() => /valid email/i.test(document.getElementById('users-msg').textContent));
  ok(true, '  invalid email: message');
  await fill(a, '#invite-email', USER);
  await a.$eval('#invite-form button[type=submit]', (b) => b.click());
  await userRow(a, USER);
  created.push(USER);
  ok(/Invitation sent/.test(await text(a, '#users-msg')), '  invite: "Invitation sent"');
  ok((await a.$eval(`#users-body tr[data-email="${USER}"] .user-status`, (el) => el.textContent)) === 'Invited', '  new user shows as Invited');
  await nextCode(USER, TEMP); // first invitation email
  await a.$eval(`#users-body tr[data-email="${USER}"] .act-resend`, (b) => b.click());
  await a.waitForFunction(() => /New invitation sent/.test(document.getElementById('users-msg').textContent));
  ok(true, '  Resend: new invitation sent');
  const userTemp = await nextCode(USER, TEMP);
  await shot(a, 'users');

  // ---- the invited user signs in (own browser) ----
  const u = await newPage();
  await firstSignIn(u, USER, userTemp, PW('user'));
  ok(true, 'invited user: first sign-in through the screens');
  ok(!(await u.$('#users-btn')) && !(await u.$('#users-panel')), '  regular user has no Users button or panel');
  ok(!(await visible(u, 'a[href="admin.html"]')), '  regular user has no Admin link');
  await loadSymbol(u, 'TSLA');
  ok(true, '  dashboard works for the user');
  await u.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
  await u.waitForFunction(() => /administrators only/i.test(document.body.innerText), { timeout: 15000 }).catch(() => {});
  ok(/administrators only/i.test(await u.evaluate(() => document.body.innerText)), '  admin.html shows "Administrators only" to a regular user');
  ok(!(await u.$('#users-body tr[data-email]')), '  admin.html lists no users for a regular user');
  await u.goto(BASE + '/', { waitUntil: 'networkidle0' });
  await waitVisible(u, '#account-bar');

  // ---- session ended on the server while the page is open -> back to sign-in ----
  const cookies = await u.cookies(BASE + '/api/');
  const raw = cookies.find((c) => c.name === 'sd_session').value;
  await store.sessions.delete(`s#${crypto.createHash('sha256').update(raw).digest('base64url')}`);
  await fill(u, '#symbol-input', 'AAPL');
  await u.click('#load-btn');
  await waitVisible(u, '#auth-signin');
  ok(/session ended/i.test(await text(u, '#auth-message')), 'session ended on the server: next request shows sign-in with a message');

  // ---- forgot / reset password through the screens ----
  await u.click('#auth-signin .auth-link[data-view="forgot"]');
  await waitVisible(u, '#auth-forgot');
  await fill(u, '#forgot-email', USER);
  await submit(u, 'auth-forgot');
  await waitVisible(u, '#auth-reset');
  ok((await u.$eval('#reset-email', (el) => el.value)) === USER, 'forgot password: reset screen, email filled in');
  await fill(u, '#reset-code', await nextCode(USER, RESET));
  await fill(u, '#reset-password', PW('user2'));
  await submit(u, 'auth-reset');
  await waitVisible(u, '#auth-signin');
  ok(/Password changed/.test(await text(u, '#auth-message')), '  reset: back to sign-in with a message');
  await signIn(u, USER, PW('user2'));
  ok(true, '  sign in with the new password (code still required)');

  // ---- sign out, sign out everywhere ----
  await u.click('#signout-btn');
  await waitVisible(u, '#auth-signin');
  ok(/signed out/i.test(await text(u, '#auth-message')) && !(await visible(u, '#symbol-input')), 'Sign out: sign-in screen, dashboard hidden');
  const u2 = await newPage();
  await signIn(u2, USER, PW('user2'));
  await signIn(u, USER, PW('user2'));
  await u.click('#account-btn');
  await waitVisible(u, '#account-panel');
  await u.click('#signout-all-btn');
  await waitVisible(u, '#auth-signin');
  await fill(u2, '#symbol-input', 'AAPL');
  await u2.click('#load-btn');   // its session is gone, so this request gets 401
  await waitVisible(u2, '#auth-signin');
  ok(true, 'Sign out everywhere: the other browser is sent to sign-in on its next request');

  // ---- admin disables, then deletes the user ----
  const u3 = await newPage();
  await signIn(u3, USER, PW('user2'));
  await a.goto(BASE + '/admin.html', { waitUntil: 'domcontentloaded' });
  await a.evaluate(() => { location.hash = '#users'; });
  await waitVisible(a, '#admin-users');
  await userRow(a, USER);
  ok(!(await a.$(`#users-body tr[data-email="${USER}"] .act-resend`)), 'active user: no Resend button');
  // search the Users table, then an action on the filtered row still works
  await a.type('#admin-users .tc-search', USER);
  await a.waitForFunction((e) => { const r = document.querySelectorAll('#users-body tr[data-email]'); return r.length === 1 && r[0].dataset.email === e; }, {}, USER);
  ok(true, 'Users search: typing the email filters the table to that user');
  await a.$eval(`#users-body tr[data-email="${USER}"] .act-disable`, (b) => b.click());
  await a.waitForFunction((e) => document.querySelector(`#users-body tr[data-email="${e}"] .user-status`)?.textContent === 'Disabled', {}, USER);
  ok(true, 'Disable: user shows as Disabled (works after searching; search kept across the reload)');
  ok(await a.$eval('#admin-users .tc-search', (el) => el.value) === USER, '  search text kept after the list reloaded');
  await fill(u3, '#symbol-input', 'AAPL');
  await u3.click('#load-btn');
  await waitVisible(u3, '#auth-signin');
  ok(true, '  the disabled user is sent to sign-in on the next request');
  a.once('dialog', (d) => d.accept());
  await a.$eval(`#users-body tr[data-email="${USER}"] .act-delete`, (b) => b.click());
  await a.waitForFunction((e) => !document.querySelector(`#users-body tr[data-email="${e}"]`), {}, USER);
  ok(/was deleted/.test(await text(a, '#users-msg')), 'Delete (after confirm): user removed from the list');

  ok(errors.length === 0, 'no page errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  ok(false, `stopped: ${e.message.split('\n')[0]}`);
} finally {
  for (const email of created) {
    try {
      const g = await cog.send(new C.AdminGetUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email }));
      const sub = g.UserAttributes.find((x) => x.Name === 'sub')?.Value;
      await cog.send(new C.AdminDeleteUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email }));
      if (sub) { await store.sessions.deleteByUser(sub).catch(() => {}); await store.users.delete(sub).catch(() => {}); }
    } catch { /* already gone */ }
  }
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
