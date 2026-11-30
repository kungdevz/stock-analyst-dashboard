// LOCAL ONLY. Creates (or reuses) the Cognito setup inside the official AWS Emulator:
//   KMS keys (codes, sessions), SQS codes queue, IAM role, CustomEmailSender Lambda,
//   invite-only user pool with email OTP MFA, `admin` group, confidential app client,
//   and the administrator kungdev.s@gmail.com (invited; temporary password -> npm run mailbox).
// The emulator keeps everything in memory, so run this after every emulator start.
// Resources are found by name, so running it twice changes nothing.
// Writes env.auth.local.json (gitignored) with the IDs and the local client secret.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as C from '@aws-sdk/client-cognito-identity-provider';
import * as K from '@aws-sdk/client-kms';
import * as Q from '@aws-sdk/client-sqs';
import * as L from '@aws-sdk/client-lambda';
import * as I from '@aws-sdk/client-iam';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import awsLocal from '../lib/aws-local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'env.auth.local.json');
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'kungdev.s@gmail.com';
const P = 'stock-dashboard-local';
const NAMES = {
  codesKey: `alias/${P}-codes`, sessionsKey: `alias/${P}-sessions`, queue: `${P}-codes`,
  role: `${P}-code-sender`, fn: `${P}-code-sender`, pool: P, client: `${P}-bff`, group: 'admin'
};

const cfg = awsLocal.localAwsConfig();
const { agent, ca, ...sdk } = cfg;
const cog = new C.CognitoIdentityProviderClient(sdk), kms = new K.KMSClient(sdk), sqs = new Q.SQSClient(sdk);
const lam = new L.LambdaClient(sdk), iam = new I.IAMClient(sdk), sts = new STSClient(sdk);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (verb, what) => console.log(`${verb.padEnd(8)} ${what}`);

function zipOne(name, text) {
  const data = Buffer.from(text), fname = Buffer.from(name), crc = zlib.crc32(data);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(fname.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(fname.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + fname.length, 12); end.writeUInt32LE(30 + fname.length + data.length, 16);
  return Buffer.concat([local, fname, data, central, fname, end]);
}

async function health() {
  const r = await awsLocal.getJson(`${sdk.endpoint}/__admin/health`, agent).catch((e) => ({ status: 0, body: e.message }));
  if (r.status !== 200) throw new Error(`AWS Emulator not reachable at ${sdk.endpoint} (${r.status} ${r.body}). Start it and copy its files (see compose.yaml).`);
}

async function keyByAlias(alias, description, policy) {
  const aliases = (await kms.send(new K.ListAliasesCommand({}))).Aliases || [];
  const found = aliases.find((a) => a.AliasName === alias && a.TargetKeyId);
  if (found) {
    const meta = (await kms.send(new K.DescribeKeyCommand({ KeyId: found.TargetKeyId }))).KeyMetadata;
    if (meta.KeyState === 'Enabled') { log('reuse', alias); return meta.Arn; }
    await kms.send(new K.DeleteAliasCommand({ AliasName: alias }));
  }
  const arn = (await kms.send(new K.CreateKeyCommand({ Description: description, ...(policy ? { Policy: JSON.stringify(policy) } : {}) }))).KeyMetadata.Arn;
  await kms.send(new K.CreateAliasCommand({ AliasName: alias, TargetKeyId: arn }));
  log('create', alias);
  return arn;
}

async function role(name, queueArn, keyArn) {
  let arn;
  try { arn = (await iam.send(new I.GetRoleCommand({ RoleName: name }))).Role.Arn; log('reuse', `role ${name}`); }
  catch (e) {
    if (e.name !== 'NoSuchEntityException' && e.name !== 'NoSuchEntity') throw e;
    arn = (await iam.send(new I.CreateRoleCommand({ RoleName: name, AssumeRolePolicyDocument: JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] }) }))).Role.Arn;
    log('create', `role ${name}`);
  }
  await iam.send(new I.PutRolePolicyCommand({ RoleName: name, PolicyName: 'codes', PolicyDocument: JSON.stringify({ Version: '2012-10-17', Statement: [
    { Effect: 'Allow', Action: 'kms:Decrypt', Resource: keyArn }, { Effect: 'Allow', Action: 'sqs:SendMessage', Resource: queueArn }] }) }));
  return arn;
}

async function codeSender(roleArn, queueUrl) {
  const zip = zipOne('index.mjs', fs.readFileSync(path.join(ROOT, 'infra/aws-emulator/code-sender/index.mjs'), 'utf8'));
  const env = { Variables: { CODE_QUEUE_URL: queueUrl } };
  let arn;
  try {
    arn = (await lam.send(new L.GetFunctionCommand({ FunctionName: NAMES.fn }))).Configuration.FunctionArn;
    await lam.send(new L.UpdateFunctionCodeCommand({ FunctionName: NAMES.fn, ZipFile: zip }));
    await waitActive();
    await lam.send(new L.UpdateFunctionConfigurationCommand({ FunctionName: NAMES.fn, Environment: env }));
    log('update', `lambda ${NAMES.fn}`);
  } catch (e) {
    if (e.name !== 'ResourceNotFoundException') throw e;
    for (let i = 0; ; i++) {
      try {
        arn = (await lam.send(new L.CreateFunctionCommand({ FunctionName: NAMES.fn, Runtime: 'nodejs22.x', Role: roleArn, Handler: 'index.handler', Code: { ZipFile: zip }, Timeout: 60, MemorySize: 256, Environment: env }))).FunctionArn;
        break;
      } catch (err) { if (!/cannot be assumed/.test(err.message) || i > 20) throw err; await sleep(3000); }
    }
    log('create', `lambda ${NAMES.fn}`);
  }
  await waitActive();
  return arn;
}

async function waitActive() {
  for (let i = 0; i < 45; i++) {
    const c = await lam.send(new L.GetFunctionConfigurationCommand({ FunctionName: NAMES.fn }));
    if (c.State === 'Active' && c.LastUpdateStatus !== 'InProgress') return;
    await sleep(2000);
  }
  throw new Error(`Lambda ${NAMES.fn} did not become Active`);
}

async function findPool() {
  let NextToken;
  do {
    const r = await cog.send(new C.ListUserPoolsCommand({ MaxResults: 60, NextToken }));
    const p = (r.UserPools || []).find((x) => x.Name === NAMES.pool);
    if (p) return p.Id;
    NextToken = r.NextToken;
  } while (NextToken);
  return null;
}

async function pool(fnArn, codesKeyArn) {
  let id = await findPool();
  if (id) log('reuse', `user pool ${id}`);
  else {
    id = (await cog.send(new C.CreateUserPoolCommand({
      PoolName: NAMES.pool, UsernameAttributes: ['email'], AutoVerifiedAttributes: ['email'], UserPoolTier: 'ESSENTIALS',
      Policies: { PasswordPolicy: { MinimumLength: 12, RequireUppercase: true, RequireLowercase: true, RequireNumbers: true, RequireSymbols: true, TemporaryPasswordValidityDays: 7 } },
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
      AccountRecoverySetting: { RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }] },
      LambdaConfig: { CustomEmailSender: { LambdaVersion: 'V1_0', LambdaArn: fnArn }, KMSKeyID: codesKeyArn },
      UserPoolTags: { project: 'stock-dashboard', stage: 'local' }
    }))).UserPool.Id;
    log('create', `user pool ${id}`);
  }
  const arn = (await cog.send(new C.DescribeUserPoolCommand({ UserPoolId: id }))).UserPool.Arn;
  await lam.send(new L.AddPermissionCommand({ FunctionName: NAMES.fn, StatementId: 'cognito', Action: 'lambda:InvokeFunction', Principal: 'cognito-idp.amazonaws.com', SourceArn: arn }))
    .catch((e) => { if (e.name !== 'ResourceConflictException') throw e; });
  await cog.send(new C.SetUserPoolMfaConfigCommand({ UserPoolId: id, MfaConfiguration: 'ON', EmailMfaConfiguration: { Subject: 'Your stock dashboard sign-in code', Message: 'Your sign-in code is {####}' } }));
  try { await cog.send(new C.GetGroupCommand({ UserPoolId: id, GroupName: NAMES.group })); }
  catch (e) {
    if (e.name !== 'ResourceNotFoundException') throw e;
    await cog.send(new C.CreateGroupCommand({ UserPoolId: id, GroupName: NAMES.group, Description: 'Can invite, disable and delete users' }));
    log('create', `group ${NAMES.group}`);
  }
  return id;
}

async function appClient(poolId) {
  const list = (await cog.send(new C.ListUserPoolClientsCommand({ UserPoolId: poolId, MaxResults: 60 }))).UserPoolClients || [];
  const found = list.find((c) => c.ClientName === NAMES.client);
  if (found) {
    log('reuse', `app client ${found.ClientId}`);
    return (await cog.send(new C.DescribeUserPoolClientCommand({ UserPoolId: poolId, ClientId: found.ClientId }))).UserPoolClient;
  }
  const c = (await cog.send(new C.CreateUserPoolClientCommand({
    UserPoolId: poolId, ClientName: NAMES.client, GenerateSecret: true, EnableTokenRevocation: true, PreventUserExistenceErrors: 'ENABLED',
    ExplicitAuthFlows: ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
    AccessTokenValidity: 60, IdTokenValidity: 60, RefreshTokenValidity: 7, AuthSessionValidity: 3,
    TokenValidityUnits: { AccessToken: 'minutes', IdToken: 'minutes', RefreshToken: 'days' }
  }))).UserPoolClient;
  log('create', `app client ${c.ClientId}`);
  return c;
}

async function admin(poolId) {
  let created = false;
  try { await cog.send(new C.AdminGetUserCommand({ UserPoolId: poolId, Username: ADMIN_EMAIL })); log('reuse', `admin ${ADMIN_EMAIL}`); }
  catch (e) {
    if (e.name !== 'UserNotFoundException') throw e;
    await cog.send(new C.AdminCreateUserCommand({ UserPoolId: poolId, Username: ADMIN_EMAIL, DesiredDeliveryMediums: ['EMAIL'],
      UserAttributes: [{ Name: 'email', Value: ADMIN_EMAIL }, { Name: 'email_verified', Value: 'true' }] }));
    created = true;
    log('invite', `admin ${ADMIN_EMAIL}`);
  }
  // Without the MFA preference, password sign-in returns MFA_SETUP instead of EMAIL_OTP.
  await cog.send(new C.AdminSetUserMFAPreferenceCommand({ UserPoolId: poolId, Username: ADMIN_EMAIL, EmailMfaSettings: { Enabled: true, PreferredMfa: true } }));
  await cog.send(new C.AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: ADMIN_EMAIL, GroupName: NAMES.group }));
  return created;
}

try {
  await health();
  const account = (await sts.send(new GetCallerIdentityCommand({}))).Account;
  const codesKeyArn = await keyByAlias(NAMES.codesKey, 'LOCAL: Cognito custom email sender codes', { Version: '2012-10-17', Statement: [
    { Sid: 'Root', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${account}:root` }, Action: 'kms:*', Resource: '*' },
    { Sid: 'CognitoEncryptsCodes', Effect: 'Allow', Principal: { Service: 'cognito-idp.amazonaws.com' }, Action: ['kms:Encrypt', 'kms:CreateGrant'], Resource: '*', Condition: { StringEquals: { 'aws:SourceAccount': account } } }] });
  const sessionsKeyArn = await keyByAlias(NAMES.sessionsKey, 'LOCAL: encrypts refresh tokens in the Sessions table');
  const queueUrl = (await sqs.send(new Q.CreateQueueCommand({ QueueName: NAMES.queue }))).QueueUrl;
  // Keep messages 14 days (SQS maximum): an invitation's temporary password is valid for 7 days.
  await sqs.send(new Q.SetQueueAttributesCommand({ QueueUrl: queueUrl, Attributes: { MessageRetentionPeriod: '1209600' } }));
  const queueArn = (await sqs.send(new Q.GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['QueueArn'] }))).Attributes.QueueArn;
  log('ready', `queue ${NAMES.queue}`);
  const roleArn = await role(NAMES.role, queueArn, codesKeyArn);
  const fnArn = await codeSender(roleArn, queueUrl);
  const poolId = await pool(fnArn, codesKeyArn);
  const client = await appClient(poolId);
  const invited = await admin(poolId);

  const env = {
    COGNITO_ENDPOINT: sdk.endpoint,
    COGNITO_REGION: sdk.region,
    COGNITO_POOL_ID: poolId,
    COGNITO_CLIENT_ID: client.ClientId,
    COGNITO_CLIENT_SECRET: client.ClientSecret,
    COGNITO_ISSUER: `${sdk.endpoint}/${poolId}`,
    SESSION_KMS_KEY_ID: sessionsKeyArn,
    CODES_QUEUE_URL: queueUrl,
    ADMIN_EMAIL
  };
  fs.writeFileSync(OUT, JSON.stringify(env, null, 2) + '\n');
  const jwks = await awsLocal.getJson(`${env.COGNITO_ISSUER}/.well-known/jwks.json`, agent);
  if (!Array.isArray(jwks.body?.keys) || !jwks.body.keys.length) throw new Error(`JWKS not served at ${env.COGNITO_ISSUER}/.well-known/jwks.json`);
  console.log(`\nwrote ${path.relative(ROOT, OUT)} (pool ${poolId}, client ${client.ClientId}; JWKS ${jwks.body.keys.length} key(s))`);
  if (invited) console.log(`admin invitation sent: run "npm run mailbox" to see the temporary password for ${ADMIN_EMAIL}`);
} catch (e) {
  console.error(`seed-auth failed: ${e.name}: ${e.message}`);
  process.exitCode = 1;
}
