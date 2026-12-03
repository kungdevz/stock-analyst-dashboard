// Admin page: system health, data capture, jobs, tracked list, users, and the Stock panel (#tracked/SYMBOL).
// Every server-supplied string is inserted with textContent; no innerHTML anywhere.
const JOBS_FAST_MS = 3000;
const JOBS_IDLE_MS = 30000;
const DASH = '\u2014';
import { mountTable } from './table-control.js';
import { mountStock } from './admin-stock.js';
const $ = (id) => document.getElementById(id);
// Persistent table slots: one container + mounted table per id, so search, sort and page survive refreshes and section switches.
// opts.onRowActivate(tr) runs when a row is clicked or Enter is pressed on it.
const slots = new Map();
function tableSlot(id, opts, rows) {
  let s = slots.get(id);
  if (!s) {
    const container = el('div', { id, class: 'tc-wrap history-table-wrap' });
    s = { container, handle: mountTable(container, { id, ...opts, rows }) };
    if (typeof opts.onRowActivate === 'function') {
      container.addEventListener('click', (e) => { const tr = e.target.closest && e.target.closest('tbody tr[tabindex]'); if (tr && container.contains(tr)) opts.onRowActivate(tr); });
      container.addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; const tr = e.target.closest && e.target.closest('tbody tr[tabindex]'); if (tr && container.contains(tr)) opts.onRowActivate(tr); });
    }
    slots.set(id, s);
  } else s.handle.update(rows);
  return s.container;
}
const SECTIONS = ['system', 'capture', 'jobs', 'tracked', 'users'];
// "#tracked/KBANK.BK" is the tracked section with the Stock panel for KBANK.BK open.
function parseHash() {
  let raw = '';
  try { raw = decodeURIComponent((location.hash || '').replace(/^#/, '')); } catch { raw = ''; }
  const [head, ...rest] = raw.split('/');
  const name = SECTIONS.includes(head) ? head : 'system';
  return { name, symbol: name === 'tracked' ? rest.join('/') : '' };
}
let stock = null;
function showSection() {
  const { name, symbol } = parseHash();
  for (const n of SECTIONS) {
    const sec = $('admin-' + n);
    if (sec) sec.classList.toggle('hidden', n !== name);
  }
  for (const a of document.querySelectorAll('#admin-menu a')) {
    if (a.getAttribute('href') === '#' + name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  if (!stock) return;
  const view = $('tracked-view');
  const panel = $('stock-panel');
  if (name === 'tracked' && symbol) {
    view.classList.add('hidden'); panel.classList.remove('hidden');
    stock.open(symbol);
  } else {
    panel.classList.add('hidden'); view.classList.remove('hidden');
    stock.close();
  }
}
window.addEventListener('hashchange', showSection);
function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else n.setAttribute(k, v);
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
}
async function call(method, path) {
  try {
    const r = await fetch(path, { method, credentials: 'same-origin', headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' } });
    const data = await r.json().catch(() => null);
    return { status: r.status, data };
  } catch (e) {
    return { status: 0, data: { error: 'Network error' } };
  }
}
const errText = (r) => (r.data && typeof r.data.error === 'string' && r.data.error) || `Request failed (${r.status || 'network'})`;
const when = (v) => { if (v == null) return DASH; const d = new Date(v); return Number.isNaN(d.getTime()) ? DASH : d.toLocaleString(); };
const day = (v) => { if (v == null) return DASH; const d = new Date(v); return Number.isNaN(d.getTime()) ? DASH : d.toLocaleDateString(); };
const clock = (v) => { if (v == null) return DASH; const d = new Date(v); return Number.isNaN(d.getTime()) ? DASH : d.toLocaleTimeString([], { hour12: false }); };
function duration(a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return DASH;
  const s = Math.max(0, Math.round((b - a) / 1000));
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}
// 148000 -> "2 m 28 s"
const minSec = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)} m ${s % 60} s`; };
const seconds = (ms) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : DASH);
const marketText = (m) => (m === 'OTHER' ? 'Other' : m || DASH);
const STATUS_TEXT = { ok: '\u2714 ok', failed: '\u2716 failed', 'not-reached': '\u23f8 not reached' };
const statusText = (s) => STATUS_TEXT[s] || DASH;
function table(headers, rows) {
  const head = el('tr', {}, ...headers.map((h) => el('th', { text: h })));
  const body = el('tbody', {}, ...rows.map((cells) => el('tr', {}, ...cells.map((c) => el('td', { text: String(c) })))));
  return el('div', { class: 'history-table-wrap' }, el('table', { class: 'history-table admin-table' }, el('thead', {}, head), body));
}
function fill(section, title, ...nodes) {
  section.replaceChildren(el('h2', { class: 'health-card-title', text: title }), ...nodes);
}
const state = {
  captureNote: '',
  captureError: '',
  starting: false,
  ownRun: false,
  captureRunning: false,
  jobsTimer: null,
  capTimer: null,
  runtime: 'server',
  systemReady: Promise.resolve(),
  runs: [],
  openRun: null,
  logEvents: [],
  logLoaded: false,
  wasRunning: false
};
// ---- System ----
async function loadSystem() {
  const sec = $('admin-system');
  const r = await call('GET', '/api/admin/system');
  if (r.status !== 200 || !r.data) { fill(sec, 'System', el('p', { class: 'bt-error-text', text: errText(r) })); return; }
  const d = r.data;
  state.runtime = d.runtime === 'lambda' ? 'lambda' : 'server';
  const h = d.health || {};
  const rows = ['dynamodb', 'cognito', 'yahoo'].map((k) => {
    const c = h[k] || {};
    const label = k === 'dynamodb' ? 'DynamoDB' : k === 'cognito' ? 'Cognito' : 'Yahoo Finance';
    let detail = '';
    if (k === 'dynamodb' && c.host) detail = `${c.host}${c.port ? ':' + c.port : ''}${c.local ? ' (local)' : ''}`;
    if (c.error) detail = detail ? `${detail}; ${c.error}` : c.error;
    return [label, c.status ?? DASH, c.ms != null ? `${c.ms} ms` : DASH, detail || DASH];
  });
  const tables = (d.tables || []).map((t) => ({ name: t.name, items: t.itemCount, error: t.error }));
  fill(sec, 'System',
    table(['Check', 'Status', 'Time', 'Detail'], rows),
    tableSlot('system-tables', { columns: [{ key: 'name', label: 'Table' }, { key: 'items', label: 'Items', type: 'number' }], renderCell: (r, c) => (c.key === 'items' && r.items == null && r.error ? r.error : undefined) }, tables),
    el('p', { class: 'health-note', text: `Catalog version: ${d.catalogVersion ?? DASH}` }),
    el('p', { class: 'health-note', text: `Server started: ${d.serverStartedAt ?? DASH}` }),
    el('p', { class: 'health-note', text: `Node: ${d.nodeVersion ?? DASH}` }));
}
// ---- Capture ----
function startButtonBusy() { return state.starting || state.ownRun || state.captureRunning; }
function syncStartButton() { const b = $('admin-start-capture'); if (b) b.disabled = startButtonBusy(); }
// A run's per-stock results: Markets counts, Resume stock and the Run_Detail rows.
const marketCounts = (results) => {
  const c = { TH: 0, US: 0, OTHER: 0 };
  for (const s of results) if (s.market in c) c[s.market] += 1;
  return [['TH', c.TH], ['US', c.US], ['OTHER', c.OTHER]].filter(([, n]) => n > 0).map(([m, n]) => `${marketText(m)} ${n}`).join(' \u00b7 ');
};
function runRow(x, idx) {
  const results = Array.isArray(x.results) ? x.results : null;
  const notReached = results ? results.find((s) => s.status === 'not-reached') : null;
  return {
    idx, startedAt: x.startedAt, source: x.symbol ? 'server (one stock)' : x.source, by: x.startedBy || '',
    stocks: results ? results.length : null, markets: results ? marketCounts(results) : '',
    done: x.done, failed: x.failed, written: x.written,
    dur: typeof x.startedAt === 'number' && typeof x.endedAt === 'number' ? x.endedAt - x.startedAt : null,
    resume: x.resumePointRemains ? (notReached ? notReached.symbol : 'saved') : ''
  };
}
const runDetailBox = el('div', { id: 'run-detail', class: 'run-detail hidden' });
function renderRunDetail() {
  const run = state.runs.find((r) => r.startedAt === state.openRun);
  if (!run) { runDetailBox.classList.add('hidden'); runDetailBox.replaceChildren(); return; }
  runDetailBox.classList.remove('hidden');
  const closeBtn = el('button', { type: 'button', class: 'btn-secondary', text: 'Close' });
  closeBtn.addEventListener('click', () => { state.openRun = null; renderRunDetail(); });
  const head = el('div', { class: 'run-detail-head' }, el('h3', { class: 'admin-sub', text: `Run detail \u00b7 ${when(run.startedAt)}${run.symbol ? ` \u00b7 ${run.symbol}` : ''}` }), closeBtn);
  if (!Array.isArray(run.results)) {
    runDetailBox.replaceChildren(head, el('p', { class: 'health-note', text: 'No per-stock results for this run' }));
    return;
  }
  const rows = run.results.map((s, i) => ({ n: i + 1, symbol: s.symbol, market: s.market, status: s.status, ms: s.ms, periodsFound: s.periodsFound, added: s.added, revised: s.revised, rescored: s.rescored, unchanged: s.unchanged, note: s.note || '' }));
  const counted = (r) => r.status === 'ok';
  const detail = tableSlot('run-detail-table', {
    paged: true, searchable: true,
    filters: [
      { id: 'status', label: 'Status', chips: [
        { id: 'all', label: 'All' }, { id: 'ok', label: 'OK', test: (r) => r.status === 'ok' }, { id: 'failed', label: 'Failed', test: (r) => r.status === 'failed' },
        { id: 'not-reached', label: 'Not reached', test: (r) => r.status === 'not-reached' },
        { id: 'wrote', label: 'Wrote something', test: (r) => (r.added || 0) + (r.revised || 0) + (r.rescored || 0) > 0 }] },
      { id: 'market', label: 'Market', chips: [
        { id: 'all', label: 'All markets' }, { id: 'th', label: 'TH', test: (r) => r.market === 'TH' }, { id: 'us', label: 'US', test: (r) => r.market === 'US' },
        { id: 'other', label: 'Other', test: (r) => r.market === 'OTHER' }] }
    ],
    columns: [{ key: 'n', label: '#', type: 'number' }, { key: 'symbol', label: 'Stock' }, { key: 'market', label: 'Market' }, { key: 'status', label: 'Status' }, { key: 'ms', label: 'Time', type: 'number' },
      { key: 'periodsFound', label: 'Periods found', type: 'number' }, { key: 'added', label: 'Added', type: 'number' }, { key: 'revised', label: 'Revised', type: 'number' },
      { key: 'rescored', label: 'Re-scored', type: 'number' }, { key: 'unchanged', label: 'Unchanged', type: 'number' }, { key: 'note', label: 'Note' }],
    renderCell: (r, c) => {
      if (c.key === 'market') return marketText(r.market);
      if (c.key === 'status') return statusText(r.status);
      if (c.key === 'ms') return seconds(r.ms);
      if (['periodsFound', 'added', 'revised', 'rescored', 'unchanged'].includes(c.key)) return counted(r) ? String(r[c.key] ?? 0) : DASH;
      return undefined;
    }
  }, rows);
  runDetailBox.replaceChildren(head, detail);
}
function openRunDetail(idx) {
  const run = state.runs[idx];
  if (!run) return;
  state.openRun = run.startedAt;
  renderRunDetail();
}
async function loadCapture() {
  const sec = $('admin-capture');
  const r = await call('GET', '/api/admin/capture');
  const controls = el('div', { class: 'bt-actions' });
  const start = el('button', { type: 'button', id: 'admin-start-capture', class: 'btn-primary', text: 'Start capture now' });
  start.disabled = startButtonBusy();
  start.addEventListener('click', startCapture);
  const clear = el('button', { type: 'button', id: 'admin-clear-resume', class: 'btn-secondary', text: 'Clear resume point' });
  clear.addEventListener('click', clearResume);
  controls.append(start, clear);
  const note = el('p', { class: 'health-note', id: 'admin-capture-note', role: 'status', text: state.captureNote });
  if (r.status !== 200 || !r.data) {
    fill(sec, 'Data capture', el('p', { class: 'bt-error-text', text: errText(r) }), controls, note);
    return;
  }
  const d = r.data;
  const nodes = [];
  if (!d.lastRun) {
    nodes.push(el('p', { text: 'No capture has run yet.' }));
  } else {
    const lr = d.lastRun;
    nodes.push(el('p', { class: 'admin-line', text: `Last run: ${when(lr.endedAt)} \u00b7 done ${lr.done ?? 0} \u00b7 failed ${lr.failed ?? 0} \u00b7 duration ${duration(lr.startedAt, lr.endedAt)}` }));
    {
      nodes.push(el('p', { class: 'health-note', text: 'Failed symbols' }),
        tableSlot('failures-table', { paged: true, searchable: true, columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'error', label: 'Error' }] }, Array.isArray(lr.failures) ? lr.failures : []));
    }
  }
  nodes.push(el('p', { class: 'admin-line', text: d.resume
    ? `Resume point: ${d.resume.symbol} at position ${d.resume.index} (saved ${when(d.resume.savedAt)})`
    : 'Resume point: none' }));
  nodes.push(controls, note);
  state.runs = Array.isArray(d.runs) ? d.runs : [];
  if (state.runs.length) {
    nodes.push(el('h3', { class: 'admin-sub', text: 'Run history' }),
      tableSlot('runs-table', {
        paged: true,
        searchable: true,
        columns: [{ key: 'startedAt', label: 'Started', type: 'number' }, { key: 'source', label: 'Source' }, { key: 'by', label: 'By' }, { key: 'stocks', label: 'Stocks', type: 'number' },
          { key: 'markets', label: 'Markets' }, { key: 'done', label: 'OK', type: 'number' }, { key: 'failed', label: 'Failed', type: 'number' }, { key: 'written', label: 'Written', type: 'number' },
          { key: 'dur', label: 'Duration', type: 'number' }, { key: 'resume', label: 'Resume' }],
        renderCell: (r, c) => (c.key === 'startedAt' ? when(r.startedAt) : c.key === 'dur' ? duration(r.startedAt, r.startedAt + (r.dur ?? NaN)) : undefined),
        rowAttrs: (r) => ({ 'data-run': r.idx, tabindex: 0, title: 'Show the stocks of this run' }),
        onRowActivate: (tr) => openRunDetail(Number(tr.getAttribute('data-run')))
      }, state.runs.slice(0, 20).map(runRow)));
    nodes.push(runDetailBox);
    renderRunDetail();
  }
  nodes.push(el('h3', { class: 'admin-sub', text: 'Saved periods per tracked symbol' }));
  if (Array.isArray(d.periods) && d.periods.length) {
    nodes.push(tableSlot('periods-table', {
      paged: true,
      searchable: true,
      columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'market', label: 'Market' }, { key: 'fiscalYearCount', label: 'Fiscal years', type: 'number' }, { key: 'quarterCount', label: 'Quarters', type: 'number' }, { key: 'latestPeriod', label: 'Latest period' }],
      renderCell: (r, c) => (c.key === 'market' ? marketText(r.market) : undefined)
    }, d.periods));
  } else nodes.push(el('p', { class: 'health-note', text: 'No tracked symbols.' }));
  fill(sec, 'Data capture', ...nodes);
}
async function startCapture() {
  if (startButtonBusy()) return;
  state.starting = true; state.captureNote = ''; syncStartButton();
  const r = await call('POST', '/api/admin/capture/run');
  state.starting = false;
  if (r.status === 202) {
    state.ownRun = true;
    state.captureNote = 'Capture started.';
    syncStartButton();
    startCapturePolling();
    await refreshJobs();
    await loadCapture();
  } else {
    state.captureNote = errText(r);
    await loadCapture();
  }
}
async function clearResume() {
  if (!window.confirm('Clear the resume point? The next capture will start from the first symbol.')) return;
  const r = await call('POST', '/api/admin/capture/resume/clear');
  state.captureNote = r.status === 200 ? 'Resume point cleared.' : errText(r);
  await loadCapture();
}
function startCapturePolling() {
  stopCapturePolling();
  state.capTimer = setInterval(() => { if (state.ownRun) loadCapture(); }, JOBS_FAST_MS);
}
function stopCapturePolling() { if (state.capTimer) { clearInterval(state.capTimer); state.capTimer = null; } }
// ---- Jobs ----
function jobLines(name, j) {
  if (!j) return [name, DASH, DASH, DASH, DASH];
  let st = j.running ? 'running' : 'idle';
  if (j.stale) st = 'stale (no heartbeat for more than 3 minutes)';
  const p = j.progress;
  const prog = p && p.index != null && p.total != null ? `symbol ${p.index} of ${p.total}${p.symbol ? ` (${p.symbol})` : ''}` : DASH;
  return [name, st, j.startedAt ? when(j.startedAt) : DASH, j.source || DASH, prog];
}
const STEP_TEXT = { fetching: 'Fetching from Yahoo', peers: 'Finding peers', splitting: 'Splitting periods', merging: 'Merging', writing: 'Writing' };
function stepText(p) {
  if (p.step === 'scoring') return `Scoring periods ${p.periodIndex ?? '?'} of ${p.periodTotal ?? '?'}${p.periodName ? ` (${p.periodName})` : ''}`;
  return STEP_TEXT[p.step] || String(p.step);
}
// The live line under the Jobs table (Requirement 18.6, 18.7): only when the capture reports step fields.
function liveLine(c) {
  const p = c && c.running ? c.progress : null;
  if (!p || !p.step) return null;
  const nowMs = Date.now();
  const secs = (t) => (typeof t === 'number' ? Math.max(0, Math.round((nowMs - t) / 1000)) : null);
  const total = Number(p.total) || 0;
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((Number(p.index) / total) * 100))) : 0;
  const fill$ = el('span');
  fill$.style.width = `${pct}%`;
  const bar = el('div', { class: 'live-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-label': 'Capture progress' }, fill$);
  const step = secs(p.stepStartedAt);
  const beat = secs(p.heartbeatAt);
  return el('div', { class: 'live-line' },
    el('p', { class: 'live-head', text: `Capture \u25cf Running \u00b7 started ${when(c.startedAt)} (${duration(c.startedAt, nowMs)})` }),
    el('p', { class: 'live-stock', text: `Stock  ${p.symbol ?? DASH} \u00b7 ${marketText(p.market)}${p.exchange ? ` (${p.exchange})` : ''}  ${p.index ?? '?'} of ${p.total ?? '?'}  ${pct}%` }),
    bar,
    el('p', { class: 'live-step', text: `Step  ${stepText(p)}` }),
    el('p', { class: 'live-timing', text: `Step time ${step ?? DASH} s \u00b7 Heartbeat ${beat ?? DASH} s ago \u00b7 Time budget left ${typeof p.budgetLeftMs === 'number' ? minSec(p.budgetLeftMs) : 'no time budget'}` }),
    el('p', { class: 'live-counts', text: `So far  ${p.okCount ?? 0} ok \u00b7 ${p.failedCount ?? 0} failed \u00b7 ${p.writtenCount ?? 0} periods written` }));
}
async function loadLog() {
  const r = await call('GET', '/api/admin/capture/log');
  if (r.status === 200 && r.data && Array.isArray(r.data.events)) { state.logEvents = r.data.events; state.logLoaded = true; }
}
function logTable() {
  return tableSlot('log-table', {
    paged: true, searchable: true,
    columns: [{ key: 'at', label: 'Time', type: 'number' }, { key: 'symbol', label: 'Stock' }, { key: 'market', label: 'Market' }, { key: 'step', label: 'Step' }, { key: 'detail', label: 'Detail' }],
    renderCell: (r, c) => (c.key === 'at' ? clock(r.at) : c.key === 'market' ? marketText(r.market) : undefined)
  }, state.logEvents);
}
async function refreshJobs() {
  const r = await call('GET', '/api/admin/jobs');
  const sec = $('admin-jobs');
  let anyRunning = false;
  if (r.status !== 200 || !r.data) {
    fill(sec, 'Jobs', el('p', { class: 'bt-error-text', text: errText(r) }));
  } else {
    const d = r.data;
    anyRunning = Boolean(d.capture?.running || d.backtest?.running);
    state.captureRunning = Boolean(d.capture?.running);
    // the activity log follows the capture: every poll while it runs, once when it ends, once at start-up
    if (state.captureRunning || state.wasRunning || !state.logLoaded) await loadLog();
    state.wasRunning = state.captureRunning;
    const nodes = [table(['Job', 'State', 'Started', 'Source', 'Progress'], [jobLines('Capture', d.capture), jobLines('Backtest', d.backtest)])];
    const live = liveLine(d.capture);
    if (live) nodes.push(live);
    nodes.push(el('h3', { class: 'admin-sub', text: 'Activity log' }), logTable());
    fill(sec, 'Jobs', ...nodes);
    if (state.ownRun && !state.captureRunning) {
      state.ownRun = false;
      stopCapturePolling();
      syncStartButton();
      await loadCapture();
    }
    syncStartButton();
    if (stock) stock.setBusy();
  }
  scheduleJobs(anyRunning || state.ownRun ? JOBS_FAST_MS : JOBS_IDLE_MS);
}
function scheduleJobs(ms) {
  if (state.jobsTimer) clearTimeout(state.jobsTimer);
  state.jobsTimer = setTimeout(refreshJobs, ms);
}
// ---- Tracked ----
const trackedCount = el('p', { id: 'tracked-count', class: 'admin-line' });
// "171 tracked · TH 63 · US 108" (Other only when there are stocks of other markets)
function countLine(list) {
  const n = { TH: 0, US: 0, OTHER: 0 };
  for (const r of list) if (r.market in n) n[r.market] += 1;
  return [`${list.length} tracked`, n.TH ? `TH ${n.TH}` : '', n.US ? `US ${n.US}` : '', n.OTHER ? `Other ${n.OTHER}` : ''].filter(Boolean).join(' \u00b7 ');
}
async function loadTracked() {
  const sec = $('tracked-view');
  const r = await call('GET', '/api/admin/tracked');
  if (r.status !== 200 || !r.data) { fill(sec, 'Tracked list', el('p', { class: 'bt-error-text', text: errText(r) })); return; }
  const syms = r.data.symbols || [];
  fill(sec, 'Tracked list', trackedCount,
    tableSlot('tracked-table', {
      paged: true, searchable: true,
      filters: [{ id: 'market', label: 'Market', chips: [
        { id: 'all', label: 'All' }, { id: 'th', label: 'TH', test: (x) => x.market === 'TH' }, { id: 'us', label: 'US', test: (x) => x.market === 'US' },
        { id: 'other', label: 'Other', test: (x) => x.market === 'OTHER' }] }],
      onView: (v) => { trackedCount.textContent = countLine(v.all); },
      columns: [{ key: 'symbol', label: 'Symbol' }, { key: 'market', label: 'Market' }, { key: 'exchange', label: 'Exchange' }, { key: 'source', label: 'Source' },
        { key: 'fiscalYearCount', label: 'Fiscal years', type: 'number' }, { key: 'quarterCount', label: 'Quarters', type: 'number' }, { key: 'latestPeriod', label: 'Latest period' },
        { key: 'lastCapture', label: 'Last capture', type: 'date' }, { key: 'lastResult', label: 'Last result' }],
      renderCell: (x, c) => (c.key === 'lastCapture' ? (x.lastCapture ? day(x.lastCapture) : '') : c.key === 'market' ? marketText(x.market) : c.key === 'lastResult' ? (x.lastResult ? statusText(x.lastResult) : '') : undefined),
      rowAttrs: (x) => ({ 'data-symbol': x.symbol, tabindex: 0, title: 'Open the saved data of this stock' }),
      onRowActivate: (tr) => { location.hash = `#tracked/${encodeURIComponent(tr.getAttribute('data-symbol'))}`; }
    }, syms));
  trackedCount.textContent = countLine(syms);
}
// ---- Users (content arrives with src/admin-users.js, task 6.2) ----
async function initUsers() {
  fill($('admin-users'), 'Users', el('div', { id: 'admin-users-body' }));
  try {
    const { mount } = await import('./admin-users.js');
    await mount($('admin-users-body'));
  } catch (e) {
    $('admin-users-body').replaceChildren(el('p', { class: 'bt-error-text', text: 'Could not load the users section.' }));
  }
}
// ---- Gate ----
function gate(message, withLink) {
  const g = $('admin-gate');
  g.classList.remove('hidden');
  g.replaceChildren(el('p', { text: message }));
  if (withLink) g.append(el('a', { class: 'btn-primary', href: 'index.html', text: 'Go to the dashboard to sign in' }));
}
async function init() {
  const s = await call('GET', '/api/auth/session');
  if (s.status === 503) { gate('Sign-in is not available on this server.', false); return; }
  if (!s.data || !s.data.signedIn) { gate('Please sign in to use the admin page.', true); return; }
  if (!s.data.isAdmin) { gate('Administrators only.', false); return; }
  stock = mountStock($('stock-panel'), { el, call, errText, getRuntime: () => state.runtime, isBusy: () => state.captureRunning, ready: () => state.systemReady });
  state.systemReady = loadSystem();
  showSection();
  $('admin-content').classList.remove('hidden');
  await Promise.all([initUsers(), state.systemReady, loadCapture(), loadTracked(), refreshJobs()]);
}
init();
