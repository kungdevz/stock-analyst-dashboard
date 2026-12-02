// Every catalog metric has a formula, source links and resolvable inputs; spot-check inputs against the computed value.
import fs from 'node:fs';
import { getMetricDoc, sourceLinks, resolveInputs } from '../src/metric-docs.js';
import * as metricDocs from '../src/metric-docs.js';
import { computeMetrics } from '../src/metrics.js';
import { SCORE_EXAMPLE as EX } from '../src/score-example.js';
import { installFetchCookie } from './lib/session.mjs';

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
// Admin console docs (offline): README, routes table, cache keys and spec notes
{
  const readme = readDoc('../README.md');
  ok(/\bAdmin page\b/i.test(readme), 'README.md mentions the Admin page');
  ok(/capture:runs/.test(readme) && /capture:progress/.test(readme), 'README.md mentions the capture status records (capture:runs, capture:progress)');
  ok(/administrator/i.test(readme) && /creat/i.test(readme), 'README.md says how an administrator is created');
  const req = readDoc('../docs/requirements.md');
  const lines = req.split(/\r?\n/);
  const routes = [
    ['GET', '/api/admin/system'], ['GET', '/api/admin/capture'], ['POST', '/api/admin/capture/run'],
    ['POST', '/api/admin/capture/resume/clear'], ['GET', '/api/admin/jobs'], ['GET', '/api/admin/tracked'],
  ];
  for (const [method, path] of routes) {
    const row = lines.find((l) => l.startsWith('|') && l.includes(method) && new RegExp(`${path.replace(/\//g, '\\/')}(?![\\w/])`).test(l));
    ok(!!row, `docs/requirements.md routes table lists ${method} ${path}`);
    ok(!!row && /admin/i.test(row), `docs/requirements.md ${method} ${path} row states the admin-only access rule`);
    if (path === '/api/admin/capture/run') ok(!!row && /server[- ]only/i.test(row), 'docs/requirements.md capture/run row notes Server-only');
  }
  ok(/capture:last-run[\s\S]{0,200}capture:resume[\s\S]{0,200}capture:runs[\s\S]{0,100}capture:progress|capture:runs[\s\S]{0,100}capture:progress[\s\S]{0,200}capture:last-run[\s\S]{0,200}capture:resume/.test(req),
    'docs/requirements.md lists capture:runs and capture:progress next to capture:last-run and capture:resume');
  const qh = readDoc('../.kiro/specs/quarterly-history/requirements.md');
  ok(/capture:runs/.test(qh) && /capture:progress/.test(qh), 'quarterly-history spec notes the capture:runs and capture:progress records');
  ok(/capture:last-run[^\n]*unchanged|unchanged[^\n]*capture:last-run/i.test(qh), 'quarterly-history spec notes capture:last-run is unchanged');
  const awsNote = ['design', 'tasks', 'requirements'].map((f) => readDoc(`../.kiro/specs/aws-deployment/${f}.md`)).join('\n');
  ok(/Admin API/.test(awsNote) && /template\.yaml/.test(awsNote) && /no `?template\.yaml`? change/i.test(awsNote), 'aws-deployment spec notes the Admin API read routes need and no template.yaml change');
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

// Requirement 7: plain-words About_Text and Read_Text for every metric, and a category introduction (offline checks)
{
  const banned = [[/http/i, 'a URL (http)'], [/www\./i, 'a URL (www.)'], [/\[\d+\]/, 'a citation marker'], [/Of course|I can certainly|Hello!/i, 'chat text']];
  for (const cat of catalog.categories) for (const def of cat.metrics) {
    const d = getMetricDoc(def.key);
    for (const field of ['about', 'read']) {
      const t = d[field];
      ok(typeof t === 'string' && t.trim().length > 0, `${def.key} has non-empty ${field}`);
      if (typeof t === 'string') for (const [re, what] of banned) ok(!re.test(t), `${def.key} ${field} has no ${what}`);
    }
  }
  const intro = metricDocs.CATEGORY_INTRO;
  ok(intro && typeof intro === 'object', 'CATEGORY_INTRO is exported');
  for (const cat of catalog.categories) ok(typeof intro?.[cat.id] === 'string' && intro[cat.id].trim().length > 0, `CATEGORY_INTRO has an entry for ${cat.id}`);
}

// Requirement 8: the #scoring section carries the rules and the worked example numbers from SCORE_EXAMPLE
{
  const html = readDoc('../glossary.html');
  const m = html.match(/<section id="scoring"[\s\S]*?<\/section>/);
  ok(!!m, 'glossary.html has a #scoring section');
  const text = (m ? m[0] : '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');
  const has = (re, name) => ok(re.test(text), `#scoring covers ${name}`);
  has(new RegExp(`ROE\\)? is ${EX.value}%`), 'example value');
  has(new RegExp(EX.thresholds.join(' / ').replace(/\//g, '\\/')), 'example thresholds');
  has(new RegExp(`\\*{0}${EX.fixedScore}\\b`), `fixed score ${EX.fixedScore}`);
  has(new RegExp(`beats ${EX.better} of ${EX.of} peers = ${EX.share * 100}%`), 'example peer share');
  has(new RegExp(`lower of ${EX.peerScore} and ${EX.hybridScore}`), 'example hybrid');
  has(new RegExp(`\\(${EX.categoryInputs.filter((x) => x != null).join(' \\+ ')}\\) ÷ ${EX.categoryInputs.filter((x) => x != null).length} = ${EX.categoryScore}`), 'example category score');
  has(new RegExp(`grade ${EX.grade}\\b[\\s\\S]*recommendation ${EX.rating}\\b`), 'example grade and recommendation');
  has(/Great ≥ 4\.5 · Good ≥ 3\.5 · Fair ≥ 2\.5 · Weak ≥ 1\.5/, 'rating scale');
  has(/A ≥ 4\.5 · A- ≥ 4\.0 · B\+ ≥ 3\.5 · B ≥ 3\.0 · C\+ ≥ 2\.5 · C ≥ 2\.0 · D ≥ 1\.5 · F/, 'grade scale');
  has(/Strong Buy ≥ 4\.0 · Buy ≥ 3\.5 · Hold ≥ 2\.5 · Sell ≥ 1\.5 · Strong Sell/, 'recommendation scale');
  has(/50–60 = 5, 45–70 = 4, 40–75 = 3, 30–80 = 2/, 'RSI band rule');
  has(/only against peers/i, 'peer-only');
  has(/60% of the metrics/, '60% coverage');
  has(/Value<\/b> = the Relative Value|Value = the Relative Value/, 'value grouping');
  has(/Quality = the mean of Profitability & Balance Sheet and Cash Flow/, 'quality grouping');
  has(/Momentum = Price Momentum/, 'momentum grouping');
  has(/Growth is in none/, 'growth in no grouping');
  has(/Event check/, 'event check');
}
// Every /api/stock route needs a signed-in session (live part below)
await installFetchCookie(process.env.BASE_URL || 'http://localhost:3000');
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
