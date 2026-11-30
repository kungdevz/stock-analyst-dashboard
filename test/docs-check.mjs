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
