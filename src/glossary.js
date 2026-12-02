// Glossary page: one row per catalog metric, built from the same files the dashboard uses
// (data/metrics-catalog.json, src/metric-docs.js, src/metrics.js), so it cannot drift from them.
import { pointsFor, higherIsBetter, inHealthScore } from './metrics.js';
import { getMetricDoc, CATEGORY_INTRO, describeInputs, SOURCE_NAMES } from './metric-docs.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORDS = ['Poor', 'Weak', 'Fair', 'Good', 'Great'];
const NO_SOURCE = 'Dashboard choice, no external source.';

function bandThresholds(def) {
  const u = def.unit === '%' ? '%' : '';
  const names = ['Great', 'Good', 'Fair', 'Weak'];
  const steps = (def.bands || []).map(([lo, hi], i) => `<span class="th th-${names[i].toLowerCase()}">${names[i]} ${lo}–${hi}${u}</span>`);
  const last = def.bands[def.bands.length - 1];
  steps.push(`<span class="th th-poor">Poor outside ${last[0]}–${last[1]}${u}</span>`);
  return `<div class="g-note">Middle is best: ${steps.join(' ')}</div>`;
}
function thresholds(def, doc) {
  if (def.scoreShape === 'band' && def.bands?.length) return bandThresholds(def);
  if (def.peerOnly) return '<div class="g-note">Scored only against peers; no fixed rule.</div>';
  const pts = pointsFor(def);
  if (!pts) return '—';
  const u = def.unit === '%' ? '%' : def.unit === 'x' ? 'x' : def.unit === 'days' ? ' days' : '';
  const fmt = (v) => (def.unit === '$' && Math.abs(v) >= 1e6 ? `$${(v / 1e6).toLocaleString('en-US')}M` : `${def.unit === '$' ? '$' : ''}${v}${u}`);
  const steps = WORDS.map((w, i) => `<span class="th th-${w.toLowerCase()}">${w} ${esc(fmt(pts[i]))}</span>`).join(' ');
  // Catalog entries written as words get numbers in src/metrics.js; doc.score explains them
  const words = Object.values(def.ratingLabels || {}).some((v) => typeof v === 'string' && Number.isNaN(parseFloat(v)));
  const ranges = Object.values(def.ratingLabels || {}).some((v) => typeof v === 'string' && /\d-\d/.test(v));
  const note = words || ranges
    ? `<div class="g-note">The catalog gives ${words ? 'words' : 'ranges'} (${esc(Object.values(def.ratingLabels).join(', '))}); the numbers above are the dashboard's reading of them.${doc.score ? ' ' + esc(doc.score) : ''}</div>` : '';
  return steps + note;
}

function row(def) {
  const id = def.key;
  const doc = getMetricDoc(def.key);
  const scored = inHealthScore(def);
  const mode = def.scoreMode || 'peer';
  const inputs = describeInputs(doc.inputs);
  const data = (doc.src || []).map((k) => SOURCE_NAMES[k]).filter(Boolean);
  return `
    <tr id="${esc(id)}" class="${scored ? '' : 'g-info'}">
      <td><b>${esc(def.name)}</b><div class="g-key">${esc(def.key)}</div></td>
      <td>${esc(def.tooltip)}<div class="g-formula">${esc(doc.f)}</div></td>
      <td class="g-doc"><div class="g-about">${esc(doc.about)}</div><div class="g-read">${esc(doc.read)}</div></td>
      <td>${inputs.length ? `<ul class="g-list">${inputs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${data.length ? `<div class="g-src">${esc(data.join('; '))}</div>` : ''}</td>
      <td>${scored
        ? `<span class="m-method ${esc(mode)}">${esc(mode)}</span> ${higherIsBetter(def) ? 'higher is better' : 'lower is better'}${mode === 'hybrid' ? '<div class="g-note">Score = the worse (lower) of the peer-band score and the fixed-rule score.</div>' : ''}${def.peerOnly ? '<div class="g-note">Needs at least 5 peers with a value; otherwise not scored.</div>' : ''}${mode === 'fixed' ? '<div class="g-note">Always the fixed rule, never compared with peers.</div>' : ''}<div class="g-fixed">${thresholds(def, doc)}</div>`
        : `<span class="m-method info">info</span><div class="g-note">${esc(def.infoNote || '')}</div>`}</td>
      <td class="${def.thresholdSource ? 'g-sourced' : 'g-unsourced'}">${scored ? esc(def.thresholdSource || NO_SOURCE) : '—'}</td>
    </tr>`;
}

async function main() {
  const box = document.getElementById('glossary-categories');
  try {
    const r = await fetch('data/metrics-catalog.json');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const catalog = await r.json();
    document.getElementById('toc-categories').innerHTML = catalog.categories.map((c) => `<a href="#cat-${esc(c.id)}">${esc(c.name)}</a>`).join('');
    const all = catalog.categories.flatMap((c) => c.metrics);
    const sourced = all.filter((m) => inHealthScore(m) && m.thresholdSource).length;
    box.innerHTML = `
      <p class="g-summary">${all.length} metrics: ${all.filter(inHealthScore).length} count toward the health score, ${all.filter((m) => !inHealthScore(m)).length} are shown for information.
        ${sourced} of the scored metrics have a fixed-rule step that follows a named source; the rest are dashboard choices.</p>` +
      catalog.categories.map((c) => `
      <section id="cat-${esc(c.id)}" class="glossary-section">
        <h2>${esc(c.name)}</h2>
        <p class="g-intro">${esc(CATEGORY_INTRO[c.id] || c.description)}</p>
        <table class="glossary-table glossary-metrics">
          <thead><tr><th>Metric</th><th>What it measures · formula</th><th>What it means · how to read it</th><th>Yahoo inputs</th><th>How it is scored (fixed-rule thresholds)</th><th>Source of the fixed rule</th></tr></thead>
          <tbody>${c.metrics.map((m) => row(m)).join('')}</tbody>
        </table>
      </section>`).join('');
    // Jump to #metricKey after the rows exist
    if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
    const target = location.hash && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target?.tagName === 'TR') target.classList.add('g-target');
  } catch (e) {
    box.innerHTML = `<p class="panel-msg">Could not load the metric catalog (${esc(e.message)}).</p>`;
  }
}
main();
