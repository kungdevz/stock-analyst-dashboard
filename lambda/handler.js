// AWS Lambda entry point: API Gateway HTTP API (payload v2) -> lib/auth.js + lib/api.js
const { createStore } = require('../lib/store');
const { createApi } = require('../lib/api');
const { createAuth, loadAuthConfig, parseCookies } = require('../lib/auth');
const { createAdminRoutes } = require('../lib/admin');
const { createCaptureJob } = require('../lib/capture-job');
const ROUTES = new Set(['quotes', 'full', 'sector', 'events', 'snapshots', 'history']);
const HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };
const reply = ({ status, body, cookies }) => ({ statusCode: status, headers: { ...HEADERS }, ...(cookies?.length ? { cookies } : {}), body: JSON.stringify(body) });

function toReq(event) {
  const headers = Object.fromEntries(Object.entries(event?.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const cookieHeader = Array.isArray(event?.cookies) ? event.cookies.join('; ') : headers.cookie;
  let body = null;
  if (event?.body) {
    const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
    if (text.length > 16 * 1024) return { tooBig: true };
    try { body = JSON.parse(text); } catch { return { badBody: true }; }
  }
  return { method: event?.requestContext?.http?.method || 'GET', path: event?.rawPath || '', headers, cookies: parseCookies(cookieHeader), body };
}

// Factory so tests can inject a store, an auth module and a fixture fetchImpl (no Yahoo, no AWS)
function createHandler({ store = createStore(), auth, fetchImpl, logger = console } = {}) {
  const api = createApi({ store, logger, fetchImpl });
  let authModule = auth;
  if (!authModule) {
    const config = loadAuthConfig();
    // Read routes and resume/clear only: no capture start in Lambda
    const adminRoutes = createAdminRoutes({ store, logger, captureJob: createCaptureJob({ store, logger }), auth: { enabled: Boolean(config) }, lambdaMode: true });
    authModule = createAuth({ store, config, logger, adminRoutes });
  }
  // On the PC (DynamoDB Local) create the tables once; no-op on AWS
  let ready;
  const init = () => (ready ||= (store.local ? store.ensureTables() : Promise.resolve()).catch((e) => { ready = undefined; throw e; }));
  return async (event) => {
    try {
      const req = toReq(event);
      if (req.badBody || req.tooBig) return reply({ status: 400, body: { error: 'Invalid request body' } });
      await init();
      if (authModule.owns(req.path)) return reply(await authModule.handle(req));
      const denied = await authModule.guard(req);
      if (denied) return reply(denied);
      const m = /^\/api\/stock\/([^/]+)\/([^/]+)\/?$/.exec(req.path);
      if (req.method !== 'GET' || !m || !ROUTES.has(m[2])) return reply({ status: 404, body: { error: 'Not found' } });
      let symbol;
      try { symbol = decodeURIComponent(m[1]); } catch { return reply({ status: 400, body: { error: `Invalid symbol: ${m[1]}` } }); }
      return reply(await api[m[2]](symbol));
    } catch (e) {
      // Log only the message: never the event (cookies, headers) or request/crumb data
      logger.error('Unhandled error:', e?.message);
      return reply({ status: 500, body: { error: 'Internal server error' } });
    }
  };
}
exports.createHandler = createHandler;
// Created once per container, reused across warm invocations
exports.handler = createHandler();
