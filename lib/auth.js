// User accounts: Cognito (invite only, password + email OTP) behind a backend-for-frontend session.
// Framework-free: Express (server.js) and Lambda (lambda/handler.js) both call
//   auth.handle(req)  for /api/auth/*, /api/me*, /api/admin/*
//   auth.guard(req)   before every other /api/* route
// req = { method, path, headers (lower-case keys), cookies: {name: value}, body (parsed JSON or null) }
// result = { status, body, cookies?: [Set-Cookie strings] }
//
// The browser only ever holds random cookie values. Cognito tokens and the client secret stay here.
// Session items are stored under sha256(cookie value), refresh tokens encrypted with KMS.
// Never logged: emails, passwords, codes, tokens, cookie values.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const C = require('@aws-sdk/client-cognito-identity-provider');
const { KMSClient, EncryptCommand, DecryptCommand } = require('@aws-sdk/client-kms');
const { JwtRsaVerifier } = require('aws-jwt-verify');
const { validSymbol } = require('./api');

const SESSION_COOKIE = 'sd_session';
const PENDING_COOKIE = 'sd_pending';
const SESSION_DAYS = 7;
const PENDING_SECONDS = 180;           // matches the app client's 3-minute auth session
const REFRESH_EARLY_MS = 60 * 1000;    // refresh the access token one minute before it expires
const ADMIN_GROUP = 'admin';
const MAX_WATCHLIST = 50;
const MAX_DISPLAY_NAME = 60;
const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,15}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const randomId = () => crypto.randomBytes(32).toString('base64url');
const nowSec = () => Math.floor(Date.now() / 1000);
const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
const validEmail = (e) => e.length <= 254 && EMAIL_RE.test(e);
const ok = (body, cookies) => ({ status: 200, body, ...(cookies ? { cookies } : {}) });
const err = (status, error, extra) => ({ status, body: { error, ...(extra || {}) } });

// ---- configuration -------------------------------------------------------------------------

// Local (PC): env.auth.local.json written by scripts/seed-auth.mjs, emulator clients from lib/aws-local.
// AWS: environment variables. Returns null when sign-in is not configured (every guarded route fails closed).
function loadAuthConfig({ root = path.join(__dirname, '..'), env = process.env } = {}) {
  const inLambda = Boolean(env.AWS_LAMBDA_FUNCTION_NAME);
  if (env.COGNITO_POOL_ID && env.COGNITO_CLIENT_ID) {
    if (inLambda && /127\.0\.0\.1|localhost/.test(env.COGNITO_ENDPOINT || '')) throw new Error('Refusing to use a local Cognito endpoint inside AWS Lambda');
    return {
      local: false,
      region: env.COGNITO_REGION || env.AWS_REGION,
      poolId: env.COGNITO_POOL_ID,
      clientId: env.COGNITO_CLIENT_ID,
      clientSecret: env.COGNITO_CLIENT_SECRET,
      issuer: env.COGNITO_ISSUER || `https://cognito-idp.${env.COGNITO_REGION || env.AWS_REGION}.amazonaws.com/${env.COGNITO_POOL_ID}`,
      kmsKeyId: env.SESSION_KMS_KEY_ID,
      siteOrigins: (env.SITE_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean),
      endpoint: env.COGNITO_ENDPOINT
    };
  }
  const file = path.join(root, 'env.auth.local.json');
  if (inLambda || !fs.existsSync(file)) return null;
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    local: true,
    region: j.COGNITO_REGION,
    poolId: j.COGNITO_POOL_ID,
    clientId: j.COGNITO_CLIENT_ID,
    clientSecret: j.COGNITO_CLIENT_SECRET,
    issuer: j.COGNITO_ISSUER,
    kmsKeyId: j.SESSION_KMS_KEY_ID,
    siteOrigins: (env.SITE_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean),
    endpoint: j.COGNITO_ENDPOINT
  };
}

function awsClients(config) {
  if (config.local) {
    const { localAwsConfig } = require('./aws-local');
    const { agent, ca, ...sdk } = localAwsConfig({ region: config.region });
    return { cognito: new C.CognitoIdentityProviderClient(sdk), kms: new KMSClient(sdk), agent };
  }
  const opts = { region: config.region, ...(config.endpoint ? { endpoint: config.endpoint } : {}) };
  return { cognito: new C.CognitoIdentityProviderClient(opts), kms: new KMSClient({ region: config.region }), agent: null };
}

// ---- cookies and request helpers -----------------------------------------------------------

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const setCookie = (name, value, maxAge) => `${name}=${value}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const clearCookie = (name) => setCookie(name, '', 0);

// ---- the auth module -----------------------------------------------------------------------

function createAuth({ store, config, logger = console, clients, adminRoutes } = {}) {
  if (!config) return disabledAuth();
  const { cognito, kms, agent } = clients || awsClients(config);
  const send = (Cmd, input) => cognito.send(new Cmd(input));
  const secretHash = (username) => crypto.createHmac('sha256', config.clientSecret).update(username + config.clientId).digest('base64');
  const logErr = (what, e) => logger.error(`auth: ${what} failed: ${e?.name || 'Error'}`);

  // Token verification against the pool's JWKS. Locally the JWKS is fetched over the emulator's TLS.
  const jwksUri = `${config.issuer}/.well-known/jwks.json`;
  const accessVerifier = JwtRsaVerifier.create({ issuer: config.issuer, audience: null, jwksUri,
    customJwtCheck: ({ payload }) => {
      if (payload.token_use !== 'access' || payload.client_id !== config.clientId) throw new Error('not an access token for this client');
    } });
  const idVerifier = JwtRsaVerifier.create({ issuer: config.issuer, audience: config.clientId, jwksUri,
    customJwtCheck: ({ payload }) => { if (payload.token_use !== 'id') throw new Error('not an ID token'); } });
  let jwksLoaded = 0;
  async function loadJwks(force) {
    if (!config.local || (!force && jwksLoaded)) return;
    const { getJson } = require('./aws-local');
    const r = await getJson(jwksUri, agent);
    if (!Array.isArray(r.body?.keys)) throw new Error(`JWKS unavailable (${r.status})`);
    accessVerifier.cacheJwks(r.body);
    idVerifier.cacheJwks(r.body);
    jwksLoaded = Date.now();
  }
  async function verify(verifier, token) {
    await loadJwks(false);
    try { return await verifier.verify(token); }
    catch (e) {
      // Keys may have rotated (new emulator run): reload once, then give up.
      if (!config.local || !/Kid|Jwks|JWK/i.test(e.name + e.message)) throw e;
      await loadJwks(true);
      return verifier.verify(token);
    }
  }

  const encrypt = async (plain) => Buffer.from((await kms.send(new EncryptCommand({ KeyId: config.kmsKeyId, Plaintext: Buffer.from(plain) }))).CiphertextBlob).toString('base64');
  const decrypt = async (b64) => Buffer.from((await kms.send(new DecryptCommand({ CiphertextBlob: Buffer.from(b64, 'base64') }))).Plaintext).toString('utf8');

  // ---- pending sign-ins (between password and OTP) ----

  async function savePending(email, username, r, prev) {
    const raw = prev?.raw || randomId();
    await store.sessions.put({ sessionId: `p#${sha256(raw)}`, kind: 'pending', email, username,
      challenge: r.ChallengeName, cognitoSession: r.Session, ttl: nowSec() + PENDING_SECONDS });
    return raw;
  }
  async function loadPending(req) {
    const raw = req.cookies?.[PENDING_COOKIE];
    if (!raw) return null;
    const item = await store.sessions.get(`p#${sha256(raw)}`);
    if (!item || item.kind !== 'pending' || item.ttl < nowSec()) return null;
    return { ...item, raw };
  }
  const dropPending = (p) => p && store.sessions.delete(p.sessionId).catch(() => {});
  const expired = () => ({ ...err(401, 'Your sign-in expired. Please sign in again.', { next: 'signin' }), cookies: [clearCookie(PENDING_COOKIE)] });

  async function setPreferredEmailMfa(username) {
    await send(C.AdminSetUserMFAPreferenceCommand, { UserPoolId: config.poolId, Username: username, EmailMfaSettings: { Enabled: true, PreferredMfa: true } });
  }

  async function startSignIn(email, password) {
    const call = () => send(C.InitiateAuthCommand, { ClientId: config.clientId, AuthFlow: 'USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: email, PASSWORD: password, SECRET_HASH: secretHash(email) } });
    let r = await call();
    if (r.ChallengeName === 'MFA_SETUP') { await setPreferredEmailMfa(email); r = await call(); }
    return r;
  }

  // Cognito sometimes issues tokens without the OTP (the emulator after NEW_PASSWORD_REQUIRED).
  // A session is only ever created after an EMAIL_OTP answer, so such tokens are revoked.
  async function revokeQuietly(tokens) {
    if (tokens?.RefreshToken) await send(C.RevokeTokenCommand, { ClientId: config.clientId, ClientSecret: config.clientSecret, Token: tokens.RefreshToken }).catch(() => {});
  }

  function challengeResult(email, r, prev) {
    if (r.ChallengeName === 'EMAIL_OTP' || r.ChallengeName === 'NEW_PASSWORD_REQUIRED') {
      return savePending(email, r.ChallengeParameters?.USER_ID_FOR_SRP || prev?.username || email, r, prev).then((raw) => ({
        status: 200,
        body: { next: r.ChallengeName === 'EMAIL_OTP' ? 'otp' : 'new-password' },
        cookies: [setCookie(PENDING_COOKIE, raw, PENDING_SECONDS)]
      }));
    }
    return null;
  }

  // ---- sessions ----

  async function createSession(tokens) {
    const access = await verify(accessVerifier, tokens.AccessToken);
    const id = await verify(idVerifier, tokens.IdToken);
    const raw = randomId();
    const item = {
      sessionId: `s#${sha256(raw)}`, kind: 'session', userId: access.sub, email: normEmail(id.email),
      groups: access['cognito:groups'] || [], username: access.username || access.sub,
      accessToken: tokens.AccessToken, accessExp: access.exp * 1000,
      refreshEnc: await encrypt(tokens.RefreshToken), createdAt: Date.now(), ttl: nowSec() + SESSION_DAYS * 86400
    };
    await store.sessions.put(item);
    if (!(await store.users.get(item.userId))) {
      await store.users.put({ userId: item.userId, displayName: '', watchlist: [], createdAt: Date.now(), updatedAt: Date.now() });
    }
    return raw;
  }

  const verifiedCache = new Map(); // sessionId -> { token, exp } (access token already verified)

  async function loadSession(req) {
    const raw = req.cookies?.[SESSION_COOKIE];
    if (!raw) return null;
    const sessionId = `s#${sha256(raw)}`;
    let s = await store.sessions.get(sessionId);
    if (!s || s.kind !== 'session' || s.ttl < nowSec()) { verifiedCache.delete(sessionId); return null; }
    if (s.accessExp - REFRESH_EARLY_MS < Date.now()) {
      try {
        const r = await send(C.InitiateAuthCommand, { ClientId: config.clientId, AuthFlow: 'REFRESH_TOKEN_AUTH',
          AuthParameters: { REFRESH_TOKEN: await decrypt(s.refreshEnc), SECRET_HASH: secretHash(s.username) } });
        const a = await verify(accessVerifier, r.AuthenticationResult.AccessToken);
        s = { ...s, accessToken: r.AuthenticationResult.AccessToken, accessExp: a.exp * 1000, groups: a['cognito:groups'] || [] };
        await store.sessions.put(s);
        verifiedCache.set(sessionId, { token: s.accessToken, exp: s.accessExp });
      } catch (e) {
        logErr('refresh', e);
        await store.sessions.delete(sessionId).catch(() => {});
        verifiedCache.delete(sessionId);
        return null;
      }
    }
    const cached = verifiedCache.get(sessionId);
    if (!cached || cached.token !== s.accessToken || cached.exp < Date.now()) {
      try { await verify(accessVerifier, s.accessToken); }
      catch (e) { logErr('token verify', e); await store.sessions.delete(sessionId).catch(() => {}); return null; }
      verifiedCache.set(sessionId, { token: s.accessToken, exp: s.accessExp });
    }
    return { ...s, raw, isAdmin: (s.groups || []).includes(ADMIN_GROUP) };
  }

  async function endUserSessions(userId) {
    const n = await store.sessions.deleteByUser(userId);
    for (const k of verifiedCache.keys()) verifiedCache.delete(k); // small map; simplest correct choice
    return n;
  }

  // ---- CSRF: every state-changing request must come from the site itself ----

  function originAllowed(req) {
    const origin = req.headers?.origin;
    if (!origin) return false;
    if (config.siteOrigins.length) return config.siteOrigins.includes(origin);
    try {
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      return Boolean(host) && new URL(origin).host === host;
    } catch { return false; }
  }

  // ---- route handlers ----

  const body = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

  async function signin(req) {
    const email = normEmail(body(req).email), password = body(req).password;
    if (!validEmail(email) || typeof password !== 'string' || !password || password.length > 256) return err(400, 'Enter your email and password.');
    try {
      const r = await startSignIn(email, password);
      const next = await challengeResult(email, r);
      if (next) return next;
      await revokeQuietly(r.AuthenticationResult);
      return err(401, 'Sign-in needs an email code. Please try again.');
    } catch (e) {
      if (e.name === 'NotAuthorizedException' || e.name === 'UserNotFoundException') return err(401, 'Incorrect email or password.');
      if (e.name === 'PasswordResetRequiredException') return err(409, 'Please reset your password.', { next: 'forgot' });
      if (e.name === 'TooManyRequestsException' || e.name === 'LimitExceededException') return err(429, 'Too many attempts. Please wait and try again.');
      logErr('signin', e);
      return err(502, 'Sign-in is unavailable, please retry.');
    }
  }

  async function newPassword(req) {
    const p = await loadPending(req);
    if (!p) return expired();
    if (p.challenge !== 'NEW_PASSWORD_REQUIRED') return err(409, 'Enter the code from the email.', { next: 'otp' });
    const pw = body(req).newPassword;
    if (typeof pw !== 'string' || pw.length < 12 || pw.length > 256) return err(400, 'Use at least 12 characters with upper case, lower case, a number and a symbol.');
    try {
      let r = await send(C.RespondToAuthChallengeCommand, { ClientId: config.clientId, ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: p.cognitoSession,
        ChallengeResponses: { USERNAME: p.username, NEW_PASSWORD: pw, SECRET_HASH: secretHash(p.username) } });
      if (r.AuthenticationResult) { await revokeQuietly(r.AuthenticationResult); r = await startSignIn(p.email, pw); }
      const next = await challengeResult(p.email, r, p);
      if (next) return next;
      await revokeQuietly(r.AuthenticationResult);
      return err(401, 'Sign-in needs an email code. Please try again.');
    } catch (e) {
      if (e.name === 'InvalidPasswordException') return err(400, 'Use at least 12 characters with upper case, lower case, a number and a symbol.');
      if (e.name === 'NotAuthorizedException' || e.name === 'ExpiredCodeException') { await dropPending(p); return expired(); }
      logErr('new-password', e);
      return err(502, 'Sign-in is unavailable, please retry.');
    }
  }

  async function otp(req) {
    const p = await loadPending(req);
    if (!p) return expired();
    if (p.challenge !== 'EMAIL_OTP') return err(409, 'Set a new password first.', { next: 'new-password' });
    const code = String(body(req).code || '').trim();
    if (!/^\d{6,8}$/.test(code)) return err(400, 'Enter the code from the email.');
    try {
      const r = await send(C.RespondToAuthChallengeCommand, { ClientId: config.clientId, ChallengeName: 'EMAIL_OTP', Session: p.cognitoSession,
        ChallengeResponses: { USERNAME: p.username, EMAIL_OTP_CODE: code, SECRET_HASH: secretHash(p.username) } });
      if (!r.AuthenticationResult) return err(401, 'Incorrect code.');
      const raw = await createSession(r.AuthenticationResult);
      await dropPending(p);
      return ok({ ok: true }, [setCookie(SESSION_COOKIE, raw, SESSION_DAYS * 86400), clearCookie(PENDING_COOKIE)]);
    } catch (e) {
      if (e.name === 'CodeMismatchException') return err(401, 'Incorrect code.');
      if (e.name === 'NotAuthorizedException' || e.name === 'ExpiredCodeException') { await dropPending(p); return expired(); }
      logErr('otp', e);
      return err(502, 'Sign-in is unavailable, please retry.');
    }
  }

  async function forgot(req) {
    const email = normEmail(body(req).email);
    if (!validEmail(email)) return err(400, 'Enter your email.');
    try { await send(C.ForgotPasswordCommand, { ClientId: config.clientId, Username: email, SecretHash: secretHash(email) }); }
    catch (e) {
      if (e.name === 'LimitExceededException' || e.name === 'TooManyRequestsException') return err(429, 'Too many attempts. Please wait and try again.');
      // Unknown or not-yet-activated accounts get the same answer, so the reply reveals nothing.
      if (!['UserNotFoundException', 'NotAuthorizedException', 'InvalidParameterException'].includes(e.name)) logErr('forgot', e);
    }
    return ok({ next: 'reset' });
  }

  async function reset(req) {
    const b = body(req), email = normEmail(b.email), code = String(b.code || '').trim();
    if (!validEmail(email) || !/^\d{6,8}$/.test(code) || typeof b.password !== 'string') return err(400, 'Enter your email, the code and a new password.');
    try {
      await send(C.ConfirmForgotPasswordCommand, { ClientId: config.clientId, Username: email, SecretHash: secretHash(email), ConfirmationCode: code, Password: b.password });
      return ok({ next: 'signin' });
    } catch (e) {
      if (e.name === 'InvalidPasswordException') return err(400, 'Use at least 12 characters with upper case, lower case, a number and a symbol.');
      if (['CodeMismatchException', 'ExpiredCodeException', 'UserNotFoundException', 'NotAuthorizedException'].includes(e.name)) return err(400, 'The code is wrong or has expired.');
      if (e.name === 'LimitExceededException' || e.name === 'TooManyRequestsException') return err(429, 'Too many attempts. Please wait and try again.');
      logErr('reset', e);
      return err(502, 'Password reset is unavailable, please retry.');
    }
  }

  async function signout(req) {
    const s = await loadSession(req);
    if (s) {
      await send(C.RevokeTokenCommand, { ClientId: config.clientId, ClientSecret: config.clientSecret, Token: await decrypt(s.refreshEnc) }).catch((e) => logErr('revoke', e));
      await store.sessions.delete(s.sessionId);
      verifiedCache.delete(s.sessionId);
    }
    return ok({ ok: true }, [clearCookie(SESSION_COOKIE)]);
  }

  async function signoutAll(req, s) {
    await send(C.AdminUserGlobalSignOutCommand, { UserPoolId: config.poolId, Username: s.username }).catch((e) => logErr('global sign-out', e));
    await endUserSessions(s.userId);
    return ok({ ok: true }, [clearCookie(SESSION_COOKIE)]);
  }

  async function sessionInfo(req) {
    const s = await loadSession(req).catch(() => null);
    if (!s) return ok({ signedIn: false });
    const u = await store.users.get(s.userId);
    return ok({ signedIn: true, email: s.email, displayName: u?.displayName || '', isAdmin: s.isAdmin });
  }

  // ---- profile ----

  async function getMe(req, s) {
    const u = (await store.users.get(s.userId)) || { displayName: '', watchlist: [] };
    return ok({ email: s.email, displayName: u.displayName || '', watchlist: u.watchlist || [], isAdmin: s.isAdmin });
  }

  async function putMe(req, s) {
    const b = body(req);
    const current = (await store.users.get(s.userId)) || { userId: s.userId, displayName: '', watchlist: [], createdAt: Date.now() };
    const next = { ...current };
    if (b.displayName !== undefined) {
      if (typeof b.displayName !== 'string') return err(400, 'Display name must be text.');
      const name = b.displayName.trim().replace(/\s+/g, ' ');
      if (name.length > MAX_DISPLAY_NAME || /[\u0000-\u001f<>]/.test(name)) return err(400, `Display name: up to ${MAX_DISPLAY_NAME} characters, no < or >.`);
      next.displayName = name;
    }
    if (b.watchlist !== undefined) {
      if (!Array.isArray(b.watchlist)) return err(400, 'Watchlist must be a list of symbols.');
      const list = [];
      for (const raw of b.watchlist) {
        const sym = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
        if (!SYMBOL_RE.test(sym)) return err(400, `Invalid symbol in watchlist: ${String(raw).slice(0, 20)}`);
        if (!list.includes(sym)) list.push(sym);
      }
      if (list.length > MAX_WATCHLIST) return err(400, `Watchlist: up to ${MAX_WATCHLIST} symbols.`);
      next.watchlist = list;
    }
    next.updatedAt = Date.now();
    await store.users.put(next);
    return ok({ email: s.email, displayName: next.displayName || '', watchlist: next.watchlist || [], isAdmin: s.isAdmin });
  }

  async function changePassword(req, s) {
    const b = body(req);
    if (typeof b.old !== 'string' || typeof b.new !== 'string') return err(400, 'Enter your current and new password.');
    try {
      await send(C.ChangePasswordCommand, { AccessToken: s.accessToken, PreviousPassword: b.old, ProposedPassword: b.new });
      return ok({ ok: true });
    } catch (e) {
      if (e.name === 'NotAuthorizedException') return err(400, 'Your current password is incorrect.');
      if (e.name === 'InvalidPasswordException') return err(400, 'Use at least 12 characters with upper case, lower case, a number and a symbol.');
      if (e.name === 'LimitExceededException' || e.name === 'TooManyRequestsException') return err(429, 'Too many attempts. Please wait and try again.');
      logErr('change password', e);
      return err(502, 'Password change is unavailable, please retry.');
    }
  }

  // ---- admin ----

  const attr = (u, name) => (u.Attributes || u.UserAttributes || []).find((a) => a.Name === name)?.Value;

  async function listUsers() {
    const admins = new Set();
    let token;
    do {
      const r = await send(C.ListUsersInGroupCommand, { UserPoolId: config.poolId, GroupName: ADMIN_GROUP, NextToken: token });
      (r.Users || []).forEach((u) => admins.add(u.Username));
      token = r.NextToken;
    } while (token);
    const users = [];
    let pt;
    do {
      const r = await send(C.ListUsersCommand, { UserPoolId: config.poolId, Limit: 60, PaginationToken: pt });
      for (const u of r.Users || []) {
        users.push({ email: normEmail(attr(u, 'email')), status: u.UserStatus, enabled: u.Enabled !== false,
          isAdmin: admins.has(u.Username), createdAt: u.UserCreateDate ? new Date(u.UserCreateDate).toISOString() : null });
      }
      pt = r.PaginationToken;
    } while (pt && users.length < 1000);
    users.sort((a, b) => a.email.localeCompare(b.email));
    return ok({ users });
  }

  const targetEmail = (req) => normEmail(body(req).email);

  async function getTarget(email) {
    try { return await send(C.AdminGetUserCommand, { UserPoolId: config.poolId, Username: email }); }
    catch (e) { if (e.name === 'UserNotFoundException') return null; throw e; }
  }

  async function invite(req) {
    const email = targetEmail(req);
    if (!validEmail(email)) return err(400, 'Enter a valid email address.');
    try {
      await send(C.AdminCreateUserCommand, { UserPoolId: config.poolId, Username: email, DesiredDeliveryMediums: ['EMAIL'],
        UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] });
      await setPreferredEmailMfa(email);
      return ok({ ok: true, email });
    } catch (e) {
      if (e.name === 'UsernameExistsException' || e.name === 'AliasExistsException') return err(409, 'This email already has an account.');
      if (e.name === 'InvalidParameterException') return err(400, 'Enter a valid email address.');
      logErr('invite', e);
      return err(502, 'Invitation failed, please retry.');
    }
  }

  async function resend(req) {
    const email = targetEmail(req);
    if (!validEmail(email)) return err(400, 'Enter a valid email address.');
    const u = await getTarget(email);
    if (!u) return err(404, 'No account with this email.');
    if (u.UserStatus !== 'FORCE_CHANGE_PASSWORD') return err(409, 'This user has already set a password.');
    await send(C.AdminCreateUserCommand, { UserPoolId: config.poolId, Username: email, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'] });
    return ok({ ok: true, email });
  }

  async function setEnabled(req, s, enabled) {
    const email = targetEmail(req);
    if (!validEmail(email)) return err(400, 'Enter a valid email address.');
    if (email === s.email) return err(400, 'You cannot disable your own account.');
    const u = await getTarget(email);
    if (!u) return err(404, 'No account with this email.');
    if (enabled) await send(C.AdminEnableUserCommand, { UserPoolId: config.poolId, Username: email });
    else {
      await send(C.AdminDisableUserCommand, { UserPoolId: config.poolId, Username: email });
      await send(C.AdminUserGlobalSignOutCommand, { UserPoolId: config.poolId, Username: email }).catch((e) => logErr('global sign-out', e));
      await endUserSessions(attr(u, 'sub') || u.Username);
    }
    return ok({ ok: true, email, enabled });
  }

  async function removeUser(req, s) {
    const email = targetEmail(req);
    if (!validEmail(email)) return err(400, 'Enter a valid email address.');
    if (email === s.email) return err(400, 'You cannot delete your own account.');
    const u = await getTarget(email);
    if (!u) return err(404, 'No account with this email.');
    const userId = attr(u, 'sub') || u.Username;
    await send(C.AdminDeleteUserCommand, { UserPoolId: config.poolId, Username: email });
    await endUserSessions(userId);
    await store.users.delete(userId);
    return ok({ ok: true, email });
  }

  // ---- routing ----

  const PUBLIC = {
    'POST /api/auth/signin': signin,
    'POST /api/auth/new-password': newPassword,
    'POST /api/auth/otp': otp,
    'POST /api/auth/forgot': forgot,
    'POST /api/auth/reset': reset,
    'POST /api/auth/signout': signout,
    'GET /api/auth/session': sessionInfo
  };
  const SIGNED_IN = {
    'POST /api/auth/signout-all': signoutAll,
    'GET /api/me': getMe,
    'PUT /api/me': putMe,
    'POST /api/me/password': changePassword
  };
  // Caller-supplied admin routes ('METHOD /path' -> handler(req, s)). Only /api/admin/* keys are accepted,
  // and the built-in routes are spread last so a caller can never replace them.
  // A key may hold one ':symbol' segment (for example 'POST /api/admin/stocks/:symbol/capture'). Those keys are
  // matched as patterns (one non-empty path segment), never as exact keys. Any other ':' in a key is ignored.
  const extraAdmin = {};
  const patternRoutes = [];
  for (const [k, h] of Object.entries(adminRoutes || {})) {
    if (typeof h !== 'function' || !/^[A-Z]+ \/api\/admin\/./.test(k)) continue;
    if (!k.includes(':')) { extraAdmin[k] = h; continue; }
    const m = k.match(/^([A-Z]+) (\/api\/admin\/(?:[\w.-]+\/)*):symbol((?:\/[\w.-]+)*)$/);
    if (!m) continue;
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    patternRoutes.push({ method: m[1], regex: new RegExp(`^${esc(m[2])}([^/]+)${esc(m[3])}$`), handler: h });
  }
  const ADMIN = {
    ...extraAdmin,
    'GET /api/admin/users': listUsers,
    'POST /api/admin/users': invite,
    'POST /api/admin/users/resend': resend,
    'POST /api/admin/users/disable': (req, s) => setEnabled(req, s, false),
    'POST /api/admin/users/enable': (req, s) => setEnabled(req, s, true),
    'DELETE /api/admin/users': removeUser
  };

  const owns = (p) => p.startsWith('/api/auth/') || p === '/api/me' || p.startsWith('/api/me/') || p === '/api/admin' || p.startsWith('/api/admin/');
  const unsafe = (m) => !['GET', 'HEAD', 'OPTIONS'].includes(m);

  // Pattern route for a request, used only when no exact key matches. Returns { handler, symbol } with the
  // symbol upper-cased, or { handler, symbol: null } when the segment cannot be decoded.
  function matchPattern(method, cleanPath) {
    for (const r of patternRoutes) {
      if (r.method !== method) continue;
      const m = cleanPath.match(r.regex);
      if (!m) continue;
      let symbol = null;
      try { symbol = decodeURIComponent(m[1]).toUpperCase(); } catch { /* malformed escape: leave null */ }
      return { handler: r.handler, symbol };
    }
    return null;
  }
  async function handle(req) {
    const cleanPath = req.path.replace(/\/+$/, '') || '/';
    const key = `${req.method} ${cleanPath}`;
    try {
      if (!PUBLIC[key] && !SIGNED_IN[key] && !ADMIN[key]) {
        const hit = matchPattern(req.method, cleanPath);
        if (hit) {
          // Order: Symbol_Rule (400), Origin_Check (403), session (401), admin (403), then the handler.
          if (!hit.symbol || !validSymbol(hit.symbol)) return err(400, 'Invalid symbol');
          if (unsafe(req.method) && !originAllowed(req)) return err(403, 'Request blocked: wrong origin.');
          const s = await loadSession(req);
          if (!s) return { ...err(401, 'signin required'), cookies: req.cookies?.[SESSION_COOKIE] ? [clearCookie(SESSION_COOKIE)] : undefined };
          if (!s.isAdmin) return err(403, 'Administrators only.');
          return await hit.handler({ ...req, params: { ...(req.params || {}), symbol: hit.symbol } }, s);
        }
      }
      if (unsafe(req.method) && !originAllowed(req)) return err(403, 'Request blocked: wrong origin.');
      if (PUBLIC[key]) return await PUBLIC[key](req);
      if (!SIGNED_IN[key] && !ADMIN[key]) return err(404, 'Not found');
      const s = await loadSession(req);
      if (!s) return { ...err(401, 'signin required'), cookies: req.cookies?.[SESSION_COOKIE] ? [clearCookie(SESSION_COOKIE)] : undefined };
      if (SIGNED_IN[key]) return await SIGNED_IN[key](req, s);
      return s.isAdmin ? await ADMIN[key](req, s) : err(403, 'Administrators only.');
    } catch (e) {
      logErr(key, e);
      return err(500, 'Internal server error');
    }
  }

  // Guard for every other /api/* route. Returns null when the caller may continue.
  async function guard(req) {
    try {
      if (unsafe(req.method) && !originAllowed(req)) return err(403, 'Request blocked: wrong origin.');
      const s = await loadSession(req);
      if (s) return null;
      return { ...err(401, 'signin required'), cookies: req.cookies?.[SESSION_COOKIE] ? [clearCookie(SESSION_COOKIE)] : undefined };
    } catch (e) {
      logErr('guard', e);
      return err(503, 'Sign-in check is unavailable, please retry.');
    }
  }

  return { enabled: true, owns, handle, guard };
}

// Sign-in not configured: refuse everything under /api (fail closed).
function disabledAuth() {
  const no = () => err(503, 'Sign-in is not configured on this server.');
  return { enabled: false, owns: (p) => p.startsWith('/api/auth/') || p.startsWith('/api/me') || p.startsWith('/api/admin'), handle: async () => no(), guard: async () => no() };
}

module.exports = { createAuth, loadAuthConfig, parseCookies, SESSION_COOKIE, PENDING_COOKIE };
