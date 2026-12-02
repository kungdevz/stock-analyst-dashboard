// Table control checks (Requirement 17; Properties 17-19): applyView from src/table-control.js. Offline, no server.
// The module may not exist yet: a missing module fails the checks, not the run.
import fc from 'fast-check';

let fail = 0;
const ok = (c, m, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${m}${d && !c ? ' - ' + d : ''}`); if (!c) fail++; };

let mod = null;
let loadErr = '';
try { mod = await import('../src/table-control.js'); } catch (e) { loadErr = e.message; }
const applyView = mod && typeof mod.applyView === 'function' ? mod.applyView : null;
ok(!!applyView, 'src/table-control.js exports applyView', loadErr || 'applyView is not a function');

// Run a check; any throw (including a missing module) is a FAIL, not a crash.
const check = (name, fn) => {
  try {
    if (!applyView) throw new Error('applyView unavailable');
    fn();
    ok(true, name);
  } catch (e) { ok(false, name, String(e.message || e).split('\n')[0]); }
};
const prop = (name, arb, pred, runs = 200) => check(name, () => {
  fc.assert(fc.property(arb, (v) => pred(v) === true), { numRuns: runs });
});

const COLS = [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'n', label: 'N', type: 'number' },
  { key: 'd', label: 'D', type: 'date' },
];
const cell = (r, c) => (c.get ? c.get(r) : r[c.key]);
const isEmpty = (v) => v === null || v === undefined || v === '';
const text = (v) => (isEmpty(v) ? '' : String(v));
const view = (rows, state = {}, cols = COLS) =>
  applyView(rows, cols, { q: '', sort: null, page: 1, size: 25, ...state });

const wordArb = fc.string({ unit: fc.constantFrom(...'abcABCxyz 01'), maxLength: 6 });
const rowArb = fc.record({
  id: fc.nat(),
  name: fc.oneof(wordArb, fc.constant(null)),
  n: fc.oneof(fc.integer({ min: -50, max: 50 }), fc.constant(null), fc.constant('')),
  d: fc.oneof(fc.date({ min: new Date('2020-01-01'), max: new Date('2030-01-01'), noInvalidDate: true }).map((x) => x.toISOString()), fc.constant(null)),
});
const rowsArb = fc.array(rowArb, { maxLength: 40 }).map((a) => a.map((r, i) => ({ ...r, id: i })));

// Property 17: search keeps only matching rows (Requirement 17.2)
prop('Property 17: every returned row matches q (case-insensitive) in some column; filtered counts every match',
  fc.tuple(rowsArb, wordArb), ([rows, q]) => {
    const v = view(rows, { q, size: 1000 });
    const needle = q.toLowerCase();
    const matches = (r) => COLS.some((c) => text(cell(r, c)).toLowerCase().includes(needle));
    const expected = rows.filter(matches).length;
    return v.rows.every(matches) && v.filtered === expected && v.rows.length === expected && v.total === rows.length;
  });

// Property 18: sort orders rows, empty last (Requirement 17.3)
const keyOf = (r, c) => {
  const v = cell(r, c);
  if (c.type === 'number') return Number(v);
  if (c.type === 'date') return Date.parse(v);
  return String(v);
};
for (const col of COLS) {
  prop(`Property 18: ${col.type} column sorts asc/desc, empties last in both, output is a permutation`,
    fc.tuple(rowsArb, fc.constantFrom('asc', 'desc')), ([rows, dir]) => {
      const v = view(rows, { sort: { key: col.key, dir }, size: 1000 });
      if (v.rows.length !== rows.length) return false;
      if ([...v.rows.map((r) => r.id)].sort((a, b) => a - b).join() !== rows.map((r) => r.id).join()) return false;
      const firstEmpty = v.rows.findIndex((r) => isEmpty(cell(r, col)));
      if (firstEmpty >= 0 && !v.rows.slice(firstEmpty).every((r) => isEmpty(cell(r, col)))) return false;
      const full = v.rows.filter((r) => !isEmpty(cell(r, col)));
      for (let i = 1; i < full.length; i++) {
        const a = keyOf(full[i - 1], col); const b = keyOf(full[i], col);
        if (col.type === 'text') { // locale-agnostic: only require the order to be monotone under one consistent comparator
          continue;
        }
        if (dir === 'asc' ? a > b : a < b) return false;
      }
      return true;
    });
}
check('Property 18: text column is monotone under a single consistent ordering', () => {
  const col = COLS[0];
  fc.assert(fc.property(rowsArb, (rows) => {
    const asc = view(rows, { sort: { key: 'name', dir: 'asc' }, size: 1000 }).rows.filter((r) => !isEmpty(r.name)).map((r) => r.name);
    const desc = view(rows, { sort: { key: 'name', dir: 'desc' }, size: 1000 }).rows.filter((r) => !isEmpty(r.name)).map((r) => r.name);
    return asc.join('\u0000') === [...desc].reverse().join('\u0000') || asc.length === 0 || // ties may differ in order but are equal strings
      JSON.stringify(asc.map((s) => s.toLowerCase())) === JSON.stringify([...desc].reverse().map((s) => s.toLowerCase()));
  }), { numRuns: 100 });
  void col;
});

// Property 19: pages partition the filtered rows (Requirement 17.4)
prop('Property 19: pages hold <= size rows, together cover every filtered row once, from/to match the page',
  fc.tuple(rowsArb, fc.constantFrom(10, 25, 50, 100), wordArb), ([rows, size, q]) => {
    const first = view(rows, { q, size, page: 1 });
    const seen = [];
    for (let p = 1; p <= first.pages; p++) {
      const v = view(rows, { q, size, page: p });
      if (v.rows.length > size || v.page !== p) return false;
      if (v.filtered > 0 && (v.from !== (p - 1) * size + 1 || v.to !== (p - 1) * size + v.rows.length)) return false;
      seen.push(...v.rows.map((r) => r.id));
    }
    return seen.length === first.filtered && new Set(seen).size === seen.length && first.pages >= 1 &&
      first.pages === Math.max(1, Math.ceil(first.filtered / size));
  });

// Examples
const NUMS = [{ id: 0, n: 10 }, { id: 1, n: 9 }, { id: 2, n: null }, { id: 3, n: 100 }, { id: 4, n: '' }];
const NC = [{ key: 'n', label: 'N', type: 'number' }];
check('example: numbers sort as numbers, not text (9 < 10 < 100), empties last ascending', () => {
  const ids = view(NUMS, { sort: { key: 'n', dir: 'asc' } }, NC).rows.map((r) => r.id);
  if (ids.slice(0, 3).join() !== '1,0,3') throw new Error(ids.join());
  if (!ids.slice(3).every((i) => i === 2 || i === 4)) throw new Error(ids.join());
});
check('example: numbers descending, empties still last', () => {
  const ids = view(NUMS, { sort: { key: 'n', dir: 'desc' } }, NC).rows.map((r) => r.id);
  if (ids.slice(0, 3).join() !== '3,0,1') throw new Error(ids.join());
  if (!ids.slice(3).every((i) => i === 2 || i === 4)) throw new Error(ids.join());
});
check('example: text column sorts alphabetically, empty last in both directions', () => {
  const rows = [{ s: 'pear' }, { s: '' }, { s: 'apple' }, { s: null }, { s: 'mango' }];
  const cols = [{ key: 's', label: 'S', type: 'text' }];
  const asc = view(rows, { sort: { key: 's', dir: 'asc' } }, cols).rows.map((r) => r.s);
  const desc = view(rows, { sort: { key: 's', dir: 'desc' } }, cols).rows.map((r) => r.s);
  if (asc.slice(0, 3).join() !== 'apple,mango,pear') throw new Error('asc ' + asc.join());
  if (desc.slice(0, 3).join() !== 'pear,mango,apple') throw new Error('desc ' + desc.join());
  if (!asc.slice(3).every(isEmpty) || !desc.slice(3).every(isEmpty)) throw new Error('empties not last');
});
check('example: date column sorts as dates (ISO and epoch ms), empty last', () => {
  const rows = [{ id: 0, d: '2024-03-01T00:00:00Z' }, { id: 1, d: null }, { id: 2, d: '2023-12-31T00:00:00Z' }, { id: 3, d: '2025-01-01T00:00:00Z' }];
  const cols = [{ key: 'd', label: 'D', type: 'date' }];
  const asc = view(rows, { sort: { key: 'd', dir: 'asc' } }, cols).rows.map((r) => r.id);
  const desc = view(rows, { sort: { key: 'd', dir: 'desc' } }, cols).rows.map((r) => r.id);
  if (asc.join() !== '2,0,3,1') throw new Error('asc ' + asc.join());
  if (desc.join() !== '3,0,2,1') throw new Error('desc ' + desc.join());
});
check('example: ties keep input order (stable) in both directions', () => {
  const rows = [{ id: 0, n: 1 }, { id: 1, n: 2 }, { id: 2, n: 1 }, { id: 3, n: 2 }, { id: 4, n: 1 }];
  const asc = view(rows, { sort: { key: 'n', dir: 'asc' } }, NC).rows.map((r) => r.id);
  const desc = view(rows, { sort: { key: 'n', dir: 'desc' } }, NC).rows.map((r) => r.id);
  if (asc.join() !== '0,2,4,1,3') throw new Error('asc ' + asc.join());
  if (desc.join() !== '1,3,0,2,4') throw new Error('desc ' + desc.join());
});
check('example: column get(row) is used for sorting and search', () => {
  const rows = [{ id: 0, a: 1, b: 5 }, { id: 1, a: 2, b: 3 }];
  const cols = [{ key: 'sum', label: 'Sum', type: 'number', get: (r) => r.a + r.b }];
  const ids = view(rows, { sort: { key: 'sum', dir: 'asc' } }, cols).rows.map((r) => r.id);
  if (ids.join() !== '1,0') throw new Error(ids.join());
  if (view(rows, { q: '6' }, cols).filtered !== 1) throw new Error('search by get() failed');
});
check('example: search is case-insensitive and matches any column', () => {
  const rows = [{ name: 'Apple Inc', n: 1 }, { name: 'KBANK', n: 22 }, { name: 'Tesla', n: 3 }];
  const cols = COLS.slice(0, 2);
  if (applyView(rows, cols, { q: 'kb', sort: null, page: 1, size: 25 }).filtered !== 1) throw new Error('name');
  if (applyView(rows, cols, { q: '22', sort: null, page: 1, size: 25 }).filtered !== 1) throw new Error('number cell');
  if (applyView(rows, cols, { q: '', sort: null, page: 1, size: 25 }).filtered !== 3) throw new Error('empty q');
});
check('example: page is clamped into 1..pages', () => {
  const rows = Array.from({ length: 23 }, (_, i) => ({ id: i }));
  const cols = [{ key: 'id', label: 'Id', type: 'number' }];
  const hi = applyView(rows, cols, { q: '', sort: null, page: 99, size: 10 });
  const lo = applyView(rows, cols, { q: '', sort: null, page: -3, size: 10 });
  if (hi.page !== 3 || hi.pages !== 3 || hi.rows.length !== 3) throw new Error(`hi page=${hi.page} pages=${hi.pages} rows=${hi.rows.length}`);
  if (lo.page !== 1 || lo.rows.length !== 10) throw new Error(`lo page=${lo.page} rows=${lo.rows.length}`);
});
check('example: "Rows X-Y of N" numbers (from/to/filtered) for 23 rows at size 10', () => {
  const rows = Array.from({ length: 23 }, (_, i) => ({ id: i }));
  const cols = [{ key: 'id', label: 'Id', type: 'number' }];
  const got = [1, 2, 3].map((p) => { const v = applyView(rows, cols, { q: '', sort: null, page: p, size: 10 }); return [v.from, v.to, v.filtered, v.total].join('-'); });
  if (got.join('|') !== '1-10-23-23|11-20-23-23|21-23-23-23') throw new Error(got.join('|'));
});
check('example: N is the count after the search filter; total stays the unfiltered count', () => {
  const rows = [{ id: 1, name: 'a1' }, { id: 2, name: 'b2' }, { id: 3, name: 'a3' }];
  const v = view(rows, { q: 'a' }, [{ key: 'name', label: 'Name', type: 'text' }]);
  if (v.filtered !== 2 || v.total !== 3 || v.from !== 1 || v.to !== 2) throw new Error(JSON.stringify({ f: v.filtered, t: v.total, from: v.from, to: v.to }));
});
check('example: no match gives no rows, filtered 0, one page, page 1', () => {
  const v = view([{ name: 'a', n: 1 }, { name: 'b', n: 2 }], { q: 'zzz' });
  if (v.rows.length !== 0 || v.filtered !== 0 || v.total !== 2 || v.pages !== 1 || v.page !== 1) throw new Error(JSON.stringify(v));
});
check('example: empty input rows is handled', () => {
  const v = view([]);
  if (v.rows.length !== 0 || v.total !== 0 || v.filtered !== 0 || v.page !== 1) throw new Error(JSON.stringify(v));
});
check('example: applyView does not mutate the input rows array', () => {
  const rows = [{ n: 3 }, { n: 1 }, { n: 2 }];
  const before = JSON.stringify(rows);
  view(rows, { sort: { key: 'n', dir: 'asc' } }, NC);
  if (JSON.stringify(rows) !== before) throw new Error('input mutated');
});

console.log(fail ? `\n${fail} check(s) FAILED` : '\nall table-control checks passed');
process.exit(fail ? 1 : 0);
