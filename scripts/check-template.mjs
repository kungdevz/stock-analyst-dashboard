// LOCAL ONLY. Deploys template.yaml into the official AWS Emulator with `sam build` + `sam deploy`,
// checks every resource, then deletes the stack. Run before each prod deploy: a template that does
// not deploy here does not reach AWS.   npm run check:template [-- --keep]
//
// Not checked here (the emulator's Lambda runtime has no internet and is not real Node.js):
// the stock routes themselves. Those are covered by test/handler-check.mjs and the AWS probe.
// Every SAM/SDK call goes to https://127.0.0.1:9297 with the emulator's own keys; no AWS profile
// or real credentials are present in the environment SAM runs in.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as CF from '@aws-sdk/client-cloudformation';
import * as D from '@aws-sdk/client-dynamodb';
import * as L from '@aws-sdk/client-lambda';
import * as G from '@aws-sdk/client-apigatewayv2';
import * as S from '@aws-sdk/client-s3';
import * as F from '@aws-sdk/client-cloudfront';
import { CloudWatchLogsClient, DescribeLogGroupsCommand } from '@aws-sdk/client-cloudwatch-logs';
import awsLocal from '../lib/aws-local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STACK = 'stock-dashboard-local';
const STAGE = 'local';
const keep = process.argv.includes('--keep');
const { agent, ca, ...sdk } = awsLocal.localAwsConfig();
const cfn = new CF.CloudFormationClient(sdk), ddb = new D.DynamoDBClient(sdk), lam = new L.LambdaClient(sdk);
const apigw = new G.ApiGatewayV2Client(sdk), s3 = new S.S3Client({ ...sdk, forcePathStyle: true });
const cloudfront = new F.CloudFrontClient(sdk), logs = new CloudWatchLogsClient(sdk);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); };
const info = (m) => console.log(`info ${m}`);

// Environment for SAM: emulator endpoint, keys and CA only. Real credentials are removed.
const samEnv = () => {
  const dir = awsLocal.emulatorDir();
  const cfgFile = path.join(os.tmpdir(), 'stock-dashboard-emulator-aws-config');
  fs.writeFileSync(cfgFile, `[default]\nregion = ${sdk.region}\n`);
  const env = { ...process.env };
  for (const k of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_PROFILE', 'AWS_DEFAULT_PROFILE']) delete env[k];
  return {
    ...env,
    AWS_ENDPOINT_URL: sdk.endpoint,
    AWS_SHARED_CREDENTIALS_FILE: path.join(dir, 'emulator_credentials'),
    AWS_CONFIG_FILE: cfgFile,
    AWS_CA_BUNDLE: path.join(dir, 'ca.pem'),
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_DISABLE_HOST_PREFIX_INJECTION: 'true',
    AWS_REGION: sdk.region,
    AWS_DEFAULT_REGION: sdk.region,
    SAM_CLI_TELEMETRY: '0'
  };
};
const sam = (args) => {
  const r = spawnSync('sam', args, { cwd: ROOT, env: samEnv(), encoding: 'utf8', shell: process.platform === 'win32' });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
};

async function stackStatus() {
  try { return (await cfn.send(new CF.DescribeStacksCommand({ StackName: STACK }))).Stacks[0].StackStatus; }
  catch (e) { if (/does not exist/.test(e.message)) return null; throw e; }
}
// UsersTable has DeletionPolicy Retain (user data survives a stack delete, as in prod). In the
// emulator that leftover table would fail the next deploy's early validation, so the check removes
// it. Only the `local` stage's table, only in the emulator.
async function dropRetainedUsersTable() {
  const name = `stock-dashboard-${STAGE}-users`;
  try { await ddb.send(new D.DeleteTableCommand({ TableName: name })); }
  catch (e) { if (e.name !== 'ResourceNotFoundException') throw e; return; }
  for (let i = 0; i < 30; i++) {
    try { await ddb.send(new D.DescribeTableCommand({ TableName: name })); } catch { return; }
    await sleep(1000);
  }
}
async function deleteStack() {
  if (!(await stackStatus())) { await dropRetainedUsersTable(); return true; }
  await cfn.send(new CF.DeleteStackCommand({ StackName: STACK }));
  for (let i = 0; i < 120; i++) {
    const s = await stackStatus();
    if (!s || s === 'DELETE_COMPLETE') { await dropRetainedUsersTable(); return true; }
    if (s === 'DELETE_FAILED') return false;
    await sleep(2000);
  }
  return false;
}
const httpGet = (host, p) => new Promise((resolve) => {
  const req = https.request({ host: '127.0.0.1', port: new URL(sdk.endpoint).port, path: p, method: 'GET', agent, headers: { Host: host }, timeout: 60000,
    // The API host name goes in the Host header; the certificate is checked against 127.0.0.1, where we connect.
    checkServerIdentity: (_name, cert) => tls.checkServerIdentity('127.0.0.1', cert) }, (res) => {
    let body = ''; res.on('data', (d) => (body += d)); res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('timeout', () => { req.destroy(); resolve({ status: 'timeout', body: '' }); });
  req.on('error', (e) => resolve({ status: e.code || e.message, body: '' }));
  req.end();
});

try {
  const health = await awsLocal.getJson(`${sdk.endpoint}/__admin/health`, agent).catch((e) => ({ status: e.message }));
  if (health.status !== 200) throw new Error(`AWS Emulator not reachable (${health.status}). Start it and copy its files (see compose.yaml).`);

  // A stack left by an earlier run is deleted first: the emulator can report "No changes" for a
  // code-only update, so every check starts from a fresh create.
  if (!(await deleteStack())) throw new Error(`could not delete the old ${STACK} stack`);

  const t0 = Date.now();
  const build = sam(['build']);
  ok(build.status === 0, 'sam build', build.status === 0 ? '' : build.out.split('\n').slice(-5).join(' | '));
  if (build.status !== 0) throw new Error('sam build failed');
  const deploy = sam(['deploy', '--stack-name', STACK, '--capabilities', 'CAPABILITY_IAM', 'CAPABILITY_AUTO_EXPAND', '--resolve-s3',
    '--no-confirm-changeset', '--no-fail-on-empty-changeset', '--region', sdk.region,
    '--parameter-overrides', `Stage=${STAGE}`, 'Architecture=arm64', '--tags', 'project=stock-dashboard', `stage=${STAGE}`]);
  const status = await stackStatus();
  ok(deploy.status === 0 && status === 'CREATE_COMPLETE', 'sam deploy into the emulator', `${status} in ${Math.round((Date.now() - t0) / 1000)} s`);
  if (status !== 'CREATE_COMPLETE') {
    const ev = (await cfn.send(new CF.DescribeStackEventsCommand({ StackName: STACK }))).StackEvents || [];
    ev.filter((e) => /FAILED/.test(e.ResourceStatus)).slice(0, 8).forEach((e) => console.log(`    ${e.LogicalResourceId}: ${e.ResourceStatusReason}`));
    if (deploy.status !== 0) console.log(deploy.out.split('\n').filter((l) => l.trim()).slice(-12).join('\n'));
    throw new Error('deploy failed');
  }

  const stack = (await cfn.send(new CF.DescribeStacksCommand({ StackName: STACK }))).Stacks[0];
  const out = Object.fromEntries((stack.Outputs || []).map((o) => [o.OutputKey, o.OutputValue]));
  ok(['SiteUrl', 'BucketName', 'DistributionId', 'ApiUrl'].every((k) => out[k]), 'stack outputs SiteUrl, BucketName, DistributionId, ApiUrl');
  const res = Object.fromEntries(((await cfn.send(new CF.DescribeStackResourcesCommand({ StackName: STACK }))).StackResources || []).map((r) => [r.LogicalResourceId, r]));
  const phys = (id) => res[id]?.PhysicalResourceId;

  // DynamoDB tables
  const table = async (id) => (await ddb.send(new D.DescribeTableCommand({ TableName: phys(id) }))).Table;
  const ttl = async (id) => (await ddb.send(new D.DescribeTimeToLiveCommand({ TableName: phys(id) }))).TimeToLiveDescription?.TimeToLiveStatus;
  const keys = (t) => t.KeySchema.map((k) => k.AttributeName).join('/');
  const cache = await table('CacheTable');
  ok(cache.TableName === `stock-dashboard-${STAGE}-cache` && keys(cache) === 'pk/sk' && cache.BillingModeSummary?.BillingMode === 'PAY_PER_REQUEST', 'cache table: name, pk/sk, on-demand');
  ok(await ttl('CacheTable') === 'ENABLED', 'cache table TTL on attribute ttl');
  const snaps = await table('SnapshotsTable');
  ok(keys(snaps) === 'symbol/day', 'snapshots table: symbol/day');
  const sess = await table('SessionsTable');
  ok(keys(sess) === 'sessionId' && (sess.GlobalSecondaryIndexes || []).some((g) => g.IndexName === 'byUser'), 'sessions table: sessionId, GSI byUser');
  ok(await ttl('SessionsTable') === 'ENABLED', 'sessions table TTL');
  const users = await table('UsersTable');
  ok(keys(users) === 'userId', 'users table: userId');
  const pitr = await ddb.send(new D.DescribeContinuousBackupsCommand({ TableName: phys('UsersTable') })).catch(() => null);
  ok(pitr?.ContinuousBackupsDescription?.PointInTimeRecoveryDescription?.PointInTimeRecoveryStatus === 'ENABLED', 'users table point-in-time recovery');

  // Lambda function
  const fn = await lam.send(new L.GetFunctionConfigurationCommand({ FunctionName: phys('ApiFunction') }));
  ok(fn.FunctionName === `stock-dashboard-${STAGE}-api` && fn.Runtime === 'nodejs22.x' && fn.Handler === 'lambda/handler.handler', 'function: name, nodejs22.x, handler');
  ok(fn.MemorySize === 512 && fn.Timeout === 29 && fn.Architectures?.[0] === 'arm64', 'function: 512 MB, 29 s, arm64', `${fn.MemorySize} MB, ${fn.Timeout} s, ${fn.Architectures}`);
  const v = fn.Environment?.Variables || {};
  ok(v.CACHE_TABLE === cache.TableName && v.SNAPSHOT_TABLE === snaps.TableName && v.SESSIONS_TABLE === sess.TableName && v.USERS_TABLE === users.TableName, 'function env points at the four tables');
  const lg = (await logs.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: `/aws/lambda/${fn.FunctionName}` }))).logGroups?.[0];
  ok(lg?.retentionInDays === 30, 'log group keeps 30 days', String(lg?.retentionInDays));

  // Periods table and weekly Capture_Job
  const periods = await table('PeriodsTable');
  ok(periods.TableName === `stock-dashboard-${STAGE}-periods` && keys(periods) === 'symbol/period' && periods.BillingModeSummary?.BillingMode === 'PAY_PER_REQUEST', 'periods table: name, symbol/period, on-demand');
  const periodsTtl = await ddb.send(new D.DescribeTimeToLiveCommand({ TableName: phys('PeriodsTable') }));
  ok(periodsTtl.TimeToLiveDescription?.TimeToLiveStatus === 'ENABLED' && periodsTtl.TimeToLiveDescription?.AttributeName === 'ttl', 'periods table TTL on attribute ttl');
  ok(v.PERIODS_TABLE === periods.TableName, 'api function env points at the periods table');
  const cap = await lam.send(new L.GetFunctionConfigurationCommand({ FunctionName: phys('CaptureFunction') }));
  ok(cap.FunctionName === `stock-dashboard-${STAGE}-capture` && cap.Handler === 'lambda/capture-handler.handler' && cap.Runtime === 'nodejs22.x', 'capture function: name, handler, nodejs22.x');
  const cv = cap.Environment?.Variables || {};
  ok(cv.CACHE_TABLE === cache.TableName && cv.PERIODS_TABLE === periods.TableName && cv.USERS_TABLE === users.TableName, 'capture function env points at cache, periods and users tables');
  ok(cap.Timeout === 300 && cap.Architectures?.[0] === 'arm64', 'capture function: 300 s, arm64', `${cap.Timeout} s, ${cap.Architectures}`);
  const rule = Object.values(res).find((r) => r.ResourceType === 'AWS::Events::Rule' && /CaptureFunction/.test(r.LogicalResourceId));
  const processed = await cfn.send(new CF.GetTemplateCommand({ StackName: STACK, TemplateStage: 'Processed' })).then((r) => r.TemplateBody, () => null);
  const tpl = typeof processed === 'string' ? JSON.parse(processed) : processed;
  const capRule = Object.values(tpl?.Resources || {}).find((r) => r.Type === 'AWS::Events::Rule' && JSON.stringify(r.Properties?.Targets || []).includes('CaptureFunction'));
  ok(Boolean(rule || capRule) && capRule?.Properties?.ScheduleExpression === 'rate(7 days)', 'capture function has a weekly schedule, rate(7 days)', capRule?.Properties?.ScheduleExpression || 'no rule');
  // Least privilege: the capture role's inline policies reach only its own cache and periods tables (CRUD) and the users table (read).
  const capRole = tpl?.Resources?.CaptureFunctionRole;
  const stmts = (capRole?.Properties?.Policies || []).flatMap((p) => p.PolicyDocument?.Statement || []);
  const ddbStmts = stmts.filter((s) => [].concat(s.Action).some((a) => /^dynamodb:/.test(a)));
  const refsOf = (s) => JSON.stringify(s.Resource);
  const touches = (name) => ddbStmts.filter((s) => refsOf(s).includes(name));
  const writes = (s) => [].concat(s.Action).some((a) => /PutItem|UpdateItem|DeleteItem|BatchWriteItem/.test(a));
  ok(touches('SessionsTable').length === 0 && touches('SnapshotsTable').length === 0, 'capture role has no access to sessions or snapshots tables');
  ok(touches('CacheTable').some(writes) && touches('PeriodsTable').some(writes), 'capture role can read and write the cache and periods tables');
  ok(touches('UsersTable').length > 0 && !touches('UsersTable').some(writes), 'capture role can only read the users table');

  // HTTP API
  const apiId = phys('HttpApi');
  const routes = (await apigw.send(new G.GetRoutesCommand({ ApiId: apiId }))).Items || [];
  const route = routes.find((r) => r.RouteKey === 'ANY /api/{proxy+}');
  ok(Boolean(route) && routes.length === 1, 'HTTP API: one route, ANY /api/{proxy+}', routes.map((r) => r.RouteKey).join(', '));
  const integ = route && (await apigw.send(new G.GetIntegrationCommand({ ApiId: apiId, IntegrationId: route.Target.replace('integrations/', '') })));
  ok(integ?.IntegrationType === 'AWS_PROXY' && String(integ.IntegrationUri).includes(fn.FunctionName) && integ.PayloadFormatVersion === '2.0', 'route integrates with the function (proxy, payload 2.0)');
  const apiHost = new URL(out.ApiUrl).host;
  const missing = await httpGet(apiHost, '/not-a-route');
  ok(missing.status === 404, 'API answers; unknown route is 404', `${missing.status} ${missing.body.slice(0, 60)}`);
  const bad = await httpGet(apiHost, '/api/stock/BAD%20SYM/full');
  info(`stock route through the emulator's Lambda runtime: ${bad.status} ${bad.body.slice(0, 100)} (not a pass/fail check)`);

  // S3 site bucket
  const bucket = out.BucketName;
  const pab = (await s3.send(new S.GetPublicAccessBlockCommand({ Bucket: bucket }))).PublicAccessBlockConfiguration || {};
  ok(pab.BlockPublicAcls && pab.BlockPublicPolicy && pab.IgnorePublicAcls && pab.RestrictPublicBuckets, 'site bucket blocks all public access');
  const enc = (await s3.send(new S.GetBucketEncryptionCommand({ Bucket: bucket }))).ServerSideEncryptionConfiguration?.Rules?.[0]?.ApplyServerSideEncryptionByDefault?.SSEAlgorithm;
  ok(enc === 'AES256', 'site bucket encrypted', enc);
  ok((await s3.send(new S.GetBucketVersioningCommand({ Bucket: bucket }))).Status === 'Enabled', 'site bucket versioning');
  const pol = JSON.parse((await s3.send(new S.GetBucketPolicyCommand({ Bucket: bucket }))).Policy);
  const st = pol.Statement?.[0] || {};
  ok(st.Principal?.Service === 'cloudfront.amazonaws.com' && String(st.Condition?.StringEquals?.['AWS:SourceArn']).includes(out.DistributionId), 'bucket policy: read only by this CloudFront distribution');

  // CloudFront distribution
  const dist = (await cloudfront.send(new F.GetDistributionConfigCommand({ Id: out.DistributionId }))).DistributionConfig;
  const origins = (dist.Origins?.Items || []).map((o) => o.Id).sort().join(',');
  ok(origins === 'api,site' && dist.DefaultRootObject === 'index.html', 'distribution: site + api origins, index.html', origins);
  const apiBehaviour = (dist.CacheBehaviors?.Items || []).find((b) => b.PathPattern === '/api/*');
  ok(apiBehaviour?.TargetOriginId === 'api' && apiBehaviour.CachePolicyId === '4135ea2d-6df8-44a3-9df3-4b5a84be39ad', '/api/* goes to the API with caching disabled');
  const methods = (apiBehaviour?.AllowedMethods?.Items || []).slice().sort().join(',');
  ok(methods === 'DELETE,GET,HEAD,OPTIONS,PATCH,POST,PUT', '/api/* forwards POST, PUT and DELETE (account routes)', methods);
  ok(apiBehaviour?.OriginRequestPolicyId === 'b689b0a8-53d0-40ab-baf2-68738e2966ac', '/api/* forwards cookies (AllViewerExceptHostHeader)');
  ok(dist.DefaultCacheBehavior?.ViewerProtocolPolicy === 'redirect-to-https', 'HTTP redirects to HTTPS');
} catch (e) {
  ok(false, `stopped: ${e.message}`);
} finally {
  if (keep) info(`--keep: stack ${STACK} left in the emulator`);
  else ok(await deleteStack().catch(() => false), `stack ${STACK} deleted afterwards`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
}
