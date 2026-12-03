// Capture CLI (LOCAL: DynamoDB Local).
//   npm run capture -- --list   prints the Tracked_List and captures nothing
//   npm run capture             runs the Capture_Job against DynamoDB Local
//   --budget-seconds=N          optional time budget (default 240)
//   --symbol=SYM                capture only that stock (no time budget, no resume point), e.g. --symbol=KBANK.BK
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('dotenv').config();
process.env.DYNAMODB_ENDPOINT = process.env.DYNAMODB_ENDPOINT || 'http://localhost:8000';

const { createStore } = require('../lib/store');
const { createCaptureJob } = require('../lib/capture-job');

const args = process.argv.slice(2);
const SYMBOL_RE = /^[A-Z0-9.\-^=]{1,15}$/;

async function main() {
  const listOnly = args.includes('--list');
  const store = createStore();
  // --list only reads: no ensureTables(), no writes to any table.
  if (!listOnly) await store.ensureTables();
  const logger = { ...console, log: () => {}, info: () => {} };
  const job = createCaptureJob({ store, logger });
  if (listOnly) {
    const list = await job.trackedList();
    for (const symbol of list) console.log(symbol);
    console.error(`${list.length} symbol(s) in the Tracked_List`);
    return;
  }
  const b = args.find((a) => a.startsWith('--budget-seconds='));
  const timeBudgetMs = b ? Number(b.split('=')[1]) * 1000 : undefined;
  const one = args.find((a) => a.startsWith('--symbol='));
  if (one) {
    // One stock: no time budget, same records as a full run (Run_Record carries the symbol).
    const symbol = one.slice('--symbol='.length).trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) throw new Error('invalid symbol (use letters, digits and . - ^ =, up to 15 characters)');
    const r = await job.run({ source: 'cli', symbols: [symbol], timeBudgetMs: Infinity });
    console.log(`capture: ${r.done} done, ${r.failed} failed, ${r.written} period(s) written, resume point ${r.resumePointRemains ? 'saved' : 'none'}`);
    if (r.failed) process.exitCode = 1;
    return;
  }
  const r = await job.run({ source: 'cli', timeBudgetMs });
  console.log(`capture: ${r.done} done, ${r.failed} failed, ${r.written} period(s) written, resume point ${r.resumePointRemains ? 'saved' : 'none'}`);
  if (r.failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`capture failed: ${e.message}`);
  process.exitCode = 1;
});
