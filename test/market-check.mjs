// Feature: admin-console, Property 20: Market classification matches the symbol suffix rule (Requirement 21.1). Offline.
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };

let marketOf = null;
let loadErr = '';
try { ({ marketOf } = require('../lib/market.js')); } catch (e) { loadErr = e.message; }
ok(typeof marketOf === 'function', 'lib/market.js exports marketOf', loadErr || 'marketOf is not a function');

if (typeof marketOf === 'function') {
  const { marketOf: fromConfig } = require('../lib/backtest/config.js');
  ok(fromConfig === marketOf, 'lib/backtest/config.js re-exports the same marketOf function');

  // Examples
  const cases = [['KBANK.BK', 'TH'], ['kbank.bk', 'TH'], [' PTT.BK ', 'TH'], ['NVDA', 'US'], ['aapl', 'US'], ['SAP.DE', 'OTHER'], ['7203.T', 'OTHER'], ['', null], ['   ', null], [null, null], [undefined, null]];
  for (const [input, want] of cases) ok(marketOf(input) === want, `marketOf(${JSON.stringify(input)}) is ${JSON.stringify(want)}`, `got ${JSON.stringify(marketOf(input))}`);

  // Property 20
  const base = fc.stringMatching(/^[A-Za-z0-9]{1,6}$/);
  const run = (name, arb, pred) => {
    try { fc.assert(fc.property(arb, pred), { numRuns: 200 }); ok(true, `Property 20: ${name}`); } catch (e) { ok(false, `Property 20: ${name}`, String(e.message).split('\n')[0]); }
  };
  run('".BK" suffix (any case) gives TH', fc.tuple(base, fc.constantFrom('.BK', '.bk', '.Bk', '.bK')), ([b, s]) => marketOf(b + s) === 'TH');
  run('no suffix gives US', base, (b) => marketOf(b) === 'US');
  run('other 1-3 letter suffix gives OTHER', fc.tuple(base, fc.stringMatching(/^[A-Za-z]{1,3}$/).filter((s) => s.toUpperCase() !== 'BK')), ([b, s]) => marketOf(`${b}.${s}`) === 'OTHER');
  run('result is always one of TH, US, OTHER or null', fc.string(), (s) => [null, 'TH', 'US', 'OTHER'].includes(marketOf(s)));
  run('same value as the backtest config marketOf', fc.string(), (s) => require('../lib/backtest/config.js').marketOf(s) === marketOf(s));
  run('whitespace-only or empty gives null', fc.stringMatching(/^\s{0,5}$/), (s) => marketOf(s) === null);
}
console.log(fail ? `\n${fail} check(s) FAILED` : '\nAll market checks passed');
process.exit(fail ? 1 : 0);
