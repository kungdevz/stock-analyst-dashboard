// Signal_Rule checks (offline, pure).
import { createRequire } from 'node:module';
import fc from 'fast-check';
const require = createRequire(import.meta.url);
const { parse, serialise, evaluate } = require('../lib/backtest/rules.js');
const { DEFAULTS } = require('../lib/backtest/config.js');
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (f) => { try { f(); return false; } catch { return true; } };

const score = (over = {}) => ({
  symbol: 'X', date: '2024-01-02', health: 3.6,
  categories: { 'price-momentum': 4.2, profitability: 3.1 },
  sleeves: { value: 2.5, quality: 3.4, momentum: 4.2 },
  scores: { priceChange1Day: 4, priceChange5Day: 5, priceChange1Month: 4, priceChange3Month: 4, priceChangeYTD: 2, returnOnEquity: 3 },
  values: { returnOnEquity: 12.5 },
  ...over
});

// Round trip: parse(serialise(rule)) equals the rule; serialise(parse(text)) equals the text.
{
  const rules = [
    { field: 'health', op: '>=', value: 3.5 },
    { field: 'category:price-momentum', op: 'between', value: [3, 5] },
    { all: [{ field: 'health', op: '>=', value: 3.5 }, { any: [{ field: 'sleeve:value', op: '>', value: 4 }, { field: 'value:returnOnEquity', op: '<', value: -2.5 }] }] },
    { atLeast: 2, of: [{ field: 'score:priceChange1Day', op: '>=', value: 4 }, { field: 'score:priceChange5Day', op: '==', value: 5 }, { field: 'score:priceChange1Month', op: '<=', value: 1 }] },
    DEFAULTS.strategy.entry, DEFAULTS.strategy.exit
  ];
  for (const r of rules) {
    ok(eq(parse(serialise(r)), r), `round trip ${serialise(r)}`);
    ok(eq(parse(r), r), `object parse keeps ${serialise(r)}`);
    ok(serialise(parse(serialise(r))) === serialise(r), `text stable ${serialise(r)}`);
  }
  ok(eq(parse('all( health >= 3.5 ,category:price-momentum>=4 )'), { all: [{ field: 'health', op: '>=', value: 3.5 }, { field: 'category:price-momentum', op: '>=', value: 4 }] }), 'free spacing parses');
}

// Feature: backtest, Property 2: parsing then serialising a Signal_Rule yields an equal rule, and evaluation is deterministic
// **Validates: Requirements 23.10**
{
  const fieldArb = fc.constantFrom('health', 'category:price-momentum', 'category:growth', 'sleeve:value', 'sleeve:quality', 'score:returnOnEquity', 'value:returnOnEquity');
  const termArb = fc.oneof(
    fc.record({ field: fieldArb, op: fc.constantFrom('>=', '>', '<=', '<', '=='), value: fc.integer({ min: 0, max: 50 }).map((n) => n / 10) }),
    fc.record({ field: fieldArb, op: fc.constant('between'), value: fc.tuple(fc.integer({ min: 0, max: 25 }), fc.integer({ min: 0, max: 25 })).map(([a, b]) => [Math.min(a, b) / 10, Math.max(a, b) / 10]) })
  );
  const groupArb = (inner) => fc.oneof(
    fc.array(inner, { minLength: 1, maxLength: 3 }).map((all) => ({ all })),
    fc.array(inner, { minLength: 1, maxLength: 3 }).map((any) => ({ any })),
    fc.array(inner, { minLength: 1, maxLength: 4 }).chain((of) => fc.integer({ min: 1, max: of.length }).map((atLeast) => ({ atLeast, of })))
  );
  const ruleArb = groupArb(groupArb(termArb)); // depth 3
  const s = score();
  const prop = fc.property(ruleArb, (r) => {
    const back = parse(serialise(r));
    return eq(back, r) && eq(evaluate(back, s), evaluate(r, s)) && eq(evaluate(r, s), evaluate(r, s));
  });
  try { fc.assert(prop, { numRuns: 200 }); } catch (e) { ok(false, `rule round trip property failed: ${e.message}`); }
  console.log('Property 2 (rule round trip) done');
}

// Req 23.11 (a): entry "Price Momentum category score >= 4"
{
  const r = parse('category:price-momentum >= 4');
  ok(evaluate(r, score()).result === true, 'momentum 4.2 passes >= 4');
  ok(evaluate(r, score({ categories: { 'price-momentum': 3.9 } })).result === false, 'momentum 3.9 fails >= 4');
}
// (b): at least four of a chosen metric-score set >= 4
{
  const r = parse('atLeast(4, score:priceChange1Day >= 4, score:priceChange5Day >= 4, score:priceChange1Month >= 4, score:priceChange3Month >= 4, score:priceChangeYTD >= 4)');
  ok(evaluate(r, score()).result === true, 'four of five metric scores >= 4 passes');
  ok(evaluate(r, score({ scores: { priceChange1Day: 4, priceChange5Day: 5, priceChange1Month: 4, priceChange3Month: 3, priceChangeYTD: 2 } })).result === false, 'three of five fails');
  ok(evaluate(r, score({ scores: { priceChange1Day: 4, priceChange5Day: 5, priceChange1Month: 4, priceChange3Month: 4, priceChangeYTD: 4 } })).result === true, 'five of five passes');
}
// (c): exit "overall health score < 3.0" behaves as the former fixed threshold
{
  const r = parse(DEFAULTS.strategy.exit);
  ok(serialise(r) === 'health < 3', 'default exit is health < 3');
  for (const h of [1, 2.9, 2.99, 3, 3.01, 4.5]) ok(evaluate(r, score({ health: h })).result === (h < 3.0), `exit at health ${h}`);
  ok(evaluate(r, score({ health: null })).result === false, 'no health score -> exit false');
}
// Combinators and operators
{
  const s = score();
  ok(evaluate(parse('all(health >= 3, score:priceChange1Day == 4)'), s).result === true, 'all-of true');
  ok(evaluate(parse('all(health >= 3, score:priceChange1Day == 5)'), s).result === false, 'all-of false');
  ok(evaluate(parse('any(health >= 5, score:priceChange1Day == 4)'), s).result === true, 'any-of true');
  ok(evaluate(parse('any(health >= 5, score:priceChange1Day == 5)'), s).result === false, 'any-of false');
  ok(evaluate(parse('value:returnOnEquity between [10, 13]'), s).result === true, 'between on a metric value');
  ok(evaluate(parse('sleeve:value > 2.5'), s).result === false && evaluate(parse('sleeve:value >= 2.5'), s).result === true, '> vs >= on a sleeve');
  ok(evaluate(parse('all(any(health >= 5, all(score:priceChange1Day >= 4, score:priceChange5Day >= 4)))'), s).result === true, 'nested 3 levels');
}
// A term whose field has no value is false and is recorded; no throw.
{
  const s = score({ sleeves: { value: null, quality: 3, momentum: 4 } });
  const e = evaluate(parse('sleeve:value >= 1'), s);
  ok(e.result === false && eq(e.incomplete, ['sleeve:value']), 'null sleeve -> false and recorded');
  const e2 = evaluate({ field: 'category:nope', op: '>=', value: 1 }, s);
  ok(e2.result === false && eq(e2.incomplete, ['category:nope']), 'unknown field -> false and recorded');
  const e3 = evaluate(parse('any(category:growth >= 1, health >= 3)'), s);
  ok(e3.result === true && eq(e3.incomplete, ['category:growth']), 'missing term recorded even when another term makes the rule true');
  const e4 = evaluate(parse('score:priceChange1Day >= 4'), null);
  ok(e4.result === false && eq(e4.incomplete, ['score:priceChange1Day']), 'no score -> false');
}
// Malformed rules are refused with a named fault.
{
  ok(throws(() => parse('health >=')), 'missing number');
  ok(throws(() => parse('health ~ 3')), 'bad operator');
  ok(throws(() => parse('nofield >= 3')), 'unknown field name');
  ok(throws(() => parse('health >= 7')), 'score threshold above 5');
  ok(throws(() => parse('all()')), 'empty group');
  ok(throws(() => parse('atLeast(3, health >= 1, health >= 2)')), 'atLeast above the term count');
  ok(throws(() => parse('all(all(all(all(health >= 1))))')), 'more than 3 levels');
  ok(throws(() => parse('health >= 3 extra')), 'trailing text');
  ok(throws(() => parse({})), 'empty object');
}

// Event fields: event:<name> reads score.events; a missing value makes the term false and incomplete.
{
  const ev = score({ events: { move1d: 1.2, move5d: -3.1, excess5d: null, volumeSpike: 2 } });
  const r = parse('event:move5d <= -2.5');
  ok(eq(r, { field: 'event:move5d', op: '<=', value: -2.5 }), 'event rule parses');
  ok(serialise(r) === 'event:move5d <= -2.5', 'event rule serialises');
  ok(evaluate(r, ev).result === true && evaluate(parse('event:move5d <= -9'), ev).result === false, 'event rule evaluates');
  ok(evaluate(parse('event:volumeSpike >= 1.5'), ev).result === true, 'volumeSpike evaluates');
  const miss = evaluate(parse('event:excess5d < 100'), ev);
  ok(miss.result === false && eq(miss.incomplete, ['event:excess5d']), 'null event value makes the term false and incomplete');
  const none = evaluate(parse('event:move1d > -100'), score());
  ok(none.result === false && eq(none.incomplete, ['event:move1d']), 'a score without events makes the term false');
  ok(throws(() => parse('event:bogus > 1')), 'unknown event field is rejected');
}

if (fail) { console.log(`${fail} check(s) failed`); process.exit(1); }
console.log('backtest-rules-check: all checks passed');
