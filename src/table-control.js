// Table control (Requirement 17): pure view logic (applyView) and a small DOM mount (mountTable).
// No imports; all text goes through textContent.

const isEmpty = (v) => v === null || v === undefined || v === '';
const cellValue = (row, col) => (typeof col.get === 'function' ? col.get(row) : row == null ? undefined : row[col.key]);
const cellText = (row, col) => { const v = cellValue(row, col); return isEmpty(v) ? '' : String(v); };

function sortKey(v, type) {
  if (type === 'number') return Number(v);
  if (type === 'date') return Date.parse(v);
  return String(v);
}

function cmpAsc(a, b, type) {
  if (type === 'text') return a < b ? -1 : a > b ? 1 : (a.localeCompare(b));
  const an = Number.isNaN(a); const bn = Number.isNaN(b);
  if (an || bn) return an && bn ? 0 : an ? 1 : -1; // unparseable values after valid ones
  return a < b ? -1 : a > b ? 1 : 0;
}

export function applyView(rows, columns, state) {
  const src = Array.isArray(rows) ? rows : [];
  const cols = Array.isArray(columns) ? columns : [];
  const st = state || {};
  const total = src.length;
  const q = String(st.q == null ? '' : st.q).toLowerCase();
  // Chips first: every active filter predicate must pass. A predicate that throws drops the row, never the table.
  const preds = Array.isArray(st.filters) ? st.filters.filter((f) => typeof f === 'function') : [];
  const passes = (r) => preds.every((f) => { try { return !!f(r); } catch { return false; } });
  let list = preds.length ? src.filter(passes) : src.slice();
  if (q) list = list.filter((r) => cols.some((c) => cellText(r, c).toLowerCase().includes(q)));
  const filtered = list.length;

  const sort = st.sort;
  const scol = sort && cols.find((c) => c.key === sort.key);
  if (scol) {
    const dir = sort.dir === 'desc' ? -1 : 1;
    const type = scol.type || 'text';
    const decorated = list.map((row, i) => ({ row, i, v: cellValue(row, scol) }));
    decorated.sort((x, y) => {
      const xe = isEmpty(x.v); const ye = isEmpty(y.v);
      if (xe || ye) return xe && ye ? x.i - y.i : xe ? 1 : -1;
      const a = sortKey(x.v, type); const b = sortKey(y.v, type);
      const an = type !== 'text' && Number.isNaN(a); const bn = type !== 'text' && Number.isNaN(b);
      if (an || bn) return an && bn ? x.i - y.i : an ? 1 : -1;
      const c = cmpAsc(a, b, type) * dir;
      return c || x.i - y.i;
    });
    list = decorated.map((d) => d.row);
  }

  const size = Math.max(1, Math.floor(Number(st.size)) || 25);
  const pages = Math.max(1, Math.ceil(filtered / size));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(st.page)) || 1));
  const start = (page - 1) * size;
  const pageRows = list.slice(start, start + size);
  return {
    rows: pageRows,
    all: list, // every row passing the chips and the search, in the active sort, before paging
    total,
    filtered,
    page,
    pages,
    from: pageRows.length ? start + 1 : 0,
    to: pageRows.length ? start + pageRows.length : 0,
  };
}

const states = new Map();
const SIZES = [10, 25, 50, 100];

export function mountTable(container, opts) {
  const o = opts || {};
  const columns = o.columns || [];
  const paged = !!o.paged;
  const searchable = !!o.searchable;
  const doc = container.ownerDocument || document;
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  let state = o.id != null ? states.get(o.id) : null;
  if (!state) {
    state = { q: '', sort: null, page: 1, size: 25, chips: {} };
    if (o.id != null) states.set(o.id, state);
  }
  let rows = o.rows || [];

  const hadFocus = !!(container.contains && doc.activeElement && container.contains(doc.activeElement) && doc.activeElement.classList && doc.activeElement.classList.contains('tc-search'));
  container.textContent = '';

  let search = null;
  if (searchable) {
    search = el('input', 'tc-search');
    search.type = 'search';
    search.placeholder = 'Search…';
    search.setAttribute('aria-label', 'Search rows');
    search.value = state.q;
    search.addEventListener('input', () => { state.q = search.value; state.page = 1; render(); });
    container.appendChild(search);
  }
  // Filter chips: groups of single-choice buttons. The first chip of a group is its default ("All", no test).
  const groups = Array.isArray(o.filters) ? o.filters.filter((g) => g && Array.isArray(g.chips) && g.chips.length) : [];
  if (!state.chips) state.chips = {};
  const chipButtons = [];
  for (const g of groups) {
    const wrap = el('div', 'tc-chips');
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', g.label == null ? String(g.id) : String(g.label));
    for (const chip of g.chips) {
      const b = el('button', 'tc-chip', chip.label == null ? String(chip.id) : String(chip.label));
      b.type = 'button';
      b.dataset.group = String(g.id);
      b.dataset.chip = String(chip.id);
      b.addEventListener('click', () => { state.chips[g.id] = chip.id; state.page = 1; render(); });
      wrap.appendChild(b);
      chipButtons.push({ b, g, chip });
    }
    container.appendChild(wrap);
  }
  const activeChip = (g) => g.chips.find((c) => c.id === state.chips[g.id]) || g.chips[0];

  const table = el('table');
  const thead = el('thead');
  const hr = el('tr');
  const ths = columns.map((col) => {
    const th = el('th');
    const btn = el('button', null, col.label == null ? String(col.key) : String(col.label));
    btn.type = 'button';
    btn.addEventListener('click', () => {
      state.sort = state.sort && state.sort.key === col.key && state.sort.dir === 'asc'
        ? { key: col.key, dir: 'desc' }
        : { key: col.key, dir: 'asc' };
      state.page = 1;
      render();
    });
    th.appendChild(btn);
    hr.appendChild(th);
    return th;
  });
  thead.appendChild(hr);
  const tbody = el('tbody');
  if (o.tbodyId) tbody.id = o.tbodyId;
  table.appendChild(thead);
  table.appendChild(tbody);
  container.appendChild(table);

  let prev; let next; let sizeSel; let range;
  if (paged) {
    const pager = el('div', 'tc-pager');
    prev = el('button', 'tc-prev', 'Previous'); prev.type = 'button';
    next = el('button', 'tc-next', 'Next'); next.type = 'button';
    sizeSel = el('select', 'tc-size');
    sizeSel.setAttribute('aria-label', 'Rows per page');
    for (const s of SIZES) { const op = el('option', null, String(s)); op.value = String(s); sizeSel.appendChild(op); }
    range = el('span', 'tc-range');
    prev.addEventListener('click', () => { state.page = Math.max(1, state.page - 1); render(); });
    next.addEventListener('click', () => { state.page += 1; render(); });
    sizeSel.addEventListener('change', () => { state.size = Number(sizeSel.value) || 25; state.page = 1; render(); });
    pager.append(prev, range, next, sizeSel);
    container.appendChild(pager);
  }

  function render() {
    const filters = groups.map((g) => activeChip(g).test).filter((f) => typeof f === 'function');
    const view = applyView(rows, columns, { q: searchable ? state.q : '', sort: state.sort, filters, page: paged ? state.page : 1, size: paged ? state.size : Math.max(1, rows.length) });
    state.page = view.page;
    lastView = view;
    for (const { b, g, chip } of chipButtons) b.setAttribute('aria-pressed', activeChip(g) === chip ? 'true' : 'false');
    ths.forEach((th, i) => {
      const s = state.sort && state.sort.key === columns[i].key ? (state.sort.dir === 'desc' ? 'descending' : 'ascending') : 'none';
      th.setAttribute('aria-sort', s);
    });
    tbody.textContent = '';
    if (!view.rows.length) {
      const tr = el('tr'); const td = el('td', 'tc-empty', 'No matching rows');
      td.colSpan = Math.max(1, columns.length);
      tr.appendChild(td); tbody.appendChild(tr);
    }
    for (const row of view.rows) {
      const tr = el('tr');
      if (typeof o.rowAttrs === 'function') {
        const attrs = o.rowAttrs(row) || {};
        for (const k of Object.keys(attrs)) tr.setAttribute(k, String(attrs[k]));
      }
      for (const col of columns) {
        const td = el('td');
        const out = typeof o.renderCell === 'function' ? o.renderCell(row, col) : undefined;
        if (out && typeof out === 'object' && out.nodeType) td.appendChild(out);
        else if (out !== undefined && out !== null) td.textContent = out === '' ? '—' : String(out);
        else { const t = cellText(row, col); td.textContent = t === '' ? '—' : t; }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    if (paged) {
      range.textContent = `Rows ${view.from}–${view.to} of ${view.filtered}`;
      prev.disabled = view.page <= 1;
      next.disabled = view.page >= view.pages;
      sizeSel.value = String(state.size);
    }
    if (typeof o.onView === 'function') { try { o.onView(view); } catch { /* a callback must not break the table */ } }
  }
  let lastView = null;
  render();
  if (hadFocus && search) { try { search.focus(); } catch { /* ignore */ } }

  return {
    update(newRows) {
      rows = newRows || [];
      render();
    },
    // The latest view ({ rows, all, total, filtered, ... }), for count lines built outside the table.
    getView: () => lastView,
    // The latest view ({ rows, all, total, filtered, ... }), for count lines built outside the table.
    getView: () => lastView,
  };
}
