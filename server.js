// Stock Data Server: thin Express wrapper around lib/api.js and lib/auth.js
const express = require('express');
require('dotenv').config();
const { createStore } = require('./lib/store');
const { createApi } = require('./lib/api');
const { createAuth, loadAuthConfig, parseCookies } = require('./lib/auth');
// DynamoDB store (DynamoDB Local in Podman on the PC, Amazon DynamoDB in prod)
process.env.DYNAMODB_ENDPOINT = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const store = createStore();
const { createJobRegistry } = require('./lib/jobs');
const { createCaptureJob } = require('./lib/capture-job');
const { createAdminRoutes } = require('./lib/admin');
// One registry shared by the backtest routes and the admin capture routes
const jobs = createJobRegistry();
const api = createApi({ store, logger: console, jobs });
let authConfig = null;
try { authConfig = loadAuthConfig(); } catch (e) { console.error(`Sign-in config error: ${e.message}`); }
const adminRoutes = createAdminRoutes({ store, logger: console, jobs, captureJob: createCaptureJob({ store, logger: console }), auth: { enabled: Boolean(authConfig) } });
const auth = createAuth({ store, config: authConfig, logger: console, adminRoutes });
const app = express();
const PORT = process.env.PORT || 3000;
app.disable('x-powered-by');
// Only the frontend is public (same files as the S3 site bucket). Never the project folder:
// it holds env.auth.local.json (client secret), lib/, scripts/ and docs/.
const path = require('path');
const file = (f) => (req, res) => res.sendFile(path.join(__dirname, f));
app.get(['/', '/index.html'], file('index.html'));
app.get('/glossary.html', file('glossary.html'));
app.get('/backtest.html', file('backtest.html'));
app.get('/admin.html', file('admin.html'));
app.get('/styles.css', file('styles.css'));
app.get('/data/metrics-catalog.json', file('data/metrics-catalog.json'));
app.use('/src', express.static(path.join(__dirname, 'src'), { dotfiles: 'ignore', index: false }));
app.use('/api', express.json({ limit: '16kb' }));
const ROUTES = new Set(['quotes', 'full', 'sector', 'events', 'snapshots', 'history']);
const send = (res, { status, body, cookies }) => {
  if (cookies?.length) res.append('Set-Cookie', cookies);
  res.set('Cache-Control', 'no-store').status(status).json(body);
};
// Every /api/* request: account routes go to auth; everything else must pass the sign-in guard first.
app.use('/api', async (req, res) => {
  const r = { method: req.method, path: req.originalUrl.split('?')[0], headers: req.headers, cookies: parseCookies(req.headers.cookie), body: req.body || null };
  try {
    if (auth.owns(r.path)) return send(res, await auth.handle(r));
    const denied = await auth.guard(r);
    if (denied) return send(res, denied);
    if (r.path === '/api/backtest' || r.path.startsWith('/api/backtest/')) return send(res, await api.backtest(r));
    const m = /^\/api\/stock\/([^/]+)\/([^/]+)\/?$/.exec(r.path);
    if (req.method !== 'GET' || !m || !ROUTES.has(m[2])) return send(res, { status: 404, body: { error: 'Not found' } });
    send(res, await api[m[2]](decodeURIComponent(m[1])));
  } catch (e) {
    console.error('Unhandled error:', e?.message);
    send(res, { status: 500, body: { error: 'Internal server error' } });
  }
});
// Malformed JSON bodies: plain 400, no stack trace
app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') return send(res, { status: 400, body: { error: 'Invalid request body' } });
  next(err);
});
// Start only when DynamoDB is reachable; on the PC also create the local tables if missing
(async () => {
  try {
    if (store.local) await store.ensureTables();
    else await store.ping();
  } catch (e) {
    console.error(`\n${e.message}\n`);
    process.exit(1);
  }
  app.listen(PORT, () => {
    console.log(`Stock Data Server running on http://localhost:${PORT}`);
    console.log(`Store: DynamoDB ${store.local ? `Local at ${process.env.DYNAMODB_ENDPOINT}` : '(AWS)'} — tables ${Object.values(store.tables).join(', ')}`);
    console.log(auth.enabled ? `Sign-in: Cognito ${authConfig.local ? '(AWS Emulator)' : ''} pool ${authConfig.poolId}; every /api route except /api/auth/* needs a session`
      : 'Sign-in: NOT CONFIGURED (run "npm run seed:auth"); every /api route answers 503');
  });
})();
