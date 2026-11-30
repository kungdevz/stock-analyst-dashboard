// Local dev launcher (Podman on Windows). Local only: no AWS calls, no AWS profile.
//   npm run dev  -> starts the Podman machine and DynamoDB Local, then node server.js (:3000)
// The AWS Emulator (user accounts) is started separately because its files must be copied after
// each start (see compose.yaml); this script only reports whether it is ready.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import awsLocal from '../lib/aws-local.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.DOCKER_HOST = process.env.DOCKER_HOST || 'npipe:////./pipe/docker_engine';
process.env.DYNAMODB_ENDPOINT = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';
const log = (m) => console.log(`[dev] ${m}`);
const run = (cmd, a, opts = {}) => spawnSync(cmd, a, { cwd: root, encoding: 'utf8', ...opts });

function startPodmanMachine() {
  const r = run('podman', ['machine', 'list', '--format', 'json']);
  let running = false;
  try { running = JSON.parse(r.stdout || '[]').some((m) => m.Running); } catch { /* permission warning: try start anyway */ }
  if (running) return log('Podman machine is running');
  log('Starting Podman machine...');
  const s = run('podman', ['machine', 'start'], { stdio: 'inherit' });
  if (s.status !== 0) log('podman machine start returned non-zero (may already be running); continuing');
}

function findCompose() {
  if (run('docker-compose', ['version']).status === 0) return 'docker-compose';
  const local = process.env.LOCALAPPDATA || '';
  const pkgs = path.join(local, 'Microsoft', 'WinGet', 'Packages');
  const candidates = [path.join(local, 'Microsoft', 'WinGet', 'Links', 'docker-compose.exe')];
  if (existsSync(pkgs)) {
    for (const d of readdirSync(pkgs)) if (/docker\.dockercompose/i.test(d)) candidates.push(path.join(pkgs, d, 'docker-compose.exe'));
  }
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error('docker-compose not found. Install it: winget install Docker.DockerCompose');
  return found;
}

async function waitForDynamo(timeoutMs = 60000) {
  const url = process.env.DYNAMODB_ENDPOINT;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      // DynamoDB Local answers any request (400 without auth is fine): it is up
      await fetch(url, { signal: AbortSignal.timeout(2000) });
      return log(`DynamoDB Local is up at ${url}`);
    } catch { await new Promise((r) => setTimeout(r, 1000)); }
  }
  throw new Error(`DynamoDB Local did not answer at ${url} within ${timeoutMs / 1000}s`);
}

// Report (do not fail) whether the emulator is up and its files are usable.
async function emulatorStatus() {
  try {
    const { agent, endpoint } = awsLocal.localAwsConfig();
    const status = await new Promise((resolve) => {
      https.get(`${endpoint}/__admin/health`, { agent, timeout: 3000 }, (r) => { r.resume(); resolve(r.statusCode); })
        .on('error', (e) => resolve(e.code || e.message));
    });
    if (status !== 200) return log(`AWS Emulator not ready (${status}): user accounts unavailable. See compose.yaml.`);
    if (!existsSync(path.join(root, 'env.auth.local.json'))) return log('AWS Emulator is up; run "npm run seed:auth" for user accounts');
    log('AWS Emulator is up');
  } catch (e) {
    log(`AWS Emulator files not found: user accounts unavailable (${e.message.split('\n')[0]})`);
  }
}

try {
  startPodmanMachine();
  const compose = findCompose();
  log(`${compose} up --detach dynamodb`);
  const r = run(compose, ['up', '--detach', 'dynamodb'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('compose up failed');
  await waitForDynamo();
  await emulatorStatus();
  log(`Starting node server.js on :${process.env.PORT || 3000}`);
  const srv = spawn(process.execPath, ['server.js'], { cwd: root, stdio: 'inherit', env: process.env });
  const stop = () => { srv.kill(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  srv.on('exit', (c) => process.exit(c ?? 0));
} catch (e) {
  console.error(`\n[dev] ${e.message}\n`);
  process.exit(1);
}
