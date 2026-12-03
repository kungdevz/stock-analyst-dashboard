// Route parameters in createAuth (admin-console task 15; Requirement 24; Properties 25 and 26). Offline:
// no Cognito, no KMS, no DynamoDB. The token verifier is replaced by a stub that accepts any token, the AWS
// clients are dummies, and the session store is an in-memory object. Only the routing in lib/auth.js is under test.
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };
// Stub aws-jwt-verify before lib/auth.js loads.
const jwtFile = require.resolve('aws-jwt-verify');
require.cache[jwtFile] = { id: jwtFile, filename: jwtFile, loaded: true, children: [], paths: [],
  exports: { JwtRsaVerifier: { create: () => ({ verify: async () => ({}), cacheJwks() {} }) } } };
const { createAuth, SESSION_COOKIE } = require('../lib/auth.js');
const { validSymbol } = require('../lib/api.js');
const SITE = 'https://site.test';
const config = { local: false, issuer: 'https://issuer.test', clientId: 'cid', clientSecret: 'secret', poolId: 'pool', kmsKeyId: 'key', siteOrigins: [SITE] };
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const sessions = new Map();
const addSession = (raw, groups) => sessions.set(`s#${sha256(raw)}`, {
  kind: 'session', ttl: Math.floor(Date.now() / 1000) + 3600, accessExp: Date.now() + 3_600_000, accessToken: 'tok',
  groups, userId: `u-${raw}`, email: `${raw}@example.com`, username: raw
});
addSession('admin', ['admin']);
addSession('user', []);
const store = { sessions: { get: async (id) => sessions.get(id) || null, put: async () => {}, delete: async () => {} } };
const quiet = { log() {}, error() {}, warn() {}, info() {} };
const clients = { cognito: { send: async () => ({}) }, kms: { send: async () => ({}) }, agent: null };
const calls = [];
const record = (name) => async (req) => { calls.push({ name, params: req.params, path: req.path }); return { status: 200, body: { name } }; };
const auth = createAuth({
  store, config, logger: quiet, clients,
  adminRoutes: {
    'GET /api/admin/stocks/:symbol': record('stock'),
    'POST /api/admin/stocks/:symbol/capture': record('recapture'),
    'GET /api/admin/stocks/special': record('exact'),
    'GET /api/admin/ping': record('ping'),
    'GET /api/admin/bad/:one/:two': record('two-params'),
    'GET /api/other/:symbol': record('outside')
  }
});
const SESS = { admin: 'admin', user: 'user', none: null };
const call = async (method, p, { as = 'admin', origin = SITE } = {}) => {
  const before = calls.length;
  const r = await auth.handle({
    method, path: p, headers: origin ? { origin } : {},
    cookies: SESS[as] ? { [SESSION_COOKIE]: SESS[as] } : {}
  });
  return { status: r.status, body: r.body, called: calls.slice(before) };
};

// ---- examples
{
  const r = await call('GET', '/api/admin/stocks/kbank.bk');
  ok(r.status === 200 && r.called.length === 1 && r.called[0].name === 'stock', 'a pattern key matches and calls its handler');
  ok(r.called[0]?.params?.symbol === 'KBANK.BK', `the symbol is upper-cased and passed as req.params.symbol (got ${JSON.stringify(r.called[0]?.params)})`);
  const t = await call('GET', '/api/admin/stocks/aapl/');
  ok(t.status === 200 && t.called[0]?.params?.symbol === 'AAPL', 'a trailing slash is ignored, as for exact keys');
  const enc = await call('GET', `/api/admin/stocks/${encodeURIComponent('^set.bk')}`);
  ok(enc.status === 200 && enc.called[0]?.params?.symbol === '^SET.BK', `an encoded symbol is decoded (got ${JSON.stringify(enc.called[0]?.params)})`);
  const post = await call('POST', '/api/admin/stocks/nvda/capture');
  ok(post.status === 200 && post.called[0]?.name === 'recapture' && post.called[0].params.symbol === 'NVDA', 'POST /api/admin/stocks/:symbol/capture matches and gets the symbol');
}
// ---- exact key wins over a pattern (24.2)
{
  const r = await call('GET', '/api/admin/stocks/special');
  ok(r.status === 200 && r.called.length === 1 && r.called[0].name === 'exact' && r.called[0].params === undefined, 'an exact key wins over a pattern key and gets no params');
  const p = await call('GET', '/api/admin/ping');
  ok(p.status === 200 && p.called[0]?.name === 'ping', 'plain exact keys still work');
}
// ---- exactly one non-empty segment (24.1)
{
  for (const [m, p] of [
    ['GET', '/api/admin/stocks/AAA/capture'], ['GET', '/api/admin/stocks/'], ['GET', '/api/admin/stocks'],
    ['GET', '/api/admin/stocks/A/B'], ['POST', '/api/admin/stocks/AAA'], ['POST', '/api/admin/stocks/AAA/capture/extra'],
    ['POST', '/api/admin/stocks//capture'], ['GET', '/api/admin/bad/A/B'], ['GET', '/api/other/AAA']
  ]) {
    const r = await call(m, p);
    ok(r.status === 404 && r.called.length === 0, `${m} ${p} is 404 and calls no handler (got ${r.status})`);
  }
}
// ---- the literal ":symbol" is a symbol like any other, not an exact key
{
  const r = await call('GET', '/api/admin/stocks/:symbol');
  ok(r.status === 400 && r.called.length === 0, `GET .../stocks/:symbol is rejected as an invalid symbol (got ${r.status})`);
}
// ---- 401, 403 and Origin_Check match the exact-key behaviour (24.6)
{
  const none = await call('GET', '/api/admin/stocks/AAA', { as: 'none' });
  const exactNone = await call('GET', '/api/admin/ping', { as: 'none' });
  ok(none.status === 401 && exactNone.status === 401 && none.called.length === 0, 'no session gets 401 for a pattern key, like an exact key');
  const user = await call('GET', '/api/admin/stocks/AAA', { as: 'user' });
  const exactUser = await call('GET', '/api/admin/ping', { as: 'user' });
  ok(user.status === 403 && exactUser.status === 403 && user.called.length === 0 && user.body?.error === exactUser.body?.error, 'a non-admin gets 403 with the same message, handler not called');
  const wrong = await call('POST', '/api/admin/stocks/AAA/capture', { origin: 'https://evil.test' });
  ok(wrong.status === 403 && /origin/i.test(wrong.body?.error || '') && wrong.called.length === 0, 'a wrong Origin on an unsafe method gets 403 before the handler');
  const missing = await call('POST', '/api/admin/stocks/AAA/capture', { origin: null });
  ok(missing.status === 403 && missing.called.length === 0, 'a missing Origin on an unsafe method gets 403');
  const getNoOrigin = await call('GET', '/api/admin/stocks/AAA', { origin: null });
  ok(getNoOrigin.status === 200, 'a GET needs no Origin');
  const wrongNoSession = await call('POST', '/api/admin/stocks/AAA/capture', { as: 'none', origin: 'https://evil.test' });
  ok(wrongNoSession.status === 403, 'Origin_Check runs before the session check, as for exact keys');
}
// ---- invalid symbols: 400, handler never called, whatever the session (24.3, 24.4)
{
  for (const sym of ['bad!sym', 'A'.repeat(16), 'a b', '%E0%A4%A', 'A$B', 'x;y', 'A%2FB']) {
    for (const as of ['admin', 'user', 'none']) {
      const r = await call('GET', `/api/admin/stocks/${sym}`, { as });
      ok(r.status === 400 && r.called.length === 0, `symbol ${JSON.stringify(sym)} as ${as} gets 400 (got ${r.status})`);
    }
  }
  const post = await call('POST', '/api/admin/stocks/bad!/capture', { origin: 'https://evil.test', as: 'none' });
  ok(post.status === 400 && post.called.length === 0, 'the Symbol_Rule check runs first, before Origin_Check and the session');
}
// ---- caller keys cannot reach outside /api/admin/ or take two parameters
{
  const r = await call('GET', '/api/other/AAA');
  ok(r.status === 404, 'a pattern key outside /api/admin/ is ignored');
  const two = await call('GET', '/api/admin/bad/A/B');
  ok(two.status === 404 && two.called.length === 0, 'a key with two parameters is ignored');
}
// ---- Property 25 and 26
const segment = fc.stringMatching(/^[A-Za-z0-9.\-^=&]{1,15}$/);
const pick = fc.constantFrom('admin', 'user', 'none');
try {
  await fc.assert(fc.asyncProperty(segment, async (sym) => {
    const r = await call('GET', `/api/admin/stocks/${encodeURIComponent(sym)}`);
    const nested = await call('GET', `/api/admin/stocks/${encodeURIComponent(sym)}/${encodeURIComponent(sym)}`);
    const exact = await call('GET', '/api/admin/stocks/special');
    return r.status === 200 && r.called.length === 1 && r.called[0].params.symbol === sym.toUpperCase()
      && nested.status === 404 && nested.called.length === 0
      && exact.called.length === 1 && exact.called[0].name === 'exact';
  }), { numRuns: 100 });
  ok(true, 'Property 25: a pattern matches exactly one segment, upper-cases the symbol and leaves exact keys untouched');
} catch (e) { ok(false, `Property 25 failed: ${String(e.message).split('\n')[0]}`); }
const invalid = fc.string({ minLength: 1, maxLength: 30 }).filter((s) => !s.includes('/') && s.trim() !== '' && !validSymbol(s.toUpperCase()));
try {
  await fc.assert(fc.asyncProperty(invalid, pick, fc.constantFrom('GET', 'POST'), async (sym, as, method) => {
    const p = method === 'GET' ? `/api/admin/stocks/${encodeURIComponent(sym)}` : `/api/admin/stocks/${encodeURIComponent(sym)}/capture`;
    const r = await call(method, p, { as, origin: method === 'POST' ? 'https://evil.test' : SITE });
    return r.status === 400 && r.called.length === 0;
  }), { numRuns: 200 });
  ok(true, 'Property 26: an invalid symbol is always rejected with 400 before the handler runs');
} catch (e) { ok(false, `Property 26 failed: ${String(e.message).split('\n')[0]}`); }
console.log(fail ? `\n${fail} check(s) FAILED` : '\nAll auth route checks passed');
process.exit(fail ? 1 : 0);
