// Signed-in session for the test suites (every /api/stock route needs one).
// Uses one reusable test user, suite-user@example.com, created directly in the local Cognito pool
// (AWS Emulator) on first use. Its password and last session cookie are cached in the gitignored
// env.test-user.local.json, so most runs make no sign-in at all. After an emulator restart (new
// pool) or an expired session it signs in again through /api/auth/*, reading the code from the
// local SQS codes queue.
//   await installFetchCookie(BASE)  -> global fetch sends the cookie (and Origin) to BASE
//   await sessionCookie(BASE)       -> the cookie value, e.g. for puppeteer's page.setCookie
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE = path.join(ROOT, 'env.test-user.local.json');
const EMAIL = 'suite-user@example.com';
const realFetch = globalThis.fetch;
let memo;

function readCache() { try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return {}; } }
function writeCache(c) { fs.writeFileSync(CACHE, JSON.stringify(c, null, 2) + '\n'); }

async function nextCode(sqs, queueUrl, trigger) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const r = await sqs.send(new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 2, VisibilityTimeout: 0 }));
    for (const m of r.Messages || []) {
      const msg = JSON.parse(m.Body);
      if ((msg.email || '').toLowerCase() === EMAIL && msg.triggerSource === trigger) {
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle }));
        return msg.code;
      }
    }
  }
  throw new Error(`test session: no ${trigger} code for ${EMAIL}`);
}

async function post(base, p, body, cookies) {
  const headers = { 'Content-Type': 'application/json', Origin: base };
  const jar = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  if (jar) headers.Cookie = jar;
  const r = await realFetch(base + p, { method: 'POST', headers, body: JSON.stringify(body) });
  for (const sc of r.headers.getSetCookie()) {
    const [pair] = sc.split(';');
    const i = pair.indexOf('=');
    cookies[pair.slice(0, i)] = pair.slice(i + 1);
  }
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function stillValid(base, cookie) {
  if (!cookie) return false;
  const r = await realFetch(`${base}/api/auth/session`, { headers: { Cookie: `sd_session=${cookie}` } });
  return r.ok && (await r.json()).signedIn === true;
}

async function signIn(base) {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'env.auth.local.json'), 'utf8'));
  const awsLocal = require('../../lib/aws-local.js');
  const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
  const cog = new C.CognitoIdentityProviderClient(sdk);
  const sqs = new SQSClient(sdk);
  const cache = readCache();
  const cookies = {};

  let exists = cache.poolId === env.COGNITO_POOL_ID;
  if (exists) {
    try { await cog.send(new C.AdminGetUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: EMAIL })); }
    catch (e) { if (e.name !== 'UserNotFoundException') throw e; exists = false; }
  }
  if (!exists) {
    // New pool (emulator restarted) or first run: create the user and do the first sign-in.
    await cog.send(new C.AdminDeleteUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: EMAIL })).catch(() => {});
    await cog.send(new C.AdminCreateUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: EMAIL, DesiredDeliveryMediums: ['EMAIL'],
      UserAttributes: [{ Name: 'email', Value: EMAIL }, { Name: 'email_verified', Value: 'true' }] }));
    await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: EMAIL, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
    const temp = await nextCode(sqs, env.CODES_QUEUE_URL, 'CustomEmailSender_AdminCreateUser');
    const password = `Suite-${crypto.randomBytes(9).toString('base64url')}!9a`;
    let r = await post(base, '/api/auth/signin', { email: EMAIL, password: temp }, cookies);
    if (r.body?.next !== 'new-password') throw new Error(`test session: first sign-in got ${r.status} ${JSON.stringify(r.body)}`);
    r = await post(base, '/api/auth/new-password', { newPassword: password }, cookies);
    if (r.body?.next !== 'otp') throw new Error(`test session: new password got ${r.status} ${JSON.stringify(r.body)}`);
    Object.assign(cache, { poolId: env.COGNITO_POOL_ID, email: EMAIL, password });
  } else {
    const r = await post(base, '/api/auth/signin', { email: EMAIL, password: cache.password }, cookies);
    if (r.body?.next !== 'otp') throw new Error(`test session: sign-in got ${r.status} ${JSON.stringify(r.body)}`);
  }
  const o = await post(base, '/api/auth/otp', { code: await nextCode(sqs, env.CODES_QUEUE_URL, 'CustomEmailSender_Authentication') }, cookies);
  if (o.status !== 200 || !cookies.sd_session) throw new Error(`test session: OTP got ${o.status} ${JSON.stringify(o.body)}`);
  cache.cookie = cookies.sd_session;
  writeCache(cache);
  return cache.cookie;
}

export async function sessionCookie(base) {
  base = base.replace(/\/+$/, '');
  if (!memo) {
    memo = (async () => {
      const cached = readCache().cookie;
      if (await stillValid(base, cached)) return cached;
      return signIn(base);
    })();
  }
  return memo;
}

export async function installFetchCookie(base) {
  base = base.replace(/\/+$/, '');
  const cookie = await sessionCookie(base);
  globalThis.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith(base)) return realFetch(input, init);
    const headers = new Headers(init.headers || {});
    headers.set('Cookie', `sd_session=${cookie}`);
    if (init.method && init.method !== 'GET' && !headers.has('Origin')) headers.set('Origin', base);
    return realFetch(input, { ...init, headers });
  };
  return cookie;
}
