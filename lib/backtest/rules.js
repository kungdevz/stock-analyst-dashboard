// Signal_Rule: parse, serialise and evaluate the Entry_Rule / Exit_Rule.
//
// Pure. Object form (same as lib/backtest/config.js):
//   term  { field, op, value }        op in >= > <= < == between ; between takes value [lo, hi]
//   group { all: [rule...] } | { any: [rule...] } | { atLeast: N, of: [rule...] }
// Text form (human readable, what the result records):
//   health >= 3.5
//   category:price-momentum between [3, 5]
//   all(health >= 3.5, any(sleeve:value >= 4, score:roe >= 4))
//   atLeast(4, score:a >= 4, score:b >= 4, score:c >= 4, score:d >= 4, score:e >= 4)
// Rule_Fields: 'health', 'category:<id>', 'sleeve:value|quality|momentum', 'score:<metricKey>', 'value:<metricKey>',
// 'event:move1d|move5d|excess5d|volumeSpike' (value fields: no 0..5 range; a missing value makes the term false).
'use strict';
const { ruleFaults, OPS } = require('./config.js');

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// ---- serialise
function serialise(rule) {
  if (!isObj(rule)) throw new Error('rule is not an object');
  if ('field' in rule) {
    const v = rule.op === 'between' ? `[${rule.value[0]}, ${rule.value[1]}]` : String(rule.value);
    return `${rule.field} ${rule.op} ${v}`;
  }
  if (rule.all) return `all(${rule.all.map(serialise).join(', ')})`;
  if (rule.any) return `any(${rule.any.map(serialise).join(', ')})`;
  if (rule.of) return `atLeast(${rule.atLeast}, ${rule.of.map(serialise).join(', ')})`;
  throw new Error('rule has no term or combinator');
}

// ---- parse (text -> object)
const TOKEN = /\s*(>=|<=|==|>|<|\(|\)|\[|\]|,|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z][A-Za-z0-9_:.\-]*)/y;
function tokenize(text) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  let pos = 0;
  while (pos < text.length) {
    if (/^\s*$/.test(text.slice(pos))) break;
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(text);
    if (!m) throw new Error(`rule syntax: unexpected text at "${text.slice(pos).trim().slice(0, 20)}"`);
    tokens.push(m[1]);
    pos = TOKEN.lastIndex;
  }
  return tokens;
}
function parseText(text) {
  const tokens = tokenize(text);
  let i = 0;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const expect = (t) => { if (next() !== t) throw new Error(`rule syntax: expected "${t}"`); };
  const num = () => {
    const t = next();
    const n = Number(t);
    if (t === undefined || !Number.isFinite(n) || !/^-?\d/.test(t)) throw new Error(`rule syntax: expected a number, got "${t ?? 'end'}"`);
    return n;
  };
  const list = () => {
    expect('(');
    const items = [parseRule()];
    while (peek() === ',') { next(); items.push(parseRule()); }
    expect(')');
    return items;
  };
  const parseRule = () => {
    const t = peek();
    if ((t === 'all' || t === 'any' || t === 'atLeast') && tokens[i + 1] === '(') {
      next();
      if (t === 'atLeast') {
        next(); // (
        const n = num();
        expect(',');
        const items = [parseRule()];
        while (peek() === ',') { next(); items.push(parseRule()); }
        expect(')');
        return { atLeast: n, of: items };
      }
      return t === 'all' ? { all: list() } : { any: list() };
    }
    const field = next();
    if (field === undefined) throw new Error('rule syntax: unexpected end');
    const op = next();
    if (!OPS.includes(op)) throw new Error(`rule syntax: bad operator "${op ?? 'end'}"`);
    if (op === 'between') {
      expect('[');
      const lo = num();
      expect(',');
      const hi = num();
      expect(']');
      return { field, op, value: [lo, hi] };
    }
    return { field, op, value: num() };
  };
  const rule = parseRule();
  if (i < tokens.length) throw new Error(`rule syntax: unexpected "${tokens[i]}"`);
  return rule;
}

// Keeps only the known keys, so equal rules compare equal.
function normalise(rule) {
  if (!isObj(rule)) return rule;
  if ('field' in rule || 'op' in rule) return { field: rule.field, op: rule.op, value: Array.isArray(rule.value) ? [...rule.value] : rule.value };
  if ('of' in rule) return { atLeast: rule.atLeast, of: Array.isArray(rule.of) ? rule.of.map(normalise) : rule.of };
  if ('all' in rule) return { all: Array.isArray(rule.all) ? rule.all.map(normalise) : rule.all };
  if ('any' in rule) return { any: Array.isArray(rule.any) ? rule.any.map(normalise) : rule.any };
  return rule;
}

// Accepts the text form or the object form. Throws Error(message naming the faults) on a malformed rule.
function parse(input) {
  const rule = typeof input === 'string' ? parseText(input) : normalise(input);
  const faults = ruleFaults(rule, 'rule');
  if (faults.length) throw new Error(faults.join('; '));
  return rule;
}

// ---- evaluate
// The value of a Rule_Field in a Point_In_Time_Score (see pit-score.js), or undefined when unknown or missing.
function fieldValue(score, field) {
  if (!score || typeof field !== 'string') return undefined;
  if (field === 'health') return score.health ?? undefined;
  const at = field.indexOf(':');
  if (at < 0) return undefined;
  const kind = field.slice(0, at), key = field.slice(at + 1);
  const src = kind === 'category' ? score.categories : kind === 'sleeve' ? score.sleeves : kind === 'score' ? score.scores : kind === 'value' ? score.values : kind === 'event' ? score.events : null;
  const v = src ? src[key] : undefined;
  return finite(v) ? v : undefined;
}
function compare(v, op, t) {
  switch (op) {
    case '>=': return v >= t;
    case '>': return v > t;
    case '<=': return v <= t;
    case '<': return v < t;
    case '==': return v === t;
    case 'between': return v >= t[0] && v <= t[1];
    default: return false;
  }
}
// Returns { result: boolean, incomplete: [fields with no value] } (incomplete is sorted, no duplicates).
// A term whose field has no value is false and is recorded.
function evaluate(rule, score) {
  const missing = new Set();
  const run = (r) => {
    if ('field' in r) {
      const v = fieldValue(score, r.field);
      if (v === undefined) { missing.add(r.field); return false; }
      return compare(v, r.op, r.value);
    }
    if (r.all) return r.all.map(run).every(Boolean);
    if (r.any) return r.any.map(run).some(Boolean);
    return r.of.map(run).filter(Boolean).length >= r.atLeast;
  };
  const result = run(rule);
  return { result, incomplete: [...missing].sort() };
}

module.exports = { parse, serialise, evaluate, fieldValue };
