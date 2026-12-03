// Admin page: the Stock panel for #tracked/SYMBOL (Requirements 22 and 23).
// Shows everything saved for one stock (GET /api/admin/stocks/:symbol) and re-captures it (POST .../capture, Server only).
// Every server-supplied string is inserted with textContent; no innerHTML anywhere.
import { mountTable } from './table-control.js';
import { STATEMENT_ITEMS, itemLabel } from './statement-items.js';
const DASH = '\u2014';
const SYMBOL_RE = /^[A-Z0-9.\-^=&]{1,15}$/;
const BUSY_TEXT = 'A capture is already running';
let catalogPromise = null;
// The metrics catalog gives the metric rows, names and categories (the same file the Dashboard reads).
const loadCatalog = () => (catalogPromise ||= fetch('data/metrics-catalog.json').then((r) => r.json()).catch(() => ({ categories: [] })));
const pad = (n) => String(n).padStart(2, '0');
function stamp(v) {
  if (v == null) return DASH;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return DASH;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const present = (v) => v !== null && v !== undefined && !(typeof v === 'number' && !Number.isFinite(v));
// 128.9e9 -> "128.9B", 2.1e6 -> "2.1M", small numbers as they are (a reported zero stays "0")
function fmtNumber(v) {
  if (typeof v !== 'number') return String(v);
  const a = Math.abs(v);
  if (a >= 1e12) return `${(v / 1e12).toFixed(1)}T`;
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  return String(Number(v.toFixed(4)));
}
function fmtValue(v) {
  if (v === null || v === undefined) return DASH;
  if (typeof v === 'object') return v.display != null ? String(v.display) : v.value != null ? fmtNumber(v.value) : DASH;
  return typeof v === 'number' ? fmtNumber(v) : String(v);
}
// deps: { el, call, errText, getRuntime(), isBusy(), ready() } supplied by src/admin.js
export function mountStock(root, deps) {
  const { el, call, errText } = deps;
  let cur = null; // { symbol, data, kind, tab, q, token, recapturing }
  let seq = 0;
  let tableSeq = 0;
  const parts = {}; // live nodes of the current panel
  function message(text) {
    const close = el('button', { type: 'button', id: 'stock-close', class: 'btn-secondary', text: '\u00d7 Close' });
    close.addEventListener('click', () => { location.hash = '#tracked'; });
    root.replaceChildren(el('p', { class: 'admin-line', text }), close);
  }
  function setBusy() {
    const b = parts.recapture;
    if (!b) return;
    const busy = Boolean(deps.isBusy() || (cur && cur.recapturing));
    b.disabled = busy;
    b.title = busy ? BUSY_TEXT : '';
    if (parts.note) parts.note.textContent = busy && !(cur && cur.recapturing) ? BUSY_TEXT : '';
  }
  async function fetchStock(symbol) {
    return call('GET', `/api/admin/stocks/${encodeURIComponent(symbol)}`);
  }
  async function open(rawSymbol) {
    const symbol = String(rawSymbol || '').trim().toUpperCase();
    if (cur && cur.symbol === symbol && cur.data) return; // already showing it
    const token = ++seq;
    cur = { symbol, data: null, kind: 'annual', tab: 'items', q: '', token, recapturing: false };
    if (!SYMBOL_RE.test(symbol)) { message('That symbol is invalid or unknown.'); return; }
    root.replaceChildren(el('p', { class: 'health-note', text: 'Loading\u2026' }));
    const [r, catalog] = await Promise.all([fetchStock(symbol), loadCatalog(), deps.ready()]);
    if (!cur || cur.token !== token) return;
    if (r.status === 400 || r.status === 404) { message('That symbol is invalid or unknown.'); return; }
    if (r.status !== 200 || !r.data) { message(errText(r)); return; }
    cur.data = r.data;
    cur.catalog = catalog;
    build();
  }
  function close() {
    seq++;
    cur = null;
    for (const k of Object.keys(parts)) delete parts[k];
    root.replaceChildren();
  }
  function headerText(d) {
    const n = (d.periods || []).length;
    return [d.symbol, d.market === 'OTHER' ? 'Other' : (d.market || DASH), d.exchange || DASH, `values in ${d.currency || 'statement currency'}`,
      d.tracked ? (d.tracked.source || 'tracked') : 'not tracked', `${n} saved ${n === 1 ? 'period' : 'periods'}`].join(' \u00b7 ');
  }
  // The skeleton is built once per load; the grid below it is redrawn on every toggle, tab and keystroke.
  function build() {
    const d = cur.data;
    const title = el('h3', { class: 'stock-title', text: headerText(d) });
    parts.title = title;
    const actions = el('div', { class: 'stock-actions' });
    if (deps.getRuntime() !== 'lambda') {
      const b = el('button', { type: 'button', id: 'stock-recapture', class: 'btn-primary', text: 'Re-capture this stock' });
      b.addEventListener('click', recapture);
      parts.recapture = b;
      parts.note = el('span', { class: 'recapture-note', role: 'status' });
      actions.append(b, parts.note);
    } else { parts.recapture = null; parts.note = null; }
    const close = el('button', { type: 'button', id: 'stock-close', class: 'btn-secondary', text: '\u00d7 Close' });
    close.addEventListener('click', () => { location.hash = '#tracked'; });
    actions.append(close);
    const header = el('div', { class: 'stock-header' }, title, actions);
    // re-capture result area (kept across redraws of the grid)
    parts.summary = el('p', { id: 'recapture-summary', class: 'recapture-summary', role: 'status' });
    parts.changes = el('div', { id: 'recapture-table', class: 'tc-wrap history-table-wrap' });
    // toolbar: Annual/Quarterly, tabs, search
    const toggle = el('div', { class: 'stock-toggle', role: 'group', 'aria-label': 'Period type' });
    for (const [kind, label] of [['annual', 'Annual'], ['quarterly', 'Quarterly']]) {
      const b = el('button', { type: 'button', 'data-kind': kind, text: label });
      b.addEventListener('click', () => { cur.kind = kind; draw(); });
      toggle.append(b);
    }
    const tabs = el('div', { class: 'stock-tabs', role: 'tablist' });
    for (const [id, label] of [['items', 'Statement items'], ['metrics', 'Metrics'], ['scores', 'Scores']]) {
      const b = el('button', { type: 'button', role: 'tab', 'data-tab': id, text: label });
      b.addEventListener('click', () => { cur.tab = id; draw(); });
      tabs.append(b);
    }
    const search = el('input', { type: 'search', id: 'stock-search', class: 'tc-search', placeholder: 'Search\u2026', 'aria-label': 'Search the rows of this tab' });
    search.addEventListener('input', () => { cur.q = search.value; drawGrid(); });
    const toolbar = el('div', { class: 'stock-toolbar' }, toggle, tabs, search);
    parts.toggle = toggle; parts.tabs = tabs;
    parts.summaryStrip = el('div', { class: 'stock-grid-wrap' });
    parts.grid = el('div', { class: 'stock-grid-wrap' });
    root.replaceChildren(header, parts.summary, parts.changes, toolbar, parts.summaryStrip, parts.grid);
    draw();
    setBusy();
  }
  const shown = () => (cur.data.periods || []).filter((p) => p.kind === cur.kind);
  const label = (p) => p.period;
  function draw() {
    for (const b of parts.toggle.querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.kind === cur.kind ? 'true' : 'false');
    for (const b of parts.tabs.querySelectorAll('button')) b.setAttribute('aria-selected', b.dataset.tab === cur.tab ? 'true' : 'false');
    drawStrip();
    drawGrid();
  }
  // One column per period; rows: Period end, Close at end, Captured, Revised, Re-scored, Saved counts.
  function drawStrip() {
    const ps = shown();
    const cur$ = cur.data.currency;
    const rows = [
      ['Period end', (p) => p.periodEnd || DASH],
      ['Close', (p) => (present(p.price) ? `${Number(p.price).toFixed(2)}${cur$ ? ` ${cur$}` : ''}` : DASH)],
      ['Captured', (p) => stamp(p.capturedAt)],
      ['Revised', (p) => stamp(p.revisedAt)],
      ['Re-scored', (p) => stamp(p.scoredAt)],
      ['Saved', (p) => `${Object.values(p.raw || {}).filter(present).length} items \u00b7 ${Object.keys(p.metrics || {}).length} metrics \u00b7 ${Object.keys(p.scores || {}).length} scores`]
    ];
    if (!ps.length) { parts.summaryStrip.replaceChildren(); return; }
    const table = el('table', { class: 'stock-summary' },
      el('thead', {}, el('tr', {}, el('th', { text: '' }), ...ps.map((p) => el('th', { text: label(p) })))),
      el('tbody', {}, ...rows.map(([name, f]) => el('tr', {}, el('th', { text: name, scope: 'row' }), ...ps.map((p) => el('td', { text: f(p) }))))));
    parts.summaryStrip.replaceChildren(table);
  }
  const metricList = () => (cur.catalog?.categories || []).flatMap((c) => (c.metrics || []).map((m) => ({ ...m, categoryId: c.id, categoryName: c.name })));
  // Builds { head: [...], rows: [[{ text, cls }]] } for the active tab.
  function model() {
    const ps = shown();
    const periodHeads = ps.map(label);
    if (cur.tab === 'metrics') {
      return { head: ['Metric', 'Category', ...periodHeads], rows: metricList().map((m) => [
        { text: m.name || m.key }, { text: m.categoryName || DASH },
        ...ps.map((p) => { const v = (p.metrics || {})[m.key]; return v == null ? { text: 'missing', cls: 'missing' } : { text: `${fmtValue(v)}${v && v.period ? ` \u00b7 ${v.period}` : ''}` }; })
      ]) };
    }
    if (cur.tab === 'scores') {
      return { head: ['Metric', ...periodHeads], rows: metricList().map((m) => [
        { text: `${m.name || m.key} score` },
        ...ps.map((p) => {
          const score = (p.scores || {})[`${m.categoryId}:${m.key}`] ?? (p.scores || {})[m.key];
          if (score != null) return { text: `${fmtNumber(score)} \u00b7 ${(p.methods || {})[m.key] || DASH}` };
          const reason = (p.metrics || {})[m.key] == null ? 'no value' : (p.methods || {})[m.key] === 'info' ? 'info only' : 'no rule';
          return { text: `not scored \u00b7 ${reason}`, cls: 'unscored' };
        })
      ]) };
    }
    const extra = [...new Set(ps.flatMap((p) => Object.keys(p.raw || {})))].filter((k) => !STATEMENT_ITEMS.includes(k)).sort();
    return { head: ['Line item', 'Reported', ...periodHeads], rows: [...STATEMENT_ITEMS, ...extra].map((k) => {
      const n = ps.filter((p) => present((p.raw || {})[k])).length;
      return [{ text: STATEMENT_ITEMS.includes(k) ? itemLabel(k) : String(k) }, { text: `${n} of ${ps.length}` },
        ...ps.map((p) => { const v = (p.raw || {})[k]; return present(v) ? { text: fmtNumber(v) } : { text: 'missing', cls: 'missing' }; })];
    }) };
  }
  function drawGrid() {
    if (!shown().length) { parts.grid.replaceChildren(el('p', { class: 'health-note', text: `No saved ${cur.kind} periods.` })); return; }
    const m = model();
    const q = cur.q.trim().toLowerCase();
    const rows = q ? m.rows.filter((r) => r.some((c) => c.text.toLowerCase().includes(q))) : m.rows;
    const table = el('table', { class: 'stock-grid' },
      el('thead', {}, el('tr', {}, ...m.head.map((h) => el('th', { text: h })))),
      el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', { text: c.text, ...(c.cls ? { class: c.cls } : {}) }))))));
    parts.grid.replaceChildren(table);
  }
  // ---- re-capture (Requirement 23)
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  function changeRows(changes) {
    const metricName = new Map(metricList().map((m) => [m.key, m.name || m.key]));
    const out = [];
    const addedAt = new Map();
    for (const c of changes) {
      if (c.change === 'added') {
        let row = addedAt.get(c.period);
        if (!row) { row = { period: c.period, change: 'added', item: DASH, before: DASH, after: '', n: 0 }; addedAt.set(c.period, row); out.push(row); }
        if (c.section === 'raw') row.n += 1;
        row.after = `new period (${row.n} items)`;
        continue;
      }
      const item = c.section === 'raw' ? (STATEMENT_ITEMS.includes(c.item) ? itemLabel(c.item) : String(c.item))
        : c.section === 'scores' ? `${metricName.get(c.item) || c.item} score` : (metricName.get(c.item) || String(c.item));
      out.push({ period: c.period, change: c.change, item, before: fmtValue(c.before), after: fmtValue(c.after) });
    }
    return out.map(({ n, ...rest }) => rest);
  }
  function showRecapture(body) {
    const changes = Array.isArray(body.changes) ? body.changes : [];
    if (!changes.length) {
      parts.summary.textContent = 'No changes';
      parts.changes.replaceChildren();
      return;
    }
    parts.summary.textContent = `Re-captured ${cur.symbol} in ${(Number(body.ms) / 1000).toFixed(1)} s \u00b7 ${plural(body.added || 0, 'period', 'periods')} added \u00b7 ${body.revised || 0} revised \u00b7 ${body.rescored || 0} re-scored \u00b7 ${body.unchanged || 0} unchanged`;
    mountTable(parts.changes, {
      id: `recapture-table-${++tableSeq}`, paged: true, searchable: true,
      columns: [{ key: 'period', label: 'Period' }, { key: 'change', label: 'Change' }, { key: 'item', label: 'Item' }, { key: 'before', label: 'Before' }, { key: 'after', label: 'After' }],
      rows: changeRows(changes)
    });
  }
  async function recapture() {
    if (!cur || cur.recapturing || deps.isBusy()) return;
    const token = cur.token;
    cur.recapturing = true;
    parts.summary.textContent = 'Re-capturing\u2026';
    parts.changes.replaceChildren();
    setBusy();
    const r = await call('POST', `/api/admin/stocks/${encodeURIComponent(cur.symbol)}/capture`);
    if (!cur || cur.token !== token) return;
    cur.recapturing = false;
    if (r.status === 200 && r.data) {
      showRecapture(r.data);
      const fresh = await fetchStock(cur.symbol); // reload the saved data after the run
      if (cur && cur.token === token && fresh.status === 200 && fresh.data) { cur.data = fresh.data; parts.title.textContent = headerText(cur.data); draw(); }
    } else {
      parts.summary.textContent = errText(r);
    }
    setBusy();
  }
  return { open, close, setBusy };
}
