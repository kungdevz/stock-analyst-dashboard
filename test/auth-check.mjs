// End-to-end check of user accounts against the AWS Emulator (Cognito, KMS, SQS) and DynamoDB Local.
// Starts its own `node server.js` on a spare port (so it can read the server log), creates a
// throwaway admin directly in Cognito, then drives every flow over HTTP like a browser would.
// Codes are read from the local SQS codes queue; other people's messages (the real admin's
// invitation) are left alone. All test users are deleted at the end.
// Needs: DynamoDB Local, AWS Emulator with its files copied, `npm run seed:auth`.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
const require = createRequire(import.meta.url);
const awsLocal = require('../lib/aws-local.js');
const { createStore } = require('../lib/store.js');

const env = JSON.parse(fs.readFileSync('env.auth.local.json', 'utf8'));
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const cog = new C.CognitoIdentityProviderClient(sdk);
const sqs = new SQSClient(sdk);
const store = createStore({ endpoint: process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000', logger: { log() {}, error() {} } });
const PORT = 3100 + Math.floor(Math.random() * 800);
const BASE = `http://localhost:${PORT}`;
const tag = crypto.randomBytes(3).toString('hex');
const ADMIN = `auth-admin-${tag}@example.com`;
const USER = `auth-user-${tag}@example.com`;
const OTHER = `auth-other-${tag}@example.com`;
const PW = (n) => `Check-${tag}-${n}!Aa9`;
const secrets = new Set(); // every code, password and cookie value seen; none may appear in the server log
let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail && !cond ? ' - ' + detail : ''}`); };

// ---- a tiny browser: cookie jar + JSON requests ----
function browser() {
  const jar = {};
  return {
    jar,
    async req(method, path, body, { origin = BASE, headers = {} } = {}) {
      const h = { ...headers };
      const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
      if (cookie) h.Cookie = cookie;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      if (origin && method !== 'GET') h.Origin = origin;
      const r = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const setCookies = r.headers.getSetCookie();
      for (const sc of setCookies) {
        const [pair] = sc.split(';');
        const i = pair.indexOf('=');
        const name = pair.slice(0, i), value = pair.slice(i + 1);
        if (/Max-Age=0/i.test(sc) || value === '') delete jar[name]; else { jar[name] = value; secrets.add(value); }
      }
      let json = null; try { json = await r.json(); } catch { /* empty */ }
      return { status: r.status, body: json, setCookies };
    }
  };
}

// ---- codes from the local "mailbox" queue ----
async function nextCode(email, trigger, timeoutMs = 60000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, MaxNumberOfMessages: 10, WaitTimeSeconds: 2, VisibilityTimeout: 0 }));
    for (const m of r.Messages || []) {
      const msg = JSON.parse(m.Body);
      if ((msg.email || '').toLowerCase() === email && msg.triggerSource === trigger) {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: env.CODES_QUEUE_URL, ReceiptHandle: m.ReceiptHandle }));
        secrets.add(msg.code);
        return msg.code;
      }
    }
  }
  throw new Error(`no ${trigger} for ${email}`);
}
const TEMP = 'CustomEmailSender_AdminCreateUser', OTP = 'CustomEmailSender_Authentication', RESET = 'CustomEmailSender_ForgotPassword';
const wrong = (c) => c.replace(/\d/g, (d) => String((+d + 5) % 10));

// Full first sign-in: temporary password -> new password -> OTP. Returns the browser.
async function firstSignIn(email, temp, newPw) {
  const b = browser();
  let r = await b.req('POST', '/api/auth/signin', { email, password: temp });
  if (r.body?.next !== 'new-password') throw new Error(`first sign-in: expected new-password, got ${r.status} ${JSON.stringify(r.body)}`);
  r = await b.req('POST', '/api/auth/new-password', { newPassword: newPw });
  if (r.body?.next !== 'otp') throw new Error(`new password: expected otp, got ${r.status} ${JSON.stringify(r.body)}`);
  r = await b.req('POST', '/api/auth/otp', { code: await nextCode(email, OTP) });
  if (r.status !== 200) throw new Error(`otp: ${r.status} ${JSON.stringify(r.body)}`);
  return b;
}
async function signIn(email, pw) {
  const b = browser();
  const r = await b.req('POST', '/api/auth/signin', { email, password: pw });
  if (r.body?.next !== 'otp') throw new Error(`sign-in: expected otp, got ${r.status} ${JSON.stringify(r.body)}`);
  const o = await b.req('POST', '/api/auth/otp', { code: await nextCode(email, OTP) });
  if (o.status !== 200) throw new Error(`otp: ${o.status} ${JSON.stringify(o.body)}`);
  return b;
}
const sessionKey = (raw) => `s#${crypto.createHash('sha256').update(raw).digest('base64url')}`;

// ---- start the server ----
let log = '';
const server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT), NODE_NO_WARNINGS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
const cleanupUsers = [];

try {
  for (let i = 0; i < 120 && !/Sign-in:/i.test(log); i++) await new Promise((r) => setTimeout(r, 250));
  ok(/Sign-in: Cognito/.test(log), 'server starts with sign-in configured', log.slice(0, 300));

  // ---- 1. nothing without a session ----
  const anon = browser();
  for (const [m, p] of [['GET', '/api/stock/KBANK.BK/full'], ['GET', '/api/stock/KBANK.BK/snapshots'], ['GET', '/api/stock/KBANK.BK/history'], ['GET', '/api/me'], ['GET', '/api/admin/users'], ['GET', '/api/nope'], ['POST', '/api/auth/signout-all']]) {
    const r = await anon.req(m, p);
    ok(r.status === 401, `no session: ${m} ${p} -> 401`, String(r.status));
  }
  ok((await anon.req('GET', '/api/auth/session')).body?.signedIn === false, '/api/auth/session says signed out');
  ok((await anon.req('POST', '/api/auth/signup', { email: USER, password: PW(1) })).status === 404, 'there is no sign-up route (invite only)');
  ok((await fetch(`${BASE}/env.auth.local.json`)).status === 404, 'env.auth.local.json is not served');
  ok((await fetch(`${BASE}/server.js`)).status === 404 && (await fetch(`${BASE}/lib/auth.js`)).status === 404, 'server code is not served');
  ok((await fetch(`${BASE}/`)).status === 200 && (await fetch(`${BASE}/src/dashboard.js`)).status === 200, 'the page and src/ are served');

  // ---- 2. test admin, created directly in Cognito like the seed does ----
  await cog.send(new C.AdminCreateUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN, DesiredDeliveryMediums: ['EMAIL'],
    UserAttributes: [{ Name: 'email', Value: ADMIN }, { Name: 'email_verified', Value: 'true' }] }));
  cleanupUsers.push(ADMIN);
  await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
  await cog.send(new C.AdminAddUserToGroupCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: ADMIN, GroupName: 'admin' }));
  const adminTemp = await nextCode(ADMIN, TEMP);
  secrets.add(adminTemp);

  const a = browser();
  ok((await a.req('POST', '/api/auth/signin', { email: ADMIN, password: 'Wrong-Password-1!' })).status === 401, 'wrong password -> 401');
  ok((await a.req('POST', '/api/auth/signin', { email: ADMIN, password: adminTemp }, { origin: 'https://evil.example' })).status === 403, 'sign-in from another origin -> 403 (CSRF)');
  ok((await a.req('POST', '/api/auth/signin', { email: ADMIN, password: adminTemp }, { origin: null })).status === 403, 'sign-in without an Origin header -> 403');
  let r = await a.req('POST', '/api/auth/signin', { email: ADMIN, password: adminTemp });
  ok(r.status === 200 && r.body.next === 'new-password', 'temporary password -> set a new password');
  const pendingCookie = r.setCookies.find((c) => c.startsWith('sd_pending='));
  ok(/HttpOnly/i.test(pendingCookie) && /SameSite=Lax/i.test(pendingCookie) && /Path=\/api/.test(pendingCookie) && /Max-Age=180/.test(pendingCookie), 'pending cookie: HttpOnly, SameSite=Lax, Path=/api, 3 minutes');
  r = await a.req('POST', '/api/auth/otp', { code: '12345678' });
  ok(r.status === 409 && r.body.next === 'new-password' && a.jar.sd_pending, 'OTP before the new password -> 409, tells the next step, keeps the sign-in');
  ok((await a.req('POST', '/api/auth/nope', {})).status === 404, 'unknown /api/auth route -> 404')
  ok((await a.req('POST', '/api/auth/new-password', { newPassword: 'short' })).status === 400, 'weak new password -> 400');
  r = await a.req('POST', '/api/auth/new-password', { newPassword: PW('admin') });
  ok(r.status === 200 && r.body.next === 'otp', 'new password -> email OTP is still required', JSON.stringify(r.body));
  const adminOtp = await nextCode(ADMIN, OTP);
  ok(/^\d{8}$/.test(adminOtp), '8-digit sign-in code arrives');
  ok((await a.req('POST', '/api/auth/otp', { code: wrong(adminOtp) })).status === 401, 'wrong OTP -> 401');
  r = await a.req('POST', '/api/auth/otp', { code: adminOtp });
  const sessionCookie = r.setCookies.find((c) => c.startsWith('sd_session='));
  ok(r.status === 200 && Boolean(a.jar.sd_session), 'right OTP -> signed in');
  ok(/HttpOnly/i.test(sessionCookie) && /Secure/i.test(sessionCookie) && /SameSite=Lax/i.test(sessionCookie) && /Path=\/api/.test(sessionCookie) && /Max-Age=604800/.test(sessionCookie), 'session cookie: HttpOnly, Secure, SameSite=Lax, Path=/api, 7 days');
  ok(!a.jar.sd_pending, 'pending cookie cleared');
  ok(a.jar.sd_session.length >= 40 && !a.jar.sd_session.includes('.'), 'cookie holds a random ID, not a token');
  const stored = await store.sessions.get(sessionKey(a.jar.sd_session));
  ok(stored && stored.sessionId !== a.jar.sd_session && !JSON.stringify(stored).includes(a.jar.sd_session), 'session stored under a hash of the cookie, not the cookie itself');
  ok(stored && !stored.refreshEnc.startsWith('ey') && stored.refreshEnc.length > 100, 'refresh token stored encrypted (KMS)');

  r = await a.req('GET', '/api/auth/session');
  ok(r.body?.signedIn === true && r.body.email === ADMIN && r.body.isAdmin === true, '/api/auth/session: signed in as admin');
  r = await a.req('GET', '/api/stock/KBANK.BK/snapshots');
  ok(r.status === 200 && Array.isArray(r.body), 'signed in: stock route answers 200', String(r.status));

  // ---- 3. admin invites a user ----
  ok((await a.req('POST', '/api/admin/users', { email: 'not-an-email' })).status === 400, 'invite: invalid email -> 400');
  r = await a.req('POST', '/api/admin/users', { email: USER.toUpperCase() });
  ok(r.status === 200 && r.body.email === USER, 'invite user (email normalised to lower case)');
  cleanupUsers.push(USER);
  ok((await a.req('POST', '/api/admin/users', { email: USER })).status === 409, 'invite the same email again -> 409');
  const firstTemp = await nextCode(USER, TEMP);
  r = await a.req('POST', '/api/admin/users/resend', { email: USER });
  ok(r.status === 200, 'resend invitation');
  const userTemp = await nextCode(USER, TEMP);
  r = await a.req('GET', '/api/admin/users');
  const listed = r.body?.users?.find((u) => u.email === USER);
  ok(listed?.status === 'FORCE_CHANGE_PASSWORD' && listed.enabled && !listed.isAdmin, 'user list shows the invitee as not yet active');
  ok(r.body.users.find((u) => u.email === ADMIN)?.isAdmin === true, 'user list marks the admin');
  ok((await browser().req('POST', '/api/auth/signin', { email: USER, password: firstTemp })).status === 401, 'first temporary password no longer works after resend');

  // ---- 4. the user signs in and uses their profile ----
  const u = await firstSignIn(USER, userTemp, PW('user'));
  ok(true, 'invited user: temporary password -> new password -> OTP -> signed in');
  ok((await a.req('POST', '/api/admin/users/resend', { email: USER })).status === 409, 'resend after the user is active -> 409');
  ok((await u.req('GET', '/api/admin/users')).status === 403, 'non-admin: admin routes -> 403');
  ok((await u.req('POST', '/api/admin/users', { email: OTHER })).status === 403, 'non-admin cannot invite');
  r = await u.req('GET', '/api/me');
  ok(r.status === 200 && r.body.email === USER && r.body.displayName === '' && r.body.watchlist.length === 0 && r.body.isAdmin === false, 'GET /api/me: empty profile');
  r = await u.req('PUT', '/api/me', { displayName: '  Test   User ', watchlist: ['kbank.bk', 'TSLA', 'tsla', 'AAPL'] });
  ok(r.status === 200 && r.body.displayName === 'Test User' && JSON.stringify(r.body.watchlist) === '["KBANK.BK","TSLA","AAPL"]', 'PUT /api/me: name trimmed, symbols upper-cased, duplicates removed');
  ok((await u.req('PUT', '/api/me', { watchlist: ['GOOD', 'bad sym'] })).status === 400, 'watchlist with an invalid symbol -> 400');
  ok((await u.req('PUT', '/api/me', { watchlist: Array.from({ length: 51 }, (_, i) => `S${i}`) })).status === 400, 'watchlist over 50 symbols -> 400');
  ok((await u.req('PUT', '/api/me', { displayName: 'x'.repeat(61) })).status === 400, 'display name over 60 characters -> 400');
  ok((await u.req('PUT', '/api/me', { displayName: '<script>' })).status === 400, 'display name with < > -> 400');
  ok((await u.req('PUT', '/api/me', { displayName: 'Evil' }, { origin: 'https://evil.example' })).status === 403, 'PUT /api/me from another origin -> 403 (CSRF)');
  ok((await u.req('GET', '/api/me')).body.displayName === 'Test User', '  and the profile is unchanged');
  ok((await u.req('GET', '/api/auth/session')).body.displayName === 'Test User', '/api/auth/session shows the display name');

  // ---- 5. expired access token is refreshed without a new sign-in ----
  const key = sessionKey(u.jar.sd_session);
  const before = await store.sessions.get(key);
  await store.sessions.put({ ...before, accessExp: Date.now() - 1000 });
  r = await u.req('GET', '/api/stock/KBANK.BK/snapshots');
  const after = await store.sessions.get(key);
  ok(r.status === 200 && after.accessExp > Date.now() && after.accessToken !== before.accessToken, 'expired access token -> refreshed, request still 200');

  // ---- 6. change password ----
  ok((await u.req('POST', '/api/me/password', { old: 'Wrong-Password-1!', new: PW('user2') })).status === 400, 'change password with the wrong current password -> 400');
  ok((await u.req('POST', '/api/me/password', { old: PW('user'), new: PW('user2') })).status === 200, 'change password');

  // ---- 7. sign out ----
  const u2 = await signIn(USER, PW('user2'));
  ok(true, 'sign in with the changed password');
  const oldCookie = u2.jar.sd_session;
  r = await u2.req('POST', '/api/auth/signout');
  ok(r.status === 200 && !u2.jar.sd_session, 'sign out clears the cookie');
  ok(!(await store.sessions.get(sessionKey(oldCookie))), '  and deletes the session');
  u2.jar.sd_session = oldCookie;
  ok((await u2.req('GET', '/api/stock/KBANK.BK/snapshots')).status === 401, '  the old cookie no longer works');

  // ---- 8. sign out everywhere ----
  const u3 = await signIn(USER, PW('user2'));
  ok((await u.req('GET', '/api/me')).status === 200 && (await u3.req('GET', '/api/me')).status === 200, 'two sessions for the same user');
  ok((await u3.req('POST', '/api/auth/signout-all')).status === 200, 'sign out everywhere');
  ok((await u.req('GET', '/api/me')).status === 401 && (await u3.req('GET', '/api/me')).status === 401, '  both sessions end');

  // ---- 9. forgot / reset password ----
  r = await browser().req('POST', '/api/auth/forgot', { email: USER });
  ok(r.status === 200 && r.body.next === 'reset', 'forgot password -> reset');
  const unknown = await browser().req('POST', '/api/auth/forgot', { email: `nobody-${tag}@example.com` });
  ok(unknown.status === 200 && unknown.body.next === 'reset', 'forgot password for an unknown email: same answer');
  const resetCode = await nextCode(USER, RESET);
  ok((await browser().req('POST', '/api/auth/reset', { email: USER, code: wrong(resetCode), password: PW('user3') })).status === 400, 'reset with a wrong code -> 400');
  ok((await browser().req('POST', '/api/auth/reset', { email: USER, code: resetCode, password: PW('user3') })).status === 200, 'reset with the right code');
  const u4 = await signIn(USER, PW('user3'));
  ok(true, 'sign in with the reset password (OTP still required)');

  // ---- 10. disable, enable, delete ----
  ok((await a.req('POST', '/api/admin/users/disable', { email: ADMIN })).status === 400, 'admin cannot disable themselves');
  ok((await a.req('DELETE', '/api/admin/users', { email: ADMIN })).status === 400, 'admin cannot delete themselves');
  ok((await a.req('POST', '/api/admin/users/disable', { email: USER })).status === 200, 'disable the user');
  ok((await u4.req('GET', '/api/stock/KBANK.BK/snapshots')).status === 401, '  their session ends at once');
  ok((await browser().req('POST', '/api/auth/signin', { email: USER, password: PW('user3') })).status === 401, '  and they cannot sign in');
  ok((await a.req('GET', '/api/admin/users')).body.users.find((x) => x.email === USER)?.enabled === false, '  the list shows them disabled');
  ok((await a.req('POST', '/api/admin/users/enable', { email: USER })).status === 200, 'enable the user');
  const u5 = await signIn(USER, PW('user3'));
  ok((await u5.req('GET', '/api/me')).body.watchlist?.length === 3, '  they can sign in again and keep their watchlist');
  ok((await a.req('DELETE', '/api/admin/users', { email: USER })).status === 200, 'delete the user');
  ok((await u5.req('GET', '/api/me')).status === 401, '  their session ends at once');
  ok(!(await a.req('GET', '/api/admin/users')).body.users.some((x) => x.email === USER), '  they are gone from the list');
  ok((await a.req('DELETE', '/api/admin/users', { email: USER })).status === 404, 'delete an unknown user -> 404');

  // ---- 11. admin signs out ----
  ok((await a.req('POST', '/api/auth/signout')).status === 200 && (await a.req('GET', '/api/admin/users')).status === 401, 'admin signs out');

  // ---- 12. nothing personal in the server log ----
  await new Promise((res) => setTimeout(res, 300));
  const leaks = [ADMIN, USER, ...secrets].filter((s) => s && s.length >= 6 && log.includes(s));
  ok(leaks.length === 0, 'server log has no emails, passwords, codes or cookie values', `${leaks.length} found`);
} catch (e) {
  ok(false, `stopped: ${e.message}`);
  console.log(log.split('\n').slice(-15).join('\n'));
} finally {
  for (const email of cleanupUsers) {
    try {
      const g = await cog.send(new C.AdminGetUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email }));
      const sub = g.UserAttributes.find((x) => x.Name === 'sub')?.Value;
      await cog.send(new C.AdminDeleteUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email }));
      if (sub) { await store.sessions.deleteByUser(sub).catch(() => {}); await store.users.delete(sub).catch(() => {}); }
    } catch { /* already gone */ }
  }
  server.kill();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
