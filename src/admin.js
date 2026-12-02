// Admin page: system health, data capture, jobs, tracked list, users (users: task 6.2).
// Every server-supplied string is inserted with textContent; no innerHTML anywhere.
const JOBS_FAST_MS = 3000;
const JOBS_IDLE_MS = 30000;
const DASH = '\u2014';

const $ = (id) => document.getElementById(id);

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
function duration(a, b) {
  if (typeof a !== 'number' || typeof b !== 'number') return DASH;
  const s = Math.max(0, Math.round((b - a) / 1000));
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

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
  capTimer: null
};

// ---- System ----
async function loadSystem() {
  const sec = $('admin-system');
  const r = await call('GET', '/api/admin/system');
  if (r.status !== 200 || !r.data) { fill(sec, 'System', el('p', { class: 'bt-error-text', text: errText(r) })); return; }
  const d = r.data;
  const h = d.health || {};
  const rows = ['dynamodb', 'cognito', 'yahoo'].map((k) => {
    const c = h[k] || {};
    const label = k === 'dynamodb' ? 'DynamoDB' : k === 'cognito' ? 'Cognito' : 'Yahoo Finance';
    let detail = '';
    if (k === 'dynamodb' && c.host) detail = `${c.host}${c.port ? ':' + c.port : ''}${c.local ? ' (local)' : ''}`;
    if (c.error) detail = detail ? `${detail}; ${c.error}` : c.error;
    return [label, c.status ?? DASH, c.ms != null ? `${c.ms} ms` : DASH, detail || DASH];
  });
  const tables = (d.tables || []).map((t) => [t.name, t.itemCount != null ? t.itemCount : DASH, t.error || '']);
  fill(sec, 'System',
    table(['Check', 'Status', 'Time', 'Detail'], rows),
    table(['Table', 'Items (approx.)', 'Error'], tables),
    el('p', { class: 'health-note', text: `Catalog version: ${d.catalogVersion ?? DASH}` }),
    el('p', { class: 'health-note', text: `Server started: ${d.serverStartedAt ?? DASH}` }),
    el('p', { class: 'health-note', text: `Node: ${d.nodeVersion ?? DASH}` }));
}

// ---- Capture ----
function startButtonBusy() { return state.starting || state.ownRun || state.captureRunning; }
function syncStartButton() { const b = $('admin-start-capture'); if (b) b.disabled = startButtonBusy(); }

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
    if (Array.isArray(lr.failures) && lr.failures.length) {
      const ul = el('ul', { class: 'admin-failures' });
      for (const f of lr.failures) ul.append(el('li', { text: `${f.symbol}: ${f.error}` }));
      nodes.push(el('p', { class: 'health-note', text: 'Failed symbols' }), ul);
    }
  }
  nodes.push(el('p', { class: 'admin-line', text: d.resume
    ? `Resume point: ${d.resume.symbol} at position ${d.resume.index} (saved ${when(d.resume.savedAt)})`
    : 'Resume point: none' }));
  nodes.push(controls, note);
  if (Array.isArray(d.runs) && d.runs.length) {
    nodes.push(el('h3', { class: 'admin-sub', text: 'Run history' }),
      table(['Started', 'Source', 'Done', 'Failed', 'Saved', 'Duration'],
        d.runs.map((x) => [when(x.startedAt), x.source || DASH, x.done ?? 0, x.failed ?? 0, x.written ?? 0, duration(x.startedAt, x.endedAt)])));
  }
  nodes.push(el('h3', { class: 'admin-sub', text: 'Saved periods per tracked symbol' }));
  if (Array.isArray(d.periods) && d.periods.length) {
    nodes.push(table(['Symbol', 'Fiscal years', 'Quarters', 'Latest period'],
      d.periods.map((p) => [p.symbol, p.fiscalYearCount ?? 0, p.quarterCount ?? 0, p.latestPeriod ?? DASH])));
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
    fill(sec, 'Jobs', table(['Job', 'State', 'Started', 'Source', 'Progress'], [jobLines('Capture', d.capture), jobLines('Backtest', d.backtest)]));
    if (state.ownRun && !state.captureRunning) {
      state.ownRun = false;
      stopCapturePolling();
      syncStartButton();
      await loadCapture();
    }
    syncStartButton();
  }
  scheduleJobs(anyRunning || state.ownRun ? JOBS_FAST_MS : JOBS_IDLE_MS);
}

function scheduleJobs(ms) {
  if (state.jobsTimer) clearTimeout(state.jobsTimer);
  state.jobsTimer = setTimeout(refreshJobs, ms);
}

// ---- Tracked ----
async function loadTracked() {
  const sec = $('admin-tracked');
  const r = await call('GET', '/api/admin/tracked');
  if (r.status !== 200 || !r.data) { fill(sec, 'Tracked list', el('p', { class: 'bt-error-text', text: errText(r) })); return; }
  const syms = r.data.symbols || [];
  fill(sec, 'Tracked list',
    el('p', { class: 'admin-line', text: `Total: ${r.data.total ?? syms.length}` }),
    table(['Symbol', 'Source', 'Last capture'], syms.map((s) => [s.symbol, s.source ?? DASH, s.lastCapture ? day(s.lastCapture) : DASH])));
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
  $('admin-content').classList.remove('hidden');
  await Promise.all([initUsers(), loadSystem(), loadCapture(), loadTracked(), refreshJobs()]);
}

init();
