// Audit (quarterly-history Requirement 6): for every catalog row and audited stock, compare our own
// calculation (Own_Value, from prices + statements) with Yahoo's precomputed figure (Yahoo_Value).
// Shows the difference, the Value_Source (self | yahoo-fallback | yahoo-estimate) and the final
// scoring method (peer | fixed | hybrid | info), with counts per Value_Source and per stock.
// Writes docs/metric-self-calc-audit.md. Needs the local server (BASE_URL, default http://localhost:3000)
// and live Yahoo data behind it.
import fs from 'node:fs';
import { computeMetrics } from '../src/metrics.js';
import { installFetchCookie } from './lib/session.mjs';

const BASE = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
// Every /api/stock route needs a signed-in session
await installFetchCookie(BASE);

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const SYMS = process.argv.slice(2).length ? process.argv.slice(2) : ['KBANK.BK', 'PTT.BK', 'CPALL.BK', 'TSLA', 'AAPL', 'MSFT'];
const SOURCES = ['self', 'yahoo-fallback', 'yahoo-estimate'];

// Final scoring method of a catalog row: info-only rows are 'info', otherwise its scoreMode (default peer).
const methodOf = (def) => (def.inHealthScore === false || def.scoreMode === 'info' ? 'info' : (def.scoreMode || 'peer'));

const rows = [];
for (const cat of catalog.categories) for (const def of cat.metrics) rows.push({ def, cat: cat.name, method: methodOf(def), per: {} });
const scoredRows = rows.filter((r) => r.method !== 'info').length;
const infoRows = rows.length - scoredRows;

const audited = [];
for (const sym of SYMS) {
  let r;
  try { r = await fetch(`${BASE}/api/stock/${sym}/full`); } catch (e) { console.log('skip', sym, e.message); continue; }
  if (!r.ok) { console.log('skip', sym, r.status); continue; }
  const full = await r.json();
  // Relative PE vs Sector needs the sector peers (live-only; /full leaves sectorPE null). Fetch them from
  // the sector route, the same data the Health tab uses. A failure leaves the metric with its reason.
  try {
    const sr = await fetch(`${BASE}/api/stock/${sym}/sector`);
    if (sr.ok) { const sb = await sr.json(); if (sb?.sectorPE) full.sectorPE = sb.sectorPE; }
  } catch (e) { console.log('no sector data for', sym, e.message); }
  const res = computeMetrics(full);
  audited.push(sym);
  for (const row of rows) {
    const m = res[row.def.key];
    if (!m || m.value == null) { row.per[sym] = { source: null }; continue; }
    const own = m.source === 'self' ? m.value : null;
    const yahoo = m.source === 'self' ? (m.yahooValue ?? null) : m.value;
    row.per[sym] = {
      source: m.source || 'self', own, yahoo,
      ownD: m.source === 'self' ? m.display : null,
      yahooD: m.source === 'self' ? (m.yahooDisplay ?? null) : m.display,
      diff: own != null && yahoo != null ? own - yahoo : null,
      pct: own != null && yahoo != null && yahoo !== 0 ? ((own - yahoo) / Math.abs(yahoo)) * 100 : null
    };
  }
}
if (!audited.length) { console.error('No stock could be fetched; is the server and Yahoo reachable?'); process.exit(1); }

const fmt = (d) => (d == null || d === 'N/A' ? '–' : String(d).replace(/\|/g, '/'));
const num = (n) => (n == null ? '–' : Math.abs(n) >= 1e6 ? n.toExponential(3) : Number(n.toFixed(4)).toString());
const diffText = (p) => (p.diff == null ? '–' : `${num(p.diff)}${p.pct == null ? '' : ` (${p.pct.toFixed(1)}%)`}`);
const cell = (p) => (!p || !p.source ? '–' : `${fmt(p.ownD)} / ${fmt(p.yahooD)} / ${diffText(p)} / ${p.source}`);

// Counts
const methodCounts = Object.fromEntries(['peer', 'fixed', 'hybrid', 'info'].map((m) => [m, rows.filter((r) => r.method === m).length]));
const sourceCounts = Object.fromEntries(SOURCES.map((s) => [s, rows.filter((r) => audited.some((y) => r.per[y]?.source === s)).length]));
const perStock = Object.fromEntries(audited.map((y) => [y, Object.fromEntries([...SOURCES, 'none'].map((s) => [s,
  rows.filter((r) => (s === 'none' ? !r.per[y]?.source : r.per[y]?.source === s)).length]))]));
const perSourcePerStock = (s) => audited.map((y) => perStock[y][s]);

let md = `# Metric self-calculation audit\n\nGenerated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from live Yahoo data for ${audited.join(', ')}.\n\n` +
  `**Own_Value** = calculated by this project from daily prices, income statement, balance sheet and cash flow (plus FX for USD thresholds). ` +
  `**Yahoo_Value** = Yahoo's precomputed figure (key statistics, analyst data). **Difference** = Own_Value − Yahoo_Value (percent of Yahoo_Value in brackets). ` +
  `**Value_Source** = \`self\` (own value), \`yahoo-fallback\` (no own value, Yahoo value shown) or \`yahoo-estimate\` (analyst metric). ` +
  `Each cell reads: Own_Value / Yahoo_Value / difference / Value_Source. "–" means no value. ` +
  `Relative PE vs Sector uses the sector peers from \`/api/stock/:symbol/sector\`; it is live-only and is never scored for a past date.\n\n` +
  `## Catalog\n\n${rows.length} catalog rows: ${scoredRows} scored, ${infoRows} info-only.\n\n` +
  `| Scoring method | Rows |\n|---|---|\n` + Object.entries(methodCounts).map(([k, v]) => `| ${k} | ${v} |`).join('\n') + '\n\n' +
  `## Metric counts per Value_Source\n\nA row counts for a Value_Source when at least one audited stock has it.\n\n| Value_Source | Rows |\n|---|---|\n` +
  SOURCES.map((s) => `| ${s} | ${sourceCounts[s]} |`).join('\n') + '\n\n' +
  `## Metric counts per audited stock\n\n| Stock | ${SOURCES.join(' | ')} | no value | with value |\n|---|${SOURCES.map(() => '---').join('|')}|---|---|\n` +
  audited.map((y) => `| ${y} | ${SOURCES.map((s) => perStock[y][s]).join(' | ')} | ${perStock[y].none} | ${rows.length - perStock[y].none} |`).join('\n') + '\n';

for (const cat of catalog.categories) {
  md += `\n## ${cat.name}\n\n| Metric | Scoring | ${audited.join(' | ')} |\n|---|---|${audited.map(() => '---').join('|')}|\n`;
  for (const r of rows.filter((x) => x.cat === cat.name)) {
    md += `| ${r.def.name} | ${r.method} | ${audited.map((y) => cell(r.per[y])).join(' | ')} |\n`;
  }
}
fs.mkdirSync(new URL('../docs/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../docs/metric-self-calc-audit.md', import.meta.url), md);

console.log(`rows ${rows.length} (scored ${scoredRows}, info ${infoRows})`, 'methods', methodCounts);
console.log('sources', sourceCounts);
for (const y of audited) console.log(y.padEnd(10), perStock[y]);
console.log('self per stock', perSourcePerStock('self'));
if (rows.length !== 104 || scoredRows !== 93 || infoRows !== 11) { console.error('Catalog is not 104 rows (93 scored, 11 info-only)'); process.exitCode = 1; }
