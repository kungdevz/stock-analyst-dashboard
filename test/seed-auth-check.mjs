// Checks the local auth setup made by scripts/seed-auth.mjs, using only env.auth.local.json:
// invite-only pool, admin in the `admin` group, mailbox script, first sign-in (new password + email OTP),
// token verification with the configured issuer. Uses a throwaway user and leaves the admin's mail alone.
// Needs: AWS Emulator running, its files copied, `npm run seed:auth` done.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import { SQSClient, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { JwtRsaVerifier } from 'aws-jwt-verify';
import awsLocal from '../lib/aws-local.js';

const env = JSON.parse(fs.readFileSync('env.auth.local.json', 'utf8'));
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const cog = new C.CognitoIdentityProviderClient(sdk);
const sqs = new SQSClient(sdk);
let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); };
const errName = async (p) => { try { await p; return null; } catch (e) { return e.name; } };
const hash = (u) => crypto.createHmac('sha256', env.COGNITO_CLIENT_SECRET).update(u + env.COGNITO_CLIENT_ID).digest('base64');
const email = `seed-check-${crypto.randomBytes(3).toString('hex')}@example.com`;
const password = `Seed-Check-${crypto.randomBytes(4).toString('hex')}!9A`;

// Read this user's next code through the mailbox script (also tests the script).
function mailbox(label, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const out = execFileSync(process.execPath, ['scripts/dev-mailbox.mjs', '--email', email, '--clear'], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
    const line = out.split('\n').find((l) => l.includes(email) && l.includes(label));
    if (line) return line.slice(line.lastIndexOf(':') + 1).trim();
  }
  throw new Error(`no "${label}" for ${email} in the mailbox`);
}

try {
  const pool = (await cog.send(new C.DescribeUserPoolCommand({ UserPoolId: env.COGNITO_POOL_ID }))).UserPool;
  ok(pool.AdminCreateUserConfig?.AllowAdminCreateUserOnly === true, 'pool is invite only');
  ok(pool.MfaConfiguration === 'ON', 'MFA required', pool.MfaConfiguration);
  ok(Boolean(pool.LambdaConfig?.CustomEmailSender?.LambdaArn), 'CustomEmailSender trigger set');
  const client = (await cog.send(new C.DescribeUserPoolClientCommand({ UserPoolId: env.COGNITO_POOL_ID, ClientId: env.COGNITO_CLIENT_ID }))).UserPoolClient;
  ok(client.ClientSecret === env.COGNITO_CLIENT_SECRET && client.AuthSessionValidity === 3 && client.EnableTokenRevocation, 'app client: secret, 3-min auth session, revocation');
  const retention = (await sqs.send(new GetQueueAttributesCommand({ QueueUrl: env.CODES_QUEUE_URL, AttributeNames: ['MessageRetentionPeriod'] }))).Attributes.MessageRetentionPeriod;
  ok(retention === '1209600', 'codes queue keeps messages 14 days', retention);

  const adminUser = await cog.send(new C.AdminGetUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: env.ADMIN_EMAIL }));
  const groups = (await cog.send(new C.AdminListGroupsForUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: env.ADMIN_EMAIL }))).Groups.map((g) => g.GroupName);
  ok(groups.includes('admin'), `${env.ADMIN_EMAIL} is in group admin`, adminUser.UserStatus);
  ok(adminUser.PreferredMfaSetting === 'EMAIL_OTP', 'admin prefers email OTP');

  ok((await errName(cog.send(new C.SignUpCommand({ ClientId: env.COGNITO_CLIENT_ID, SecretHash: hash(email), Username: email, Password: password, UserAttributes: [{ Name: 'email', Value: email }] })))) === 'NotAuthorizedException', 'self sign-up refused');

  await cog.send(new C.AdminCreateUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email, DesiredDeliveryMediums: ['EMAIL'], UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }] }));
  await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
  const temp = mailbox('temporary password');
  ok(temp.length >= 8, 'mailbox shows the invitation temporary password');

  const signIn = (pw) => cog.send(new C.InitiateAuthCommand({ ClientId: env.COGNITO_CLIENT_ID, AuthFlow: 'USER_PASSWORD_AUTH', AuthParameters: { USERNAME: email, PASSWORD: pw, SECRET_HASH: hash(email) } }));
  const first = await signIn(temp);
  ok(first.ChallengeName === 'NEW_PASSWORD_REQUIRED', 'first sign-in asks for a new password');
  const sub = first.ChallengeParameters.USER_ID_FOR_SRP;
  let r = await cog.send(new C.RespondToAuthChallengeCommand({ ClientId: env.COGNITO_CLIENT_ID, ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: first.Session, ChallengeResponses: { USERNAME: sub, NEW_PASSWORD: password, SECRET_HASH: hash(sub) } }));
  if (r.AuthenticationResult) {
    await cog.send(new C.RevokeTokenCommand({ ClientId: env.COGNITO_CLIENT_ID, ClientSecret: env.COGNITO_CLIENT_SECRET, Token: r.AuthenticationResult.RefreshToken }));
    r = await signIn(password);
  }
  ok(r.ChallengeName === 'EMAIL_OTP', 'then an email OTP is required', r.ChallengeName);
  const otp = mailbox('sign-in code');
  ok(/^\d{8}$/.test(otp), 'mailbox shows the 8-digit sign-in code');
  const tokens = (await cog.send(new C.RespondToAuthChallengeCommand({ ClientId: env.COGNITO_CLIENT_ID, ChallengeName: 'EMAIL_OTP', Session: r.Session, ChallengeResponses: { USERNAME: sub, EMAIL_OTP_CODE: otp, SECRET_HASH: hash(sub) } }))).AuthenticationResult;
  ok(Boolean(tokens?.AccessToken), 'tokens issued after OTP');

  const verifier = JwtRsaVerifier.create({ issuer: env.COGNITO_ISSUER, audience: null, jwksUri: `${env.COGNITO_ISSUER}/.well-known/jwks.json`,
    customJwtCheck: ({ payload }) => { if (payload.client_id !== env.COGNITO_CLIENT_ID || payload.token_use !== 'access') throw new Error('not our access token'); } });
  const jwks = await awsLocal.getJson(`${env.COGNITO_ISSUER}/.well-known/jwks.json`, agent);
  verifier.cacheJwks(jwks.body);
  const claims = await verifier.verify(tokens.AccessToken).catch((e) => (console.log('   ', e.message), null));
  ok(Boolean(claims), 'access token verifies with COGNITO_ISSUER from env.auth.local.json');
  ok(!(claims?.['cognito:groups'] || []).includes('admin'), 'invited user is not an admin');
} catch (e) {
  ok(false, `stopped: ${e.name}: ${e.message}`);
} finally {
  await cog.send(new C.AdminDeleteUserCommand({ UserPoolId: env.COGNITO_POOL_ID, Username: email })).catch(() => {});
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
