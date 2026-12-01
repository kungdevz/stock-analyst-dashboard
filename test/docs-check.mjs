// Every catalog metric has a formula, source links and resolvable inputs; spot-check inputs against the computed value.
import fs from 'node:fs';
import { getMetricDoc, sourceLinks, resolveInputs } from '../src/metric-docs.js';
import { computeMetrics } from '../src/metrics.js';
import { installFetchCookie } from './lib/session.mjs';
// Every /api/stock route needs a signed-in session
await installFetchCookie(process.env.BASE_URL || 'http://localhost:3000');

const catalog = JSON.parse(fs.readFileSync(new URL('../data/metrics-catalog.json', import.meta.url), 'utf8'));
const serverSrc = ['../server.js', '../lib/api.js'].map((p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
const tsTypes = new Set([...serverSrc.matchAll(/'([A-Z][A-Za-z]+)'/g)].map((m) => m[1]));
let fail = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL', m); fail++; } };

// Quarterly-history docs: README, docs/requirements.md and glossary.html cover the command, endpoint, table and terms
const readDoc = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const docChecks = {
  '../README.md': [
    ['capture command', /npm run capture\b/], ['--list option', /npm run capture -- --list/],
    ['history endpoint', /\/api\/stock\/:symbol\/history/], ['periods table', /stock-dashboard-\$\{Stage\}-periods/],
    ['History tab', /\*\*History\*\* tab/], ['capture schedule', /CaptureFunction/],
    ['backtest command', /npm run backtest\b/], ['backtest --list', /npm run backtest -- --list/], ['backtest --signal', /npm run backtest -- --signal/],
    ['backtest --walk-forward', /--walk-forward/], ['backtest defaults', /Defaults:/], ['Backtest page', /backtest\.html/],
    ['backtest localhost only', /Backtest \(localhost only\)/], ['no profit promise', /cannot promise profit/], ['history grows', /grows over time/], ['AWS comes later', /Real AWS deployment comes later/],
  ],
  '../docs/requirements.md': [
    ['capture command', /npm run capture\b/], ['--list option', /npm run capture -- --list/],
    ['history endpoint', /\/api\/stock\/:symbol\/history/], ['periods table', /stock-dashboard-\$\{Stage\}-periods/],
    ['period key rule', /calendar quarter/i], ['availability dates', /2032[\s\S]*2035/], ['History tab', /\*\*History tab\.\*\*/],
    ['Backtest_API routes', /GET \/api\/backtest\/runs[\s\S]*POST \/api\/backtest\/runs[\s\S]*DELETE \/api\/backtest\/runs\/:runId/], ['Backtests_Table', /stock-dashboard-local-backtests/], ['Backtests_Table not in template', /not in `template\.yaml`/],
  ],
  '../glossary.html': [
    ['value sources section', /id="value-sources"/], ['yahoo-fallback source', /yahoo-fallback/],
    ['yahoo analyst estimate', /Yahoo analyst estimate/], ['TTM section', /id="ttm"/], ['FY, not TTM label', /FY, not TTM/],
    ['spans section', /id="spans"/], ['periods section', /id="periods"/], ['calendar quarter key', /calendar quarter/i],
    ['4 fiscal years and 5 quarters', /4 fiscal years and 5 quarters/], ['2032 and 2035', /2032[\s\S]*2035/],
  ],
};
for (const [file, checks] of Object.entries(docChecks)) {
  const text = readDoc(file);
  for (const [name, re] of checks) ok(re.test(text), `${file.slice(3)} covers ${name}`);
}
// glossary script describes the same terms (the Glossary_Page reads it)
{
  const g = readDoc('../src/glossary.js');
  ok(/hybrid/.test(g), 'src/glossary.js describes hybrid Score_Mode');
}

for (const cat of catalog.categories) for (const def of cat.metrics) {
  const d = getMetricDoc(def.key);
  ok(d.f && d.f !== 'See src/metrics.js', `${def.key} has formula`);
  ok(d.src?.length, `${def.key} has sources`);
  for (const spec of d.inputs || []) {
    const [kind, field] = spec.split(':');
    ok(kind === 'S' ? /^\w+\.\w+$/.test(field) : tsTypes.has(field), `${def.key} input ${spec} is a fetched field`);
  }
}

for (const sym of ['KBANK.BK', 'TSLA']) {
  const full = await (await fetch(`${process.env.BASE_URL || 'http://localhost:3000'}/api/stock/${sym}/full`)).json();
  const R = computeMetrics(full);
  const val = (key, label) => resolveInputs(full, getMetricDoc(key).inputs).find((x) => x.label === label)?.value;
  // recompute from the displayed inputs; must equal the metric value
  const roe = val('returnOnEquity', 'Net income') / val('returnOnEquity', "Stockholders' equity") * 100;
  ok(Math.abs(roe - R.returnOnEquity.value) < 1e-6, `${sym} ROE from inputs ${roe} vs ${R.returnOnEquity.value}`);
  const rg = (val('revenueGrowthYoY', 'Total revenue') - resolveInputs(full, ['A1:TotalRevenue'])[0].value) / Math.abs(resolveInputs(full, ['A1:TotalRevenue'])[0].value) * 100;
  ok(Math.abs(rg - R.revenueGrowthYoY.value) < 1e-6, `${sym} revenue growth from inputs`);
  const de = val('debtToEquity', 'Total debt') / val('debtToEquity', "Stockholders' equity");
  ok(Math.abs(de - R.debtToEquity.value) < 1e-9, `${sym} D/E from inputs`);
  const links = sourceLinks(sym, ['P', 'IDX', 'IS', 'BS', 'CF', 'KS', 'AN'], full.index.symbol);
  console.log(sym, 'links:', links.map((l) => l.url).join('\n  '));
  ok(links.length >= 7, `${sym} links`);
  console.log(`${sym}: ROE ${R.returnOnEquity.display}, ROIC ${R.returnOnInvestedCapital.display}, ROIC-based P/E ${R.roicBasedPe.display}`);
  console.log('  ROIC inputs:', resolveInputs(full, getMetricDoc('returnOnInvestedCapital').inputs).map((x) => `${x.label}=${x.value}`).join(', '));
}
console.log(fail ? `\n${fail} FAILED` : '\nALL PASSED');
process.exit(fail ? 1 : 0);
