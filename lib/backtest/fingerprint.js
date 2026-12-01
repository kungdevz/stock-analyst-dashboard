// Input fingerprint: a stable hash of the data a Run used, so a later run on changed data is recognisable.
// Covers symbols, price date ranges, Period_Record keys and `revisedAt` values (Requirement 17.2). Pure.
'use strict';
const crypto = require('node:crypto');

const range = (chart) => {
  const ts = (chart?.timestamp || []).filter((t) => Number.isFinite(t));
  return ts.length ? [Math.min(...ts), Math.max(...ts), ts.length] : null;
};

// data: { inputs: { SYM: { base: { chart }, records: [...] } }, charts: { SYM: chart }, indexChart }
function describe(data) {
  const d = data || {};
  const symbols = Object.keys(d.inputs || {}).sort();
  return {
    symbols,
    prices: symbols.map((s) => [s, range(d.inputs[s]?.base?.chart)]),
    records: symbols.map((s) => [s, (d.inputs[s]?.records || [])
      .map((r) => `${r.kind || ''}|${r.period || ''}|${r.periodEnd || ''}|${r.revisedAt ?? ''}`).sort()]),
    extra: Object.keys(d.charts || {}).sort().map((s) => [s, range(d.charts[s])]),
    index: range(d.indexChart)
  };
}

function fingerprint(data) {
  return crypto.createHash('sha256').update(JSON.stringify(describe(data))).digest('hex');
}

module.exports = { fingerprint, describe };
