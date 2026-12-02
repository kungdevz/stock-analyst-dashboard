// Job_Registry checks (offline, no network, no database).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createJobRegistry } = require('../lib/jobs.js');

let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

for (const name of ['capture', 'backtest']) {
  const jobs = createJobRegistry();
  ok(!jobs.isRunning(name), `${name}: idle initially`);
  ok(jobs.snapshot(name) === null, `${name}: snapshot null when idle`);

  ok(jobs.start(name, { source: 'server', startedBy: 'a@b.c' }) === true, `${name}: start returns true`);
  ok(jobs.isRunning(name), `${name}: running after start`);
  ok(jobs.start(name, { source: 'other' }) === false, `${name}: second start returns false when held`);
  const snap = jobs.snapshot(name);
  ok(snap.source === 'server' && snap.startedBy === 'a@b.c', `${name}: held start did not overwrite info`);
  ok(typeof snap.startedAt === 'number', `${name}: startedAt set`);

  jobs.update(name, { done: 1 });
  jobs.update(name, { total: 5 });
  ok(JSON.stringify(jobs.snapshot(name).progress) === JSON.stringify({ done: 1, total: 5 }), `${name}: update merges progress`);

  // snapshot is a copy
  const s1 = jobs.snapshot(name);
  s1.source = 'mutated';
  s1.progress.done = 99;
  const s2 = jobs.snapshot(name);
  ok(s2.source === 'server' && s2.progress.done === 1, `${name}: snapshot is a copy`);

  jobs.finish(name);
  ok(!jobs.isRunning(name) && jobs.snapshot(name) === null, `${name}: idle after finish`);
  jobs.update(name, { done: 2 }); // no-op when idle
  ok(jobs.snapshot(name) === null, `${name}: update on idle slot is a no-op`);
  ok(jobs.start(name, {}) === true, `${name}: can start again after finish`);
}

// slots are independent
{
  const jobs = createJobRegistry();
  jobs.start('capture', {});
  ok(!jobs.isRunning('backtest'), 'backtest unaffected by capture');
  ok(jobs.start('backtest', {}) === true, 'backtest starts while capture runs');
  jobs.finish('capture');
  ok(jobs.isRunning('backtest') && !jobs.isRunning('capture'), 'finish releases only its own slot');
}

// registries are independent
{
  const a = createJobRegistry(); const b = createJobRegistry();
  a.start('capture', {});
  ok(!b.isRunning('capture'), 'separate registries do not share state');
}

// unknown names throw
{
  const jobs = createJobRegistry();
  for (const fn of ['start', 'update', 'finish', 'isRunning', 'snapshot']) {
    let threw = false;
    try { jobs[fn]('nope', {}); } catch (e) { threw = /Unknown job/.test(e.message); }
    ok(threw, `${fn}: unknown name throws`);
  }
}

if (fail) { console.log(`${fail} failure(s)`); process.exit(1); }
console.log('jobs-check: all passed');
